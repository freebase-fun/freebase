import { performance } from 'node:perf_hooks';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFreebaseServer,
  type FreebaseServerInstance,
  type RequestLogEntry,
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

interface FilterDeleteResponse<T = Record<string, unknown>> {
  data: T[];
  meta: {
    deleted_count: number;
  };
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

const WIDE_COLUMN_DEFS = Array.from({ length: 60 }, (_, idx) => {
  const num = String(idx + 1).padStart(2, '0');
  const pgType = idx < 30 ? 'integer' : 'text';
  return {
    name: `col_${num}`,
    pgType,
    isInt: idx < 30,
    index: idx + 1,
  };
});

describe('REST API, Query Engine, Cursors, Aggregates & Batch Integration Suite', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;
  const logEntries: RequestLogEntry[] = [];
  const writeEventBatches: WriteLifecycleEvent[][] = [];
  const startupWarnings: string[] = [];

  const trackingPlugin: ServerPlugin = {
    name: 'integration-write-tracker',
    onAfterWrite(events) {
      writeEventBatches.push(events);
    },
  };

  beforeAll(async () => {
    pg = await startTestPostgres();

    const wideColumnsSql = WIDE_COLUMN_DEFS.map(
      (col) => `${col.name} ${col.pgType}`,
    ).join(',\n        ');

    await pg.pool.query(`
      CREATE TABLE organizations (
        id bigint PRIMARY KEY,
        name text NOT NULL,
        country text
      );

      CREATE TABLE authors (
        id bigint PRIMARY KEY,
        org_id bigint REFERENCES organizations(id),
        name text NOT NULL,
        email text UNIQUE,
        bio jsonb,
        created_at timestamptz DEFAULT now()
      );
      CREATE INDEX idx_authors_org_id ON authors(org_id);

      CREATE TABLE posts (
        id bigserial PRIMARY KEY,
        author_id bigint REFERENCES authors(id),
        title text NOT NULL,
        status text NOT NULL CHECK (status IN ('draft', 'published')),
        views integer NOT NULL DEFAULT 0,
        score integer,
        metadata jsonb,
        published_at timestamptz
      );
      -- Intentionally omit index on posts(author_id) to verify FK index warning detection

      CREATE TABLE comments (
        id bigserial PRIMARY KEY,
        post_id bigint NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        body text NOT NULL,
        approved boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_comments_post_id ON comments(post_id);

      CREATE TABLE tags (
        id bigserial PRIMARY KEY,
        slug text NOT NULL UNIQUE,
        label text NOT NULL
      );

      CREATE TABLE post_tags (
        post_id bigint NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        tag_id bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (post_id, tag_id)
      );
      CREATE INDEX idx_post_tags_tag_id ON post_tags(tag_id);

      CREATE VIEW published_posts_view AS
        SELECT id, title, views FROM posts WHERE status = 'published';

      CREATE TABLE wide_metrics (
        id bigserial PRIMARY KEY,
        ${wideColumnsSql}
      );

      CREATE TABLE bulk_cursor_items (
        id bigint PRIMARY KEY,
        sort_num integer NOT NULL,
        label text NOT NULL
      );
      CREATE INDEX idx_bulk_cursor_items_sort ON bulk_cursor_items (sort_num, id);
    `);

    server = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        bootstrapOpenAccess: true,
        enableSystemTables: false,
        logRequests: false,
      },
      plugins: [trackingPlugin],
      onLog: (entry) => {
        logEntries.push(entry);
      },
      onWarning: (msg) => {
        startupWarnings.push(msg);
      },
    });
  }, 60_000);

  afterAll(async () => {
    try {
      await (server as FreebaseServerInstance | undefined)?.stop();
    } finally {
      await (pg as TestPostgresInstance | undefined)?.stop();
    }
  });

  beforeEach(async () => {
    logEntries.length = 0;
    writeEventBatches.length = 0;
    await pg.pool.query(`
      TRUNCATE TABLE
        post_tags,
        comments,
        posts,
        authors,
        organizations,
        tags,
        wide_metrics,
        bulk_cursor_items
      RESTART IDENTITY CASCADE;
    `);
  });

  async function seedRelationalDataset() {
    await pg.pool.query(`
      INSERT INTO organizations (id, name, country) VALUES
        (9007199254740993, 'Acme Research', 'US'),
        (9007199254740995, 'Nordic Labs', 'SE');

      INSERT INTO authors (id, org_id, name, email, bio) VALUES
        (9007199254740993, 9007199254740993, 'Ada Lovelace', 'ada@acme.example', '{"role":"architect"}'::jsonb),
        (9007199254740995, 9007199254740995, 'Linus Torvalds', 'linus@nordic.example', '{"role":"kernel"}'::jsonb),
        (1003, 9007199254740993, 'Grace Hopper', 'grace@acme.example', null);

      INSERT INTO posts (id, author_id, title, status, views, score, metadata, published_at) VALUES
        (9007199254740993, 9007199254740993, 'Analytical Engines in Postgres', 'published', 120, 95, '["ts","pg"]'::jsonb, '2026-01-15T10:30:00.000Z'),
        (9007199254740995, 9007199254740993, 'Draft Notes on Cursors', 'draft', 15, null, '{"wip":true}'::jsonb, null),
        (2003, 9007199254740995, 'Linux I/O Scheduling', 'published', 300, 88, '{"featured":true}'::jsonb, '2026-02-20T18:00:00.000Z'),
        (2004, null, 'Orphan Community Post', 'draft', 5, 40, null, null);

      INSERT INTO comments (id, post_id, body, approved) VALUES
        (9007199254740993, 9007199254740993, 'First approved comment', true),
        (9007199254740995, 9007199254740993, 'Second approved comment', true),
        (3003, 9007199254740993, 'Third approved comment', true),
        (3004, 9007199254740993, 'Spam unapproved comment', false),
        (3005, 2003, 'Great kernel post', true);

      INSERT INTO tags (id, slug, label) VALUES
        (501, 'featured', 'Featured'),
        (502, 'database', 'Database'),
        (503, 'systems', 'Systems');

      INSERT INTO post_tags (post_id, tag_id) VALUES
        (9007199254740993, 501),
        (9007199254740993, 502),
        (2003, 501),
        (2003, 503);
    `);
  }

  // ---------------------------------------------------------------------------
  // 1. Foundation
  // ---------------------------------------------------------------------------
  describe('1. Foundation', () => {
    it('GET /system/health returns 200 with status ok and database connected', async () => {
      const res = await request(server.app).get('/system/health');

      expect(res.status).toBe(200);
      const body = res.body as SingleResponse<{
        status: string;
        database: string;
        timestamp: string;
      }>;
      expect(body.data.status).toBe('ok');
      expect(body.data.database).toBe('connected');
      expect(new Date(body.data.timestamp).toISOString()).toBe(body.data.timestamp);
      expect(startupWarnings.some((w) => w.includes('posts'))).toBe(true);
    });

    it('invokes onLog callback with method, route, status, durationMs, requestId, and userId', async () => {
      const customRequestId = 'req-integration-check-001';
      const res = await request(server.app)
        .get('/system/health?probe=1')
        .set('x-request-id', customRequestId);

      expect(res.status).toBe(200);
      expect(res.headers['x-request-id']).toBe(customRequestId);

      const entry = logEntries.find((e) => e.requestId === customRequestId);
      expect(entry).toBeDefined();
      expect(entry).toMatchObject({
        method: 'GET',
        route: '/system/health',
        status: 200,
        requestId: customRequestId,
        userId: null,
      });
      expect(typeof entry?.durationMs).toBe('number');
      expect(defined(entry).durationMs).toBeGreaterThanOrEqual(0);
    });

    it('enforces CORS_ORIGINS allowlist for allowed vs disallowed origins', async () => {
      const corsServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          bootstrapOpenAccess: true,
          enableSystemTables: false,
          logRequests: false,
          corsOrigins: ['https://allowed.example.com'],
        },
      });

      try {
        const allowedRes = await request(corsServer.app)
          .get('/system/health')
          .set('Origin', 'https://allowed.example.com');

        expect(allowedRes.status).toBe(200);
        expect(allowedRes.headers['access-control-allow-origin']).toBe(
          'https://allowed.example.com',
        );
        expect(allowedRes.headers['access-control-allow-credentials']).toBe('true');

        const blockedRes = await request(corsServer.app)
          .get('/system/health')
          .set('Origin', 'https://evil.example.com');

        expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
      } finally {
        await corsServer.stop();
      }
    });

    it('returns 400 BAD_REQUEST on invalid JSON, 404 NOT_FOUND on unknown table, and 403 RESERVED_TABLE on POST /system_evil', async () => {
      const malformedRes = await request(server.app)
        .post('/posts')
        .set('Content-Type', 'application/json')
        .send('{"title": "unterminated');

      expect(malformedRes.status).toBe(400);
      expect((malformedRes.body as ApiErrorResponse).error.code).toBe('BAD_REQUEST');

      const unknownGet = await request(server.app).get('/does_not_exist');
      expect(unknownGet.status).toBe(404);
      expect((unknownGet.body as ApiErrorResponse).error.code).toBe('NOT_FOUND');

      const reservedPost = await request(server.app)
        .post('/system_evil')
        .send({ name: 'nope' });
      expect(reservedPost.status).toBe(403);
      expect((reservedPost.body as ApiErrorResponse).error.code).toBe('RESERVED_TABLE');
    });
  });

  // ---------------------------------------------------------------------------
  // 2. CRUD & Type Fidelity
  // ---------------------------------------------------------------------------
  describe('2. CRUD & Type Fidelity', () => {
    it('supports full CRUD lifecycle on /authors and /posts returning saved and deleted records', async () => {
      const createAuthor = await request(server.app)
        .post('/authors')
        .send({
          id: '101',
          name: 'Barbara Liskov',
          email: 'barbara@mit.edu',
          bio: { awards: ['Turing'], active: true },
        });
      expect(createAuthor.status).toBe(201);
      expect((createAuthor.body as SingleResponse).data).toMatchObject({
        id: '101',
        name: 'Barbara Liskov',
        email: 'barbara@mit.edu',
        bio: { awards: ['Turing'], active: true },
      });

      const getAuthor = await request(server.app).get('/authors/101');
      expect(getAuthor.status).toBe(200);
      expect((getAuthor.body as SingleResponse).data.name).toBe('Barbara Liskov');

      const patchAuthor = await request(server.app)
        .patch('/authors/101')
        .send({ name: 'Prof. Barbara Liskov' });
      expect(patchAuthor.status).toBe(200);
      expect((patchAuthor.body as SingleResponse).data.name).toBe('Prof. Barbara Liskov');

      const createPost = await request(server.app)
        .post('/posts')
        .send({
          author_id: '101',
          title: 'Data Abstraction & Hierarchy',
          status: 'draft',
          views: 7,
          metadata: ['cluu', 'subtypes'],
        });
      expect(createPost.status).toBe(201);
      const createdPost = (createPost.body as SingleResponse).data;
      const postId = String(createdPost.id);
      expect(createdPost).toMatchObject({
        author_id: '101',
        title: 'Data Abstraction & Hierarchy',
        status: 'draft',
        views: 7,
        metadata: ['cluu', 'subtypes'],
      });

      const getPost = await request(server.app).get(`/posts/${postId}`);
      expect(getPost.status).toBe(200);
      expect((getPost.body as SingleResponse).data.title).toBe(
        'Data Abstraction & Hierarchy',
      );

      const listPosts = await request(server.app).get('/posts');
      expect(listPosts.status).toBe(200);
      expect((listPosts.body as ListResponse).data).toHaveLength(1);

      const patchPost = await request(server.app).patch(`/posts/${postId}`).send({
        status: 'published',
        views: 42,
        published_at: '2026-03-10T14:22:33.456Z',
      });
      expect(patchPost.status).toBe(200);
      expect((patchPost.body as SingleResponse).data).toMatchObject({
        id: postId,
        status: 'published',
        views: 42,
        published_at: '2026-03-10T14:22:33.456Z',
      });

      const deletePost = await request(server.app).delete(`/posts/${postId}`);
      expect(deletePost.status).toBe(200);
      expect((deletePost.body as SingleResponse).data.id).toBe(postId);

      const getDeletedPost = await request(server.app).get(`/posts/${postId}`);
      expect(getDeletedPost.status).toBe(404);

      const deleteAuthor = await request(server.app).delete('/authors/101');
      expect(deleteAuthor.status).toBe(200);
      expect((deleteAuthor.body as SingleResponse).data.id).toBe('101');

      const getDeletedAuthor = await request(server.app).get('/authors/101');
      expect(getDeletedAuthor.status).toBe(404);
    });

    it('preserves exact 64-bit bigint IDs beyond MAX_SAFE_INTEGER on create, get, list, and 3 levels deep', async () => {
      const idA = '9007199254740993';
      const idB = '9007199254740995';

      const orgRes = await request(server.app)
        .post('/organizations')
        .send({ id: idA, name: 'Precision Org', country: 'CH' });
      expect(orgRes.status).toBe(201);
      expect((orgRes.body as SingleResponse).data.id).toBe(idA);

      const authorRes = await request(server.app).post('/authors').send({
        id: idB,
        org_id: idA,
        name: 'Euler',
        email: 'euler@precision.ch',
      });
      expect(authorRes.status).toBe(201);
      expect((authorRes.body as SingleResponse).data.id).toBe(idB);
      expect((authorRes.body as SingleResponse).data.org_id).toBe(idA);

      const postRes = await request(server.app).post('/posts').send({
        id: idA,
        author_id: idB,
        title: 'IEEE-754 Safe Serialization',
        status: 'published',
      });
      expect(postRes.status).toBe(201);
      expect((postRes.body as SingleResponse).data.id).toBe(idA);
      expect((postRes.body as SingleResponse).data.author_id).toBe(idB);

      const commentRes = await request(server.app).post('/comments').send({
        id: idB,
        post_id: idA,
        body: 'Deeply nested 64-bit ID intact',
      });
      expect(commentRes.status).toBe(201);
      expect((commentRes.body as SingleResponse).data.id).toBe(idB);
      expect((commentRes.body as SingleResponse).data.post_id).toBe(idA);

      const readById = await request(server.app).get(`/authors/${idB}`);
      expect(readById.status).toBe(200);
      expect((readById.body as SingleResponse).data.id).toBe(idB);
      expect((readById.body as SingleResponse).data.org_id).toBe(idA);

      const nestedRes = await request(server.app).get(
        `/organizations/${idA}?select=id,authors.id,authors.org_id,authors.posts.id,authors.posts.author_id,authors.posts.comments.id,authors.posts.comments.post_id`,
      );
      expect(nestedRes.status).toBe(200);
      const orgData = (nestedRes.body as SingleResponse).data;
      expect(orgData.id).toBe(idA);

      const authors = orgData.authors as Array<Record<string, unknown>>;
      expect(authors[0]?.id).toBe(idB);
      expect(authors[0]?.org_id).toBe(idA);

      const posts = authors[0]?.posts as Array<Record<string, unknown>>;
      expect(posts[0]?.id).toBe(idA);
      expect(posts[0]?.author_id).toBe(idB);

      const comments = posts[0]?.comments as Array<Record<string, unknown>>;
      expect(comments[0]?.id).toBe(idB);
      expect(comments[0]?.post_id).toBe(idA);
    });

    it('serializes timestamptz as ISO 8601 UTC (...Z) and preserves jsonb objects and arrays without corruption', async () => {
      const createAuthor = await request(server.app)
        .post('/authors')
        .send({
          id: '555',
          name: 'Type Tester',
          bio: { skills: ['ts', 'pg'], meta: { nested: 1, ok: true } },
        });
      expect(createAuthor.status).toBe(201);
      const createdAuthor = (createAuthor.body as SingleResponse).data;
      expect(typeof createdAuthor.created_at).toBe('string');
      expect(String(createdAuthor.created_at).endsWith('Z')).toBe(true);

      const createPost = await request(server.app)
        .post('/posts')
        .send({
          author_id: '555',
          title: 'JSONB Array Fidelity',
          status: 'published',
          metadata: ['ts', 'pg'],
          published_at: '2026-07-04T12:00:00+02:00',
        });
      expect(createPost.status).toBe(201);
      const postId = String((createPost.body as SingleResponse).data.id);

      const listPosts = await request(server.app).get(
        `/posts?filter=${encodeURIComponent(JSON.stringify({ id: { _equals: postId } }))}&select=id,metadata,published_at,author.created_at,author.bio`,
      );
      expect(listPosts.status).toBe(200);
      const fetched = defined((listPosts.body as ListResponse).data[0]);
      expect(fetched.metadata).toEqual(['ts', 'pg']);
      expect(fetched.published_at).toBe('2026-07-04T10:00:00.000Z');

      const nestedAuthor = fetched.author as Record<string, unknown>;
      expect(String(nestedAuthor.created_at)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      expect(nestedAuthor.bio).toEqual({
        skills: ['ts', 'pg'],
        meta: { nested: 1, ok: true },
      });
    });

    it('allows GET on /published_posts_view while rejecting POST, PATCH, and DELETE with 403 READ_ONLY_VIEW', async () => {
      await seedRelationalDataset();

      const getRes = await request(server.app).get('/published_posts_view?sort=views');
      expect(getRes.status).toBe(200);
      const rows = (getRes.body as ListResponse).data;
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.title)).toEqual([
        'Analytical Engines in Postgres',
        'Linux I/O Scheduling',
      ]);

      const postRes = await request(server.app)
        .post('/published_posts_view')
        .send({ title: 'Illegal write', views: 1 });
      expect(postRes.status).toBe(403);
      expect((postRes.body as ApiErrorResponse).error.code).toBe('READ_ONLY_VIEW');

      const patchRes = await request(server.app)
        .patch('/published_posts_view/2003')
        .send({ views: 999 });
      expect(patchRes.status).toBe(403);
      expect((patchRes.body as ApiErrorResponse).error.code).toBe('READ_ONLY_VIEW');

      const deleteRes = await request(server.app).delete('/published_posts_view/2003');
      expect(deleteRes.status).toBe(403);
      expect((deleteRes.body as ApiErrorResponse).error.code).toBe('READ_ONLY_VIEW');
    });

    it('returns 400 UNKNOWN_COLUMN for unknown columns in POST, PATCH, select=, and filter=', async () => {
      await seedRelationalDataset();

      const badPost = await request(server.app)
        .post('/posts')
        .send({ title: 'Test', status: 'draft', non_existent_col: 1 });
      expect(badPost.status).toBe(400);
      expect((badPost.body as ApiErrorResponse).error.code).toBe('UNKNOWN_COLUMN');

      const badPatch = await request(server.app)
        .patch('/posts/2003')
        .send({ non_existent_col: 'abc' });
      expect(badPatch.status).toBe(400);
      expect((badPatch.body as ApiErrorResponse).error.code).toBe('UNKNOWN_COLUMN');

      const badFields = await request(server.app).get(
        '/posts?select=id,non_existent_col',
      );
      expect(badFields.status).toBe(400);
      expect((badFields.body as ApiErrorResponse).error.code).toBe('UNKNOWN_COLUMN');

      const badFilter = await request(server.app).get(
        `/posts?filter=${encodeURIComponent(JSON.stringify({ non_existent_col: { _equals: 'x' } }))}`,
      );
      expect(badFilter.status).toBe(400);
      expect((badFilter.body as ApiErrorResponse).error.code).toBe('UNKNOWN_COLUMN');
    });

    it('maps Postgres constraints accurately: unique -> 409 CONFLICT, FK / NOT NULL / CHECK -> 422 VALIDATION_ERROR', async () => {
      await seedRelationalDataset();

      const duplicateEmail = await request(server.app).post('/authors').send({
        id: '8888',
        name: 'Duplicate Ada',
        email: 'ada@acme.example',
      });
      expect(duplicateEmail.status).toBe(409);
      expect((duplicateEmail.body as ApiErrorResponse).error.code).toBe('CONFLICT');

      const invalidFk = await request(server.app).post('/posts').send({
        author_id: '999999999',
        title: 'Missing Author FK',
        status: 'draft',
      });
      expect(invalidFk.status).toBe(422);
      expect((invalidFk.body as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');

      const nullViolation = await request(server.app).post('/posts').send({
        title: null,
        status: 'draft',
      });
      expect(nullViolation.status).toBe(422);
      expect((nullViolation.body as ApiErrorResponse).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const checkViolation = await request(server.app).post('/posts').send({
        title: 'Bad Status',
        status: 'invalid',
      });
      expect(checkViolation.status).toBe(422);
      expect((checkViolation.body as ApiErrorResponse).error.code).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('deletes rows from composite-PK post_tags via DELETE /post_tags?filter=... and rejects missing or empty filter with 400 BAD_REQUEST', async () => {
      const createPost = await request(server.app).post('/posts').send({
        id: '2001',
        title: 'Composite PK Filter Delete Target',
        status: 'published',
      });
      expect(createPost.status).toBe(201);

      const createTag10 = await request(server.app).post('/tags').send({
        id: '10',
        slug: 'postgres',
        label: 'Postgres',
      });
      expect(createTag10.status).toBe(201);

      const createTag20 = await request(server.app).post('/tags').send({
        id: '20',
        slug: 'typescript',
        label: 'TypeScript',
      });
      expect(createTag20.status).toBe(201);

      const link10 = await request(server.app).post('/post_tags').send({
        post_id: '2001',
        tag_id: 10,
      });
      expect(link10.status).toBe(201);

      const link20 = await request(server.app).post('/post_tags').send({
        post_id: '2001',
        tag_id: 20,
      });
      expect(link20.status).toBe(201);

      // Accidental whole-table deletes without filter or with empty filter={} are rejected
      const missingFilterRes = await request(server.app).delete('/post_tags');
      expect(missingFilterRes.status).toBe(400);
      expect((missingFilterRes.body as ApiErrorResponse).error.code).toBe('BAD_REQUEST');

      const emptyFilterRes = await request(server.app).delete(
        `/post_tags?filter=${encodeURIComponent('{}')}`,
      );
      expect(emptyFilterRes.status).toBe(400);
      expect((emptyFilterRes.body as ApiErrorResponse).error.code).toBe('BAD_REQUEST');

      // Delete a single composite-PK junction row via filter
      const deleteFilter = JSON.stringify({
        _and: [{ post_id: { _equals: '2001' } }, { tag_id: { _equals: 10 } }],
      });
      const deleteRes = await request(server.app).delete(
        `/post_tags?filter=${encodeURIComponent(deleteFilter)}`,
      );
      expect(deleteRes.status).toBe(200);
      const deleteBody = deleteRes.body as FilterDeleteResponse;
      expect(deleteBody.meta.deleted_count).toBe(1);
      expect(deleteBody.data).toEqual([{ post_id: '2001', tag_id: '10' }]);

      // Verify link to tag 10 is gone while tag 20 remains on GET /posts/2001
      const postAfterRes = await request(server.app).get(
        '/posts/2001?select=id,tags.id,tags.slug,tags.label',
      );
      expect(postAfterRes.status).toBe(200);
      expect((postAfterRes.body as SingleResponse).data).toEqual({
        id: '2001',
        tags: [{ id: '20', slug: 'typescript', label: 'TypeScript' }],
      });
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Relations & Wide Tables (Single SQL Query)
  // ---------------------------------------------------------------------------
  describe('3. Relations & Wide Tables', () => {
    it('executes 3-level nested reads across organizations -> authors -> posts -> comments', async () => {
      await seedRelationalDataset();

      const res = await request(server.app).get(
        '/organizations?select=id,name,authors.id,authors.name,authors.posts.id,authors.posts.title,authors.posts.comments.id,authors.posts.comments.body&sort=id',
      );

      expect(res.status).toBe(200);
      const orgs = (res.body as ListResponse).data;
      expect(orgs).toHaveLength(2);

      const acme = defined(orgs[0]);
      expect(acme.id).toBe('9007199254740993');
      expect(acme.name).toBe('Acme Research');
      const acmeAuthors = acme.authors as Array<Record<string, unknown>>;
      expect(acmeAuthors).toHaveLength(2);

      const grace = defined(acmeAuthors.find((a) => a.name === 'Grace Hopper'));
      expect(grace.posts).toEqual([]);

      const ada = defined(acmeAuthors.find((a) => a.name === 'Ada Lovelace'));
      expect(ada.id).toBe('9007199254740993');
      const adaPosts = ada.posts as Array<Record<string, unknown>>;
      expect(adaPosts).toHaveLength(2);

      const enginePost = defined(
        adaPosts.find((p) => p.title === 'Analytical Engines in Postgres'),
      );
      const engineComments = enginePost.comments as Array<Record<string, unknown>>;
      expect(engineComments).toHaveLength(4);
      expect(engineComments.map((c) => c.body)).toContain('First approved comment');
    });

    it('resolves M2O, O2M, and bidirectional M2M relations accurately', async () => {
      await seedRelationalDataset();

      // M2O (including null FK -> null object)
      const m2oRes = await request(server.app).get(
        '/posts?select=id,title,author.id,author.name&sort=id',
      );
      expect(m2oRes.status).toBe(200);
      const m2oPosts = (m2oRes.body as ListResponse).data;
      const linuxPost = defined(m2oPosts.find((p) => p.id === '2003'));
      expect(linuxPost.author).toEqual({
        id: '9007199254740995',
        name: 'Linus Torvalds',
      });
      const orphanPost = defined(m2oPosts.find((p) => p.id === '2004'));
      expect(orphanPost.author).toBeNull();

      // O2M
      const o2mRes = await request(server.app).get(
        '/posts?select=id,title,comments.id,comments.body&sort=id',
      );
      expect(o2mRes.status).toBe(200);
      const o2mPosts = (o2mRes.body as ListResponse).data;
      const orphanComments = defined(o2mPosts.find((p) => p.id === '2004')).comments;
      expect(orphanComments).toEqual([]);
      const adaMainComments = defined(o2mPosts.find((p) => p.id === '9007199254740993'))
        .comments as Array<Record<string, unknown>>;
      expect(adaMainComments).toHaveLength(4);

      // M2M: posts -> tags
      const postsTagsRes = await request(server.app).get(
        '/posts?select=id,title,tags.id,tags.slug&sort=id',
      );
      expect(postsTagsRes.status).toBe(200);
      const postsWithTags = (postsTagsRes.body as ListResponse).data;
      const adaPostTags = defined(postsWithTags.find((p) => p.id === '9007199254740993'))
        .tags as Array<Record<string, unknown>>;
      expect(adaPostTags.map((t) => t.slug)).toEqual(['featured', 'database']);

      // M2M: tags -> posts
      const tagsPostsRes = await request(server.app).get(
        '/tags?select=id,slug,posts.id,posts.title&sort=id',
      );
      expect(tagsPostsRes.status).toBe(200);
      const tagsWithPosts = (tagsPostsRes.body as ListResponse).data;
      const featuredTag = defined(tagsWithPosts.find((t) => t.slug === 'featured'));
      const featuredPosts = featuredTag.posts as Array<Record<string, unknown>>;
      expect(featuredPosts.map((p) => p.title)).toEqual([
        'Linux I/O Scheduling',
        'Analytical Engines in Postgres',
      ]);
    });

    it('applies per-link include filter, sort, and limit modifiers on nested relations', async () => {
      await seedRelationalDataset();

      const includeParam = JSON.stringify({
        comments: {
          sort: '-id',
          limit: 2,
          filter: { approved: { _equals: true } },
        },
      });

      const res = await request(server.app).get(
        `/posts?select=id,title,comments.id,comments.body&include=${encodeURIComponent(includeParam)}&filter=${encodeURIComponent(JSON.stringify({ id: { _equals: '9007199254740993' } }))}`,
      );

      expect(res.status).toBe(200);
      const post = defined((res.body as ListResponse).data[0]);
      const comments = post.comments as Array<Record<string, unknown>>;

      // Comment 3004 is unapproved (filtered out). Remaining approved IDs are:
      // 9007199254740995, 9007199254740993, 3003 -> sorted by -id and limited to 2!
      expect(comments).toEqual([
        { id: '9007199254740995', body: 'Second approved comment' },
        { id: '9007199254740993', body: 'First approved comment' },
      ]);

      // Single-record GET /posts/:id supports `include` modifiers as well
      const singleInclude = JSON.stringify({
        comments: { sort: '-id', limit: 1 },
      });
      const singleRes = await request(server.app).get(
        `/posts/9007199254740993?select=id,title,comments.body&include=${encodeURIComponent(singleInclude)}`,
      );
      expect(singleRes.status).toBe(200);
      const singlePost = (singleRes.body as SingleResponse).data;
      expect(singlePost).toEqual({
        id: '9007199254740993',
        title: 'Analytical Engines in Postgres',
        comments: [{ body: 'Second approved comment' }],
      });

      // Reject legacy underscore include modifiers and top-level include modifiers with 400 BAD_REQUEST
      const invalidIncludes = [
        { comments: { _filter: { approved: { _equals: true } } } },
        { comments: { _sort: '-id' } },
        { comments: { _limit: 1 } },
        { filter: {} },
      ];
      for (const badInclude of invalidIncludes) {
        const badRes = await request(server.app).get(
          `/posts?select=id,comments.body&include=${encodeURIComponent(JSON.stringify(badInclude))}`,
        );
        expect(badRes.status).toBe(400);
        expect((badRes.body as ApiErrorResponse).error.code).toBe('BAD_REQUEST');
      }
    });

    it('reads all 61 columns from /wide_metrics cleanly without hitting Postgres 100-arg jsonb_build_object limit', async () => {
      const writePayload: Record<string, unknown> = {};
      for (const col of WIDE_COLUMN_DEFS) {
        writePayload[col.name] = col.isInt ? col.index * 10 : `metric_val_${col.name}`;
      }

      const createRes = await request(server.app)
        .post('/wide_metrics')
        .send(writePayload);
      expect(createRes.status).toBe(201);

      const listRes = await request(server.app).get('/wide_metrics');
      expect(listRes.status).toBe(200);
      const rows = (listRes.body as ListResponse).data;
      expect(rows).toHaveLength(1);

      const row = defined(rows[0]);
      expect(Object.keys(row)).toHaveLength(61);
      expect(typeof row.id).toBe('string');
      for (const col of WIDE_COLUMN_DEFS) {
        const expected = col.isInt ? col.index * 10 : `metric_val_${col.name}`;
        expect(row[col.name]).toBe(expected);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Filters
  // ---------------------------------------------------------------------------
  describe('4. Filters', () => {
    beforeEach(async () => {
      await seedRelationalDataset();
    });

    it('evaluates scalar and logical operators (_and, _or, _not, _equals, _notEquals, _greaterThan, _lessThanOrEquals, _in, _notIn, _isNull, _isNotNull, _containsInsensitive, _startsWith, _endsWith)', async () => {
      const queryPosts = async (filter: Record<string, unknown>) => {
        const res = await request(server.app).get(
          `/posts?filter=${encodeURIComponent(JSON.stringify(filter))}&sort=id`,
        );
        expect(res.status).toBe(200);
        return (res.body as ListResponse).data;
      };

      // _equals & _notEquals (including nullable column inclusion on _notEquals)
      const equalsRows = await queryPosts({ status: { _equals: 'published' } });
      expect(equalsRows.map((r) => r.id)).toEqual(['2003', '9007199254740993']);

      const notEqualsScoreRows = await queryPosts({ score: { _notEquals: 95 } });
      expect(notEqualsScoreRows.map((r) => r.id)).toEqual([
        '2003',
        '2004',
        '9007199254740995',
      ]);

      // _greaterThan & _lessThanOrEquals
      const rangeRows = await queryPosts({
        _and: [{ views: { _greaterThan: 10 } }, { views: { _lessThanOrEquals: 120 } }],
      });
      expect(rangeRows.map((r) => r.id)).toEqual([
        '9007199254740993',
        '9007199254740995',
      ]);

      // _in & _notIn
      const inRows = await queryPosts({ views: { _in: [5, 300] } });
      expect(inRows.map((r) => r.id)).toEqual(['2003', '2004']);

      const notInRows = await queryPosts({ views: { _notIn: [5, 300] } });
      expect(notInRows.map((r) => r.id)).toEqual([
        '9007199254740993',
        '9007199254740995',
      ]);

      // _isNull (true and false) & _isNotNull
      const nullScoreRows = await queryPosts({ score: { _isNull: true } });
      expect(nullScoreRows.map((r) => r.id)).toEqual(['9007199254740995']);

      const nonNullScoreRows = await queryPosts({ score: { _isNull: false } });
      expect(nonNullScoreRows.map((r) => r.id)).toEqual([
        '2003',
        '2004',
        '9007199254740993',
      ]);

      const isNotNullScoreRows = await queryPosts({ score: { _isNotNull: true } });
      expect(isNotNullScoreRows.map((r) => r.id)).toEqual([
        '2003',
        '2004',
        '9007199254740993',
      ]);

      // _containsInsensitive, _startsWith, _endsWith
      const containsInsensitiveRows = await queryPosts({
        title: { _containsInsensitive: 'ENGINES' },
      });
      expect(containsInsensitiveRows.map((r) => r.id)).toEqual(['9007199254740993']);

      const startsWithRows = await queryPosts({
        title: { _startsWith: 'Linux' },
      });
      expect(startsWithRows.map((r) => r.id)).toEqual(['2003']);

      const endsWithRows = await queryPosts({
        title: { _endsWith: 'Cursors' },
      });
      expect(endsWithRows.map((r) => r.id)).toEqual(['9007199254740995']);

      // _or & _not
      const complexLogical = await queryPosts({
        _and: [
          {
            _or: [{ views: { _greaterThan: 200 } }, { status: { _equals: 'draft' } }],
          },
          {
            _not: { title: { _containsInsensitive: 'orphan' } },
          },
        ],
      });
      expect(complexLogical.map((r) => r.id)).toEqual(['2003', '9007199254740995']);
    });

    it('filters across nested M2O, 2-hop M2O, O2M, and M2M relations', async () => {
      // 1-hop M2O: posts by author.name
      const byAuthorName = await request(server.app).get(
        `/posts?filter=${encodeURIComponent(JSON.stringify({ author: { name: { _equals: 'Ada Lovelace' } } }))}&sort=id`,
      );
      expect(byAuthorName.status).toBe(200);
      expect((byAuthorName.body as ListResponse).data.map((p) => p.id)).toEqual([
        '9007199254740993',
        '9007199254740995',
      ]);

      // 2-hop M2O: posts by author.org.country
      const byAuthorCountry = await request(server.app).get(
        `/posts?filter=${encodeURIComponent(JSON.stringify({ author: { org: { country: { _equals: 'SE' } } } }))}&sort=id`,
      );
      expect(byAuthorCountry.status).toBe(200);
      expect((byAuthorCountry.body as ListResponse).data.map((p) => p.id)).toEqual([
        '2003',
      ]);

      // O2M: authors with at least one published post (Grace Hopper has none)
      const authorsWithPublished = await request(server.app).get(
        `/authors?filter=${encodeURIComponent(JSON.stringify({ posts: { status: { _equals: 'published' } } }))}&sort=id`,
      );
      expect(authorsWithPublished.status).toBe(200);
      expect((authorsWithPublished.body as ListResponse).data.map((a) => a.name)).toEqual(
        ['Ada Lovelace', 'Linus Torvalds'],
      );

      // M2M: posts tagged with 'featured'
      const featuredPosts = await request(server.app).get(
        `/posts?filter=${encodeURIComponent(JSON.stringify({ tags: { slug: { _equals: 'featured' } } }))}&sort=id`,
      );
      expect(featuredPosts.status).toBe(200);
      expect((featuredPosts.body as ListResponse).data.map((p) => p.id)).toEqual([
        '2003',
        '9007199254740993',
      ]);
    });

    it('safely parameterizes SQL injection payloads returning 0 rows and leaving tables intact', async () => {
      const injectionFilter = {
        title: { _equals: "' OR 1=1; DROP TABLE posts; --" },
      };
      const injectionRes = await request(server.app).get(
        `/posts?filter=${encodeURIComponent(JSON.stringify(injectionFilter))}`,
      );
      expect(injectionRes.status).toBe(200);
      expect((injectionRes.body as ListResponse).data).toEqual([]);

      const intactRes = await request(server.app).get('/posts');
      expect(intactRes.status).toBe(200);
      expect((intactRes.body as ListResponse).data).toHaveLength(4);
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Pagination & Deep Bookmark Walk
  // ---------------------------------------------------------------------------
  describe('5. Pagination & Deep Bookmark Walk', () => {
    it('supports limit + offset and omits meta.total_count unless count=true is requested', async () => {
      await seedRelationalDataset();

      const withoutMeta = await request(server.app).get(
        '/posts?sort=id&limit=2&offset=1',
      );
      expect(withoutMeta.status).toBe(200);
      const bodyNoMeta = withoutMeta.body as ListResponse;
      expect(bodyNoMeta.meta).toBeUndefined();
      expect(bodyNoMeta.data.map((p) => p.id)).toEqual(['2004', '9007199254740993']);

      const withMeta = await request(server.app).get(
        '/posts?sort=id&limit=2&offset=1&count=true',
      );
      expect(withMeta.status).toBe(200);
      const bodyWithMeta = withMeta.body as ListResponse;
      expect(bodyWithMeta.data.map((p) => p.id)).toEqual(['2004', '9007199254740993']);
      expect(bodyWithMeta.meta?.total_count).toBe(4);
      expect(bodyWithMeta.meta?.next_cursor).toBeUndefined();

      // Explicit offset=0 also suppresses auto meta.next_cursor
      const zeroOffsetRes = await request(server.app).get(
        '/posts?sort=id&limit=2&offset=0',
      );
      expect(zeroOffsetRes.status).toBe(200);
      const zeroOffsetBody = zeroOffsetRes.body as ListResponse;
      expect(zeroOffsetBody.data.map((p) => p.id)).toEqual(['2003', '2004']);
      expect(zeroOffsetBody.meta).toBeUndefined();
      expect(zeroOffsetBody.meta?.next_cursor).toBeUndefined();

      // Without offset, count=true returns BOTH meta.total_count and auto meta.next_cursor
      const cursorCountPage1 = await request(server.app).get(
        '/posts?sort=id&limit=2&count=true',
      );
      expect(cursorCountPage1.status).toBe(200);
      const page1Body = cursorCountPage1.body as ListResponse;
      expect(page1Body.data.map((p) => p.id)).toEqual(['2003', '2004']);
      expect(page1Body.meta?.total_count).toBe(4);
      expect(typeof page1Body.meta?.next_cursor).toBe('string');

      const cursorCountPage2 = await request(server.app).get(
        `/posts?sort=id&limit=2&count=true&after=${encodeURIComponent(String(page1Body.meta?.next_cursor))}`,
      );
      expect(cursorCountPage2.status).toBe(200);
      const page2Body = cursorCountPage2.body as ListResponse;
      expect(page2Body.data.map((p) => p.id)).toEqual([
        '9007199254740993',
        '9007199254740995',
      ]);
      expect(page2Body.meta?.total_count).toBe(4);
      expect(page2Body.meta?.next_cursor).toBeNull();

      // count=false omits meta.total_count while still returning auto meta.next_cursor
      const countFalseRes = await request(server.app).get('/posts?limit=2&count=false');
      expect(countFalseRes.status).toBe(200);
      const countFalseBody = countFalseRes.body as ListResponse;
      expect(countFalseBody.data).toHaveLength(2);
      expect(countFalseBody.meta?.total_count).toBeUndefined();
      expect(typeof countFalseBody.meta?.next_cursor).toBe('string');

      // Invalid count value, duplicate count params, and legacy removed query params return 400 BAD_REQUEST
      const badQueryUrls = [
        '/posts?count=invalid',
        '/posts?count=true&count=false',
        '/posts?fields=id',
        `/posts?deep=${encodeURIComponent('{}')}`,
        '/posts?meta=total_count',
      ];
      for (const badUrl of badQueryUrls) {
        const badRes = await request(server.app).get(badUrl);
        expect(badRes.status).toBe(400);
        expect((badRes.body as ApiErrorResponse).error.code).toBe('BAD_REQUEST');
      }
    });

    it('walks 75 rows with mixed nullable scores via sort=-score,title&limit=11 without duplicates or gaps', async () => {
      const scorePool: Array<number | null> = [null, 10, 20, 20, 30];
      const titlePool = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Beta'];

      const valuesSql: string[] = [];
      const params: unknown[] = [];
      for (let i = 0; i < 75; i += 1) {
        const score = scorePool[i % scorePool.length] ?? null;
        // Deliberately repeat (score, title) pairs so PK tiebreaker (id ASC) is exercised too
        const baseTitle = defined(titlePool[Math.floor(i / 5) % titlePool.length]);
        const title = `${baseTitle}-${String(i % 4)}`;
        const status = i % 2 === 0 ? 'published' : 'draft';
        const baseIdx = i * 3;
        valuesSql.push(`($${baseIdx + 1}, $${baseIdx + 2}, $${baseIdx + 3})`);
        params.push(title, status, score);
      }

      await pg.pool.query(
        `INSERT INTO posts (title, status, score) VALUES ${valuesSql.join(', ')}`,
        params,
      );

      const expectedFullRes = await request(server.app).get(
        '/posts?sort=-score,title&limit=100&select=id,title,score',
      );
      expect(expectedFullRes.status).toBe(200);
      const expectedRows = (expectedFullRes.body as ListResponse).data;
      expect(expectedRows).toHaveLength(75);
      // Verify NULLS FIRST on DESC score
      expect(expectedRows[0]?.score).toBeNull();
      expect(expectedRows[74]?.score).toBe(10);

      const walkedRows: Array<Record<string, unknown>> = [];
      let cursor: string | null | undefined = undefined;
      let pageCount = 0;
      let hasMorePages = true;

      while (hasMorePages) {
        const cursorQuery = cursor ? `&after=${encodeURIComponent(cursor)}` : '';
        const pageRes = await request(server.app).get(
          `/posts?sort=-score,title&limit=11&select=id,title,score${cursorQuery}`,
        );
        expect(pageRes.status).toBe(200);

        const pageBody = pageRes.body as ListResponse;
        walkedRows.push(...pageBody.data);
        pageCount += 1;

        cursor = pageBody.meta?.next_cursor;
        if (cursor === null) {
          hasMorePages = false;
        } else {
          expect(typeof cursor).toBe('string');
          expect(pageCount).toBeLessThanOrEqual(10);
        }
      }

      expect(pageCount).toBe(7); // 6 pages of 11 + final page of 9 = 75
      expect(walkedRows).toHaveLength(75);
      expect(walkedRows).toEqual(expectedRows);

      const uniqueIds = new Set(walkedRows.map((r) => r.id));
      expect(uniqueIds.size).toBe(75);
    });

    it('rejects tampered cursors, wrong-table cursors, and wrong-sort cursors with 400 INVALID_CURSOR', async () => {
      await seedRelationalDataset();

      const firstPage = await request(server.app).get('/posts?sort=-views,title&limit=2');
      expect(firstPage.status).toBe(200);
      const validCursor = (firstPage.body as ListResponse).meta?.next_cursor;
      expect(typeof validCursor).toBe('string');
      if (typeof validCursor !== 'string') {
        throw new Error('Expected string next_cursor');
      }

      // 1. Tampered signature
      const flippedChar = validCursor.endsWith('a') ? 'b' : 'a';
      const tamperedCursor = `${validCursor.slice(0, -1)}${flippedChar}`;
      const tamperedRes = await request(server.app).get(
        `/posts?sort=-views,title&limit=2&after=${encodeURIComponent(tamperedCursor)}`,
      );
      expect(tamperedRes.status).toBe(400);
      expect((tamperedRes.body as ApiErrorResponse).error.code).toBe('INVALID_CURSOR');

      // 2. Wrong table
      const wrongTableRes = await request(server.app).get(
        `/authors?limit=2&after=${encodeURIComponent(validCursor)}`,
      );
      expect(wrongTableRes.status).toBe(400);
      expect((wrongTableRes.body as ApiErrorResponse).error.code).toBe('INVALID_CURSOR');

      // 3. Wrong sort order
      const wrongSortRes = await request(server.app).get(
        `/posts?sort=views,title&limit=2&after=${encodeURIComponent(validCursor)}`,
      );
      expect(wrongSortRes.status).toBe(400);
      expect((wrongSortRes.body as ApiErrorResponse).error.code).toBe('INVALID_CURSOR');
    });

    it('seeks near row 4,900 in a 5,000-row indexed table accurately in < 100ms', async () => {
      await pg.pool.query(`
        INSERT INTO bulk_cursor_items (id, sort_num, label)
        SELECT g, ((g - 1) / 2)::int, 'item-' || g
        FROM generate_series(1, 5000) AS g;
        ANALYZE bulk_cursor_items;
      `);

      // Obtain an authentic server-signed cursor right at row 4,900
      const seedCursorRes = await request(server.app).get(
        `/bulk_cursor_items?filter=${encodeURIComponent(JSON.stringify({ id: { _greaterThanOrEquals: '4900' } }))}&sort=sort_num,id&limit=1`,
      );
      expect(seedCursorRes.status).toBe(200);
      const deepCursor = (seedCursorRes.body as ListResponse).meta?.next_cursor;
      expect(typeof deepCursor).toBe('string');
      if (typeof deepCursor !== 'string') {
        throw new Error('Expected string next_cursor');
      }

      const started = performance.now();
      const seekRes = await request(server.app).get(
        `/bulk_cursor_items?sort=sort_num,id&limit=20&after=${encodeURIComponent(deepCursor)}`,
      );
      const elapsedMs = performance.now() - started;

      expect(seekRes.status).toBe(200);
      expect(elapsedMs).toBeLessThan(100);

      const rows = (seekRes.body as ListResponse).data;
      expect(rows).toHaveLength(20);
      expect(rows[0]?.id).toBe('4901');
      expect(rows[19]?.id).toBe('4920');
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Aggregates & Request Limits
  // ---------------------------------------------------------------------------
  describe('6. Aggregates & Request Limits', () => {
    it('computes count, sum, max, and min grouped by scalar field and by M2O relation field', async () => {
      await seedRelationalDataset();

      const aggSpec = JSON.stringify({
        count: ['*'],
        sum: ['views'],
        max: ['views'],
        min: ['views'],
      });

      const byStatusRes = await request(server.app).get(
        `/posts?aggregate=${encodeURIComponent(aggSpec)}&groupBy=status`,
      );
      expect(byStatusRes.status).toBe(200);
      expect((byStatusRes.body as ListResponse).data).toEqual([
        {
          status: 'draft',
          count: { '*': 2 },
          sum: { views: 20 },
          min: { views: 5 },
          max: { views: 15 },
        },
        {
          status: 'published',
          count: { '*': 2 },
          sum: { views: 420 },
          min: { views: 120 },
          max: { views: 300 },
        },
      ]);

      // GroupBy across M2O relation (author.name) and 2-hop M2O (author.org.country)
      const byAuthorRes = await request(server.app).get(
        `/posts?aggregate=${encodeURIComponent(aggSpec)}&groupBy=author.name,author.org.country`,
      );
      expect(byAuthorRes.status).toBe(200);
      expect((byAuthorRes.body as ListResponse).data).toEqual([
        {
          'author.name': 'Ada Lovelace',
          'author.org.country': 'US',
          count: { '*': 2 },
          sum: { views: 135 },
          min: { views: 15 },
          max: { views: 120 },
        },
        {
          'author.name': 'Linus Torvalds',
          'author.org.country': 'SE',
          count: { '*': 1 },
          sum: { views: 300 },
          min: { views: 300 },
          max: { views: 300 },
        },
        {
          'author.name': null,
          'author.org.country': null,
          count: { '*': 1 },
          sum: { views: 5 },
          min: { views: 5 },
          max: { views: 5 },
        },
      ]);
    });

    it('returns 400 LIMIT_EXCEEDED when limit > maxPageLimit, nesting > maxNestingDepth, or columns > maxColumnsPerRequest', async () => {
      const strictServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          bootstrapOpenAccess: true,
          enableSystemTables: false,
          logRequests: false,
          maxPageLimit: 5,
          maxNestingDepth: 2,
          maxColumnsPerRequest: 4,
        },
      });

      try {
        const pageLimitRes = await request(strictServer.app).get('/posts?limit=6');
        expect(pageLimitRes.status).toBe(400);
        expect((pageLimitRes.body as ApiErrorResponse).error.code).toBe('LIMIT_EXCEEDED');

        // Depth 3 (authors -> posts -> comments) exceeds maxNestingDepth: 2
        const depthRes = await request(strictServer.app).get(
          '/organizations?select=id,authors.posts.comments.id',
        );
        expect(depthRes.status).toBe(400);
        expect((depthRes.body as ApiErrorResponse).error.code).toBe('LIMIT_EXCEEDED');

        // 5 scalar columns exceeds maxColumnsPerRequest: 4
        const fieldsRes = await request(strictServer.app).get(
          '/posts?select=id,author_id,title,status,views',
        );
        expect(fieldsRes.status).toBe(400);
        expect((fieldsRes.body as ApiErrorResponse).error.code).toBe('LIMIT_EXCEEDED');
      } finally {
        await strictServer.stop();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Transactional Batch Writes, Concurrent Writers & Live Schema Refresh
  // ---------------------------------------------------------------------------
  describe('7. Transactional Batch Writes, Concurrent Writers & Live Schema Refresh', () => {
    it('executes a 5-step batch with $ref bindings and emits all 5 events to ServerPlugin.onAfterWrite', async () => {
      const batchRes = await request(server.app)
        .post('/system/batch')
        .send({
          operations: [
            {
              action: 'create',
              table: 'organizations',
              data: { id: '7100', name: 'Batch Systems', country: 'DE' },
            },
            {
              action: 'create',
              table: 'authors',
              data: {
                id: '7200',
                org_id: { $ref: 'steps[0].id' },
                name: 'Batch Author',
                email: 'batch.author@example.de',
              },
            },
            {
              action: 'create',
              table: 'posts',
              data: {
                author_id: { $ref: 'steps[1].id' },
                title: 'First Batch Post',
                status: 'draft',
                views: 1,
              },
            },
            {
              action: 'create',
              table: 'posts',
              data: {
                author_id: { $ref: 'steps[1].id' },
                title: 'Second Batch Post',
                status: 'published',
                views: 25,
              },
            },
            {
              action: 'update',
              table: 'posts',
              id: { $ref: 'steps[2].id' },
              data: {
                status: 'published',
                title: 'First Batch Post (Published)',
                views: 50,
              },
            },
          ],
        });

      expect(batchRes.status).toBe(200);
      const stepOutputs = (batchRes.body as ListResponse).data;
      expect(stepOutputs).toHaveLength(5);
      expect(stepOutputs[0]?.id).toBe('7100');
      expect(stepOutputs[1]?.org_id).toBe('7100');
      expect(stepOutputs[2]?.author_id).toBe('7200');
      expect(stepOutputs[3]?.author_id).toBe('7200');
      expect(stepOutputs[4]).toMatchObject({
        id: stepOutputs[2]?.id,
        status: 'published',
        title: 'First Batch Post (Published)',
        views: 50,
      });

      expect(writeEventBatches).toHaveLength(1);
      const emitted = defined(writeEventBatches[0]);
      expect(emitted).toHaveLength(5);
      expect(emitted.map((e) => `${e.table}:${e.action}`)).toEqual([
        'organizations:create',
        'authors:create',
        'posts:create',
        'posts:create',
        'posts:update',
      ]);
    });

    it('executes POST /system/batch with a filter-based delete on composite-PK post_tags using $ref', async () => {
      await request(server.app).post('/tags').send({
        id: '10',
        slug: 'keep-tag',
        label: 'Keep Tag',
      });
      await request(server.app).post('/tags').send({
        id: '20',
        slug: 'remove-tag',
        label: 'Remove Tag',
      });
      writeEventBatches.length = 0;

      const batchRes = await request(server.app)
        .post('/system/batch')
        .send({
          operations: [
            {
              action: 'create',
              table: 'posts',
              data: {
                title: 'Batch Junction Cleanup Post',
                status: 'published',
              },
            },
            {
              action: 'create',
              table: 'post_tags',
              data: {
                post_id: { $ref: 'steps[0].id' },
                tag_id: 10,
              },
            },
            {
              action: 'create',
              table: 'post_tags',
              data: {
                post_id: { $ref: 'steps[0].id' },
                tag_id: 20,
              },
            },
            {
              action: 'delete',
              table: 'post_tags',
              filter: {
                post_id: { _equals: { $ref: 'steps[0].id' } },
                tag_id: { _equals: 20 },
              },
            },
          ],
        });

      expect(batchRes.status).toBe(200);
      const stepOutputs = (batchRes.body as ListResponse).data;
      expect(stepOutputs).toHaveLength(4);

      const createdPostId = String(stepOutputs[0]?.id);
      expect(stepOutputs[3]).toEqual({
        deleted_count: 1,
        records: [{ post_id: createdPostId, tag_id: '20' }],
      });

      expect(writeEventBatches).toHaveLength(1);
      expect(defined(writeEventBatches[0]).map((e) => `${e.table}:${e.action}`)).toEqual([
        'posts:create',
        'post_tags:create',
        'post_tags:create',
        'post_tags:delete',
      ]);

      const verifyPostRes = await request(server.app).get(
        `/posts/${createdPostId}?select=id,tags.id,tags.slug`,
      );
      expect(verifyPostRes.status).toBe(200);
      expect((verifyPostRes.body as SingleResponse).data).toEqual({
        id: createdPostId,
        tags: [{ id: '10', slug: 'keep-tag' }],
      });
    });

    it('rolls back steps 0 and 1 atomically when step 3 (stepIndex: 2) violates a constraint', async () => {
      const failedBatch = await request(server.app)
        .post('/system/batch')
        .send({
          operations: [
            {
              action: 'create',
              table: 'organizations',
              data: { id: '9100', name: 'Rollback Org', country: 'JP' },
            },
            {
              action: 'create',
              table: 'authors',
              data: {
                id: '9200',
                org_id: { $ref: 'steps[0].id' },
                name: 'Rollback Author',
                email: 'rollback@example.jp',
              },
            },
            {
              action: 'create',
              table: 'posts',
              data: {
                author_id: { $ref: 'steps[1].id' },
                title: 'Invalid Check Status',
                status: 'not_a_valid_status',
              },
            },
            {
              action: 'create',
              table: 'posts',
              data: {
                author_id: { $ref: 'steps[1].id' },
                title: 'Never Reached Step',
                status: 'draft',
              },
            },
          ],
        });

      expect(failedBatch.status).toBe(422);
      const errBody = failedBatch.body as ApiErrorResponse;
      expect(errBody.error.code).toBe('VALIDATION_ERROR');
      expect(errBody.error.details?.stepIndex).toBe(2);

      // Verify zero rows persisted from steps 0, 1, 2, or 3 and no plugin hook fired
      expect(writeEventBatches).toHaveLength(0);

      const orgsRes = await request(server.app).get('/organizations');
      expect((orgsRes.body as ListResponse).data).toHaveLength(0);

      const authorsRes = await request(server.app).get('/authors');
      expect((authorsRes.body as ListResponse).data).toHaveLength(0);

      const postsRes = await request(server.app).get('/posts');
      expect((postsRes.body as ListResponse).data).toHaveLength(0);
    });

    it('handles 20 concurrent POST /comments and 10 concurrent PATCH requests cleanly with zero errors', async () => {
      await seedRelationalDataset();

      const commentPromises = Array.from({ length: 20 }, (_, idx) =>
        request(server.app)
          .post('/comments')
          .send({
            post_id: '2003',
            body: `Concurrent comment #${idx + 1}`,
            approved: true,
          }),
      );

      const patchPromises = Array.from({ length: 10 }, (_, idx) =>
        request(server.app)
          .patch('/posts/2004')
          .send({
            views: 100 + idx,
          }),
      );

      const [commentResponses, patchResponses] = await Promise.all([
        Promise.all(commentPromises),
        Promise.all(patchPromises),
      ]);

      for (const res of commentResponses) {
        expect(res.status).toBe(201);
      }
      for (const res of patchResponses) {
        expect(res.status).toBe(200);
      }

      const createdIds = new Set(
        commentResponses.map((r) => String((r.body as SingleResponse).data.id)),
      );
      expect(createdIds.size).toBe(20);

      const persistedComments = await request(server.app).get(
        `/comments?filter=${encodeURIComponent(JSON.stringify({ post_id: { _equals: '2003' } }))}&limit=50`,
      );
      expect(persistedComments.status).toBe(200);
      // 1 seeded comment on post 2003 + 20 concurrent inserts = 21
      expect((persistedComments.body as ListResponse).data).toHaveLength(21);
    });

    it('refreshes schema live after CREATE TABLE, surfaces MISSING_FK_INDEX warning, updates OpenAPI, and serves new CRUD routes immediately', async () => {
      await seedRelationalDataset();

      // Before DDL: table route is 404 and absent from OpenAPI
      const beforeGet = await request(server.app).get('/live_added_tasks');
      expect(beforeGet.status).toBe(404);

      const beforeSpec = await request(server.app).get('/system/openapi.json');
      expect(beforeSpec.status).toBe(200);
      const beforePaths = (beforeSpec.body as { paths: Record<string, unknown> }).paths;
      expect(beforePaths['/live_added_tasks']).toBeUndefined();

      await pg.pool.query(`
        CREATE TABLE live_added_tasks (
          id bigserial PRIMARY KEY,
          task text NOT NULL,
          unindexed_author_id bigint REFERENCES authors(id)
        );
      `);

      const refreshRes = await request(server.app).post('/system/schema/refresh');
      expect(refreshRes.status).toBe(200);
      const refreshData = (
        refreshRes.body as SingleResponse<{
          refreshed_at: string;
          table_count: number;
          warnings: Array<{
            code: string;
            table: string;
            columns: string[];
            referencedTable?: string;
          }>;
        }>
      ).data;

      const fkWarning = refreshData.warnings.find(
        (w) =>
          w.code === 'MISSING_FK_INDEX' &&
          w.table === 'live_added_tasks' &&
          w.columns.includes('unindexed_author_id'),
      );
      expect(fkWarning).toBeDefined();
      expect(fkWarning?.referencedTable).toBe('authors');

      // OpenAPI document now includes /live_added_tasks and /live_added_tasks/{id}
      const afterSpec = await request(server.app).get('/system/openapi.json');
      expect(afterSpec.status).toBe(200);
      const specBody = afterSpec.body as {
        openapi: string;
        paths: Record<string, unknown>;
      };
      expect(specBody.openapi).toBe('3.1.0');
      expect(specBody.paths['/live_added_tasks']).toBeDefined();
      expect(specBody.paths['/live_added_tasks/{id}']).toBeDefined();

      // Immediate CRUD + M2O relation query on newly discovered table
      const createTaskRes = await request(server.app).post('/live_added_tasks').send({
        task: 'Ship real-time OpenAPI sync',
        unindexed_author_id: '9007199254740993',
      });
      expect(createTaskRes.status).toBe(201);
      expect((createTaskRes.body as SingleResponse).data).toMatchObject({
        task: 'Ship real-time OpenAPI sync',
        unindexed_author_id: '9007199254740993',
      });

      const listTasksRes = await request(server.app).get(
        '/live_added_tasks?select=id,task,unindexed_author.name',
      );
      expect(listTasksRes.status).toBe(200);
      const tasks = (listTasksRes.body as ListResponse).data;
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({
        task: 'Ship real-time OpenAPI sync',
        unindexed_author: { name: 'Ada Lovelace' },
      });
    });
  });
});
