import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import { runMvpSeedCommand } from '../../../../scripts/mvp-seed.js';
import { createFreebaseServer, type FreebaseServerInstance } from '../index.js';

describe('Admin UI MVP seed & API contract integration', () => {
  let pgInstance: TestPostgresInstance;
  let storageDir: string;
  let server: FreebaseServerInstance | undefined;

  const baseEnv: Record<string, string> = {
    JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!!',
    CURSOR_SECRET: 'test-cursor-secret-must-be-at-least-32-chars!!',
    DATABASE_SCHEMA: 'public',
  };

  beforeAll(async () => {
    pgInstance = await startTestPostgres();
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-admin-ui-seed-'));
  });

  afterAll(async () => {
    await server?.stop();
    await rm(storageDir, { recursive: true, force: true });
    await pgInstance.stop();
  });

  it('rejects production NODE_ENV and remote DATABASE_URL targets by default', async () => {
    await expect(
      runMvpSeedCommand('seed', {
        env: {
          ...baseEnv,
          NODE_ENV: 'production',
          DATABASE_URL: pgInstance.connectionString,
          STORAGE_LOCAL_DIR: storageDir,
        },
      }),
    ).rejects.toThrow(/NODE_ENV=production/);

    await expect(
      runMvpSeedCommand('seed', {
        env: {
          ...baseEnv,
          NODE_ENV: 'development',
          DATABASE_URL: 'postgres://user:pass@prod-db.example.com:5432/app',
          STORAGE_LOCAL_DIR: storageDir,
        },
      }),
    ).rejects.toThrow(/non-local host/);
  });

  it('seeds Postgres + local storage idempotently, serves Admin UI queries, and wipes cleanly', async () => {
    const seedEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      NODE_ENV: 'development',
      DATABASE_URL: pgInstance.connectionString,
      STORAGE_LOCAL_DIR: storageDir,
    };

    await runMvpSeedCommand('seed', { env: seedEnv });
    // Second run must be idempotent without duplicating rows or overwriting admin password
    await runMvpSeedCommand('seed', { env: seedEnv });

    server = await createFreebaseServer({
      env: {
        ...seedEnv,
        TRIGGERS_WORKER_ENABLED: 'false',
        LOG_REQUESTS: 'false',
      },
    });

    const loginRes = await request(server.app).post('/system/login').send({
      email: 'admin@freebase.local',
      password: 'admin-dev-password',
    });
    expect(loginRes.status).toBe(200);
    const loginBody = loginRes.body as {
      data: { access_token: string; user: { is_admin: boolean } };
    };
    expect(loginBody.data.user.is_admin).toBe(true);
    const token = loginBody.data.access_token;

    // Schema endpoint used by Data, Schema, and Permissions modules
    const schemaRes = await request(server.app)
      .get('/system/schema')
      .set('Authorization', `Bearer ${token}`);
    expect(schemaRes.status).toBe(200);
    const schemaTables = (
      schemaRes.body as { data: { tables: Array<{ name: string }> } }
    ).data.tables.map((t) => t.name);
    expect(schemaTables).toEqual(
      expect.arrayContaining([
        'workspaces',
        'tasks',
        'tags',
        'task_tags',
        'activity_notes',
      ]),
    );

    // Data Explorer query contract: count=true + @freebase-fun/filters
    const tasksRes = await request(server.app)
      .get('/tasks')
      .query({
        count: 'true',
        filter: JSON.stringify({ notes: { _isNotNull: true } }),
      })
      .set('Authorization', `Bearer ${token}`);
    expect(tasksRes.status).toBe(200);
    const tasksBody = tasksRes.body as {
      data: Array<Record<string, unknown>>;
      meta: { total_count: number };
    };
    expect(tasksBody.meta.total_count).toBe(2);
    expect(tasksBody.data).toHaveLength(2);

    // Public role seeded policy allows anonymous read of active workspaces only
    const anonWorkspaces = await request(server.app).get('/workspaces');
    expect(anonWorkspaces.status).toBe(200);
    const anonRows = (anonWorkspaces.body as { data: Array<{ status: string }> }).data;
    expect(anonRows).toHaveLength(2);
    expect(anonRows.every((r) => r.status === 'active')).toBe(true);

    // Files uploaded to local storage stream back cleanly with Bearer auth
    const filesRes = await request(server.app)
      .get('/system/files')
      .set('Authorization', `Bearer ${token}`);
    expect(filesRes.status).toBe(200);
    const files = (
      filesRes.body as { data: Array<{ id: string; original_filename: string }> }
    ).data;
    expect(files).toHaveLength(2);

    const readmeFile = files.find((f) => f.original_filename === 'mvp-readme.txt');
    expect(readmeFile).toBeDefined();

    const contentRes = await request(server.app)
      .get(`/system/files/${readmeFile?.id ?? ''}/content`)
      .set('Authorization', `Bearer ${token}`);
    expect(contentRes.status).toBe(200);
    expect(contentRes.text).toContain('Welcome to Freebase Admin MVP.');

    await server.stop();
    server = undefined;

    // Wipe removes seeded tables, files on disk, policies, and seed users while preserving admin
    await runMvpSeedCommand('wipe', { env: seedEnv });

    const remainingStorageEntries = await readdir(storageDir);
    expect(remainingStorageEntries).toHaveLength(0);

    server = await createFreebaseServer({
      env: {
        ...seedEnv,
        TRIGGERS_WORKER_ENABLED: 'false',
        LOG_REQUESTS: 'false',
      },
    });

    const postWipeSchema = await request(server.app)
      .get('/system/schema')
      .set('Authorization', `Bearer ${token}`);
    expect(postWipeSchema.status).toBe(200);
    const postWipeTableNames = (
      postWipeSchema.body as { data: { tables: Array<{ name: string }> } }
    ).data.tables.map((t) => t.name);
    expect(postWipeTableNames).not.toContain('workspaces');
    expect(postWipeTableNames).not.toContain('tasks');
    expect(postWipeTableNames).not.toContain('tags');
    expect(postWipeTableNames).not.toContain('task_tags');
    expect(postWipeTableNames).not.toContain('activity_notes');
  });
});
