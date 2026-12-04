import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../config/server-config.js';
import { createDatabaseClient, type DatabaseClient } from '../db/index.js';
import { AppError } from '../errors/app-error.js';
import { assertUserCreatableTableName, introspectSchema } from './index.js';

describe('DatabaseClient & Live Postgres Schema Introspection', () => {
  let pgInstance: TestPostgresInstance;
  let dbClient: DatabaseClient;

  beforeAll(async () => {
    pgInstance = await startTestPostgres();
    const config = loadServerConfig(
      {},
      {
        databaseUrl: pgInstance.connectionString,
        queryTimeoutMs: 5000,
        startupMaxRetries: 2,
        startupRetryDelayMs: 100,
      },
    );
    dbClient = await createDatabaseClient(config);
  }, 60_000);

  afterAll(async () => {
    try {
      await (dbClient as DatabaseClient | undefined)?.close();
    } finally {
      await (pgInstance as TestPostgresInstance | undefined)?.stop();
    }
  });

  beforeEach(async () => {
    await pgInstance.resetSchema();
  });

  it('introspects user tables, views, system tables, and internal system tables with canonical routing', async () => {
    await pgInstance.pool.query(`
      CREATE TABLE system_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL UNIQUE
      );

      CREATE TABLE system_roles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE
      );

      CREATE TABLE system_user_roles (
        user_id UUID NOT NULL REFERENCES system_users(id) ON DELETE CASCADE,
        role_id UUID NOT NULL REFERENCES system_roles(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, role_id)
      );
      CREATE INDEX idx_system_user_roles_role_id ON system_user_roles(role_id);

      CREATE TABLE system_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES system_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL
      );
      CREATE INDEX idx_system_sessions_user_id ON system_sessions(user_id);

      CREATE TABLE posts (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        published BOOLEAN NOT NULL DEFAULT false
      );

      CREATE VIEW published_posts AS
        SELECT id, title FROM posts WHERE published = true;
    `);

    const registry = await introspectSchema(dbClient, 'public');

    // User table
    const posts = registry.tables.get('posts');
    expect(posts).toBeDefined();
    expect(posts?.isView).toBe(false);
    expect(posts?.isSystem).toBe(false);
    expect(posts?.isInternal).toBe(false);
    expect(posts?.routeSlug).toBe('posts');
    expect(posts?.routePath).toBe('/posts');
    expect(posts?.primaryKey).toEqual(['id']);
    expect(registry.userRouteMap.get('posts')).toBe(posts);
    expect(registry.systemRouteMap.has('posts')).toBe(false);

    // View
    const publishedView = registry.tables.get('published_posts');
    expect(publishedView).toBeDefined();
    expect(publishedView?.isView).toBe(true);
    expect(publishedView?.isSystem).toBe(false);
    expect(publishedView?.isInternal).toBe(false);
    expect(publishedView?.routePath).toBe('/published_posts');
    expect(registry.userRouteMap.get('published_posts')).toBe(publishedView);

    // Exposed system table (keeps underscores in slug)
    const userRoles = registry.tables.get('system_user_roles');
    expect(userRoles).toBeDefined();
    expect(userRoles?.isSystem).toBe(true);
    expect(userRoles?.isInternal).toBe(false);
    expect(userRoles?.routeSlug).toBe('user_roles');
    expect(userRoles?.routePath).toBe('/system/user_roles');
    expect(userRoles?.primaryKey).toEqual(['user_id', 'role_id']);
    expect(registry.systemRouteMap.get('user_roles')).toBe(userRoles);
    expect(registry.userRouteMap.has('user_roles')).toBe(false);
    expect(registry.userRouteMap.has('system_user_roles')).toBe(false);

    // Internal system table (excluded from all route maps and relation graphs)
    const sessions = registry.tables.get('system_sessions');
    expect(sessions).toBeDefined();
    expect(sessions?.isSystem).toBe(true);
    expect(sessions?.isInternal).toBe(true);
    expect(registry.systemRouteMap.has('sessions')).toBe(false);
    expect(registry.systemRouteMap.has('system_sessions')).toBe(false);
    expect(registry.userRouteMap.has('system_sessions')).toBe(false);

    const systemUsers = registry.tables.get('system_users');
    expect(systemUsers?.relations.has('system_sessions')).toBe(false);
  });

  it('serializes int8 as string, timestamps as ISO 8601 UTC, date as YYYY-MM-DD, jsonb passthrough, and introspects ENUM values', async () => {
    await pgInstance.pool.query(`
      CREATE TYPE post_status AS ENUM ('draft', 'published', 'archived');

      CREATE TABLE records (
        id BIGINT PRIMARY KEY,
        views INTEGER NOT NULL DEFAULT 0,
        rating NUMERIC(4, 2),
        is_featured BOOLEAN NOT NULL DEFAULT false,
        status post_status NOT NULL DEFAULT 'draft',
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        labels TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
        publish_date DATE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        local_ts TIMESTAMP WITHOUT TIME ZONE NOT NULL
      );
    `);

    const registry = await introspectSchema(dbClient, 'public');
    const recordsTable = registry.tables.get('records');
    expect(recordsTable).toBeDefined();

    const idCol = recordsTable?.columns.get('id');
    expect(idCol?.udtName).toBe('int8');
    expect(idCol?.jsonType).toBe('string');
    expect(idCol?.isLargeInteger).toBe(true);
    expect(idCol?.isPrimaryKey).toBe(true);

    const viewsCol = recordsTable?.columns.get('views');
    expect(viewsCol?.udtName).toBe('int4');
    expect(viewsCol?.jsonType).toBe('integer');
    expect(viewsCol?.isLargeInteger).toBe(false);
    expect(viewsCol?.hasDefault).toBe(true);

    const ratingCol = recordsTable?.columns.get('rating');
    expect(ratingCol?.udtName).toBe('numeric');
    expect(ratingCol?.jsonType).toBe('number');
    expect(ratingCol?.isNullable).toBe(true);

    const featuredCol = recordsTable?.columns.get('is_featured');
    expect(featuredCol?.udtName).toBe('bool');
    expect(featuredCol?.jsonType).toBe('boolean');

    const statusCol = recordsTable?.columns.get('status');
    expect(statusCol?.isEnum).toBe(true);
    expect(statusCol?.enumValues).toEqual(['draft', 'published', 'archived']);
    expect(statusCol?.jsonType).toBe('string');

    const metadataCol = recordsTable?.columns.get('metadata');
    expect(metadataCol?.udtName).toBe('jsonb');
    expect(metadataCol?.jsonType).toBe('object');

    const labelsCol = recordsTable?.columns.get('labels');
    expect(labelsCol?.jsonType).toBe('array');

    // Verify runtime pg type parsers preserve 64-bit precision and format dates/timestamps
    const beyondMaxSafeInteger = '9007199254740993';
    const inserted = await dbClient.withTimeout(async (trx) => {
      const res = await sql<{
        id: unknown;
        status: unknown;
        metadata: unknown;
        publish_date: unknown;
        created_at: unknown;
        local_ts: unknown;
      }>`
        INSERT INTO records (id, status, metadata, publish_date, created_at, local_ts)
        VALUES (
          ${beyondMaxSafeInteger}::bigint,
          'published',
          ${JSON.stringify({ nested: { count: 3 }, tags: ['a', 'b'] })}::jsonb,
          '2026-11-25'::date,
          '2026-11-25T15:30:45.123+02:00'::timestamptz,
          '2026-11-25 13:30:45.123'::timestamp
        )
        RETURNING id, status, metadata, publish_date, created_at, local_ts
      `.execute(trx);
      return res.rows[0];
    });

    expect(inserted).toBeDefined();
    expect(typeof inserted?.id).toBe('string');
    expect(inserted?.id).toBe('9007199254740993');
    expect(inserted?.status).toBe('published');
    expect(inserted?.metadata).toEqual({ nested: { count: 3 }, tags: ['a', 'b'] });
    expect(inserted?.publish_date).toBe('2026-11-25');
    expect(inserted?.created_at).toBe('2026-11-25T13:30:45.123Z');
    expect(inserted?.local_ts).toBe('2026-11-25T13:30:45.123Z');
  });

  it('detects M2O, O2M (including multi-FK disambiguation), and M2M relations accurately', async () => {
    await pgInstance.pool.query(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL
      );

      CREATE TABLE posts (
        id BIGSERIAL PRIMARY KEY,
        author_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL
      );
      CREATE INDEX idx_posts_author_id ON posts(author_id);

      CREATE TABLE tags (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      );

      CREATE TABLE post_tags (
        post_id BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        tag_id BIGINT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (post_id, tag_id)
      );
      CREATE INDEX idx_post_tags_tag_id ON post_tags(tag_id);

      CREATE TABLE audit_notes (
        id BIGSERIAL PRIMARY KEY,
        created_by_id BIGINT NOT NULL REFERENCES users(id),
        updated_by_id BIGINT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL
      );
      CREATE INDEX idx_audit_created ON audit_notes(created_by_id);
      CREATE INDEX idx_audit_updated ON audit_notes(updated_by_id);
    `);

    const registry = await introspectSchema(dbClient, 'public');

    // M2O: posts.author -> users.id
    const posts = registry.tables.get('posts');
    expect(posts?.relations.get('author')).toEqual({
      kind: 'many-to-one',
      name: 'author',
      sourceTable: 'posts',
      sourceColumn: 'author_id',
      targetTable: 'users',
      targetColumn: 'id',
    });

    // O2M: users.posts -> posts.author_id
    const users = registry.tables.get('users');
    expect(users?.relations.get('posts')).toEqual({
      kind: 'one-to-many',
      name: 'posts',
      sourceTable: 'users',
      sourceColumn: 'id',
      targetTable: 'posts',
      targetColumn: 'author_id',
    });

    // Disambiguated O2M when multiple FKs point from audit_notes to users
    expect(users?.relations.get('audit_notes_by_created_by_id')).toEqual({
      kind: 'one-to-many',
      name: 'audit_notes_by_created_by_id',
      sourceTable: 'users',
      sourceColumn: 'id',
      targetTable: 'audit_notes',
      targetColumn: 'created_by_id',
    });
    expect(users?.relations.get('audit_notes_by_updated_by_id')).toEqual({
      kind: 'one-to-many',
      name: 'audit_notes_by_updated_by_id',
      sourceTable: 'users',
      sourceColumn: 'id',
      targetTable: 'audit_notes',
      targetColumn: 'updated_by_id',
    });

    // M2M: posts.tags & tags.posts via post_tags
    expect(posts?.relations.get('tags')).toEqual({
      kind: 'many-to-many',
      name: 'tags',
      sourceTable: 'posts',
      sourceColumn: 'id',
      junctionTable: 'post_tags',
      junctionSourceColumn: 'post_id',
      junctionTargetColumn: 'tag_id',
      targetTable: 'tags',
      targetColumn: 'id',
    });

    const tags = registry.tables.get('tags');
    expect(tags?.relations.get('posts')).toEqual({
      kind: 'many-to-many',
      name: 'posts',
      sourceTable: 'tags',
      sourceColumn: 'id',
      junctionTable: 'post_tags',
      junctionSourceColumn: 'tag_id',
      junctionTargetColumn: 'post_id',
      targetTable: 'posts',
      targetColumn: 'id',
    });
  });

  it('emits MISSING_FK_INDEX warning when FK lacks a covering index and clears it once indexed', async () => {
    await pgInstance.pool.query(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email TEXT NOT NULL
      );

      CREATE TABLE posts (
        id BIGSERIAL PRIMARY KEY,
        author_id BIGINT NOT NULL REFERENCES users(id),
        title TEXT NOT NULL
      );
    `);

    const beforeIndex = await introspectSchema(dbClient, 'public');
    expect(beforeIndex.warnings).toHaveLength(1);
    expect(beforeIndex.warnings[0]).toMatchObject({
      code: 'MISSING_FK_INDEX',
      table: 'posts',
      columns: ['author_id'],
      referencedTable: 'users',
    });
    expect(beforeIndex.tables.get('posts')?.foreignKeys[0]?.hasCoveringIndex).toBe(false);

    // Add composite index with author_id as the leading column
    await pgInstance.pool.query(`
      CREATE INDEX idx_posts_author_title ON posts(author_id, title);
    `);

    const afterIndex = await introspectSchema(dbClient, 'public');
    expect(afterIndex.warnings).toEqual([]);
    expect(afterIndex.tables.get('posts')?.foreignKeys[0]?.hasCoveringIndex).toBe(true);
  });

  it('enforces transaction-local query timeout (QUERY_TIMEOUT) without poisoning pooled connections', async () => {
    const shortTimeoutConfig = loadServerConfig(
      {},
      {
        databaseUrl: pgInstance.connectionString,
        databasePoolMax: 1,
        queryTimeoutMs: 100,
        startupMaxRetries: 1,
        startupRetryDelayMs: 50,
      },
    );
    const shortDbClient = await createDatabaseClient(shortTimeoutConfig);

    try {
      let caughtError: unknown;
      try {
        await shortDbClient.withTimeout(async (trx) => {
          await sql`SELECT pg_sleep(0.3)`.execute(trx);
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(AppError);
      expect((caughtError as AppError).code).toBe('QUERY_TIMEOUT');
      expect((caughtError as AppError).status).toBe(504);

      // Verify the single pooled connection remains healthy and statement_timeout did not leak outside transaction
      const rawRes = await shortDbClient.pool.query<{ val: number }>(
        'SELECT 1 AS val FROM pg_sleep(0.15)',
      );
      expect(rawRes.rows[0]?.val).toBe(1);
    } finally {
      await shortDbClient.close();
    }
  });

  it('supports ping, ensureSystemTableCreateRights, startup failure mapping, and assertUserCreatableTableName', async () => {
    expect(await dbClient.ping()).toBe(true);
    await expect(
      dbClient.ensureSystemTableCreateRights('public'),
    ).resolves.toBeUndefined();

    // Missing schema or missing CREATE privilege throws DATABASE_UNAVAILABLE
    await expect(
      dbClient.ensureSystemTableCreateRights('nonexistent_schema_xyz'),
    ).rejects.toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
      status: 503,
    });

    // Unreachable database exhausts retries and throws DATABASE_UNAVAILABLE
    const badConfig = loadServerConfig(
      {},
      {
        databaseUrl: 'postgres://invalid:invalid@127.0.0.1:1/freebase_missing',
        startupMaxRetries: 1,
        startupRetryDelayMs: 15,
      },
    );
    await expect(createDatabaseClient(badConfig)).rejects.toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
      status: 503,
    });

    expect(() => {
      assertUserCreatableTableName('posts');
    }).not.toThrow();
    expect(() => {
      assertUserCreatableTableName('system_custom');
    }).toThrowError(AppError);

    try {
      assertUserCreatableTableName('system_users');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('RESERVED_TABLE');
      expect((err as AppError).status).toBe(403);
    }
  });

  it('disambiguates M2O relation name when stripped _id collides with an existing scalar column', async () => {
    await pgInstance.pool.query(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL
      );

      CREATE TABLE posts (
        id BIGSERIAL PRIMARY KEY,
        author TEXT NOT NULL,
        author_id BIGINT NOT NULL REFERENCES users(id)
      );
      CREATE INDEX idx_posts_author_id ON posts(author_id);
    `);

    const registry = await introspectSchema(dbClient, 'public');
    const posts = registry.tables.get('posts');
    expect(posts?.columns.has('author')).toBe(true);
    expect(posts?.relations.has('author')).toBe(false);
    expect(posts?.relations.get('users_author_id')).toEqual({
      kind: 'many-to-one',
      name: 'users_author_id',
      sourceTable: 'posts',
      sourceColumn: 'author_id',
      targetTable: 'users',
      targetColumn: 'id',
    });
  });
});
