import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFreebaseServer,
  type FreebaseServerInstance,
  type CreateRelationshipResult,
  type DeleteRelationshipResult,
  type ManagedSchemaSnapshot,
  type ServerPlugin,
  type WriteLifecycleEvent,
} from '../index.js';

interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

interface ListResponse<T = Record<string, unknown>> {
  data: T[];
  meta?: {
    total_count?: number | string;
    next_cursor?: string | null;
  };
}

interface SingleResponse<T = Record<string, unknown>> {
  data: T;
}

interface LoginPayload {
  access_token: string;
  refresh_token: string;
  user: {
    id: string;
    email: string;
  };
}

interface PolymorphicSubject {
  _table: string;
  [key: string]: unknown;
}

interface ActivityLogRow {
  id: string;
  action: string;
  subject_table?: string | null;
  subject_id?: string | null;
  subject?: PolymorphicSubject | null;
}

interface PostNestedResponse {
  id: string;
  title: string;
  status: string;
  author_id: string | null;
  author?: Record<string, unknown> | null;
  comments?: Array<Record<string, unknown>>;
  tags?: Array<Record<string, unknown>>;
}

function defined<T>(
  value: T | null | undefined,
  message = 'Expected value to be defined',
): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

describe('Polymorphic Relations (polymorphic) & Transactional Nested Writes Integration Suite', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;
  let adminToken = '';
  const writeEventBatches: WriteLifecycleEvent[][] = [];

  const ADMIN_EMAIL = 'poly-admin@freebase.test';
  const ADMIN_PASSWORD = 'AdminPassword123!';
  const JWT_SECRET = 'polymorphic-and-nested-writes-jwt-secret-key-0123456789';

  const trackingPlugin: ServerPlugin = {
    name: 'poly-nested-write-tracker',
    onAfterWrite(events) {
      writeEventBatches.push(events);
    },
  };

  beforeAll(async () => {
    pg = await startTestPostgres();

    await pg.pool.query(`
      CREATE TYPE ticket_code_enum AS ENUM ('alpha', 'beta', 'gamma');

      CREATE TABLE organizations (
        id bigserial PRIMARY KEY,
        name text NOT NULL UNIQUE
      );

      CREATE TABLE authors (
        id bigserial PRIMARY KEY,
        org_id bigint REFERENCES organizations(id) ON DELETE CASCADE,
        name text NOT NULL,
        email text UNIQUE
      );
      CREATE INDEX idx_authors_org_id ON authors(org_id);

      CREATE TABLE posts (
        id bigserial PRIMARY KEY,
        author_id bigint REFERENCES authors(id) ON DELETE SET NULL,
        title text NOT NULL,
        status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
        internal_note text
      );
      CREATE INDEX idx_posts_author_id ON posts(author_id);

      CREATE TABLE comments (
        id bigserial PRIMARY KEY,
        post_id bigint NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        body text NOT NULL
      );
      CREATE INDEX idx_comments_post_id ON comments(post_id);

      CREATE TABLE tags (
        id serial PRIMARY KEY,
        name text NOT NULL UNIQUE
      );

      CREATE TABLE post_tags (
        post_id bigint NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        tag_id integer NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (post_id, tag_id)
      );
      CREATE INDEX idx_post_tags_tag_id ON post_tags(tag_id);

      CREATE TABLE customers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        vip_notes text
      );

      CREATE TABLE tiny_buckets (
        id smallint PRIMARY KEY,
        label text NOT NULL
      );

      CREATE TABLE invoices (
        id numeric PRIMARY KEY,
        memo text NOT NULL
      );

      CREATE TABLE enum_tickets (
        id ticket_code_enum PRIMARY KEY,
        summary text NOT NULL
      );

      CREATE TABLE activity_logs (
        id bigserial PRIMARY KEY,
        action text NOT NULL
      );
    `);

    server = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: ADMIN_EMAIL,
        adminPassword: ADMIN_PASSWORD,
        jwtSecret: JWT_SECRET,
        maxNestingDepth: 5,
        logRequests: false,
      },
      plugins: [trackingPlugin],
    });

    const loginRes = await request(server.app).post('/system/login').send({
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    });
    expect(loginRes.status).toBe(200);
    adminToken = (loginRes.body as SingleResponse<LoginPayload>).data.access_token;
  }, 60_000);

  afterAll(async () => {
    try {
      await (server as FreebaseServerInstance | undefined)?.stop();
    } finally {
      await (pg as TestPostgresInstance | undefined)?.stop();
    }
  });

  beforeEach(() => {
    writeEventBatches.length = 0;
  });

  describe('Part 1: Polymorphic Relations', () => {
    it('protects system_relations as an internal system table and creates activity_logs.subject via POST /system/schema/relationships', async () => {
      // system_relations must be concealed from all direct REST routes and OpenAPI
      const getSysRel = await request(server.app)
        .get('/system/relations')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getSysRel.status).toBe(404);

      const getRootSysRel = await request(server.app)
        .get('/system_relations')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getRootSysRel.status).toBe(404);

      const postSysRel = await request(server.app)
        .post('/system/relations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'hack',
          source_table: 'activity_logs',
          type_column: 'a',
          key_column: 'b',
          allowed_tables: ['posts'],
        });
      expect(postSysRel.status).toBe(404);

      // Reject referencing internal system tables in allowedTables
      const badSysTarget = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'bad_ref',
          sourceTable: 'activity_logs',
          allowedTables: ['system_sessions'],
        });
      expect(badSysTarget.status).toBe(403);
      expect((badSysTarget.body as ApiErrorResponse).error.code).toBe('RESERVED_TABLE');

      // Reject composite PK tables in allowedTables
      const badCompositeTarget = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'bad_composite',
          sourceTable: 'activity_logs',
          allowedTables: ['post_tags'],
        });
      expect(badCompositeTarget.status).toBe(400);

      // Create activity_logs.subject -> ['posts', 'customers', 'tags', 'tiny_buckets', 'invoices', 'enum_tickets']
      const createRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'subject',
          sourceTable: 'activity_logs',
          allowedTables: [
            'posts',
            'customers',
            'tags',
            'tiny_buckets',
            'invoices',
            'enum_tickets',
          ],
          nullable: true,
        });

      expect(createRelRes.status).toBe(201);
      const createdRel = (createRelRes.body as SingleResponse<CreateRelationshipResult>)
        .data;
      expect(createdRel).toMatchObject({
        kind: 'polymorphic',
        name: 'subject',
        sourceTable: 'activity_logs',
        typeColumn: 'subject_table',
        keyColumn: 'subject_id',
        allowedTables: [
          'posts',
          'customers',
          'tags',
          'tiny_buckets',
          'invoices',
          'enum_tickets',
        ],
        constraintName: 'activity_logs_subject_poly_check',
      });

      // Verify composite index (subject_table, subject_id) was created
      const idxCheck = await pg.pool.query<{ indexname: string }>(`
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'activity_logs'
          AND indexdef ILIKE '%(subject_table, subject_id)%'
      `);
      expect(idxCheck.rows.length).toBeGreaterThanOrEqual(1);

      // Verify /system/schema exposes the polymorphic relation while hiding system_relations
      const schemaSnapRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(schemaSnapRes.status).toBe(200);
      const snap = (schemaSnapRes.body as SingleResponse<ManagedSchemaSnapshot>).data;
      expect(snap.tables.map((t) => t.name)).not.toContain('system_relations');

      const activityMeta = defined(snap.tables.find((t) => t.name === 'activity_logs'));
      expect(activityMeta.relations).toContainEqual({
        kind: 'polymorphic',
        name: 'subject',
        sourceTable: 'activity_logs',
        typeColumn: 'subject_table',
        keyColumn: 'subject_id',
        allowedTables: [
          'posts',
          'customers',
          'tags',
          'tiny_buckets',
          'invoices',
          'enum_tickets',
        ],
      });
    });

    it('reads polymorphic targets in a single query and safely returns null on dirty/malformed IDs with zero 22P02/22003 crashes', async () => {
      await pg.pool.query(`
        TRUNCATE activity_logs, posts, customers, tags, tiny_buckets, invoices, enum_tickets RESTART IDENTITY CASCADE;
      `);

      const postRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Launch Day Announcement',
          status: 'published',
          internal_note: 'Top secret note',
        });
      expect(postRes.status).toBe(201);
      const postId = (postRes.body as SingleResponse<{ id: string }>).data.id;

      const custRes = await request(server.app)
        .post('/customers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Acme Enterprise',
          vip_notes: 'Platinum tier',
        });
      expect(custRes.status).toBe(201);
      const customerId = (custRes.body as SingleResponse<{ id: string }>).data.id;

      const tagRes = await request(server.app)
        .post('/tags')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'postgres' });
      expect(tagRes.status).toBe(201);
      const tagId = String((tagRes.body as SingleResponse<{ id: number }>).data.id);

      await pg.pool.query(`
        INSERT INTO tiny_buckets (id, label) VALUES (42, 'Bucket-42');
        INSERT INTO invoices (id, memo) VALUES (1099.50, 'Consulting Invoice');
        INSERT INTO enum_tickets (id, summary) VALUES ('beta', 'Beta Release Ticket');
        INSERT INTO posts (id, title, status) VALUES
          (-9223372036854775808, 'Min Int8 Post', 'published'),
          (9223372036854775807, 'Max Int8 Post', 'published');
      `);

      // Insert valid activity_logs via REST API (including extreme INT8_MIN & INT8_MAX)
      for (const payload of [
        { action: 'created_post', subject_table: 'posts', subject_id: postId },
        {
          action: 'min_int8_post',
          subject_table: 'posts',
          subject_id: '-9223372036854775808',
        },
        {
          action: 'max_int8_post',
          subject_table: 'posts',
          subject_id: '9223372036854775807',
        },
        {
          action: 'onboarded_customer',
          subject_table: 'customers',
          subject_id: customerId,
        },
        { action: 'tagged_item', subject_table: 'tags', subject_id: tagId },
        { action: 'bucket_assigned', subject_table: 'tiny_buckets', subject_id: '42' },
        { action: 'invoice_issued', subject_table: 'invoices', subject_id: '1099.50' },
        { action: 'ticket_opened', subject_table: 'enum_tickets', subject_id: 'beta' },
        { action: 'system_boot', subject_table: null, subject_id: null },
      ]) {
        const res = await request(server.app)
          .post('/activity_logs')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(payload);
        expect(res.status).toBe(201);
      }

      // Inject dirty/malformed rows directly into activity_logs via raw SQL
      // (temporarily dropping the check constraint, inserting malformed IDs, and testing reads & filters!)
      await pg.pool.query(`
        ALTER TABLE activity_logs DROP CONSTRAINT activity_logs_subject_poly_check;

        INSERT INTO activity_logs (action, subject_table, subject_id) VALUES
          ('dirty_uuid', 'customers', 'not-a-uuid'),
          ('dirty_bigint_overflow', 'posts', '99999999999999999999999999999'),
          ('dirty_int8_plus_one', 'posts', '9223372036854775808'),
          ('dirty_int8_minus_one', 'posts', '-9223372036854775809'),
          ('dirty_whitespace', 'posts', ' 42 '),
          ('dirty_leading_zeros_23', 'posts', '00000000000000000000042'),
          ('dirty_empty', 'posts', ''),
          ('dirty_int4_overflow', 'tags', '5000000000'),
          ('dirty_int2_overflow', 'tiny_buckets', '40000'),
          ('dirty_numeric', 'invoices', '12.34.56'),
          ('dirty_enum', 'enum_tickets', 'not_an_enum_label'),
          ('dirty_unknown_table', 'dropped_legacy_table', '123');
      `);

      // 1. Shorthand `select=id,action,subject` projects {_table, ...allReadableColumns} or null
      const fullReadRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,action,subject', sort: 'id' })
        .set('Authorization', `Bearer ${adminToken}`);

      expect(fullReadRes.status).toBe(200);
      const rows = (fullReadRes.body as ListResponse<ActivityLogRow>).data;
      expect(rows).toHaveLength(21);

      const byAction = new Map(rows.map((r) => [r.action, r]));
      expect(byAction.get('created_post')?.subject).toMatchObject({
        _table: 'posts',
        id: postId,
        title: 'Launch Day Announcement',
        status: 'published',
      });
      expect(byAction.get('min_int8_post')?.subject).toMatchObject({
        _table: 'posts',
        id: '-9223372036854775808',
        title: 'Min Int8 Post',
      });
      expect(byAction.get('max_int8_post')?.subject).toMatchObject({
        _table: 'posts',
        id: '9223372036854775807',
        title: 'Max Int8 Post',
      });
      expect(byAction.get('onboarded_customer')?.subject).toMatchObject({
        _table: 'customers',
        id: customerId,
        name: 'Acme Enterprise',
      });
      expect(byAction.get('tagged_item')?.subject).toMatchObject({
        _table: 'tags',
        id: Number(tagId),
        name: 'postgres',
      });
      expect(byAction.get('bucket_assigned')?.subject).toMatchObject({
        _table: 'tiny_buckets',
        id: 42,
        label: 'Bucket-42',
      });
      expect(byAction.get('invoice_issued')?.subject).toMatchObject({
        _table: 'invoices',
        id: 1099.5,
        memo: 'Consulting Invoice',
      });
      expect(byAction.get('ticket_opened')?.subject).toMatchObject({
        _table: 'enum_tickets',
        id: 'beta',
        summary: 'Beta Release Ticket',
      });

      // Null and dirty rows all safely resolve to `subject: null` without crashing
      for (const dirtyAction of [
        'system_boot',
        'dirty_uuid',
        'dirty_bigint_overflow',
        'dirty_int8_plus_one',
        'dirty_int8_minus_one',
        'dirty_whitespace',
        'dirty_leading_zeros_23',
        'dirty_empty',
        'dirty_int4_overflow',
        'dirty_int2_overflow',
        'dirty_numeric',
        'dirty_enum',
        'dirty_unknown_table',
      ]) {
        expect(byAction.get(dirtyAction)?.subject).toBeNull();
      }

      // Polymorphic WHERE filter (`EXISTS` semi-join) ALSO runs safely with zero crashes while dirty rows are present!
      const dirtySafeFilterRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action',
          filter: JSON.stringify({
            subject: { title: { _containsInsensitive: 'Int8 Post' } },
          }),
          sort: 'id',
        })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dirtySafeFilterRes.status).toBe(200);
      expect(
        (dirtySafeFilterRes.body as ListResponse<ActivityLogRow>).data.map(
          (r) => r.action,
        ),
      ).toEqual(['min_int8_post', 'max_int8_post']);

      // Invalid `_table` boolean operand returns 400 INVALID_FILTER (never 500 text=boolean crash)
      const invalidTableOpRes = await request(server.app)
        .get('/activity_logs')
        .query({
          filter: JSON.stringify({
            subject: { _table: { _equals: true } },
          }),
        })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(invalidTableOpRes.status).toBe(400);
      expect((invalidTableOpRes.body as ApiErrorResponse).error.code).toBe(
        'INVALID_FILTER',
      );

      // 2. Selective union columns `select=id,action,subject.title,subject.name`
      const selectiveRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,action,subject.title,subject.name', sort: 'id' })
        .set('Authorization', `Bearer ${adminToken}`);

      expect(selectiveRes.status).toBe(200);
      const selectiveByAction = new Map(
        (selectiveRes.body as ListResponse<ActivityLogRow>).data.map((r) => [
          r.action,
          r,
        ]),
      );
      expect(selectiveByAction.get('created_post')?.subject).toEqual({
        _table: 'posts',
        title: 'Launch Day Announcement',
      });
      expect(selectiveByAction.get('onboarded_customer')?.subject).toEqual({
        _table: 'customers',
        name: 'Acme Enterprise',
      });
      // `tiny_buckets` has neither `title` nor `name`, so it still projects `{ _table: 'tiny_buckets' }`
      expect(selectiveByAction.get('bucket_assigned')?.subject).toEqual({
        _table: 'tiny_buckets',
      });

      // 3. Target-qualified syntax `select=id,action,subject:posts.title,subject:customers.name`
      const qualifiedRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action,subject:posts.title,subject:customers.name',
          sort: 'id',
        })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(qualifiedRes.status).toBe(200);
      const qualifiedByAction = new Map(
        (qualifiedRes.body as ListResponse<ActivityLogRow>).data.map((r) => [
          r.action,
          r,
        ]),
      );
      expect(qualifiedByAction.get('tagged_item')?.subject).toEqual({
        _table: 'tags',
      });

      // 4. Unknown sub-column across ALL allowed targets throws 400 UNKNOWN_COLUMN
      const unknownSubFieldRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,subject.nonexistent_everywhere' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(unknownSubFieldRes.status).toBe(400);
      expect((unknownSubFieldRes.body as ApiErrorResponse).error.code).toBe(
        'UNKNOWN_COLUMN',
      );

      // Clean up dirty rows and restore the managed check constraint
      await pg.pool.query(`
        DELETE FROM activity_logs WHERE action LIKE 'dirty_%';
        ALTER TABLE activity_logs
          ADD CONSTRAINT activity_logs_subject_poly_check
          CHECK (
            (subject_table IS NULL AND subject_id IS NULL)
            OR (
              subject_table IS NOT NULL
              AND subject_id IS NOT NULL
              AND subject_table IN ('posts', 'customers', 'tags', 'tiny_buckets', 'invoices', 'enum_tickets')
            )
          );
      `);
    });

    it('rejects invalid subject_table and malformed subject_id on POST and partial PATCH with 422 VALIDATION_ERROR', async () => {
      // Invalid target table
      const badTableRes = await request(server.app)
        .post('/activity_logs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'invalid_target',
          subject_table: 'organizations',
          subject_id: '1',
        });
      expect(badTableRes.status).toBe(422);
      expect((badTableRes.body as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');

      // Malformed UUID for customers
      const badUuidRes = await request(server.app)
        .post('/activity_logs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'bad_uuid',
          subject_table: 'customers',
          subject_id: 'not-a-uuid',
        });
      expect(badUuidRes.status).toBe(422);
      expect((badUuidRes.body as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');

      // Malformed bigint for posts (overflow, whitespace, and non-canonical leading zeros)
      for (const badPostKey of [
        '99999999999999999999999999999',
        ' 42 ',
        '00000000000000000000042',
      ]) {
        const badBigintRes = await request(server.app)
          .post('/activity_logs')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            action: 'bad_bigint',
            subject_table: 'posts',
            subject_id: badPostKey,
          });
        expect(badBigintRes.status).toBe(422);
        expect((badBigintRes.body as ApiErrorResponse).error.code).toBe(
          'VALIDATION_ERROR',
        );
      }

      // Partial PATCH setting malformed subject_id on an existing 'customers' log row
      const validCustRes = await request(server.app)
        .post('/customers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Patch Target Customer' });
      const custId = (validCustRes.body as SingleResponse<{ id: string }>).data.id;

      const validLogRes = await request(server.app)
        .post('/activity_logs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'valid_customer_log',
          subject_table: 'customers',
          subject_id: custId,
        });
      expect(validLogRes.status).toBe(201);
      const logId = (validLogRes.body as SingleResponse<{ id: string }>).data.id;

      const badPartialPatchRes = await request(server.app)
        .patch(`/activity_logs/${logId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          subject_id: 'not-a-uuid',
        });
      expect(badPartialPatchRes.status).toBe(422);
      expect((badPartialPatchRes.body as ApiErrorResponse).error.code).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('enforces per-table permissions, rowFilter, field restrictions, and polymorphic filters across targets', async () => {
      await pg.pool.query(`
        TRUNCATE activity_logs, posts, customers RESTART IDENTITY CASCADE;
        DELETE FROM system_user_policies;
        DELETE FROM system_policies;
        DELETE FROM system_users WHERE is_admin = false;
      `);

      // Seed 1 published post, 1 draft post, and 1 customer
      const pubPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Public Launch Post',
          status: 'published',
          internal_note: 'Admin eyes only',
        });
      const pubPostId = (pubPostRes.body as SingleResponse<{ id: string }>).data.id;

      const draftPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Secret Launch Draft',
          status: 'draft',
          internal_note: 'Draft secret',
        });
      const draftPostId = (draftPostRes.body as SingleResponse<{ id: string }>).data.id;

      const customerRes = await request(server.app)
        .post('/customers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Hidden Customer Corp',
          vip_notes: 'Confidential',
        });
      const customerId = (customerRes.body as SingleResponse<{ id: string }>).data.id;

      for (const log of [
        { action: 'pub_post_log', subject_table: 'posts', subject_id: pubPostId },
        { action: 'draft_post_log', subject_table: 'posts', subject_id: draftPostId },
        { action: 'customer_log', subject_table: 'customers', subject_id: customerId },
      ]) {
        const res = await request(server.app)
          .post('/activity_logs')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(log);
        expect(res.status).toBe(201);
      }

      // Create non-admin `readerUser` with read ONLY on activity_logs and published posts(['id', 'title'])
      // (NO access to `customers` or `posts.internal_note` or draft `posts`!)
      const readerUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'reader@freebase.test',
          password: 'ReaderPassword123!',
          kind: 'human',
        });
      expect(readerUserRes.status).toBe(201);
      const readerId = (readerUserRes.body as SingleResponse<{ id: string }>).data.id;

      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'scoped-polymorphic-reader',
          rules: [
            {
              table: 'activity_logs',
              action: 'read',
              columns: ['id', 'action', 'subject_table', 'subject_id'],
            },
            {
              table: 'posts',
              action: 'read',
              columns: ['id', 'title'],
              rowFilter: { status: { _equals: 'published' } },
            },
          ],
        });
      expect(policyRes.status).toBe(201);
      const policyId = (policyRes.body as SingleResponse<{ id: string }>).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: readerId, policy_id: policyId })
        .expect(201);

      const readerLogin = await request(server.app).post('/system/login').send({
        email: 'reader@freebase.test',
        password: 'ReaderPassword123!',
      });
      const readerToken = (readerLogin.body as SingleResponse<LoginPayload>).data
        .access_token;

      // 1. Reader fetches `select=id,action,subject` -> sees ONLY published post's id+title; draft post & customer are null!
      const listRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,action,subject', sort: 'id' })
        .set('Authorization', `Bearer ${readerToken}`);

      expect(listRes.status).toBe(200);
      const listByAction = new Map(
        (listRes.body as ListResponse<ActivityLogRow>).data.map((r) => [r.action, r]),
      );

      expect(listByAction.get('pub_post_log')?.subject).toEqual({
        _table: 'posts',
        id: pubPostId,
        title: 'Public Launch Post',
      });
      expect(listByAction.get('draft_post_log')?.subject).toBeNull();
      expect(listByAction.get('customer_log')?.subject).toBeNull();

      // 2. Requesting `subject.name` (exists ONLY on unauthorized `customers`) -> 400 UNKNOWN_COLUMN
      const unauthFieldRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,subject.name' })
        .set('Authorization', `Bearer ${readerToken}`);
      expect(unauthFieldRes.status).toBe(400);
      expect((unauthFieldRes.body as ApiErrorResponse).error.code).toBe('UNKNOWN_COLUMN');

      // 3. Polymorphic filter `{"subject":{"title":{"_containsInsensitive":"launch"}}}` matches ONLY published post (never draft!)
      const filterRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action,subject',
          filter: JSON.stringify({
            subject: { title: { _containsInsensitive: 'launch' } },
          }),
        })
        .set('Authorization', `Bearer ${readerToken}`);

      expect(filterRes.status).toBe(200);
      const filteredRows = (filterRes.body as ListResponse<ActivityLogRow>).data;
      expect(filteredRows).toHaveLength(1);
      expect(filteredRows[0]?.action).toBe('pub_post_log');

      // 4. Polymorphic `_table` filter `{"subject":{"_table":{"_equals":"posts"}}}` also enforces `posts` rowFilter!
      const tablePseudoFilterRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action',
          filter: JSON.stringify({
            subject: { _table: { _equals: 'posts' } },
          }),
        })
        .set('Authorization', `Bearer ${readerToken}`);
      expect(tablePseudoFilterRes.status).toBe(200);
      expect(
        (tablePseudoFilterRes.body as ListResponse<ActivityLogRow>).data.map(
          (r) => r.action,
        ),
      ).toEqual(['pub_post_log']);

      // 5. Filtering by `_table: 'customers'` returns [] (unauthorized target table skipped safely)
      const custPseudoFilterRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action',
          filter: JSON.stringify({
            subject: { _table: { _equals: 'customers' } },
          }),
        })
        .set('Authorization', `Bearer ${readerToken}`);
      expect(custPseudoFilterRes.status).toBe(200);
      expect((custPseudoFilterRes.body as ListResponse).data).toEqual([]);

      // 6. User with read ONLY on `activity_logs` and ZERO allowed target tables gets 400 UNKNOWN_COLUMN on `subject`
      const zeroTargetPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'logs-only-no-targets',
          rules: [{ table: 'activity_logs', action: 'read', columns: ['id', 'action'] }],
        });
      const zeroPolicyId = (zeroTargetPolicyRes.body as SingleResponse<{ id: string }>)
        .data.id;

      const noTargetUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'notarget@freebase.test',
          password: 'NoTargetPassword123!',
          kind: 'human',
        });
      const noTargetUserId = (noTargetUserRes.body as SingleResponse<{ id: string }>).data
        .id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: noTargetUserId, policy_id: zeroPolicyId })
        .expect(201);

      const noTargetLogin = await request(server.app).post('/system/login').send({
        email: 'notarget@freebase.test',
        password: 'NoTargetPassword123!',
      });
      const noTargetToken = (noTargetLogin.body as SingleResponse<LoginPayload>).data
        .access_token;

      const concealedRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,subject' })
        .set('Authorization', `Bearer ${noTargetToken}`);
      expect(concealedRes.status).toBe(400);
      expect((concealedRes.body as ApiErrorResponse).error.code).toBe('UNKNOWN_COLUMN');

      // 7. Hiding `subject_table` or `subject_id` on `activity_logs` blocks BOTH reading and filtering `subject` (even when `posts` IS readable!)
      const hiddenFkPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'hidden-poly-fk-columns',
          rules: [
            { table: 'activity_logs', action: 'read', columns: ['id', 'action'] },
            { table: 'posts', action: 'read', columns: ['id', 'title'] },
          ],
        });
      const hiddenFkPolicyId = (hiddenFkPolicyRes.body as SingleResponse<{ id: string }>)
        .data.id;

      const hiddenFkUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'hiddenfk@freebase.test',
          password: 'HiddenFkPassword123!',
          kind: 'human',
        });
      const hiddenFkUserId = (hiddenFkUserRes.body as SingleResponse<{ id: string }>).data
        .id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: hiddenFkUserId, policy_id: hiddenFkPolicyId })
        .expect(201);

      const hiddenFkToken = (
        (
          await request(server.app).post('/system/login').send({
            email: 'hiddenfk@freebase.test',
            password: 'HiddenFkPassword123!',
          })
        ).body as SingleResponse<LoginPayload>
      ).data.access_token;

      const hiddenFkReadRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,action,subject' })
        .set('Authorization', `Bearer ${hiddenFkToken}`);
      expect(hiddenFkReadRes.status).toBe(400);
      expect((hiddenFkReadRes.body as ApiErrorResponse).error.code).toBe(
        'UNKNOWN_COLUMN',
      );

      const hiddenFkFilterRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action',
          filter: JSON.stringify({
            subject: { title: { _containsInsensitive: 'launch' } },
          }),
        })
        .set('Authorization', `Bearer ${hiddenFkToken}`);
      expect(hiddenFkFilterRes.status).toBe(400);
      expect((hiddenFkFilterRes.body as ApiErrorResponse).error.code).toBe(
        'UNKNOWN_COLUMN',
      );

      // 8. Multi-rule CASE WHEN column masking on `subject_table` / `subject_id`:
      // Rule 1 allows ['id', 'action'] on all logs; Rule 2 allows ['id', 'action', 'subject_table', 'subject_id'] ONLY when action = 'own_pub_log'
      await request(server.app)
        .post('/activity_logs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'own_pub_log', subject_table: 'posts', subject_id: pubPostId })
        .expect(201);

      const maskedPolyPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'masked-poly-fk-columns',
          rules: [
            {
              table: 'activity_logs',
              action: 'read',
              columns: ['id', 'action'],
              rowFilter: { action: { _equals: 'pub_post_log' } },
            },
            {
              table: 'activity_logs',
              action: 'read',
              columns: ['id', 'action', 'subject_table', 'subject_id'],
              rowFilter: { action: { _equals: 'own_pub_log' } },
            },
            {
              table: 'posts',
              action: 'read',
              columns: ['id', 'title'],
              rowFilter: { status: { _equals: 'published' } },
            },
          ],
        });
      const maskedPolyPolicyId = (
        maskedPolyPolicyRes.body as SingleResponse<{ id: string }>
      ).data.id;

      const maskedUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'maskedpoly@freebase.test',
          password: 'MaskedPolyPassword123!',
          kind: 'human',
        });
      const maskedUserId = (maskedUserRes.body as SingleResponse<{ id: string }>).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: maskedUserId, policy_id: maskedPolyPolicyId })
        .expect(201);

      const maskedToken = (
        (
          await request(server.app).post('/system/login').send({
            email: 'maskedpoly@freebase.test',
            password: 'MaskedPolyPassword123!',
          })
        ).body as SingleResponse<LoginPayload>
      ).data.access_token;

      const maskedReadRes = await request(server.app)
        .get('/activity_logs')
        .query({ select: 'id,action,subject_table,subject_id,subject', sort: 'id' })
        .set('Authorization', `Bearer ${maskedToken}`);
      expect(maskedReadRes.status).toBe(200);
      const maskedByAction = new Map(
        (maskedReadRes.body as ListResponse<ActivityLogRow>).data.map((r) => [
          r.action,
          r,
        ]),
      );

      // `pub_post_log` has masked `subject_table` & `subject_id` -> `subject` MUST also be null!
      expect(maskedByAction.get('pub_post_log')).toMatchObject({
        action: 'pub_post_log',
        subject_table: null,
        subject_id: null,
        subject: null,
      });
      // `own_pub_log` has unmasked `subject_table` & `subject_id` -> `subject` resolves!
      expect(maskedByAction.get('own_pub_log')).toMatchObject({
        action: 'own_pub_log',
        subject_table: 'posts',
        subject_id: pubPostId,
        subject: { _table: 'posts', id: pubPostId, title: 'Public Launch Post' },
      });

      // Filtering by `subject.title` MUST NOT match the masked `pub_post_log` row!
      const maskedFilterRes = await request(server.app)
        .get('/activity_logs')
        .query({
          select: 'id,action',
          filter: JSON.stringify({
            subject: { title: { _containsInsensitive: 'Public Launch Post' } },
          }),
        })
        .set('Authorization', `Bearer ${maskedToken}`);
      expect(maskedFilterRes.status).toBe(200);
      expect(
        (maskedFilterRes.body as ListResponse<ActivityLogRow>).data.map((r) => r.action),
      ).toEqual(['own_pub_log']);
    });

    it('supports polymorphicRelations config with enableSystemTables: false plus renameTable and deleteRelationship syncing', async () => {
      // 1. Standalone server with enableSystemTables: false and polymorphicRelations config
      await pg.pool.query(`
        CREATE SCHEMA IF NOT EXISTS stateless_poly;
        CREATE TABLE stateless_poly.items (
          id bigserial PRIMARY KEY,
          title text NOT NULL
        );
        CREATE TABLE stateless_poly.bookmarks (
          id bigserial PRIMARY KEY,
          ref_table text,
          ref_id text
        );
        INSERT INTO stateless_poly.items (title) VALUES ('Stateless Doc');
        INSERT INTO stateless_poly.bookmarks (ref_table, ref_id) VALUES ('items', '1'), ('items', 'bad-id');
      `);

      const statelessServer = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          databaseSchema: 'stateless_poly',
          enableSystemTables: false,
          bootstrapOpenAccess: true,
        },
        polymorphicRelations: [
          {
            name: 'ref',
            sourceTable: 'bookmarks',
            typeColumn: 'ref_table',
            keyColumn: 'ref_id',
            allowedTables: ['items'],
          },
        ],
      });

      try {
        const statelessRead = await request(statelessServer.app)
          .get('/bookmarks')
          .query({ select: 'id,ref', sort: 'id' });
        expect(statelessRead.status).toBe(200);
        expect((statelessRead.body as ListResponse).data).toEqual([
          { id: '1', ref: { _table: 'items', id: '1', title: 'Stateless Doc' } },
          { id: '2', ref: null },
        ]);
      } finally {
        await statelessServer.stop();
        await pg.pool.query(`DROP SCHEMA stateless_poly CASCADE`);
      }

      // 2. Test renameTable & deleteRelationship syncing on managed polymorphic relation
      await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'temp_notes',
          primaryKey: 'bigint',
          columns: [{ name: 'body', type: 'text', nullable: false }],
        })
        .expect(201);

      await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'temp_pins',
          primaryKey: 'bigint',
          columns: [{ name: 'label', type: 'text', nullable: false }],
        })
        .expect(201);

      await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'target',
          sourceTable: 'temp_pins',
          allowedTables: ['temp_notes'],
        })
        .expect(201);

      const noteRes = await request(server.app)
        .post('/temp_notes')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ body: 'Pinned note' })
        .expect(201);
      const noteId = (noteRes.body as SingleResponse<{ id: string }>).data.id;

      await request(server.app)
        .post('/temp_pins')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ label: 'Pin 1', target_table: 'temp_notes', target_id: noteId })
        .expect(201);

      // Rename allowed target `temp_notes` -> `renamed_notes` and verify `system_relations`, check constraint & rows stay synced!
      await request(server.app)
        .patch('/system/schema/tables/temp_notes')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'renamed_notes' })
        .expect(200);

      const pinsAfterRename = await request(server.app)
        .get('/temp_pins')
        .query({ select: 'id,label,target' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(pinsAfterRename.status).toBe(200);
      expect((pinsAfterRename.body as ListResponse).data[0]).toMatchObject({
        label: 'Pin 1',
        target: { _table: 'renamed_notes', id: noteId, body: 'Pinned note' },
      });

      // Rename `typeColumn` (`target_table` -> `ref_kind`) and `keyColumn` (`target_id` -> `ref_key`) via PATCH /columns/:column
      // Verify `system_relations` and `_poly_check` constraint stay synced and block non-text type changes & colliding column names!
      const badTypeChange = await request(server.app)
        .patch('/system/schema/tables/temp_pins/columns/target_id')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ type: 'integer' });
      expect(badTypeChange.status).toBe(400);

      const collidingColRename = await request(server.app)
        .patch('/system/schema/tables/temp_pins/columns/label')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'target' });
      expect(collidingColRename.status).toBe(409);

      await request(server.app)
        .patch('/system/schema/tables/temp_pins/columns/target_table')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'ref_kind' })
        .expect(200);

      await request(server.app)
        .patch('/system/schema/tables/temp_pins/columns/target_id')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'ref_key' })
        .expect(200);

      const pinsAfterColRename = await request(server.app)
        .get('/temp_pins')
        .query({ select: 'id,label,ref_kind,ref_key,target' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(pinsAfterColRename.status).toBe(200);
      expect((pinsAfterColRename.body as ListResponse).data[0]).toMatchObject({
        label: 'Pin 1',
        ref_kind: 'renamed_notes',
        ref_key: noteId,
        target: { _table: 'renamed_notes', id: noteId, body: 'Pinned note' },
      });

      // Rebuilt `_poly_check` constraint still rejects invalid target table on renamed columns
      await expect(
        pg.pool.query(
          `INSERT INTO temp_pins (label, ref_kind, ref_key) VALUES ('Bad', 'not_allowed', '1')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });

      // Deleting the relationship with `dropColumn: true` without `confirmDelete` is blocked by row-count guard (409)
      const blockedDrop = await request(server.app)
        .delete('/system/schema/relationships/temp_pins/target')
        .query({ dropColumn: 'true' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(blockedDrop.status).toBe(409);

      // Deleting with `dropColumn: true, confirmDelete: true` drops both `ref_kind` & `ref_key` and cleans up `system_relations`
      const confirmedDrop = await request(server.app)
        .delete('/system/schema/relationships/temp_pins/target')
        .query({ dropColumn: 'true', confirmDelete: 'true' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(confirmedDrop.status).toBe(200);
      expect(
        (confirmedDrop.body as SingleResponse<DeleteRelationshipResult>).data
          .droppedColumns,
      ).toEqual(['ref_kind', 'ref_key']);

      await request(server.app)
        .delete('/system/schema/tables/temp_pins')
        .query({ confirmDelete: 'true' })
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      await request(server.app)
        .delete('/system/schema/tables/renamed_notes')
        .query({ confirmDelete: 'true' })
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
    });
  });

  describe('Part 2: Transactional Nested Writes & Nested Error Paths', () => {
    beforeEach(async () => {
      await pg.pool.query(`
        TRUNCATE organizations, authors, posts, comments, tags, post_tags RESTART IDENTITY CASCADE;
        DELETE FROM system_user_policies;
        DELETE FROM system_policies;
        DELETE FROM system_users WHERE is_admin = false;
      `);
      writeEventBatches.length = 0;
    });

    it('creates M2O author, O2M comments, and M2M tags (new + connected) in a single POST /posts transaction and emits all events in order', async () => {
      // Seed 1 existing tag to connect alongside 1 brand-new tag
      const existingTagRes = await request(server.app)
        .post('/tags')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'existing-tag' });
      expect(existingTagRes.status).toBe(201);
      const existingTagId = (existingTagRes.body as SingleResponse<{ id: number }>).data
        .id;
      writeEventBatches.length = 0;

      const createPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'All-in-One Nested Post',
          status: 'published',
          author: {
            name: 'Ada Lovelace',
            email: 'ada@freebase.test',
          },
          comments: [{ body: 'First comment!' }, { body: 'Second comment!' }],
          tags: [{ name: 'brand-new-tag' }, { id: existingTagId }],
        });

      expect(createPostRes.status).toBe(201);
      const created = (createPostRes.body as SingleResponse<PostNestedResponse>).data;
      expect(created.title).toBe('All-in-One Nested Post');
      expect(created.author).toMatchObject({
        name: 'Ada Lovelace',
        email: 'ada@freebase.test',
      });
      expect(created.author_id).toBe(String(created.author?.id));
      expect(created.comments).toHaveLength(2);
      expect(created.comments?.map((c) => c.body)).toEqual([
        'First comment!',
        'Second comment!',
      ]);
      expect(created.tags).toHaveLength(2);
      expect(created.tags?.map((t) => t.name)).toEqual(['brand-new-tag', 'existing-tag']);

      // Verify persisted relational graph via GET /posts/:id
      const getRes = await request(server.app)
        .get(`/posts/${created.id}`)
        .query({ select: 'id,title,author.name,comments.body,tags.name' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getRes.status).toBe(200);
      expect((getRes.body as SingleResponse).data).toEqual({
        id: created.id,
        title: 'All-in-One Nested Post',
        author: { name: 'Ada Lovelace' },
        comments: [{ body: 'First comment!' }, { body: 'Second comment!' }],
        tags: [{ name: 'existing-tag' }, { name: 'brand-new-tag' }],
      });

      // Verify onAfterWrite received 1 batch containing all 7 events in exact execution order!
      expect(writeEventBatches).toHaveLength(1);
      const emittedEvents = defined(writeEventBatches[0]);
      expect(emittedEvents.map((e) => `${e.table}:${e.action}`)).toEqual([
        'authors:create',
        'posts:create',
        'comments:create',
        'comments:create',
        'tags:create',
        'post_tags:create',
        'post_tags:create',
      ]);
    });

    it('supports inline M2O update/unlink, O2M create/update/_delete, and M2M create/update/_unlink/_delete in PATCH /posts/:id', async () => {
      // Seed post with author, 2 comments, and 3 tags
      const seedRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Initial Draft',
          status: 'draft',
          author: { name: 'Grace Hopper', email: 'grace@freebase.test' },
          comments: [{ body: 'Keep & edit me' }, { body: 'Delete me' }],
          tags: [
            { name: 'keep-and-rename' },
            { name: 'unlink-only' },
            { name: 'delete-tag' },
          ],
        });
      expect(seedRes.status).toBe(201);
      const seeded = (seedRes.body as SingleResponse<PostNestedResponse>).data;
      const authorId = String(defined(seeded.author).id);
      const commentEditId = String(defined(seeded.comments?.[0]).id);
      const commentDeleteId = String(defined(seeded.comments?.[1]).id);
      const tagRenameId = Number(defined(seeded.tags?.[0]).id);
      const tagUnlinkId = Number(defined(seeded.tags?.[1]).id);
      const tagDeleteId = Number(defined(seeded.tags?.[2]).id);

      writeEventBatches.length = 0;

      // Run nested PATCH updating author inline, mutating comments, and mutating tags
      const patchRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          status: 'published',
          author: { id: authorId, name: 'Rear Admiral Grace Hopper' },
          comments: [
            { id: commentEditId, body: 'Edited comment body' },
            { id: commentDeleteId, _delete: true },
            { body: 'Newly added comment' },
          ],
          tags: [
            { id: tagRenameId, name: 'renamed-tag' },
            { id: tagUnlinkId, _unlink: true },
            { id: tagDeleteId, _delete: true },
            { name: 'fresh-patch-tag' },
          ],
        });

      expect(patchRes.status).toBe(200);
      const patched = (patchRes.body as SingleResponse<PostNestedResponse>).data;
      expect(patched.status).toBe('published');
      expect(patched.author).toMatchObject({
        id: authorId,
        name: 'Rear Admiral Grace Hopper',
      });

      // Verify persisted state on GET /posts/:id
      const verifyPost = await request(server.app)
        .get(`/posts/${seeded.id}`)
        .query({ select: 'id,status,author.name,comments.body,tags.name' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(verifyPost.status).toBe(200);
      const postData = (verifyPost.body as SingleResponse<PostNestedResponse>).data;
      expect(postData.author).toEqual({ name: 'Rear Admiral Grace Hopper' });
      expect(postData.comments?.map((c) => c.body)).toEqual([
        'Edited comment body',
        'Newly added comment',
      ]);
      expect(postData.tags?.map((t) => t.name).sort()).toEqual([
        'fresh-patch-tag',
        'renamed-tag',
      ]);

      // Unlinked tag STILL exists in `tags`, whereas `_delete: true` tag was deleted from `tags`!
      const allTagsRes = await request(server.app)
        .get('/tags')
        .set('Authorization', `Bearer ${adminToken}`);
      const allTagNames = (allTagsRes.body as ListResponse<{ name: string }>).data.map(
        (t) => t.name,
      );
      expect(allTagNames).toContain('unlink-only');
      expect(allTagNames).not.toContain('delete-tag');

      // Also test PATCH with explicit action objects & zero scalar fields on parent + `author: null` unlink
      const explicitPatchRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          comments: {
            create: [{ body: 'Explicit create comment' }],
          },
          tags: {
            link: [tagUnlinkId],
          },
        });
      expect(explicitPatchRes.status).toBe(200);

      // Re-fetch /posts/:id to verify tagUnlinkId was linked and the comment was created
      const verifyExplicitPost = await request(server.app)
        .get(`/posts/${seeded.id}`)
        .query({ select: 'id,comments.body,tags.id,tags.name' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(verifyExplicitPost.status).toBe(200);
      const explicitPostData = (
        verifyExplicitPost.body as SingleResponse<PostNestedResponse>
      ).data;
      expect(explicitPostData.comments?.map((c) => c.body)).toContain(
        'Explicit create comment',
      );
      expect(explicitPostData.tags?.map((t) => Number(t.id))).toContain(tagUnlinkId);
      expect(explicitPostData.tags?.map((t) => t.name).sort()).toEqual([
        'fresh-patch-tag',
        'renamed-tag',
        'unlink-only',
      ]);

      // Explicit M2M `{ unlink: [tagUnlinkId] }` removes junction row while keeping the tag row intact
      const explicitM2mUnlinkRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          tags: {
            unlink: [tagUnlinkId],
          },
        });
      expect(explicitM2mUnlinkRes.status).toBe(200);

      const postAfterM2mUnlink = await request(server.app)
        .get(`/posts/${seeded.id}`)
        .query({ select: 'id,tags.id,tags.name' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(postAfterM2mUnlink.status).toBe(200);
      const tagsAfterM2mUnlink =
        (postAfterM2mUnlink.body as SingleResponse<PostNestedResponse>).data.tags ?? [];
      expect(tagsAfterM2mUnlink.map((t) => Number(t.id))).not.toContain(tagUnlinkId);

      const junctionCheckRes = await request(server.app)
        .get('/post_tags')
        .query({
          filter: JSON.stringify({
            post_id: { _equals: seeded.id },
            tag_id: { _equals: tagUnlinkId },
          }),
        })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(junctionCheckRes.status).toBe(200);
      expect((junctionCheckRes.body as ListResponse).data).toEqual([]);

      const tagStillExistsRes = await request(server.app)
        .get(`/tags/${tagUnlinkId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(tagStillExistsRes.status).toBe(200);
      expect((tagStillExistsRes.body as SingleResponse<{ name: string }>).data.name).toBe(
        'unlink-only',
      );

      // Inline M2O `author: null` unlink
      const unlinkRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ author: null });
      expect(unlinkRes.status).toBe(200);
      expect(
        (unlinkRes.body as SingleResponse<PostNestedResponse>).data.author_id,
      ).toBeNull();

      // Explicit M2O `{ link: authorId }` and `{ unlink: true }` on nullable `posts.author_id`
      const m2oLinkRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ author: { link: authorId } });
      expect(m2oLinkRes.status).toBe(200);
      expect((m2oLinkRes.body as SingleResponse<PostNestedResponse>).data.author_id).toBe(
        authorId,
      );

      const postAfterM2oLink = await request(server.app)
        .get(`/posts/${seeded.id}`)
        .query({ select: 'id,author_id,author.name' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(postAfterM2oLink.status).toBe(200);
      expect((postAfterM2oLink.body as SingleResponse<PostNestedResponse>).data).toEqual({
        id: seeded.id,
        author_id: authorId,
        author: { name: 'Rear Admiral Grace Hopper' },
      });

      const m2oUnlinkRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ author: { unlink: true } });
      expect(m2oUnlinkRes.status).toBe(200);
      expect(
        (m2oUnlinkRes.body as SingleResponse<PostNestedResponse>).data.author_id,
      ).toBeNull();

      const postAfterM2oUnlink = await request(server.app)
        .get(`/posts/${seeded.id}`)
        .query({ select: 'id,author_id,author.name' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(postAfterM2oUnlink.status).toBe(200);
      expect(
        (postAfterM2oUnlink.body as SingleResponse<PostNestedResponse>).data,
      ).toEqual({
        id: seeded.id,
        author_id: null,
        author: null,
      });

      // Legacy M2M `connect`, `disconnect`, and `_disconnect` payloads are rejected with 400
      const legacyConnectRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tags: { connect: [tagUnlinkId] } });
      expect(legacyConnectRes.status).toBe(400);
      expect((legacyConnectRes.body as ApiErrorResponse).error.code).toBe('BAD_REQUEST');

      const legacyDisconnectRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tags: { disconnect: [tagUnlinkId] } });
      expect(legacyDisconnectRes.status).toBe(400);
      expect((legacyDisconnectRes.body as ApiErrorResponse).error.code).toBe(
        'BAD_REQUEST',
      );

      const legacyInlineDisconnectRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tags: [{ id: tagUnlinkId, _disconnect: true }] });
      expect(legacyInlineDisconnectRes.status).toBe(400);
      expect((legacyInlineDisconnectRes.body as ApiErrorResponse).error.code).toBe(
        'UNKNOWN_COLUMN',
      );

      const legacyObjDisconnectRes = await request(server.app)
        .patch(`/posts/${seeded.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tags: { _disconnect: true } });
      expect(legacyObjDisconnectRes.status).toBe(400);
      expect((legacyObjDisconnectRes.body as ApiErrorResponse).error.code).toBe(
        'BAD_REQUEST',
      );
    });

    it('prevents cross-parent child hijacking on nested O2M update and delete with 404 NOT_FOUND and full rollback', async () => {
      const postARes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Post A',
          comments: [{ body: 'Belongs to Post A' }],
        });
      const postA = (postARes.body as SingleResponse<PostNestedResponse>).data;

      const postBRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Post B',
          comments: [{ body: 'Belongs to Post B' }],
        });
      const postB = (postBRes.body as SingleResponse<PostNestedResponse>).data;
      const postBCommentId = String(defined(postB.comments?.[0]).id);

      writeEventBatches.length = 0;

      // 1. Attempt to hijack/update Post B's comment via PATCH /posts/<postA>
      const hijackUpdateRes = await request(server.app)
        .patch(`/posts/${postA.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Post A Should Roll Back',
          comments: [{ id: postBCommentId, body: 'Hijacked!' }],
        });

      expect(hijackUpdateRes.status).toBe(404);
      const hijackUpdateErr = hijackUpdateRes.body as ApiErrorResponse;
      expect(hijackUpdateErr.error.code).toBe('NOT_FOUND');
      expect(hijackUpdateErr.error.details?.path).toBe('posts.comments[0]');

      // 2. Attempt to delete Post B's comment via PATCH /posts/<postA>
      const hijackDeleteRes = await request(server.app)
        .patch(`/posts/${postA.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Post A Should Roll Back Again',
          comments: [{ id: postBCommentId, _delete: true }],
        });

      expect(hijackDeleteRes.status).toBe(404);
      const hijackDeleteErr = hijackDeleteRes.body as ApiErrorResponse;
      expect(hijackDeleteErr.error.code).toBe('NOT_FOUND');
      expect(hijackDeleteErr.error.details?.path).toBe('posts.comments[0]');

      // Zero events emitted and both Post A's title and Post B's comment remain untouched!
      expect(writeEventBatches).toHaveLength(0);

      const checkPostA = await request(server.app)
        .get(`/posts/${postA.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect((checkPostA.body as SingleResponse<{ title: string }>).data.title).toBe(
        'Post A',
      );

      const checkCommentB = await request(server.app)
        .get(`/comments/${postBCommentId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect((checkCommentB.body as SingleResponse<{ body: string }>).data.body).toBe(
        'Belongs to Post B',
      );
    });

    it('reports exact nested error paths (posts.author, organizations.authors[0].posts[1]) and rolls back entire multi-hop trees atomically', async () => {
      // Seed an author to test 409 unique conflict on `posts.author`
      await request(server.app)
        .post('/authors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Existing Author', email: 'taken@freebase.test' })
        .expect(201);
      writeEventBatches.length = 0;

      // 1. Conflicting both scalar FK `author_id` and nested `author` -> 400 at `posts.author`
      const bothFkAndRelRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Conflict Payload',
          author_id: '1',
          author: { name: 'Dup' },
        });
      expect(bothFkAndRelRes.status).toBe(400);
      expect((bothFkAndRelRes.body as ApiErrorResponse).error.details?.path).toBe(
        'posts.author',
      );

      // 2. Duplicate unique email in `posts.author` -> 409 CONFLICT with `details.path === 'posts.author'`
      const dupAuthorRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Should Not Persist',
          author: { name: 'Impostor', email: 'taken@freebase.test' },
        });
      expect(dupAuthorRes.status).toBe(409);
      const dupErr = dupAuthorRes.body as ApiErrorResponse;
      expect(dupErr.error.code).toBe('CONFLICT');
      expect(dupErr.error.details?.path).toBe('posts.author');

      // 3. Missing NOT NULL `name` on `posts.author` -> 422 VALIDATION_ERROR with `details.path === 'posts.author'`
      const nullAuthorColRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Should Not Persist Either',
          author: { email: 'noname@freebase.test' },
        });
      expect(nullAuthorColRes.status).toBe(422);
      expect((nullAuthorColRes.body as ApiErrorResponse).error.details?.path).toBe(
        'posts.author',
      );

      // Verify 0 posts created and only the 1 seeded author exists
      const postsCheck = await request(server.app)
        .get('/posts')
        .set('Authorization', `Bearer ${adminToken}`);
      expect((postsCheck.body as ListResponse).data).toHaveLength(0);

      // 4. Deep 3-level nested write: organizations -> authors[0] -> posts[1] violates status CHECK constraint
      const deepFailRes = await request(server.app)
        .post('/organizations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Deep Rollback Org',
          authors: [
            {
              name: 'Deep Author',
              email: 'deep@freebase.test',
              posts: [
                { title: 'Valid Post 0', status: 'published' },
                { title: 'Invalid Post 1', status: 'not_a_valid_status' },
              ],
            },
          ],
        });

      expect(deepFailRes.status).toBe(422);
      const deepErr = deepFailRes.body as ApiErrorResponse;
      expect(deepErr.error.code).toBe('VALIDATION_ERROR');
      expect(deepErr.error.details?.path).toBe('organizations.authors[0].posts[1]');
      expect(writeEventBatches).toHaveLength(0);

      // Entire 3-level tree rolled back cleanly!
      const orgsAfter = await request(server.app)
        .get('/organizations')
        .set('Authorization', `Bearer ${adminToken}`);
      expect((orgsAfter.body as ListResponse).data).toHaveLength(0);

      const authorsAfter = await request(server.app)
        .get('/authors')
        .set('Authorization', `Bearer ${adminToken}`);
      expect((authorsAfter.body as ListResponse).data).toHaveLength(1);

      const postsAfter = await request(server.app)
        .get('/posts')
        .set('Authorization', `Bearer ${adminToken}`);
      expect((postsAfter.body as ListResponse).data).toHaveLength(0);
    });

    it('enforces per-table & field policies on nested writes (rollback on checkFilter/missing grant + blind write-only M2O linking) and works in /system/batch', async () => {
      // Create a scoped contributor who:
      // - can create/read `posts` (including `author_id`)
      // - can BLIND-create `authors` (NO `read` on `authors`!)
      // - can create `comments` ONLY when `body` starts with '[ok]' (via checkFilter)
      const contributorUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'contributor@freebase.test',
          password: 'ContributorPassword123!',
          kind: 'human',
        });
      const contributorId = (contributorUserRes.body as SingleResponse<{ id: string }>)
        .data.id;

      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'nested-contributor-policy',
          rules: [
            {
              table: 'posts',
              action: 'create',
              columns: ['title', 'status', 'author_id'],
            },
            {
              table: 'posts',
              action: 'read',
              columns: ['id', 'title', 'status', 'author_id'],
            },
            {
              table: 'authors',
              action: 'create',
              columns: ['name', 'email'],
            },
            {
              table: 'comments',
              action: 'create',
              columns: ['post_id', 'body'],
              checkFilter: { body: { _startsWith: '[ok]' } },
            },
            {
              table: 'comments',
              action: 'read',
              columns: ['id', 'body'],
            },
          ],
        });
      const policyId = (policyRes.body as SingleResponse<{ id: string }>).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: contributorId, policy_id: policyId })
        .expect(201);

      const loginRes = await request(server.app).post('/system/login').send({
        email: 'contributor@freebase.test',
        password: 'ContributorPassword123!',
      });
      const contributorToken = (loginRes.body as SingleResponse<LoginPayload>).data
        .access_token;
      writeEventBatches.length = 0;

      // 1. Failing checkFilter on 2nd comment rolls back author + post + 1st comment with path `posts.comments[1]`!
      const badCheckRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${contributorToken}`)
        .send({
          title: 'Will Roll Back',
          status: 'draft',
          author: { name: 'Blind Author', email: 'blind@freebase.test' },
          comments: [{ body: '[ok] First valid' }, { body: 'Violates checkFilter!' }],
        });

      expect(badCheckRes.status).toBe(422);
      expect((badCheckRes.body as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');
      expect((badCheckRes.body as ApiErrorResponse).error.details?.path).toBe(
        'posts.comments[1]',
      );
      expect(writeEventBatches).toHaveLength(0);

      // Verify zero authors, posts, or comments persisted after rollback
      const adminAuthorsCheck = await request(server.app)
        .get('/authors')
        .set('Authorization', `Bearer ${adminToken}`);
      expect((adminAuthorsCheck.body as ListResponse).data).toHaveLength(0);

      // 2. Attempting to create nested `tags` (where contributor has NO access) fails with 404 at `posts.tags[0]`!
      const unauthTagsRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${contributorToken}`)
        .send({
          title: 'Unauthorized Tag Attempt',
          tags: [{ name: 'nope' }],
        });
      expect(unauthTagsRes.status).toBe(404);
      expect((unauthTagsRes.body as ApiErrorResponse).error.details?.path).toBe(
        'posts.tags[0]',
      );
      expect(writeEventBatches).toHaveLength(0);

      // 3. Valid blind-create on `authors` + valid `comments` succeeds AND links `author_id` without leaking unread `authors` fields!
      const validNestedRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${contributorToken}`)
        .send({
          title: 'Permitted Nested Write',
          status: 'published',
          author: { name: 'Blind Linked Author', email: 'linked@freebase.test' },
          comments: [{ body: '[ok] Approved comment' }],
        });

      expect(validNestedRes.status).toBe(201);
      const validPost = (validNestedRes.body as SingleResponse<PostNestedResponse>).data;
      expect(typeof validPost.author_id).toBe('string');
      // `authors` is not readable by contributor, so `author` projection is `{}` while `author_id` linked cleanly!
      expect(validPost.author).toEqual({});
      expect(validPost.comments).toEqual([
        expect.objectContaining({ body: '[ok] Approved comment' }),
      ]);

      // 4. Nested writes inside `POST /system/batch` (combining `$ref` with nested O2M/M2M)
      writeEventBatches.length = 0;
      const batchRes = await request(server.app)
        .post('/system/batch')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          operations: [
            {
              action: 'create',
              table: 'organizations',
              data: { name: 'Batch Nested Org' },
            },
            {
              action: 'create',
              table: 'posts',
              data: {
                title: 'Batch + Nested Post',
                status: 'published',
                author: {
                  name: 'Batch Author',
                  org_id: { $ref: 'steps[0].id' },
                },
                comments: [{ body: 'Nested inside batch!' }],
                tags: [{ name: 'batch-nested-tag' }],
              },
            },
          ],
        });

      expect(batchRes.status).toBe(200);
      expect(writeEventBatches).toHaveLength(1);
      expect(defined(writeEventBatches[0]).map((e) => `${e.table}:${e.action}`)).toEqual([
        'organizations:create',
        'authors:create',
        'posts:create',
        'comments:create',
        'tags:create',
        'post_tags:create',
      ]);

      // 5. Concurrent nested POST /posts stress check (10 parallel multi-table nested transactions)
      const concurrentResponses = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          request(server.app)
            .post('/posts')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
              title: `Concurrent Nested Post #${idx}`,
              status: 'published',
              author: {
                name: `Concurrent Author #${idx}`,
                email: `concurrent-${idx}@freebase.test`,
              },
              comments: [
                { body: `Comment A on #${idx}` },
                { body: `Comment B on #${idx}` },
              ],
              tags: [{ name: `concurrent-tag-${idx}` }],
            }),
        ),
      );

      for (const res of concurrentResponses) {
        expect(res.status).toBe(201);
      }

      // 6. Concurrent nested PATCH /posts/:id stress check (10 parallel multi-table nested updates)
      const createdPostIds = concurrentResponses.map(
        (res) => (res.body as SingleResponse<PostNestedResponse>).data.id,
      );
      const concurrentPatchResponses = await Promise.all(
        createdPostIds.map((id, idx) =>
          request(server.app)
            .patch(`/posts/${id}`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
              title: `Patched Concurrent Post #${idx}`,
              comments: [{ body: `Patched Comment on #${idx}` }],
              tags: [{ name: `patched-concurrent-tag-${idx}` }],
            }),
        ),
      );
      for (const res of concurrentPatchResponses) {
        expect(res.status).toBe(200);
      }
    });

    it('enforces rule-scoped M2O FK update rules, M2M existing-link junction permissions, O2M nested FK reassignment guard, and M2O connect checkFilter/masking', async () => {
      // Seed 2 authors, 1 tag, and 1 published post owned by admin (already linked to tag)
      const approvedAuthorRes = await request(server.app)
        .post('/authors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Approved Author', email: 'ok@approved.test' })
        .expect(201);
      const approvedAuthorId = (approvedAuthorRes.body as SingleResponse<{ id: string }>)
        .data.id;

      const unapprovedAuthorRes = await request(server.app)
        .post('/authors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Unapproved Author', email: 'nope@blocked.test' })
        .expect(201);
      const unapprovedAuthorId = (
        unapprovedAuthorRes.body as SingleResponse<{ id: string }>
      ).data.id;

      const prelinkedTagRes = await request(server.app)
        .post('/tags')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'prelinked-tag' })
        .expect(201);
      const prelinkedTagId = (prelinkedTagRes.body as SingleResponse<{ id: number }>).data
        .id;

      const adminPublishedPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Admin Published Post',
          status: 'published',
          internal_note: 'admin-owner',
          comments: [{ body: '[ok] Admin comment' }],
          tags: [{ id: prelinkedTagId }],
        })
        .expect(201);
      const adminPublishedPost = (
        adminPublishedPostRes.body as SingleResponse<PostNestedResponse>
      ).data;

      // Create scoped user `editor@freebase.test`:
      // - Rule 1 on `posts` update: columns ['title'] on `status = 'published'`
      // - Rule 2 on `posts` update: columns ['title', 'author_id'] ONLY on `internal_note = $USER_ID`
      // - `posts` create: columns ['title', 'status', 'author_id', 'internal_note'] with relational checkFilter requiring `author.email` ending in `@approved.test`
      // - `authors` read: multi-rule masking — Rule 1 (`id = approvedAuthorId`) grants ['id', 'name', 'email']; Rule 2 (`id = unapprovedAuthorId`) grants ['id', 'name'] (masking `email`!)
      // - `comments` update/create: checkFilter `body _startsWith '[ok]'`
      // - NO permissions on `post_tags` or `tags`!
      const editorUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'editor@freebase.test',
          password: 'EditorPassword123!',
          kind: 'human',
        })
        .expect(201);
      const editorId = (editorUserRes.body as SingleResponse<{ id: string }>).data.id;

      const editorOwnPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Editor Own Post',
          status: 'published',
          internal_note: editorId,
          comments: [{ body: '[ok] Editor comment' }],
        })
        .expect(201);
      const editorOwnPost = (editorOwnPostRes.body as SingleResponse<PostNestedResponse>)
        .data;
      const editorCommentId = String(defined(editorOwnPost.comments?.[0]).id);

      const editorPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'editor-hardened-nested-policy',
          rules: [
            {
              table: 'posts',
              action: 'read',
              columns: ['id', 'title', 'status', 'author_id'],
            },
            {
              table: 'posts',
              action: 'create',
              columns: ['title', 'status', 'author_id', 'internal_note'],
              checkFilter: { author: { email: { _endsWith: '@approved.test' } } },
            },
            {
              table: 'posts',
              action: 'update',
              columns: ['title'],
              rowFilter: { status: { _equals: 'published' } },
            },
            {
              table: 'posts',
              action: 'update',
              columns: ['title', 'author_id'],
              rowFilter: { internal_note: { _equals: '$USER_ID' } },
            },
            {
              table: 'authors',
              action: 'read',
              columns: ['id', 'name'],
            },
            {
              table: 'authors',
              action: 'read',
              columns: ['id', 'name', 'email'],
              rowFilter: { email: { _endsWith: '@approved.test' } },
            },
            {
              table: 'comments',
              action: 'read',
              columns: ['id', 'post_id', 'body'],
            },
            {
              table: 'comments',
              action: 'update',
              columns: ['body', 'post_id'],
              checkFilter: { body: { _startsWith: '[ok]' } },
            },
          ],
        })
        .expect(201);
      const editorPolicyId = (editorPolicyRes.body as SingleResponse<{ id: string }>).data
        .id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: editorId, policy_id: editorPolicyId })
        .expect(201);

      const editorToken = (
        (
          await request(server.app).post('/system/login').send({
            email: 'editor@freebase.test',
            password: 'EditorPassword123!',
          })
        ).body as SingleResponse<LoginPayload>
      ).data.access_token;

      // 1. Editor CAN update `title` on `adminPublishedPost` via Rule 1, CANNOT set nested `author` on `adminPublishedPost` (Rule 2 doesn't match -> 404, zero side-channel!)
      const hijackM2ORes = await request(server.app)
        .patch(`/posts/${adminPublishedPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          title: 'Attempted Author Reassign',
          author: { id: approvedAuthorId },
        });
      expect(hijackM2ORes.status).toBe(404);
      expect((hijackM2ORes.body as ApiErrorResponse).error.code).toBe('NOT_FOUND');

      // Probing `authors` unique constraint on unpermitted parent update ALSO returns 404 before touching `authors`!
      const sideChannelM2ORes = await request(server.app)
        .patch(`/posts/${adminPublishedPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          author: { name: 'Probe', email: 'ok@approved.test' },
        });
      expect(sideChannelM2ORes.status).toBe(404);

      // 2. Connecting `tags: [{ id: prelinkedTagId }]` on `adminPublishedPost` when `(post_id, prelinkedTagId)` ALREADY exists STILL fails with 404 (never bypasses `post_tags` create permission!), and `tags: []` also returns 404!
      const existingLinkBypassRes = await request(server.app)
        .patch(`/posts/${adminPublishedPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          title: 'Probe Existing Link',
          tags: [{ id: prelinkedTagId }],
        });
      expect(existingLinkBypassRes.status).toBe(404);

      const emptyUnauthRelRes = await request(server.app)
        .patch(`/posts/${adminPublishedPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          title: 'Probe Empty Tags',
          tags: [],
        });
      expect(emptyUnauthRelRes.status).toBe(404);

      // 3. Nested O2M update trying to reassign `post_id` via nested M2O `post: { id: adminPublishedPost.id }` fails with 400 BAD_REQUEST, and violating child `checkFilter` fails with 422!
      const reassignViaNestedM2ORes = await request(server.app)
        .patch(`/posts/${editorOwnPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          comments: [
            {
              id: editorCommentId,
              body: '[ok] Trying to move comment',
              post: { id: adminPublishedPost.id },
            },
          ],
        });
      expect(reassignViaNestedM2ORes.status).toBe(400);
      expect((reassignViaNestedM2ORes.body as ApiErrorResponse).error.details?.path).toBe(
        'posts.comments[0]',
      );

      const childCheckViolationRes = await request(server.app)
        .patch(`/posts/${editorOwnPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          comments: [{ id: editorCommentId, body: 'Missing ok prefix!' }],
        });
      expect(childCheckViolationRes.status).toBe(422);
      expect((childCheckViolationRes.body as ApiErrorResponse).error.details?.path).toBe(
        'posts.comments[0]',
      );

      // 4. Nested M2O connect (`{ author: { id } }`) enforces relational `posts` `checkFilter` AND applies per-rule column masking on `record.author`!
      const blockedConnectPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          title: 'Bad Author Connect',
          status: 'draft',
          author: { id: unapprovedAuthorId },
        });
      expect(blockedConnectPostRes.status).toBe(422);

      const allowedConnectPostRes = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          title: 'Approved Author Connect',
          status: 'draft',
          internal_note: editorId,
          author: { id: approvedAuthorId },
        });
      expect(allowedConnectPostRes.status).toBe(201);
      expect(
        (allowedConnectPostRes.body as SingleResponse<PostNestedResponse>).data.author,
      ).toEqual({
        id: approvedAuthorId,
        name: 'Approved Author',
        email: 'ok@approved.test',
      });

      // On `PATCH /posts/:id` (no `posts` checkFilter), connecting `unapprovedAuthorId` succeeds AND masks `email: null` in `record.author`!
      const maskedConnectPatchRes = await request(server.app)
        .patch(`/posts/${editorOwnPost.id}`)
        .set('Authorization', `Bearer ${editorToken}`)
        .send({
          author: { id: unapprovedAuthorId },
        });
      expect(maskedConnectPatchRes.status).toBe(200);
      expect(
        (maskedConnectPatchRes.body as SingleResponse<PostNestedResponse>).data.author,
      ).toEqual({
        id: unapprovedAuthorId,
        name: 'Unapproved Author',
        email: null,
      });
    });
  });
});
