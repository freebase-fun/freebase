import { performance } from 'node:perf_hooks';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createFreebaseServer,
  hashPassword,
  loadServerConfig,
  type FreebaseServerInstance,
  type ServerPlugin,
  type WriteLifecycleEvent,
} from '../index.js';

interface ApiItemResponse<T = Record<string, unknown>> {
  data: T;
}

interface ApiListResponse<T = Record<string, unknown>> {
  data: T[];
  meta?: Record<string, unknown>;
}

interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

interface LoginPayload {
  access_token: string;
  refresh_token: string;
  user: {
    id: string;
    email: string;
    kind: string;
    is_admin: boolean;
  };
}

interface StringIdRecord {
  id: string;
  [key: string]: unknown;
}

interface IdRecord {
  id: string | number;
  [key: string]: unknown;
}

function readBody<T>(res: { body: T }): T {
  return res.body;
}

describe('Security & Cleanup Hardening End-to-End Integration', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;

  let adminAccessToken = '';
  let adminUserId = '';

  let bobAccessToken = '';
  let bobId = '';

  const afterWriteEvents: WriteLifecycleEvent[] = [];

  const auditPlugin: ServerPlugin = {
    name: 'security-hardening-audit-plugin',
    onAfterWrite(events) {
      afterWriteEvents.push(...events);
    },
  };

  async function resetPoliciesAndProjectData(): Promise<void> {
    await pg.pool.query(`
      DELETE FROM system_role_policies;
      DELETE FROM system_user_policies;
      DELETE FROM system_user_roles;
      DELETE FROM system_roles;
      DELETE FROM system_policies;
      TRUNCATE audit_events_nopk, project_tags, tags, tasks, projects RESTART IDENTITY CASCADE;
    `);
  }

  beforeAll(async () => {
    pg = await startTestPostgres();

    server = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        databasePoolMax: 2,
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: 'boss@example.com',
        adminPassword: 'super-secret-password',
        emailTransport: 'log',
        logRequests: false,
      },
      plugins: [auditPlugin],
    });

    await pg.pool.query(`
      CREATE TABLE projects (
        id bigserial PRIMARY KEY,
        name text,
        title text,
        status text NOT NULL DEFAULT 'draft',
        pinned boolean NOT NULL DEFAULT false,
        internal_budget integer,
        owner_id uuid REFERENCES system_users(id) ON DELETE SET NULL,
        owner_user_id uuid
      );

      CREATE INDEX idx_projects_owner_id ON projects (owner_id);

      CREATE TABLE tasks (
        id bigserial PRIMARY KEY,
        project_id bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title text NOT NULL
      );

      CREATE INDEX idx_tasks_project_id ON tasks (project_id);

      CREATE TABLE tags (
        id bigserial PRIMARY KEY,
        name text NOT NULL
      );

      CREATE TABLE project_tags (
        id bigserial PRIMARY KEY,
        project_id bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        tag_id bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_project_tags_project_id ON project_tags (project_id);
      CREATE INDEX idx_project_tags_tag_id ON project_tags (tag_id);

      CREATE VIEW readonly_projects_view AS
        SELECT id, name, title, status FROM projects;

      CREATE TABLE audit_events_nopk (
        event_type text NOT NULL,
        payload jsonb NOT NULL
      );
    `);

    await server.refreshSchema();

    const adminLoginRes = await request(server.app).post('/system/login').send({
      email: 'boss@example.com',
      password: 'super-secret-password',
    });
    expect(adminLoginRes.status).toBe(200);
    const adminLoginData = readBody<ApiItemResponse<LoginPayload>>(adminLoginRes).data;
    adminAccessToken = adminLoginData.access_token;
    adminUserId = adminLoginData.user.id;

    const bobPasswordHash = await hashPassword('bob-hardening-password');
    const createBobRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'bob@example.com',
        password_hash: bobPasswordHash,
        kind: 'human',
        is_admin: false,
        status: 'active',
      });
    expect(createBobRes.status).toBe(201);
    bobId = readBody<ApiItemResponse<StringIdRecord>>(createBobRes).data.id;

    const bobLoginRes = await request(server.app).post('/system/login').send({
      email: 'bob@example.com',
      password: 'bob-hardening-password',
    });
    expect(bobLoginRes.status).toBe(200);
    bobAccessToken =
      readBody<ApiItemResponse<LoginPayload>>(bobLoginRes).data.access_token;
  });

  afterAll(async () => {
    try {
      await (server as FreebaseServerInstance | undefined)?.stop();
    } finally {
      await (pg as TestPostgresInstance | undefined)?.stop();
    }
  });

  describe('1. Pool Re-Entrancy Under Tiny Pool (databasePoolMax: 2)', () => {
    let seedProjectIds: string[] = [];

    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      expect(server.config.databasePoolMax).toBe(2);
      expect(server.config.enableSystemTables).toBe(true);
      expect(server.config.bootstrapOpenAccess).toBe(false);

      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-projects-and-tasks-crud',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'name', 'title', 'status', 'owner_user_id'],
            },
            {
              table: 'projects',
              action: 'create',
              columns: ['name', 'title', 'status', 'owner_user_id'],
            },
            {
              table: 'projects',
              action: 'update',
              columns: ['name', 'title', 'status'],
            },
            {
              table: 'tasks',
              action: 'read',
              columns: ['id', 'project_id', 'title'],
            },
            {
              table: 'tasks',
              action: 'create',
              columns: ['project_id', 'title'],
            },
            {
              table: 'tasks',
              action: 'update',
              columns: ['title'],
            },
          ],
        });
      expect(policyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(policyRes).data.id,
        });
      expect(grantRes.status).toBe(201);

      seedProjectIds = [];
      for (let i = 1; i <= 4; i += 1) {
        const projRes = await request(server.app)
          .post('/projects')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            name: `Seed Project ${i}`,
            title: `Seed Title ${i}`,
            status: 'published',
            owner_user_id: bobId,
          });
        expect(projRes.status).toBe(201);
        const projectId = String(readBody<ApiItemResponse<IdRecord>>(projRes).data.id);
        seedProjectIds.push(projectId);

        const taskRes = await request(server.app)
          .post('/tasks')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            project_id: projectId,
            title: `Seed Task for Project ${i}`,
          });
        expect(taskRes.status).toBe(201);
      }
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('completes 15 concurrent non-admin CRUD, batch, and nested GET requests cleanly (< 3s) without pool deadlock', async () => {
      const startedAt = performance.now();

      const concurrentSpecs = [
        // 4x POST /projects -> 201
        ...[1, 2, 3, 4].map((idx) => ({
          expectedStatus: 201,
          run: () =>
            request(server.app)
              .post('/projects')
              .set('Authorization', `Bearer ${bobAccessToken}`)
              .send({
                name: `Concurrent Created Project ${idx}`,
                title: `Created Title ${idx}`,
                status: 'draft',
                owner_user_id: bobId,
              }),
        })),
        // 4x PATCH /projects/:id -> 200
        ...seedProjectIds.map((projectId, idx) => ({
          expectedStatus: 200,
          run: () =>
            request(server.app)
              .patch(`/projects/${projectId}`)
              .set('Authorization', `Bearer ${bobAccessToken}`)
              .send({
                name: `Patched Seed Project ${idx + 1}`,
              }),
        })),
        // 3x POST /system/batch (create project + linked task via $ref) -> 200
        ...[1, 2, 3].map((idx) => ({
          expectedStatus: 200,
          run: () =>
            request(server.app)
              .post('/system/batch')
              .set('Authorization', `Bearer ${bobAccessToken}`)
              .send({
                operations: [
                  {
                    action: 'create',
                    table: 'projects',
                    data: {
                      name: `Batch Project ${idx}`,
                      title: `Batch Title ${idx}`,
                      status: 'draft',
                      owner_user_id: bobId,
                    },
                  },
                  {
                    action: 'create',
                    table: 'tasks',
                    data: {
                      project_id: { $ref: 'steps[0].id' },
                      title: `Batch Linked Task ${idx}`,
                    },
                  },
                ],
              }),
        })),
        // 4x nested GET /projects?select=id,name,tasks.id,tasks.title -> 200
        ...[1, 2, 3, 4].map(() => ({
          expectedStatus: 200,
          run: () =>
            request(server.app)
              .get('/projects')
              .query({ select: 'id,name,tasks.id,tasks.title' })
              .set('Authorization', `Bearer ${bobAccessToken}`),
        })),
      ];

      expect(concurrentSpecs).toHaveLength(15);

      const responses = await Promise.all(concurrentSpecs.map((spec) => spec.run()));
      const elapsedMs = performance.now() - startedAt;

      expect(elapsedMs).toBeLessThan(3000);

      responses.forEach((res, idx) => {
        const spec = concurrentSpecs[idx];
        expect(spec).toBeDefined();
        expect(res.status).toBe(spec?.expectedStatus);
      });

      // Verify nested GET responses include tasks arrays cleanly
      for (const getIdx of [11, 12, 13, 14]) {
        const getRes = responses[getIdx];
        expect(getRes).toBeDefined();
        if (!getRes) {
          throw new Error(`Missing response at index ${getIdx}`);
        }
        const bodyData = readBody<
          ApiListResponse<{
            id: string;
            name: string;
            tasks: Array<{ id: string; title: string }>;
          }>
        >(getRes).data;
        expect(Array.isArray(bodyData)).toBe(true);
        expect(bodyData.length).toBeGreaterThanOrEqual(4);
        expect(Array.isArray(bodyData[0]?.tasks)).toBe(true);
      }
    });
  });

  describe('2. system_users.password_hash Complete Redaction', () => {
    beforeAll(async () => {
      await resetPoliciesAndProjectData();
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('omits password_hash on Admin GET /system/users and GET /system/users/:id even when stored in Postgres', async () => {
      const rawCheck = await pg.pool.query<{ password_hash: string | null }>(
        `SELECT password_hash FROM system_users WHERE id = $1::uuid`,
        [adminUserId],
      );
      expect(rawCheck.rows[0]?.password_hash).toBeTruthy();

      const listRes = await request(server.app)
        .get('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(listRes.status).toBe(200);
      const users = readBody<ApiListResponse>(listRes).data;
      expect(users.length).toBeGreaterThanOrEqual(2);
      for (const user of users) {
        expect(user).not.toHaveProperty('password_hash');
        expect(typeof user.id).toBe('string');
      }

      const byIdRes = await request(server.app)
        .get(`/system/users/${adminUserId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(byIdRes.status).toBe(200);
      const adminUser = readBody<ApiItemResponse<StringIdRecord>>(byIdRes).data;
      expect(adminUser.id).toBe(adminUserId);
      expect(adminUser).not.toHaveProperty('password_hash');
    });

    it('rejects explicit select, filter, and sort referencing password_hash with 400 UNKNOWN_COLUMN even for Admin', async () => {
      const fieldsRes = await request(server.app)
        .get('/system/users')
        .query({ select: 'id,password_hash' })
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(fieldsRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(fieldsRes).error.code).toBe('UNKNOWN_COLUMN');

      const filterRes = await request(server.app)
        .get('/system/users')
        .query({
          filter: JSON.stringify({
            password_hash: { _startsWith: 'scrypt$' },
          }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(filterRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(filterRes).error.code).toBe('UNKNOWN_COLUMN');

      const sortRes = await request(server.app)
        .get('/system/users')
        .query({ sort: 'password_hash' })
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(sortRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(sortRes).error.code).toBe('UNKNOWN_COLUMN');
    });

    it('accepts password_hash on POST /system/users (201) while redacting it from res.body.data and ServerPlugin.onAfterWrite', async () => {
      afterWriteEvents.length = 0;

      const redactPasswordHash = await hashPassword('redact-check-secret');
      const createRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'test-redact@example.com',
          password_hash: redactPasswordHash,
          kind: 'human',
          is_admin: false,
          status: 'active',
        });

      expect(createRes.status).toBe(201);
      const createdUser = readBody<ApiItemResponse<StringIdRecord>>(createRes).data;
      expect(createdUser).toMatchObject({
        email: 'test-redact@example.com',
        kind: 'human',
        is_admin: false,
        status: 'active',
      });
      expect(createdUser).not.toHaveProperty('password_hash');

      const createdId = createdUser.id;

      // Confirm hash was genuinely persisted in Postgres
      const dbUser = await pg.pool.query<{ password_hash: string | null }>(
        `SELECT password_hash FROM system_users WHERE id = $1::uuid`,
        [createdId],
      );
      expect(dbUser.rows[0]?.password_hash).toBe(redactPasswordHash);

      // Confirm ServerPlugin.onAfterWrite received the create event WITHOUT password_hash
      const matchingEvents = afterWriteEvents.filter(
        (ev) => ev.table === 'system_users' && ev.record.id === createdId,
      );
      expect(matchingEvents).toHaveLength(1);
      const createdEvent = matchingEvents[0];
      expect(createdEvent).toBeDefined();
      expect(createdEvent?.action).toBe('create');
      expect(createdEvent?.record.email).toBe('test-redact@example.com');
      expect(createdEvent?.record).not.toHaveProperty('password_hash');
    });

    it('omits password_hash on nested relation reads (projects.owner_id -> system_users.id via GET /projects?select=id,owner.*)', async () => {
      const createProjRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Owned Project',
          title: 'Admin Owned Project',
          status: 'published',
          owner_id: adminUserId,
        });
      expect(createProjRes.status).toBe(201);
      const projId = String(readBody<ApiItemResponse<IdRecord>>(createProjRes).data.id);

      const nestedRes = await request(server.app)
        .get('/projects')
        .query({ select: 'id,owner.*' })
        .set('Authorization', `Bearer ${adminAccessToken}`);

      expect(nestedRes.status).toBe(200);
      const rows = readBody<
        ApiListResponse<{
          id: string;
          owner: Record<string, unknown> | null;
        }>
      >(nestedRes).data;
      const target = rows.find((r) => r.id === projId);
      expect(target).toBeDefined();
      expect(target?.owner).toMatchObject({
        id: adminUserId,
        email: 'boss@example.com',
        is_admin: true,
      });
      expect(target?.owner).not.toHaveProperty('password_hash');

      // Explicit nested selection of owner.password_hash also returns 400 UNKNOWN_COLUMN
      const explicitNestedHashRes = await request(server.app)
        .get('/projects')
        .query({ select: 'id,owner.password_hash' })
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(explicitNestedHashRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(explicitNestedHashRes).error.code).toBe(
        'UNKNOWN_COLUMN',
      );
    });
  });

  describe('3. Anonymous $USER_ID Never Matches NULL Rows', () => {
    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      // Seed rows with owner_user_id IS NULL and owner_user_id = bobId
      const nullOwnerRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Unowned Orphan Project',
          title: 'Orphan Project With NULL Owner',
          status: 'published',
          owner_user_id: null,
        });
      expect(nullOwnerRes.status).toBe(201);

      const bobOwnedRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Bob Owned Project',
          title: 'Project Owned By Bob',
          status: 'published',
          owner_user_id: bobId,
        });
      expect(bobOwnedRes.status).toBe(201);

      // Attach policy to 'public' role with rowFilter: { owner_user_id: { _equals: '$USER_ID' } }
      const publicRoleRes = await request(server.app)
        .post('/system/roles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'public',
          description: 'Public anonymous and baseline access',
        });
      expect(publicRoleRes.status).toBe(201);

      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'public-own-projects-only',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'name', 'title', 'owner_user_id'],
              rowFilter: { owner_user_id: { _equals: '$USER_ID' } },
            },
          ],
        });
      expect(policyRes.status).toBe(201);

      const linkRes = await request(server.app)
        .post('/system/role_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          role_id: readBody<ApiItemResponse<StringIdRecord>>(publicRoleRes).data.id,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(policyRes).data.id,
        });
      expect(linkRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('returns [] (0 rows) for unauthenticated GET /projects and never matches owner_user_id IS NULL rows', async () => {
      const anonRes = await request(server.app).get('/projects');
      expect(anonRes.status).toBe(200);
      expect(readBody<ApiListResponse>(anonRes).data).toEqual([]);

      // Sanity check: authenticated Bob only sees his own row (and still never sees NULL row)
      const bobRes = await request(server.app)
        .get('/projects')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bobRes.status).toBe(200);
      const bobProjects =
        readBody<ApiListResponse<{ owner_user_id: string | null }>>(bobRes).data;
      expect(bobProjects).toHaveLength(1);
      expect(bobProjects[0]?.owner_user_id).toBe(bobId);
    });
  });

  describe('4. Cross-Policy Privilege Escalation Blocked (Reads & Writes)', () => {
    let otherPublishedProjectId = '';
    let bobPublishedProjectId = '';
    let bobDraftProjectId = '';

    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      // Seed projects:
      // 1) Someone else's (Admin's) published project with sensitive internal_budget
      const otherPubRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Admin Flagship',
          title: 'Admin Published Project',
          status: 'published',
          pinned: false,
          internal_budget: 950000,
          owner_user_id: adminUserId,
        });
      expect(otherPubRes.status).toBe(201);
      otherPublishedProjectId = String(
        readBody<ApiItemResponse<IdRecord>>(otherPubRes).data.id,
      );

      // 2) Bob's already-published project with Bob's internal_budget
      const bobPubRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Bob Published Launch',
          title: 'Bob Published Project',
          status: 'published',
          pinned: false,
          internal_budget: 42000,
          owner_user_id: bobId,
        });
      expect(bobPubRes.status).toBe(201);
      bobPublishedProjectId = String(
        readBody<ApiItemResponse<IdRecord>>(bobPubRes).data.id,
      );

      // 3) Bob's draft project with Bob's internal_budget
      const bobDraftRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Bob Secret Draft',
          title: 'Bob Draft Project',
          status: 'draft',
          pinned: false,
          internal_budget: 18500,
          owner_user_id: bobId,
        });
      expect(bobDraftRes.status).toBe(201);
      bobDraftProjectId = String(
        readBody<ApiItemResponse<IdRecord>>(bobDraftRes).data.id,
      );

      // Update Policy A: columns ['pinned'], rowFilter status='published', checkFilter null
      const policyARes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'policy-a-pin-published',
          rules: [
            {
              table: 'projects',
              action: 'update',
              columns: ['pinned'],
              rowFilter: { status: { _equals: 'published' } },
              checkFilter: null,
            },
          ],
        });
      expect(policyARes.status).toBe(201);

      // Update Policy B: columns ['title'], rowFilter owner_user_id=$USER_ID, checkFilter status='draft'
      const policyBRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'policy-b-edit-own-draft-title',
          rules: [
            {
              table: 'projects',
              action: 'update',
              columns: ['title'],
              rowFilter: { owner_user_id: { _equals: '$USER_ID' } },
              checkFilter: { status: { _equals: 'draft' } },
            },
          ],
        });
      expect(policyBRes.status).toBe(201);

      // Read Policy R1: columns ['id', 'title'], rowFilter status='published'
      const policyR1Res = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'policy-r1-read-published-public-cols',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'title'],
              rowFilter: { status: { _equals: 'published' } },
            },
          ],
        });
      expect(policyR1Res.status).toBe(201);

      // Read Policy R2: columns ['id', 'title', 'internal_budget'], rowFilter owner_user_id=$USER_ID
      const policyR2Res = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'policy-r2-read-own-with-budget',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'title', 'internal_budget'],
              rowFilter: { owner_user_id: { _equals: '$USER_ID' } },
            },
          ],
        });
      expect(policyR2Res.status).toBe(201);

      for (const policyId of [
        readBody<ApiItemResponse<StringIdRecord>>(policyARes).data.id,
        readBody<ApiItemResponse<StringIdRecord>>(policyBRes).data.id,
        readBody<ApiItemResponse<StringIdRecord>>(policyR1Res).data.id,
        readBody<ApiItemResponse<StringIdRecord>>(policyR2Res).data.id,
      ]) {
        const grantRes = await request(server.app)
          .post('/system/user_policies')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            user_id: bobId,
            policy_id: policyId,
          });
        expect(grantRes.status).toBe(201);
      }
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('enforces per-field rule-scoped rowFilter and checkFilter on PATCH without cross-policy privilege escalation', async () => {
      // 1. Bob CAN PATCH pinned: true on someone else's published project via Policy A (200)
      const pinOtherRes = await request(server.app)
        .patch(`/projects/${otherPublishedProjectId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ pinned: true });
      expect(pinOtherRes.status).toBe(200);

      const pinnedDb = await pg.pool.query<{ pinned: boolean; title: string }>(
        `SELECT pinned, title FROM projects WHERE id = $1::bigint`,
        [otherPublishedProjectId],
      );
      expect(pinnedDb.rows[0]).toEqual({
        pinned: true,
        title: 'Admin Published Project',
      });

      // 2. Bob CANNOT PATCH title: 'Hijacked' on someone else's published project (404 NOT_FOUND)
      const hijackTitleRes = await request(server.app)
        .patch(`/projects/${otherPublishedProjectId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ title: 'Hijacked' });
      expect(hijackTitleRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(hijackTitleRes).error.code).toBe('NOT_FOUND');

      // 3. Bob CANNOT PATCH title: 'Edit' on his own already-published project (422 VALIDATION_ERROR due to Policy B's checkFilter)
      const editOwnPublishedRes = await request(server.app)
        .patch(`/projects/${bobPublishedProjectId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ title: 'Edit' });
      expect(editOwnPublishedRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(editOwnPublishedRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Verify neither title was mutated in Postgres
      const unchangedDb = await pg.pool.query<{ id: string; title: string }>(
        `SELECT id::text AS id, title FROM projects WHERE id IN ($1::bigint, $2::bigint) ORDER BY id ASC`,
        [otherPublishedProjectId, bobPublishedProjectId],
      );
      expect(unchangedDb.rows).toEqual([
        { id: otherPublishedProjectId, title: 'Admin Published Project' },
        { id: bobPublishedProjectId, title: 'Bob Published Project' },
      ]);

      // Sanity check: Bob CAN PATCH title on his own draft project where Policy B's rowFilter & checkFilter both pass
      const editOwnDraftRes = await request(server.app)
        .patch(`/projects/${bobDraftProjectId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ title: 'Bob Updated Draft Project' });
      expect(editOwnDraftRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<{ title: string }>>(editOwnDraftRes).data.title,
      ).toBe('Bob Updated Draft Project');
    });

    it('masks internal_budget to null on rows authorized only by Policy R1 while returning Bob real internal_budget on his own rows', async () => {
      const listRes = await request(server.app)
        .get('/projects')
        .query({ sort: 'id' })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(listRes.status).toBe(200);
      const rows = readBody<
        ApiListResponse<{
          id: string;
          title: string;
          internal_budget: number | null;
        }>
      >(listRes).data;

      expect(rows).toHaveLength(3);

      const otherRow = rows.find((r) => r.id === otherPublishedProjectId);
      const bobPubRow = rows.find((r) => r.id === bobPublishedProjectId);
      const bobDraftRow = rows.find((r) => r.id === bobDraftProjectId);

      expect(otherRow).toEqual({
        id: otherPublishedProjectId,
        title: 'Admin Published Project',
        internal_budget: null,
      });
      expect(bobPubRow).toEqual({
        id: bobPublishedProjectId,
        title: 'Bob Published Project',
        internal_budget: 42000,
      });
      expect(bobDraftRow).toMatchObject({
        id: bobDraftProjectId,
        internal_budget: 18500,
      });
    });
  });

  describe('5. M2M Junction Table Permission Enforcement', () => {
    let taggedProjectId = '';

    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      const projRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Stealth Project',
          title: 'Project With Secret Tag',
          status: 'published',
        });
      expect(projRes.status).toBe(201);
      taggedProjectId = String(readBody<ApiItemResponse<IdRecord>>(projRes).data.id);

      const tagRes = await request(server.app)
        .post('/tags')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'secret' });
      expect(tagRes.status).toBe(201);
      const secretTagId = String(readBody<ApiItemResponse<IdRecord>>(tagRes).data.id);

      const linkTagRes = await request(server.app)
        .post('/project_tags')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          project_id: taggedProjectId,
          tag_id: secretTagId,
        });
      expect(linkTagRes.status).toBe(201);

      // Grant Bob read on `projects` and `tags`, WITHOUT granting read on `project_tags`
      const projectsAndTagsPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-read-projects-and-tags-no-junction',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'name', 'title'],
            },
            {
              table: 'tags',
              action: 'read',
              columns: ['id', 'name'],
            },
          ],
        });
      expect(projectsAndTagsPolicyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(projectsAndTagsPolicyRes)
            .data.id,
        });
      expect(grantRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('rejects nested M2M field selection and relational filters with 400 UNKNOWN_COLUMN until read is granted on project_tags', async () => {
      // Without read on `project_tags`, both nested selection and filter return 400 UNKNOWN_COLUMN
      const fieldsBeforeRes = await request(server.app)
        .get('/projects')
        .query({ select: 'id,tags.name' })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(fieldsBeforeRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(fieldsBeforeRes).error.code).toBe(
        'UNKNOWN_COLUMN',
      );

      const filterBeforeRes = await request(server.app)
        .get('/projects')
        .query({
          filter: JSON.stringify({
            tags: { name: { _equals: 'secret' } },
          }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(filterBeforeRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(filterBeforeRes).error.code).toBe(
        'UNKNOWN_COLUMN',
      );

      // Now grant Bob read on `project_tags`
      const junctionPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-read-project-tags-junction',
          rules: [
            {
              table: 'project_tags',
              action: 'read',
              columns: ['id', 'project_id', 'tag_id'],
            },
          ],
        });
      expect(junctionPolicyRes.status).toBe(201);

      const grantJunctionRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(junctionPolicyRes).data.id,
        });
      expect(grantJunctionRes.status).toBe(201);

      // Both M2M field expansion and M2M filter now succeed with 200
      const fieldsAfterRes = await request(server.app)
        .get('/projects')
        .query({ select: 'id,tags.name' })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(fieldsAfterRes.status).toBe(200);
      expect(readBody<ApiListResponse>(fieldsAfterRes).data).toEqual([
        {
          id: taggedProjectId,
          tags: [{ name: 'secret' }],
        },
      ]);

      const filterAfterRes = await request(server.app)
        .get('/projects')
        .query({
          filter: JSON.stringify({
            tags: { name: { _equals: 'secret' } },
          }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(filterAfterRes.status).toBe(200);
      const filteredRows = readBody<ApiListResponse<IdRecord>>(filterAfterRes).data;
      expect(filteredRows).toHaveLength(1);
      expect(String(filteredRows[0]?.id)).toBe(taggedProjectId);
    });
  });

  describe('6. Concealment & Malformed PK :id Handling', () => {
    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      // Grant Bob read, update, and delete on projects so he is authorized on /projects/:id
      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-authorized-projects-rud',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'name', 'title'],
            },
            {
              table: 'projects',
              action: 'update',
              columns: ['name', 'title'],
            },
            {
              table: 'projects',
              action: 'delete',
              columns: '*',
            },
          ],
        });
      expect(policyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(policyRes).data.id,
        });
      expect(grantRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('conceals unauthenticated POST /readonly_projects_view with [] or {} as 404 NOT_FOUND (never 403 or 400)', async () => {
      const postArrayRes = await request(server.app)
        .post('/readonly_projects_view')
        .send([]);
      expect(postArrayRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(postArrayRes)).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Resource not found',
        },
      });

      const postObjectRes = await request(server.app)
        .post('/readonly_projects_view')
        .send({});
      expect(postObjectRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(postObjectRes)).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Resource not found',
        },
      });
    });

    it('returns 404 NOT_FOUND ("Resource not found") on malformed PK :id for authorized GET/PATCH/DELETE /projects/:id and Admin GET /system/users/:id', async () => {
      const expectedNotFoundBody: ApiErrorResponse = {
        error: {
          code: 'NOT_FOUND',
          message: 'Resource not found',
        },
      };

      const getProjectRes = await request(server.app)
        .get('/projects/not-a-bigint')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(getProjectRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(getProjectRes)).toEqual(expectedNotFoundBody);

      const patchProjectRes = await request(server.app)
        .patch('/projects/not-a-bigint')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ title: 'Should Not Cast' });
      expect(patchProjectRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(patchProjectRes)).toEqual(expectedNotFoundBody);

      const deleteProjectRes = await request(server.app)
        .delete('/projects/not-a-bigint')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(deleteProjectRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(deleteProjectRes)).toEqual(expectedNotFoundBody);

      const adminGetUserRes = await request(server.app)
        .get('/system/users/not-a-uuid')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(adminGetUserRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(adminGetUserRes)).toEqual(expectedNotFoundBody);
    });
  });

  describe('7. Multi-Rule CASE WHEN Masking Across PATCH, Filter, Cursor Sort & Aggregates', () => {
    let adminPublishedProjectId = '';
    let bobPublishedProjectId = '';
    let bobDraftProjectId = '';

    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      const adminPubRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Admin Flagship',
          title: 'Admin Published Project',
          status: 'published',
          pinned: false,
          internal_budget: 950000,
          owner_user_id: adminUserId,
        });
      expect(adminPubRes.status).toBe(201);
      adminPublishedProjectId = String(
        readBody<ApiItemResponse<IdRecord>>(adminPubRes).data.id,
      );

      const bobPubRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Bob Launch',
          title: 'Bob Published Project',
          status: 'published',
          pinned: false,
          internal_budget: 42000,
          owner_user_id: bobId,
        });
      expect(bobPubRes.status).toBe(201);
      bobPublishedProjectId = String(
        readBody<ApiItemResponse<IdRecord>>(bobPubRes).data.id,
      );

      const bobDraftRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Bob Secret Draft',
          title: 'Bob Draft Project',
          status: 'draft',
          pinned: false,
          internal_budget: 18500,
          owner_user_id: bobId,
        });
      expect(bobDraftRes.status).toBe(201);
      bobDraftProjectId = String(
        readBody<ApiItemResponse<IdRecord>>(bobDraftRes).data.id,
      );

      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-multi-rule-masking-projects',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'title', 'status', 'pinned'],
              rowFilter: { status: { _equals: 'published' } },
            },
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'title', 'status', 'pinned', 'internal_budget'],
              rowFilter: { owner_user_id: { _equals: '$USER_ID' } },
            },
            {
              table: 'projects',
              action: 'update',
              columns: ['pinned'],
              rowFilter: { status: { _equals: 'published' } },
            },
          ],
        });
      expect(policyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(policyRes).data.id,
        });
      expect(grantRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('masks internal_budget to null in PATCH response when Bob pins Admin published project', async () => {
      const patchRes = await request(server.app)
        .patch(`/projects/${adminPublishedProjectId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ pinned: true });

      expect(patchRes.status).toBe(200);
      const patched = readBody<
        ApiItemResponse<{
          id: string;
          title: string;
          status: string;
          pinned: boolean;
          internal_budget: number | null;
        }>
      >(patchRes).data;

      expect(patched).toEqual({
        id: adminPublishedProjectId,
        title: 'Admin Published Project',
        status: 'published',
        pinned: true,
        internal_budget: null,
      });
    });

    it('masks internal_budget in client filter so _greaterThan 500000 never matches Admin published project', async () => {
      const highBudgetFilterRes = await request(server.app)
        .get('/projects')
        .query({
          filter: JSON.stringify({
            internal_budget: { _greaterThan: 500000 },
          }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(highBudgetFilterRes.status).toBe(200);
      expect(readBody<ApiListResponse>(highBudgetFilterRes).data).toEqual([]);

      // Sanity check: filtering on Bob's own budget range still matches Bob's project
      const bobBudgetFilterRes = await request(server.app)
        .get('/projects')
        .query({
          filter: JSON.stringify({
            internal_budget: { _greaterThan: 20000 },
          }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(bobBudgetFilterRes.status).toBe(200);
      const matched = readBody<ApiListResponse<IdRecord>>(bobBudgetFilterRes).data;
      expect(matched).toHaveLength(1);
      expect(String(matched[0]?.id)).toBe(bobPublishedProjectId);
    });

    it('masks internal_budget in aggregate max and groupBy so Admin 950000 is never leaked', async () => {
      const maxAggRes = await request(server.app)
        .get('/projects')
        .query({
          aggregate: JSON.stringify({ max: ['internal_budget'] }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(maxAggRes.status).toBe(200);
      const maxRows =
        readBody<ApiListResponse<{ max: { internal_budget: number | null } }>>(
          maxAggRes,
        ).data;
      expect(maxRows).toEqual([{ max: { internal_budget: 42000 } }]);

      const groupByRes = await request(server.app)
        .get('/projects')
        .query({
          aggregate: JSON.stringify({ count: ['*'] }),
          groupBy: 'internal_budget',
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(groupByRes.status).toBe(200);
      const groupedRows = readBody<
        ApiListResponse<{
          internal_budget: number | null;
          count: { '*': number };
        }>
      >(groupByRes).data;
      expect(groupedRows).toEqual([
        { internal_budget: 18500, count: { '*': 1 } },
        { internal_budget: 42000, count: { '*': 1 } },
        { internal_budget: null, count: { '*': 1 } },
      ]);
      expect(JSON.stringify(groupByRes.body)).not.toContain('950000');
    });

    it('never leaks 950000 in rows or meta.next_cursor on sort=-internal_budget', async () => {
      const singlePageRes = await request(server.app)
        .get('/projects')
        .query({
          sort: '-internal_budget',
          limit: 10,
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(singlePageRes.status).toBe(200);
      const singlePageBody = readBody<
        ApiListResponse<{
          id: string;
          internal_budget: number | null;
        }>
      >(singlePageRes);

      expect(singlePageBody.data.map((r) => r.id)).toEqual([
        adminPublishedProjectId,
        bobPublishedProjectId,
        bobDraftProjectId,
      ]);
      expect(singlePageBody.data.map((r) => r.internal_budget)).toEqual([
        null,
        42000,
        18500,
      ]);
      expect(singlePageBody.meta?.next_cursor).toBeNull();
      expect(JSON.stringify(singlePageRes.body)).not.toContain('950000');

      // Walk 1-row pages so meta.next_cursor is non-null on Admin's row and verify cursor payload
      const collectedIds: string[] = [];
      let afterCursor: string | undefined;

      for (let pageIdx = 0; pageIdx < 4; pageIdx += 1) {
        const pageRes = await request(server.app)
          .get('/projects')
          .query({
            sort: '-internal_budget',
            limit: 1,
            ...(afterCursor !== undefined ? { after: afterCursor } : {}),
          })
          .set('Authorization', `Bearer ${bobAccessToken}`);

        expect(pageRes.status).toBe(200);
        expect(JSON.stringify(pageRes.body)).not.toContain('950000');

        const pageBody =
          readBody<ApiListResponse<{ id: string; internal_budget: number | null }>>(
            pageRes,
          );
        for (const row of pageBody.data) {
          expect(row.internal_budget).not.toBe(950000);
          collectedIds.push(row.id);
        }

        const nextCursor = pageBody.meta?.next_cursor;
        if (typeof nextCursor === 'string') {
          const payloadSegment = nextCursor.split('.')[0] ?? '';
          const decodedCursorJson = Buffer.from(payloadSegment, 'base64url').toString(
            'utf8',
          );
          expect(decodedCursorJson).not.toContain('950000');
          afterCursor = nextCursor;
        } else {
          break;
        }
      }

      expect(collectedIds).toEqual([
        adminPublishedProjectId,
        bobPublishedProjectId,
        bobDraftProjectId,
      ]);
    });
  });

  describe('8. Cross-Rule (rowFilter, checkFilter) Splicing Blocked on PATCH', () => {
    let bobDraftId = '';

    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      const seedRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Bob Splicing Target',
          title: 'Pre-Update Draft Unpinned',
          status: 'draft',
          pinned: false,
          owner_user_id: bobId,
        });
      expect(seedRes.status).toBe(201);
      bobDraftId = String(readBody<ApiItemResponse<IdRecord>>(seedRes).data.id);

      // Two update rules on the SAME column (`status`):
      // - Rule 1 matches the pre-update row (owner_user_id = $USER_ID) and requires status = 'draft'
      // - Rule 2 does NOT match the pre-update row (pinned = true is false) and has checkFilter: null
      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-overlapping-status-update-rules',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'title', 'status', 'pinned'],
            },
            {
              table: 'projects',
              action: 'update',
              columns: ['status'],
              rowFilter: { owner_user_id: { _equals: '$USER_ID' } },
              checkFilter: { status: { _equals: 'draft' } },
            },
            {
              table: 'projects',
              action: 'update',
              columns: ['status'],
              rowFilter: { pinned: { _equals: true } },
              checkFilter: null,
            },
          ],
        });
      expect(policyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(policyRes).data.id,
        });
      expect(grantRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('rolls back PATCH to status="published" with 422 VALIDATION_ERROR instead of splicing unmatched Rule 2 checkFilter: null', async () => {
      const patchRes = await request(server.app)
        .patch(`/projects/${bobDraftId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ status: 'published' });

      expect(patchRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(patchRes).error.code).toBe('VALIDATION_ERROR');

      const dbCheck = await pg.pool.query<{ status: string }>(
        `SELECT status FROM projects WHERE id = $1::bigint`,
        [bobDraftId],
      );
      expect(dbCheck.rows[0]).toEqual({ status: 'draft' });
    });
  });

  describe('9. Wildcard table="*" Blocked on system_* Tables', () => {
    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      const wildcardPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-wildcard-all-user-tables',
          rules: [
            {
              table: '*',
              action: '*',
              columns: '*',
            },
          ],
        });
      expect(wildcardPolicyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(wildcardPolicyRes).data.id,
        });
      expect(grantRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('still returns 404 NOT_FOUND for GET /system/users and POST /system/policies while allowing user tables', async () => {
      const getSystemUsersRes = await request(server.app)
        .get('/system/users')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(getSystemUsersRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(getSystemUsersRes).error.code).toBe('NOT_FOUND');

      const postSystemPoliciesRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          name: 'attempted-self-escalation',
          rules: [{ table: 'system_users', action: '*', columns: '*' }],
        });
      expect(postSystemPoliciesRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(postSystemPoliciesRes).error.code).toBe(
        'NOT_FOUND',
      );

      // User tables ARE accessible via `{ table: '*', action: '*', columns: '*' }`
      const createProjectRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          name: 'Wildcard User Table Project',
          title: 'Allowed User Table Write',
          status: 'draft',
        });
      expect(createProjectRes.status).toBe(201);

      const listProjectsRes = await request(server.app)
        .get('/projects')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(listProjectsRes.status).toBe(200);
      expect(readBody<ApiListResponse>(listProjectsRes).data).toHaveLength(1);
    });
  });

  describe('10. PK-less Table ctid checkFilter Enforcement', () => {
    beforeAll(async () => {
      await resetPoliciesAndProjectData();

      const policyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-nopk-audit-events',
          rules: [
            {
              table: 'audit_events_nopk',
              action: 'read',
              columns: ['event_type', 'payload'],
            },
            {
              table: 'audit_events_nopk',
              action: 'create',
              columns: ['event_type', 'payload'],
              checkFilter: {
                payload: { _notContains: 'forbidden_secret' },
              },
            },
          ],
        });
      expect(policyRes.status).toBe(201);

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(policyRes).data.id,
        });
      expect(grantRes.status).toBe(201);
    });

    afterAll(async () => {
      await resetPoliciesAndProjectData();
    });

    it('rejects and rolls back a second row with identical scalar column when its jsonb payload violates checkFilter', async () => {
      // 1. Insert first valid row on PK-less table
      const validInsertRes = await request(server.app)
        .post('/audit_events_nopk')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          event_type: 'user.signup',
          payload: { tier: 'standard', ok: true },
        });
      expect(validInsertRes.status).toBe(201);
      expect(readBody<ApiItemResponse>(validInsertRes).data).toEqual({
        event_type: 'user.signup',
        payload: { tier: 'standard', ok: true },
      });

      // 2. Insert second row with the EXACT same scalar column `event_type` ("user.signup")
      //    but a `checkFilter`-violating `jsonb` value — `ctid` check must inspect THIS row and roll back!
      const violatingInsertRes = await request(server.app)
        .post('/audit_events_nopk')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          event_type: 'user.signup',
          payload: { tier: 'enterprise', leak: 'forbidden_secret' },
        });
      expect(violatingInsertRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(violatingInsertRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const dbRows = await pg.pool.query<{
        event_type: string;
        payload: Record<string, unknown>;
      }>(`SELECT event_type, payload FROM audit_events_nopk`);
      expect(dbRows.rows).toEqual([
        {
          event_type: 'user.signup',
          payload: { tier: 'standard', ok: true },
        },
      ]);
    });
  });

  describe('11. 256-Byte Password Cap DoS Guard & Production Placeholder Secret Guard', () => {
    it('returns 401 UNAUTHORIZED on POST /system/login with a 1,000-char password and 422 VALIDATION_ERROR on POST /system/password_reset/confirm with a 300-char password', async () => {
      const oversizedLoginRes = await request(server.app)
        .post('/system/login')
        .send({
          email: 'bob@example.com',
          password: 'p'.repeat(1000),
        });
      expect(oversizedLoginRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(oversizedLoginRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      const oversizedResetConfirmRes = await request(server.app)
        .post('/system/password_reset/confirm')
        .send({
          token: 'non-empty-reset-token',
          new_password: 'n'.repeat(300),
        });
      expect(oversizedResetConfirmRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(oversizedResetConfirmRes).error.code).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('rejects .env.example placeholder secrets, short (< 32 char) secrets, and default ADMIN_PASSWORD when NODE_ENV is production', () => {
      const validProdCursorSecret = 'prod-cursor-secret-with-strong-entropy-012345';
      const validProdJwtSecret = 'prod-jwt-secret-with-strong-entropy-0123456789';
      const baseProdEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://localhost:5432/freebase',
      };

      // Rejects .env.example placeholder JWT_SECRET (even though >= 32 chars)
      expect(() =>
        loadServerConfig({
          ...baseProdEnv,
          CURSOR_SECRET: validProdCursorSecret,
          JWT_SECRET: 'change-me-in-production-jwt-secret-32-chars',
        }),
      ).toThrow(/JWT_SECRET/);

      // Rejects .env.example placeholder CURSOR_SECRET (even though >= 32 chars)
      expect(() =>
        loadServerConfig({
          ...baseProdEnv,
          CURSOR_SECRET: 'change-me-in-production-cursor-secret-32-chars',
          JWT_SECRET: validProdJwtSecret,
        }),
      ).toThrow(/CURSOR_SECRET/);

      // Rejects short (< 32 char) CURSOR_SECRET and JWT_SECRET
      expect(() =>
        loadServerConfig({
          ...baseProdEnv,
          CURSOR_SECRET: 'short-cursor-secret-under-32',
          JWT_SECRET: validProdJwtSecret,
        }),
      ).toThrow(/CURSOR_SECRET/);

      expect(() =>
        loadServerConfig({
          ...baseProdEnv,
          CURSOR_SECRET: validProdCursorSecret,
          JWT_SECRET: 'short-jwt-secret-under-32',
        }),
      ).toThrow(/JWT_SECRET/);

      // Rejects .env.example placeholder ADMIN_PASSWORD
      expect(() =>
        loadServerConfig({
          ...baseProdEnv,
          CURSOR_SECRET: validProdCursorSecret,
          JWT_SECRET: validProdJwtSecret,
          ADMIN_PASSWORD: 'change-me-admin-password',
        }),
      ).toThrow(/ADMIN_PASSWORD/);

      // Accepts strong non-placeholder secrets in production
      const accepted = loadServerConfig({
        ...baseProdEnv,
        CURSOR_SECRET: validProdCursorSecret,
        JWT_SECRET: validProdJwtSecret,
        ADMIN_PASSWORD: 'strong-unique-production-admin-password',
      });
      expect(accepted.cursorSecret).toBe(validProdCursorSecret);
      expect(accepted.jwtSecret).toBe(validProdJwtSecret);
    });
  });
});
