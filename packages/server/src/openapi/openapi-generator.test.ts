import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAccessGate } from '../access/access-gate.js';
import {
  createAnonymousActor,
  createAuthMiddleware,
  type RequestActor,
} from '../auth/request-actor.js';
import { loadServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { errorHandler, notFoundHandler } from '../middleware/error-handler.js';
import { createSystemRouter } from '../routes/system-routes.js';
import type { TableHandlers } from '../routes/table-routes.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import {
  generateOpenApiDocument,
  generateScopedOpenApiDocument,
} from './openapi-generator.js';
import {
  buildScalarDocsHtml,
  resolveScalarStandaloneBundle,
  resolveScalarStandaloneBundlePath,
} from './scalar-docs.js';

function createColumn(
  overrides: Partial<ColumnSchema> & Pick<ColumnSchema, 'name'>,
): ColumnSchema {
  return {
    name: overrides.name,
    dataType: overrides.dataType ?? 'text',
    udtName: overrides.udtName ?? 'text',
    jsonType: overrides.jsonType ?? 'string',
    isNullable: overrides.isNullable ?? false,
    hasDefault: overrides.hasDefault ?? false,
    isPrimaryKey: overrides.isPrimaryKey ?? false,
    isEnum: overrides.isEnum ?? false,
    enumValues: overrides.enumValues,
    isLargeInteger: overrides.isLargeInteger ?? false,
  };
}

function createTable(
  overrides: Partial<TableSchema> & Pick<TableSchema, 'name' | 'routePath' | 'routeSlug'>,
  columns: ColumnSchema[],
): TableSchema {
  return {
    name: overrides.name,
    schemaName: overrides.schemaName ?? 'public',
    routePath: overrides.routePath,
    routeSlug: overrides.routeSlug,
    isSystem: overrides.isSystem ?? false,
    isView: overrides.isView ?? false,
    isInternal: overrides.isInternal ?? false,
    primaryKey: overrides.primaryKey ?? [],
    columns: new Map(columns.map((c) => [c.name, c])),
    foreignKeys: overrides.foreignKeys ?? [],
    relations: overrides.relations ?? new Map(),
  };
}

function createFixtureRegistry(): SchemaRegistry {
  const postsTable = createTable(
    {
      name: 'posts',
      routePath: '/posts',
      routeSlug: 'posts',
      primaryKey: ['id'],
    },
    [
      createColumn({
        name: 'id',
        dataType: 'bigint',
        udtName: 'int8',
        jsonType: 'string',
        isPrimaryKey: true,
        hasDefault: true,
        isLargeInteger: true,
      }),
      createColumn({
        name: 'title',
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
      }),
      createColumn({
        name: 'status',
        dataType: 'USER-DEFINED',
        udtName: 'post_status',
        jsonType: 'string',
        isEnum: true,
        enumValues: ['draft', 'published', 'archived'],
      }),
      createColumn({
        name: 'subtitle',
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
        isNullable: true,
      }),
      createColumn({
        name: 'published_at',
        dataType: 'timestamp with time zone',
        udtName: 'timestamptz',
        jsonType: 'string',
        isNullable: true,
      }),
    ],
  );

  const systemUsersTable = createTable(
    {
      name: 'system_users',
      routePath: '/system/users',
      routeSlug: 'users',
      isSystem: true,
      primaryKey: ['id'],
    },
    [
      createColumn({
        name: 'id',
        dataType: 'uuid',
        udtName: 'uuid',
        jsonType: 'string',
        isPrimaryKey: true,
        hasDefault: true,
      }),
      createColumn({
        name: 'email',
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
      }),
      createColumn({
        name: 'password_hash',
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
        isNullable: true,
      }),
    ],
  );

  const systemUserRolesTable = createTable(
    {
      name: 'system_user_roles',
      routePath: '/system/user_roles',
      routeSlug: 'user_roles',
      isSystem: true,
      primaryKey: ['id'],
    },
    [
      createColumn({
        name: 'id',
        dataType: 'uuid',
        udtName: 'uuid',
        jsonType: 'string',
        isPrimaryKey: true,
        hasDefault: true,
      }),
      createColumn({
        name: 'user_id',
        dataType: 'uuid',
        udtName: 'uuid',
        jsonType: 'string',
      }),
      createColumn({
        name: 'role_id',
        dataType: 'uuid',
        udtName: 'uuid',
        jsonType: 'string',
      }),
    ],
  );

  const publishedPostsView = createTable(
    {
      name: 'published_posts_summary',
      routePath: '/published_posts_summary',
      routeSlug: 'published_posts_summary',
      isView: true,
      primaryKey: ['id'],
    },
    [
      createColumn({
        name: 'id',
        dataType: 'bigint',
        udtName: 'int8',
        jsonType: 'string',
        isLargeInteger: true,
      }),
      createColumn({
        name: 'title',
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
      }),
    ],
  );

  const systemSessionsInternal = createTable(
    {
      name: 'system_sessions',
      routePath: '/system/sessions',
      routeSlug: 'sessions',
      isSystem: true,
      isInternal: true,
      primaryKey: ['id'],
    },
    [
      createColumn({
        name: 'id',
        dataType: 'uuid',
        udtName: 'uuid',
        jsonType: 'string',
        isPrimaryKey: true,
      }),
      createColumn({
        name: 'token_hash',
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
      }),
    ],
  );

  const compositeJunctionTable = createTable(
    {
      name: 'post_tags',
      routePath: '/post_tags',
      routeSlug: 'post_tags',
      primaryKey: ['post_id', 'tag_id'],
    },
    [
      createColumn({
        name: 'post_id',
        dataType: 'bigint',
        udtName: 'int8',
        jsonType: 'string',
        isPrimaryKey: true,
        isLargeInteger: true,
      }),
      createColumn({
        name: 'tag_id',
        dataType: 'integer',
        udtName: 'int4',
        jsonType: 'integer',
        isPrimaryKey: true,
      }),
    ],
  );

  const allTables = [
    postsTable,
    systemUsersTable,
    systemUserRolesTable,
    publishedPostsView,
    systemSessionsInternal,
    compositeJunctionTable,
  ];

  return {
    schemaName: 'public',
    tables: new Map(allTables.map((t) => [t.name, t])),
    userRouteMap: new Map([
      ['posts', postsTable],
      ['published_posts_summary', publishedPostsView],
      ['post_tags', compositeJunctionTable],
    ]),
    systemRouteMap: new Map([
      ['users', systemUsersTable],
      ['user_roles', systemUserRolesTable],
    ]),
    warnings: [],
    refreshedAt: '2026-11-25T00:00:00.000Z',
  };
}

describe('generateOpenApiDocument', () => {
  it('produces an OpenAPI 3.1.0 specification with custom info and platform endpoints', () => {
    const registry = createFixtureRegistry();
    const doc = generateOpenApiDocument(registry, {
      title: 'Test Freebase API',
      version: '1.2.3',
    });

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toMatchObject({
      title: 'Test Freebase API',
      version: '1.2.3',
    });

    const paths = doc.paths as Record<string, Record<string, unknown>>;
    expect(paths['/system/health']?.get).toBeDefined();
    expect(paths['/system/schema/refresh']?.post).toBeDefined();
    expect(paths['/system/batch']?.post).toBeDefined();
    expect(paths['/system/openapi.json']?.get).toBeDefined();
    expect(paths['/system/docs']?.get).toBeDefined();
    expect(paths['/system/login']?.post).toBeDefined();
    expect(paths['/system/refresh']?.post).toBeDefined();
    expect(paths['/system/logout']?.post).toBeDefined();
    expect(paths['/system/password_reset/request']?.post).toBeDefined();
    expect(paths['/system/password_reset/confirm']?.post).toBeDefined();
    expect(paths['/system/magic_link/request']?.post).toBeDefined();
    expect(paths['/system/oauth/{provider}']?.get).toBeDefined();
    expect(paths['/system/oauth/{provider}/callback']?.get).toBeDefined();

    const securitySchemes = (
      doc.components as {
        securitySchemes: { bearerAuth: { description: string } };
      }
    ).securitySchemes;
    expect(securitySchemes.bearerAuth.description).toContain('AUTH_EXTERNAL_ISSUERS');
    expect(securitySchemes.bearerAuth.description).toContain('freebase_...');
  });

  it('generates full CRUD routes and query parameters for user tables (/posts)', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const paths = doc.paths as Record<string, Record<string, unknown>>;

    const collectionPath = paths['/posts'];
    expect(collectionPath).toBeDefined();
    expect(collectionPath?.get).toBeDefined();
    expect(collectionPath?.post).toBeDefined();

    const getParams = (
      collectionPath?.get as { parameters: Array<{ name: string }> }
    ).parameters.map((p) => p.name);
    expect(getParams).toEqual([
      'select',
      'filter',
      'sort',
      'limit',
      'offset',
      'after',
      'include',
      'count',
      'aggregate',
      'groupBy',
    ]);

    const itemPath = paths['/posts/{id}'];
    expect(itemPath).toBeDefined();
    expect(itemPath?.get).toBeDefined();
    expect(itemPath?.patch).toBeDefined();
    expect(itemPath?.delete).toBeDefined();

    // Composite PK tables get collection routes but no single-ID item route
    expect(paths['/post_tags']?.get).toBeDefined();
    expect(paths['/post_tags']?.post).toBeDefined();
    expect(paths['/post_tags/{id}']).toBeUndefined();
  });

  it('generates exposed system table routes (/system/user_roles)', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const paths = doc.paths as Record<string, Record<string, unknown>>;

    expect(paths['/system/user_roles']?.get).toBeDefined();
    expect(paths['/system/user_roles']?.post).toBeDefined();
    expect(paths['/system/user_roles/{id}']?.get).toBeDefined();
    expect(paths['/system/user_roles/{id}']?.patch).toBeDefined();
    expect(paths['/system/user_roles/{id}']?.delete).toBeDefined();

    const schemas = (
      doc.components as { schemas: Record<string, Record<string, unknown>> }
    ).schemas;
    expect(schemas.SystemUserRolesRow).toBeDefined();
    expect(schemas.SystemUserRolesWriteInput).toBeDefined();
  });

  it('exposes only GET routes (no POST, PATCH, or DELETE) for read-only views', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const paths = doc.paths as Record<string, Record<string, unknown>>;

    const viewCollection = paths['/published_posts_summary'];
    expect(viewCollection?.get).toBeDefined();
    expect(viewCollection?.post).toBeUndefined();

    const viewItem = paths['/published_posts_summary/{id}'];
    expect(viewItem?.get).toBeDefined();
    expect(viewItem?.patch).toBeUndefined();
    expect(viewItem?.delete).toBeUndefined();

    const schemas = (
      doc.components as { schemas: Record<string, Record<string, unknown>> }
    ).schemas;
    expect(schemas.PublishedPostsSummaryRow).toBeDefined();
    expect(schemas.PublishedPostsSummaryWriteInput).toBeUndefined();
  });

  it('excludes internal system tables (system_sessions) from paths and schemas', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const paths = doc.paths as Record<string, unknown>;
    const schemas = (doc.components as { schemas: Record<string, unknown> }).schemas;

    expect(paths['/system/sessions']).toBeUndefined();
    expect(paths['/system/sessions/{id}']).toBeUndefined();
    expect(paths['/system_sessions']).toBeUndefined();
    expect(schemas.SystemSessionsRow).toBeUndefined();
    expect(schemas.SystemSessionsWriteInput).toBeUndefined();
  });

  it('maps enum values, nullable 3.1 types, timestamps, and int8 string descriptions accurately', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const schemas = (
      doc.components as {
        schemas: Record<string, { properties: Record<string, Record<string, unknown>> }>;
      }
    ).schemas;

    const postsRow = schemas.PostsRow;
    expect(postsRow).toBeDefined();
    if (!postsRow) {
      throw new Error('Expected PostsRow schema');
    }
    const postsProps = postsRow.properties;

    // int8 / bigint serialized as string with explicit description
    expect(postsProps.id).toMatchObject({
      type: 'string',
    });
    expect(String(postsProps.id?.description)).toContain('int8');
    expect(String(postsProps.id?.description)).toContain('string');

    // Postgres ENUM values preserved
    expect(postsProps.status).toEqual({
      type: 'string',
      enum: ['draft', 'published', 'archived'],
    });

    // OpenAPI 3.1 nullable type array
    expect(postsProps.subtitle).toEqual({
      type: ['string', 'null'],
    });

    // Nullable timestamptz with ISO date-time format
    expect(postsProps.published_at).toEqual({
      type: ['string', 'null'],
      format: 'date-time',
    });
  });

  it('redacts write-only password_hash from SystemUsersRow while keeping it in SystemUsersWriteInput', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const schemas = (
      doc.components as {
        schemas: Record<
          string,
          { properties: Record<string, unknown>; required?: string[] }
        >;
      }
    ).schemas;

    const rowSchema = schemas.SystemUsersRow;
    const writeSchema = schemas.SystemUsersWriteInput;

    expect(rowSchema).toBeDefined();
    expect(rowSchema?.properties.id).toBeDefined();
    expect(rowSchema?.properties.email).toBeDefined();
    expect(rowSchema?.properties.password_hash).toBeUndefined();
    expect(rowSchema?.required).not.toContain('password_hash');

    expect(writeSchema).toBeDefined();
    expect(writeSchema?.properties.password_hash).toEqual({
      type: ['string', 'null'],
    });
  });

  it('describes /system/health { data } envelope, optional /system/login provider, required /system/logout body, and enableSystemTables: false', () => {
    const registry = createFixtureRegistry();
    const doc = generateOpenApiDocument(registry);
    const paths = doc.paths as Record<string, Record<string, unknown>>;

    // 1. /system/health wraps payload inside { data: { status, database, timestamp } }
    const healthGet = paths['/system/health']?.get as {
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: Record<string, unknown>;
            };
          };
        };
      };
    };
    expect(healthGet.responses['200'].content['application/json'].schema).toEqual({
      type: 'object',
      required: ['data'],
      properties: {
        data: {
          type: 'object',
          required: ['status', 'database', 'timestamp'],
          properties: {
            status: { type: 'string', enum: ['ok'] },
            database: { type: 'string', enum: ['connected'] },
            timestamp: { type: 'string', format: 'date-time' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    });

    // 2. /system/login defines password, magic_link, and oauth sign-in variants
    const loginPost = paths['/system/login']?.post as {
      requestBody: {
        required: boolean;
        content: {
          'application/json': {
            schema: {
              oneOf: Array<{
                required: string[];
                properties: Record<string, unknown>;
              }>;
            };
          };
        };
      };
    };
    const loginSchema = loginPost.requestBody.content['application/json'].schema;
    expect(loginPost.requestBody.required).toBe(true);
    expect(loginSchema.oneOf).toHaveLength(3);
    expect(loginSchema.oneOf[0]?.required).toEqual(['email', 'password']);
    expect(loginSchema.oneOf[0]?.properties.provider).toEqual({
      type: 'string',
      enum: ['password'],
    });
    expect(loginSchema.oneOf[1]?.required).toEqual(['provider', 'token']);
    expect(loginSchema.oneOf[2]?.required).toEqual(['provider', 'code']);

    // 3. /system/logout requires requestBody with `refresh_token`
    const logoutPost = paths['/system/logout']?.post as {
      requestBody: {
        required: boolean;
        content: {
          'application/json': {
            schema: {
              required: string[];
              properties: Record<string, unknown>;
            };
          };
        };
      };
    };
    const logoutSchema = logoutPost.requestBody.content['application/json'].schema;
    expect(logoutPost.requestBody.required).toBe(true);
    expect(logoutSchema.required).toEqual(['refresh_token']);
    expect(logoutSchema.properties.refresh_token).toEqual({ type: 'string' });

    // 4. enableSystemTables: false omits exposed system tables such as /system/user_roles
    const disabledSystemDoc = generateOpenApiDocument(registry, {
      enableSystemTables: false,
    });
    const disabledPaths = disabledSystemDoc.paths as Record<string, unknown>;
    const disabledSchemas = (
      disabledSystemDoc.components as { schemas: Record<string, unknown> }
    ).schemas;

    expect(disabledPaths['/system/user_roles']).toBeUndefined();
    expect(disabledPaths['/system/user_roles/{id}']).toBeUndefined();
    expect(disabledPaths['/system/users']).toBeUndefined();
    expect(disabledPaths['/system/users/{id}']).toBeUndefined();
    expect(disabledSchemas.SystemUserRolesRow).toBeUndefined();
    expect(disabledSchemas.SystemUserRolesWriteInput).toBeUndefined();
    expect(disabledPaths['/posts']).toBeDefined();
  });

  it('includes Schema Builder routes for admins/unscoped docs and omits them when canRefreshSchema is false', () => {
    const registry = createFixtureRegistry();

    // Unscoped / admin OpenAPI document includes all Schema Builder endpoints
    const adminDoc = generateOpenApiDocument(registry);
    const adminPaths = adminDoc.paths as Record<string, Record<string, unknown>>;

    expect(adminPaths['/system/schema']?.get).toBeDefined();
    expect(adminPaths['/system/schema/tables']?.post).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}']?.get).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}']?.patch).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}']?.delete).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}/columns']?.post).toBeDefined();
    expect(
      adminPaths['/system/schema/tables/{table}/columns/{column}']?.patch,
    ).toBeDefined();
    expect(
      adminPaths['/system/schema/tables/{table}/columns/{column}']?.delete,
    ).toBeDefined();
    expect(adminPaths['/system/schema/relationships']?.post).toBeDefined();
    expect(
      adminPaths['/system/schema/relationships/{table}/{constraintName}']?.patch,
    ).toBeDefined();
    expect(
      adminPaths['/system/schema/relationships/{table}/{constraintName}']?.delete,
    ).toBeDefined();

    // Explicit permissions snapshot with canRefreshSchema: true exposes Schema Builder routes
    const permittedDoc = generateOpenApiDocument(registry, {
      permissions: {
        canRefreshSchema: true,
        canBatch: true,
        tables: new Map(),
      },
    });
    const permittedPaths = permittedDoc.paths as Record<string, Record<string, unknown>>;
    expect(permittedPaths['/system/schema']?.get).toBeDefined();
    expect(permittedPaths['/system/schema/tables']?.post).toBeDefined();
    expect(permittedPaths['/system/schema/tables/{table}']?.get).toBeDefined();
    expect(permittedPaths['/system/schema/relationships']?.post).toBeDefined();
    expect(
      permittedPaths['/system/schema/relationships/{table}/{constraintName}']?.patch,
    ).toBeDefined();

    // When canRefreshSchema: false (and canManageSchema is not true), Schema Builder routes are omitted
    const restrictedDoc = generateOpenApiDocument(registry, {
      permissions: {
        canRefreshSchema: false,
        canBatch: true,
        tables: new Map(),
      },
    });
    const restrictedPaths = restrictedDoc.paths as Record<
      string,
      Record<string, unknown> | undefined
    >;

    expect(restrictedPaths['/system/schema']).toBeUndefined();
    expect(restrictedPaths['/system/schema/tables']).toBeUndefined();
    expect(restrictedPaths['/system/schema/tables/{table}']).toBeUndefined();
    expect(restrictedPaths['/system/schema/tables/{table}']?.get).toBeUndefined();
    expect(restrictedPaths['/system/schema/tables/{table}/columns']).toBeUndefined();
    expect(
      restrictedPaths['/system/schema/tables/{table}/columns/{column}'],
    ).toBeUndefined();
    expect(restrictedPaths['/system/schema/relationships']).toBeUndefined();
    expect(
      restrictedPaths['/system/schema/relationships/{table}/{constraintName}'],
    ).toBeUndefined();
    expect(
      restrictedPaths['/system/schema/relationships/{table}/{constraintName}']?.patch,
    ).toBeUndefined();
    expect(restrictedPaths['/system/schema/refresh']).toBeUndefined();
    expect(restrictedPaths['/system/batch']).toBeDefined();
  });

  it('documents collection DELETE /post_tags (?filter=...) on composite-PK post_tags and password on SystemUsersWriteInput', () => {
    const doc = generateOpenApiDocument(createFixtureRegistry());
    const paths = doc.paths as Record<string, Record<string, unknown>>;
    const schemas = (
      doc.components as {
        schemas: Record<
          string,
          { properties: Record<string, unknown>; required?: string[] }
        >;
      }
    ).schemas;

    const postTagsCollection = paths['/post_tags'];
    expect(postTagsCollection?.delete).toBeDefined();
    expect(paths['/post_tags/{id}']).toBeUndefined();

    const deleteOp = postTagsCollection?.delete as {
      parameters: Array<{
        name: string;
        in: string;
        required: boolean;
        schema: Record<string, unknown>;
      }>;
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: {
                required: string[];
                properties: {
                  meta: {
                    required: string[];
                    properties: Record<string, unknown>;
                  };
                };
              };
            };
          };
        };
      };
    };

    expect(deleteOp.parameters).toEqual([
      expect.objectContaining({
        name: 'filter',
        in: 'query',
        required: true,
        schema: { type: 'string' },
      }),
    ]);
    expect(deleteOp.responses['200'].content['application/json'].schema.required).toEqual(
      ['data', 'meta'],
    );
    expect(
      deleteOp.responses['200'].content['application/json'].schema.properties.meta,
    ).toMatchObject({
      required: ['deleted_count'],
      properties: {
        deleted_count: { type: 'integer' },
      },
    });

    const systemUsersWrite = schemas.SystemUsersWriteInput;
    expect(systemUsersWrite?.properties.password).toEqual({
      type: ['string', 'null'],
      minLength: 8,
      maxLength: 256,
      description: 'Plaintext password hashed server-side before saving',
    });
    expect(schemas.SystemUsersRow?.properties.password).toBeUndefined();
    expect(schemas.SystemUsersRow?.properties.password_hash).toBeUndefined();
  });

  it('documents polymorphic in /system/schema/relationships and nested relation inputs on <Table>WriteInput', () => {
    const registry = createFixtureRegistry();
    const authorsTable = createTable(
      {
        name: 'authors',
        routePath: '/authors',
        routeSlug: 'authors',
        primaryKey: ['id'],
      },
      [
        createColumn({
          name: 'id',
          dataType: 'bigint',
          udtName: 'int8',
          jsonType: 'string',
          isPrimaryKey: true,
          isLargeInteger: true,
        }),
        createColumn({ name: 'name' }),
      ],
    );
    const commentsTable = createTable(
      {
        name: 'comments',
        routePath: '/comments',
        routeSlug: 'comments',
        primaryKey: ['id'],
      },
      [
        createColumn({
          name: 'id',
          dataType: 'bigint',
          udtName: 'int8',
          jsonType: 'string',
          isPrimaryKey: true,
          isLargeInteger: true,
        }),
        createColumn({
          name: 'post_id',
          dataType: 'bigint',
          udtName: 'int8',
          jsonType: 'string',
          isLargeInteger: true,
        }),
        createColumn({ name: 'body' }),
      ],
    );
    const tagsTable = createTable(
      {
        name: 'tags',
        routePath: '/tags',
        routeSlug: 'tags',
        primaryKey: ['id'],
      },
      [
        createColumn({
          name: 'id',
          dataType: 'integer',
          udtName: 'int4',
          jsonType: 'integer',
          isPrimaryKey: true,
        }),
        createColumn({ name: 'name' }),
      ],
    );

    const basePosts = registry.tables.get('posts');
    if (!basePosts) {
      throw new Error('Expected posts table');
    }
    const postsWithRelations = createTable(
      {
        name: 'posts',
        routePath: '/posts',
        routeSlug: 'posts',
        primaryKey: ['id'],
        relations: new Map([
          [
            'author',
            {
              kind: 'many-to-one',
              name: 'author',
              sourceTable: 'posts',
              sourceColumn: 'author_id',
              targetTable: 'authors',
              targetColumn: 'id',
            },
          ],
          [
            'comments',
            {
              kind: 'one-to-many',
              name: 'comments',
              sourceTable: 'posts',
              sourceColumn: 'id',
              targetTable: 'comments',
              targetColumn: 'post_id',
            },
          ],
          [
            'tags',
            {
              kind: 'many-to-many',
              name: 'tags',
              sourceTable: 'posts',
              sourceColumn: 'id',
              junctionTable: 'post_tags',
              junctionSourceColumn: 'post_id',
              junctionTargetColumn: 'tag_id',
              targetTable: 'tags',
              targetColumn: 'id',
            },
          ],
          [
            'subject',
            {
              kind: 'polymorphic',
              name: 'subject',
              sourceTable: 'posts',
              typeColumn: 'subject_table',
              keyColumn: 'subject_id',
              allowedTables: ['authors', 'tags'],
            },
          ],
        ]),
      },
      [
        ...Array.from(basePosts.columns.values()),
        createColumn({
          name: 'author_id',
          dataType: 'bigint',
          udtName: 'int8',
          jsonType: 'string',
          isNullable: true,
          isLargeInteger: true,
        }),
      ],
    );

    const nextTables = new Map(registry.tables);
    nextTables.set('posts', postsWithRelations);
    nextTables.set('authors', authorsTable);
    nextTables.set('comments', commentsTable);
    nextTables.set('tags', tagsTable);

    const nextUserRouteMap = new Map(registry.userRouteMap);
    nextUserRouteMap.set('posts', postsWithRelations);
    nextUserRouteMap.set('authors', authorsTable);
    nextUserRouteMap.set('comments', commentsTable);
    nextUserRouteMap.set('tags', tagsTable);

    const doc = generateOpenApiDocument({
      ...registry,
      tables: nextTables,
      userRouteMap: nextUserRouteMap,
    });

    const paths = doc.paths as Record<string, Record<string, unknown>>;
    const relPost = paths['/system/schema/relationships']?.post as {
      requestBody: {
        content: {
          'application/json': {
            schema: { oneOf: Array<{ properties: { kind: { enum: string[] } } }> };
          };
        };
      };
    };
    const relationshipKinds = relPost.requestBody.content[
      'application/json'
    ].schema.oneOf.flatMap((item) => item.properties.kind.enum);
    expect(relationshipKinds).toEqual(['many-to-one', 'many-to-many', 'polymorphic']);

    const schemas = (
      doc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;
    const postsWriteProps = schemas.PostsWriteInput?.properties ?? {};
    expect(postsWriteProps.author).toBeDefined();
    expect(postsWriteProps.comments).toBeDefined();
    expect(postsWriteProps.tags).toBeDefined();
    expect(postsWriteProps.subject).toBeUndefined();

    // Nested M2M write schema exposes `link` and `unlink` (not legacy `connect` / `disconnect`)
    const tagsM2mSchema = postsWriteProps.tags as {
      oneOf?: Array<{ properties?: Record<string, unknown> }>;
    };
    const m2mObjectBranch = tagsM2mSchema.oneOf?.find(
      (branch) => branch.properties !== undefined,
    );
    expect(m2mObjectBranch?.properties?.link).toBeDefined();
    expect(m2mObjectBranch?.properties?.unlink).toBeDefined();
    expect(m2mObjectBranch?.properties?.connect).toBeUndefined();
    expect(m2mObjectBranch?.properties?.disconnect).toBeUndefined();
  });

  it('handles mutual circular relations (authors <-> posts) and self-referential tables without recursion errors and conceals unpermitted nested write relations', async () => {
    const authorsTable = createTable(
      {
        name: 'authors',
        routePath: '/authors',
        routeSlug: 'authors',
        primaryKey: ['id'],
        relations: new Map([
          [
            'posts',
            {
              kind: 'one-to-many',
              name: 'posts',
              sourceTable: 'authors',
              sourceColumn: 'id',
              targetTable: 'posts',
              targetColumn: 'author_id',
            },
          ],
          [
            'mentor',
            {
              kind: 'many-to-one',
              name: 'mentor',
              sourceTable: 'authors',
              sourceColumn: 'mentor_id',
              targetTable: 'authors',
              targetColumn: 'id',
            },
          ],
        ]),
      },
      [
        createColumn({ name: 'id', isPrimaryKey: true }),
        createColumn({ name: 'mentor_id', isNullable: true }),
        createColumn({ name: 'name' }),
      ],
    );

    const postsTable = createTable(
      {
        name: 'posts',
        routePath: '/posts',
        routeSlug: 'posts',
        primaryKey: ['id'],
        relations: new Map([
          [
            'author',
            {
              kind: 'many-to-one',
              name: 'author',
              sourceTable: 'posts',
              sourceColumn: 'author_id',
              targetTable: 'authors',
              targetColumn: 'id',
            },
          ],
        ]),
      },
      [
        createColumn({ name: 'id', isPrimaryKey: true }),
        createColumn({ name: 'author_id', isNullable: true }),
        createColumn({ name: 'title' }),
      ],
    );

    const circularRegistry: SchemaRegistry = {
      schemaName: 'public',
      tables: new Map([
        ['authors', authorsTable],
        ['posts', postsTable],
      ]),
      userRouteMap: new Map([
        ['authors', authorsTable],
        ['posts', postsTable],
      ]),
      systemRouteMap: new Map(),
      warnings: [],
      refreshedAt: '2026-11-29T00:00:00.000Z',
    };

    const unscopedDoc = generateOpenApiDocument(circularRegistry);
    const unscopedSchemas = (
      unscopedDoc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;
    expect(unscopedSchemas.AuthorsWriteInput?.properties.posts).toBeDefined();
    expect(unscopedSchemas.AuthorsWriteInput?.properties.mentor).toBeDefined();
    expect(unscopedSchemas.PostsWriteInput?.properties.author).toBeDefined();

    // Scoped caller who can create/read posts (including author_id) WITHOUT any access to authors:
    // `author` relation property on PostsWriteInput must be concealed!
    const scopedGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'posts' && (action === 'read' || action === 'create')) {
            return [{ table: 'posts', action, columns: ['id', 'title', 'author_id'] }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) =>
          action === 'health' || action === 'openapi',
      },
    });

    const scopedDoc = await generateScopedOpenApiDocument(circularRegistry, scopedGate, {
      userId: '00000000-0000-0000-0000-000000000077',
      isAdmin: false,
      roleIds: [],
    });
    const scopedSchemas = (
      scopedDoc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;
    expect(scopedSchemas.AuthorsRow).toBeUndefined();
    expect(scopedSchemas.AuthorsWriteInput).toBeUndefined();
    expect(scopedSchemas.PostsWriteInput?.properties.title).toBeDefined();
    expect(scopedSchemas.PostsWriteInput?.properties.author_id).toBeDefined();
    expect(scopedSchemas.PostsWriteInput?.properties.author).toBeUndefined();
  });
});

describe('generateScopedOpenApiDocument', () => {
  it('conceals all unpermitted user/system tables, component schemas, /system/schema/refresh, and /system/batch for a zero-grant caller', async () => {
    const registry = createFixtureRegistry();
    const accessGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: () => [],
        canPerformSystemAction: (_actor, action) =>
          action === 'health' || action === 'openapi',
      },
    });

    const doc = await generateScopedOpenApiDocument(
      registry,
      accessGate,
      createAnonymousActor(),
    );

    expect(doc.openapi).toBe('3.1.0');

    const paths = doc.paths as Record<string, Record<string, unknown>>;
    expect(paths['/system/health']?.get).toBeDefined();
    expect(paths['/system/openapi.json']?.get).toBeDefined();
    expect(paths['/system/login']?.post).toBeDefined();
    expect(paths['/system/refresh']?.post).toBeDefined();
    expect(paths['/system/logout']?.post).toBeDefined();
    expect(paths['/system/password_reset/request']?.post).toBeDefined();
    expect(paths['/system/password_reset/confirm']?.post).toBeDefined();

    // Hidden user/system tables and restricted platform actions
    expect(paths['/posts']).toBeUndefined();
    expect(paths['/posts/{id}']).toBeUndefined();
    expect(paths['/post_tags']).toBeUndefined();
    expect(paths['/published_posts_summary']).toBeUndefined();
    expect(paths['/published_posts_summary/{id}']).toBeUndefined();
    expect(paths['/system/users']).toBeUndefined();
    expect(paths['/system/users/{id}']).toBeUndefined();
    expect(paths['/system/user_roles']).toBeUndefined();
    expect(paths['/system/user_roles/{id}']).toBeUndefined();
    expect(paths['/system/schema/refresh']).toBeUndefined();
    expect(paths['/system/batch']).toBeUndefined();

    // Zero table component schemas leaked
    const schemas = (doc.components as { schemas: Record<string, unknown> }).schemas;
    expect(schemas.PostsRow).toBeUndefined();
    expect(schemas.PostsWriteInput).toBeUndefined();
    expect(schemas.PostTagsRow).toBeUndefined();
    expect(schemas.PostTagsWriteInput).toBeUndefined();
    expect(schemas.PublishedPostsSummaryRow).toBeUndefined();
    expect(schemas.SystemUsersRow).toBeUndefined();
    expect(schemas.SystemUsersWriteInput).toBeUndefined();
    expect(schemas.SystemUserRolesRow).toBeUndefined();
    expect(schemas.SystemUserRolesWriteInput).toBeUndefined();
  });

  it('exposes only GET /posts and GET /posts/{id} with PostsRow restricted to ["id", "title"] for a read-only scoped caller', async () => {
    const registry = createFixtureRegistry();
    const readerActor: RequestActor = {
      userId: '00000000-0000-0000-0000-000000000042',
      isAdmin: false,
      roleIds: [],
    };

    const accessGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'posts' && action === 'read') {
            return [{ table: 'posts', action: 'read', columns: ['id', 'title'] }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) =>
          action === 'health' || action === 'openapi' || action === 'batch',
      },
    });

    const doc = await generateScopedOpenApiDocument(registry, accessGate, readerActor);
    const paths = doc.paths as Record<string, Record<string, unknown>>;
    const schemas = (
      doc.components as {
        schemas: Record<
          string,
          { properties: Record<string, unknown>; required?: string[] }
        >;
      }
    ).schemas;

    expect(paths['/posts']?.get).toBeDefined();
    expect(paths['/posts']?.post).toBeUndefined();
    expect(paths['/posts']?.delete).toBeUndefined();

    expect(paths['/posts/{id}']?.get).toBeDefined();
    expect(paths['/posts/{id}']?.patch).toBeUndefined();
    expect(paths['/posts/{id}']?.delete).toBeUndefined();

    const postsRow = schemas.PostsRow;
    expect(postsRow).toBeDefined();
    expect(Object.keys(postsRow?.properties ?? {})).toEqual(['id', 'title']);
    expect(postsRow?.required).toEqual(['id', 'title']);
    expect(schemas.PostsWriteInput).toBeUndefined();

    // Unpermitted tables and schema refresh remain concealed
    expect(paths['/post_tags']).toBeUndefined();
    expect(paths['/system/users']).toBeUndefined();
    expect(paths['/system/user_roles']).toBeUndefined();
    expect(paths['/system/schema/refresh']).toBeUndefined();
  });

  it('documents DELETE /post_tags (?filter=...) and SystemUsersWriteInput.password for authorized callers', async () => {
    const registry = createFixtureRegistry();
    const scopedUserCreator: RequestActor = {
      userId: '00000000-0000-0000-0000-000000000099',
      isAdmin: false,
      roleIds: [],
    };

    const accessGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'post_tags' && (action === 'read' || action === 'delete')) {
            return [{ table: 'post_tags', action, columns: '*' }];
          }
          if (table === 'system_users' && action === 'create') {
            return [
              {
                table: 'system_users',
                action: 'create',
                columns: ['email', 'password'],
              },
            ];
          }
          return [];
        },
      },
    });

    const doc = await generateScopedOpenApiDocument(
      registry,
      accessGate,
      scopedUserCreator,
    );
    const paths = doc.paths as Record<string, Record<string, unknown>>;
    const schemas = (
      doc.components as {
        schemas: Record<
          string,
          { properties: Record<string, unknown>; required?: string[] }
        >;
      }
    ).schemas;

    expect(paths['/post_tags']?.get).toBeDefined();
    expect(paths['/post_tags']?.delete).toBeDefined();
    expect(paths['/post_tags']?.post).toBeUndefined();
    expect(paths['/post_tags/{id}']).toBeUndefined();

    expect(paths['/system/users']?.post).toBeDefined();
    expect(paths['/system/users']?.get).toBeUndefined();
    expect(Object.keys(schemas.SystemUsersWriteInput?.properties ?? {}).sort()).toEqual([
      'email',
      'password',
    ]);
    expect(schemas.SystemUsersRow?.properties).toEqual({});
  });

  it('exposes Schema Builder endpoints in scoped OpenAPI for admins and conceals them from non-admins', async () => {
    const registry = createFixtureRegistry();
    const accessGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: () => [],
        canPerformSystemAction: (_actor, action) =>
          action === 'health' || action === 'openapi',
      },
    });

    const adminActor: RequestActor = {
      userId: '00000000-0000-0000-0000-000000000001',
      isAdmin: true,
      roleIds: [],
    };
    const memberActor: RequestActor = {
      userId: '00000000-0000-0000-0000-000000000002',
      isAdmin: false,
      roleIds: [],
    };

    const adminDoc = await generateScopedOpenApiDocument(
      registry,
      accessGate,
      adminActor,
    );
    const adminPaths = adminDoc.paths as Record<string, Record<string, unknown>>;
    expect(adminPaths['/system/schema']?.get).toBeDefined();
    expect(adminPaths['/system/schema/tables']?.post).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}']?.get).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}']?.patch).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}']?.delete).toBeDefined();
    expect(adminPaths['/system/schema/tables/{table}/columns']?.post).toBeDefined();
    expect(
      adminPaths['/system/schema/tables/{table}/columns/{column}']?.patch,
    ).toBeDefined();
    expect(
      adminPaths['/system/schema/tables/{table}/columns/{column}']?.delete,
    ).toBeDefined();
    expect(adminPaths['/system/schema/relationships']?.post).toBeDefined();
    expect(
      adminPaths['/system/schema/relationships/{table}/{constraintName}']?.patch,
    ).toBeDefined();
    expect(
      adminPaths['/system/schema/relationships/{table}/{constraintName}']?.delete,
    ).toBeDefined();

    const memberDoc = await generateScopedOpenApiDocument(
      registry,
      accessGate,
      memberActor,
    );
    const memberPaths = memberDoc.paths as Record<
      string,
      Record<string, unknown> | undefined
    >;
    expect(memberPaths['/system/schema']).toBeUndefined();
    expect(memberPaths['/system/schema/tables']).toBeUndefined();
    expect(memberPaths['/system/schema/tables/{table}']).toBeUndefined();
    expect(memberPaths['/system/schema/tables/{table}']?.get).toBeUndefined();
    expect(memberPaths['/system/schema/tables/{table}/columns']).toBeUndefined();
    expect(memberPaths['/system/schema/tables/{table}/columns/{column}']).toBeUndefined();
    expect(memberPaths['/system/schema/relationships']).toBeUndefined();
    expect(
      memberPaths['/system/schema/relationships/{table}/{constraintName}'],
    ).toBeUndefined();
    expect(
      memberPaths['/system/schema/relationships/{table}/{constraintName}']?.patch,
    ).toBeUndefined();
  });

  it('documents POST /system/files/upload and GET /system/files/{id}/content per system_files permissions while omitting direct POST /system/files', async () => {
    const baseRegistry = createFixtureRegistry();
    const systemFilesTable = createTable(
      {
        name: 'system_files',
        routePath: '/system/files',
        routeSlug: 'files',
        isSystem: true,
        primaryKey: ['id'],
      },
      [
        createColumn({
          name: 'id',
          dataType: 'uuid',
          udtName: 'uuid',
          jsonType: 'string',
          isPrimaryKey: true,
          hasDefault: true,
        }),
        createColumn({ name: 'storage' }),
        createColumn({ name: 'storage_key' }),
        createColumn({ name: 'original_filename' }),
        createColumn({ name: 'title', isNullable: true }),
        createColumn({ name: 'mime_type' }),
        createColumn({
          name: 'size_bytes',
          dataType: 'bigint',
          udtName: 'int8',
          jsonType: 'string',
          isLargeInteger: true,
        }),
        createColumn({ name: 'checksum_sha256' }),
        createColumn({
          name: 'metadata',
          dataType: 'jsonb',
          udtName: 'jsonb',
          jsonType: 'object',
        }),
      ],
    );

    const tables = new Map(baseRegistry.tables);
    tables.set('system_files', systemFilesTable);
    const systemRoutes = new Map(baseRegistry.systemRouteMap);
    systemRoutes.set('files', systemFilesTable);
    const registryWithFiles: SchemaRegistry = {
      ...baseRegistry,
      tables,
      systemRouteMap: systemRoutes,
    };

    const uploaderGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'system_files' && action === 'create') {
            return [{ table: 'system_files', action: 'create', columns: ['title'] }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });

    const uploaderDoc = await generateScopedOpenApiDocument(
      registryWithFiles,
      uploaderGate,
      { userId: '00000000-0000-0000-0000-000000000010', isAdmin: false, roleIds: [] },
    );
    const uploaderPaths = uploaderDoc.paths as Record<string, Record<string, unknown>>;
    expect(uploaderPaths['/system/files/upload']?.post).toBeDefined();
    expect(uploaderPaths['/system/files/{id}/content']).toBeUndefined();
    expect(uploaderPaths['/system/files']).toBeUndefined();

    const readerUpdaterGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'system_files' && (action === 'read' || action === 'update')) {
            return [
              {
                table: 'system_files',
                action,
                columns: ['id', 'title', 'original_filename', 'storage_key'],
              },
            ];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });

    const readerDoc = await generateScopedOpenApiDocument(
      registryWithFiles,
      readerUpdaterGate,
      { userId: '00000000-0000-0000-0000-000000000011', isAdmin: false, roleIds: [] },
    );
    const readerPaths = readerDoc.paths as Record<string, Record<string, unknown>>;
    const readerSchemas = (
      readerDoc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;
    expect(readerPaths['/system/files/upload']).toBeUndefined();
    expect(readerPaths['/system/files/{id}/content']?.get).toBeDefined();
    expect(readerPaths['/system/files']?.get).toBeDefined();
    expect(readerPaths['/system/files']?.post).toBeUndefined();
    expect(readerPaths['/system/files/{id}']?.patch).toBeDefined();
    // Immutable storage_key is excluded from SystemFilesWriteInput
    expect(readerSchemas.SystemFilesWriteInput?.properties.storage_key).toBeUndefined();
    expect(readerSchemas.SystemFilesWriteInput?.properties.title).toBeDefined();
  });

  it('documents merged GET/POST/DELETE on /system/api_tokens and POST /system/mcp while omitting write-only token_hash and immutable columns', async () => {
    const baseRegistry = createFixtureRegistry();
    const systemApiTokensTable = createTable(
      {
        name: 'system_api_tokens',
        routePath: '/system/api_tokens',
        routeSlug: 'api_tokens',
        isSystem: true,
        primaryKey: ['id'],
      },
      [
        createColumn({
          name: 'id',
          dataType: 'uuid',
          udtName: 'uuid',
          jsonType: 'string',
          isPrimaryKey: true,
          hasDefault: true,
        }),
        createColumn({
          name: 'user_id',
          dataType: 'uuid',
          udtName: 'uuid',
          jsonType: 'string',
        }),
        createColumn({
          name: 'name',
          dataType: 'text',
          udtName: 'text',
          jsonType: 'string',
        }),
        createColumn({
          name: 'token_prefix',
          dataType: 'text',
          udtName: 'text',
          jsonType: 'string',
        }),
        createColumn({
          name: 'token_hash',
          dataType: 'text',
          udtName: 'text',
          jsonType: 'string',
        }),
        createColumn({
          name: 'expires_at',
          dataType: 'timestamp with time zone',
          udtName: 'timestamptz',
          jsonType: 'string',
          isNullable: true,
        }),
      ],
    );

    const nextTables = new Map(baseRegistry.tables);
    nextTables.set('system_api_tokens', systemApiTokensTable);
    const nextSystemRoutes = new Map(baseRegistry.systemRouteMap);
    nextSystemRoutes.set('api_tokens', systemApiTokensTable);

    const registry: SchemaRegistry = {
      ...baseRegistry,
      tables: nextTables,
      systemRouteMap: nextSystemRoutes,
    };

    const unscopedDoc = generateOpenApiDocument(registry);
    const unscopedPaths = unscopedDoc.paths as Record<string, Record<string, unknown>>;
    const unscopedSchemas = (
      unscopedDoc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;

    expect(unscopedPaths['/system/api-tokens']).toBeUndefined();
    expect(unscopedPaths['/system/api_tokens']?.get).toBeDefined();
    expect(unscopedPaths['/system/api_tokens']?.post).toBeDefined();
    expect(unscopedPaths['/system/api_tokens']?.delete).toBeDefined();
    expect(unscopedPaths['/system/api_tokens/{id}']?.patch).toBeDefined();
    expect(unscopedPaths['/system/api_tokens/{id}']?.delete).toBeDefined();
    expect(unscopedPaths['/system/mcp']?.post).toBeDefined();

    // token_hash is strictly concealed from SystemApiTokensRow and SystemApiTokensWriteInput
    expect(unscopedSchemas.SystemApiTokensRow?.properties.token_hash).toBeUndefined();
    expect(unscopedSchemas.SystemApiTokensRow?.properties.token_prefix).toBeDefined();
    expect(
      unscopedSchemas.SystemApiTokensWriteInput?.properties.token_hash,
    ).toBeUndefined();
    expect(
      unscopedSchemas.SystemApiTokensWriteInput?.properties.token_prefix,
    ).toBeUndefined();
    expect(unscopedSchemas.SystemApiTokensWriteInput?.properties.user_id).toBeUndefined();
    expect(unscopedSchemas.SystemApiTokensWriteInput?.properties.name).toBeDefined();
    expect(
      unscopedSchemas.SystemApiTokensWriteInput?.properties.expires_at,
    ).toBeDefined();

    // Scoped AI caller sees /system/mcp while non-admin human caller does not
    const gate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: () => [],
      },
    });

    const aiScopedDoc = await generateScopedOpenApiDocument(registry, gate, {
      userId: '00000000-0000-0000-0000-000000000099',
      isAdmin: false,
      roleIds: [],
      userKind: 'ai',
    });
    const aiPaths = aiScopedDoc.paths as Record<string, Record<string, unknown>>;
    expect(aiPaths['/system/mcp']?.post).toBeDefined();

    const humanScopedDoc = await generateScopedOpenApiDocument(registry, gate, {
      userId: '00000000-0000-0000-0000-000000000098',
      isAdmin: false,
      roleIds: [],
      userKind: 'human',
    });
    const humanPaths = humanScopedDoc.paths as Record<string, Record<string, unknown>>;
    expect(humanPaths['/system/mcp']).toBeUndefined();

    // enableSystemTables: false omits both /system/api_tokens and /system/mcp
    const disabledDoc = generateOpenApiDocument(registry, { enableSystemTables: false });
    const disabledPaths = disabledDoc.paths as Record<string, unknown>;
    expect(disabledPaths['/system/api_tokens']).toBeUndefined();
    expect(disabledPaths['/system/mcp']).toBeUndefined();

    // Scoped /system/api_tokens path generation for create-only, read-only, and read+create policies
    const scopedActor: RequestActor = {
      userId: '00000000-0000-0000-0000-000000000071',
      isAdmin: false,
      roleIds: [],
    };

    const createOnlyTokensGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'system_api_tokens' && action === 'create') {
            return [{ table: 'system_api_tokens', action: 'create', columns: '*' }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });
    const createOnlyTokensDoc = await generateScopedOpenApiDocument(
      registry,
      createOnlyTokensGate,
      scopedActor,
    );
    const createOnlyPaths = createOnlyTokensDoc.paths as Record<
      string,
      Record<string, unknown>
    >;
    expect(createOnlyPaths['/system/api_tokens']?.post).toBeDefined();
    expect(createOnlyPaths['/system/api_tokens']?.get).toBeUndefined();
    expect(createOnlyPaths['/system/api_tokens']?.delete).toBeUndefined();
    const mintPostOp = createOnlyPaths['/system/api_tokens']?.post as {
      responses: {
        '201': {
          content: {
            'application/json': {
              schema: {
                properties: {
                  data: {
                    required: string[];
                    properties: Record<string, unknown>;
                  };
                };
              };
            };
          };
        };
      };
    };
    const mintResponseData =
      mintPostOp.responses['201'].content['application/json'].schema.properties.data;
    expect(mintResponseData.required).toEqual(['token', 'api_token']);
    expect(mintResponseData.properties.token).toMatchObject({ type: 'string' });
    expect(mintResponseData.properties.api_token).toEqual({
      $ref: '#/components/schemas/SystemApiTokensRow',
    });

    const readOnlyTokensGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'system_api_tokens' && action === 'read') {
            return [{ table: 'system_api_tokens', action: 'read', columns: '*' }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });
    const readOnlyTokensDoc = await generateScopedOpenApiDocument(
      registry,
      readOnlyTokensGate,
      scopedActor,
    );
    const readOnlyPaths = readOnlyTokensDoc.paths as Record<
      string,
      Record<string, unknown>
    >;
    expect(readOnlyPaths['/system/api_tokens']?.get).toBeDefined();
    expect(readOnlyPaths['/system/api_tokens']?.post).toBeUndefined();
    expect(readOnlyPaths['/system/api_tokens']?.delete).toBeUndefined();

    const readAndCreateTokensGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (
            table === 'system_api_tokens' &&
            (action === 'read' || action === 'create')
          ) {
            return [{ table: 'system_api_tokens', action, columns: '*' }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });
    const readAndCreateTokensDoc = await generateScopedOpenApiDocument(
      registry,
      readAndCreateTokensGate,
      scopedActor,
    );
    const readAndCreatePaths = readAndCreateTokensDoc.paths as Record<
      string,
      Record<string, unknown>
    >;
    expect(readAndCreatePaths['/system/api_tokens']?.get).toBeDefined();
    expect(readAndCreatePaths['/system/api_tokens']?.post).toBeDefined();
    expect(readAndCreatePaths['/system/api_tokens']?.delete).toBeUndefined();
  });

  it('documents POST /system/emails/send and envelope CRUD on /system/emails while omitting direct create/update and concealing email bodies', async () => {
    const baseRegistry = createFixtureRegistry();
    const systemEmailsTable = createTable(
      {
        name: 'system_emails',
        routePath: '/system/emails',
        routeSlug: 'emails',
        isSystem: true,
        primaryKey: ['id'],
        foreignKeys: [
          {
            constraintName: 'system_emails_sent_by_user_id_fkey',
            columns: ['sent_by_user_id'],
            referencedTable: 'system_users',
            referencedColumns: ['id'],
            hasCoveringIndex: true,
          },
        ],
      },
      [
        createColumn({
          name: 'id',
          dataType: 'uuid',
          udtName: 'uuid',
          jsonType: 'string',
          isPrimaryKey: true,
          hasDefault: true,
        }),
        createColumn({ name: 'status', hasDefault: true }),
        createColumn({ name: 'to_address' }),
        createColumn({ name: 'subject' }),
        createColumn({ name: 'text_body', isNullable: true }),
        createColumn({ name: 'html_body', isNullable: true }),
        createColumn({
          name: 'template_data',
          dataType: 'jsonb',
          udtName: 'jsonb',
          jsonType: 'object',
          isNullable: true,
        }),
        createColumn({
          name: 'sent_by_user_id',
          dataType: 'uuid',
          udtName: 'uuid',
          jsonType: 'string',
          isNullable: true,
        }),
        createColumn({
          name: 'attempts',
          dataType: 'integer',
          udtName: 'int4',
          jsonType: 'integer',
          hasDefault: true,
        }),
        createColumn({
          name: 'next_run_at',
          dataType: 'timestamp with time zone',
          udtName: 'timestamptz',
          jsonType: 'string',
          hasDefault: true,
        }),
        createColumn({
          name: 'locked_at',
          dataType: 'timestamp with time zone',
          udtName: 'timestamptz',
          jsonType: 'string',
          isNullable: true,
        }),
        createColumn({ name: 'last_error', isNullable: true }),
        createColumn({
          name: 'sent_at',
          dataType: 'timestamp with time zone',
          udtName: 'timestamptz',
          jsonType: 'string',
          isNullable: true,
        }),
        createColumn({
          name: 'created_at',
          dataType: 'timestamp with time zone',
          udtName: 'timestamptz',
          jsonType: 'string',
          hasDefault: true,
        }),
      ],
    );

    const existingUsers = baseRegistry.tables.get('system_users');
    if (!existingUsers) {
      throw new Error('Expected system_users in fixture registry');
    }
    const usersRelations = new Map(existingUsers.relations);
    usersRelations.set('system_emails', {
      name: 'system_emails',
      kind: 'one-to-many',
      sourceTable: 'system_users',
      sourceColumn: 'id',
      targetTable: 'system_emails',
      targetColumn: 'sent_by_user_id',
    });
    const usersWithEmailsRel: TableSchema = {
      ...existingUsers,
      relations: usersRelations,
    };

    const nextTables = new Map(baseRegistry.tables);
    nextTables.set('system_users', usersWithEmailsRel);
    nextTables.set('system_emails', systemEmailsTable);
    const nextSystemRoutes = new Map(baseRegistry.systemRouteMap);
    nextSystemRoutes.set('users', usersWithEmailsRel);
    nextSystemRoutes.set('emails', systemEmailsTable);

    const registry: SchemaRegistry = {
      ...baseRegistry,
      tables: nextTables,
      systemRouteMap: nextSystemRoutes,
    };

    // 1. Unscoped & admin OpenAPI
    const unscopedDoc = generateOpenApiDocument(registry);
    const unscopedPaths = unscopedDoc.paths as Record<string, Record<string, unknown>>;
    const unscopedSchemas = (
      unscopedDoc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;

    const sendPost = unscopedPaths['/system/emails/send']?.post as
      Record<string, unknown> | undefined;
    expect(sendPost).toBeDefined();
    expect(sendPost?.tags).toEqual(['Outbound Email']);
    expect(sendPost?.security).toEqual([{ bearerAuth: [] }]);

    const sendRequestSchema = (
      sendPost?.requestBody as
        | {
            content?: {
              'application/json'?: {
                schema?: {
                  required?: string[];
                  properties?: Record<string, unknown>;
                  additionalProperties?: boolean;
                };
              };
            };
          }
        | undefined
    )?.content?.['application/json']?.schema;
    expect(sendRequestSchema?.required).toEqual(['to']);
    expect(sendRequestSchema?.additionalProperties).toBe(false);
    expect(Object.keys(sendRequestSchema?.properties ?? {})).toEqual([
      'to',
      'from',
      'replyTo',
      'cc',
      'bcc',
      'subject',
      'text',
      'html',
      'templateId',
      'templateData',
      'attachments',
      'idempotencyKey',
    ]);

    const sendResponses = sendPost?.responses as Record<string, unknown> | undefined;
    expect(sendResponses?.['202']).toBeDefined();
    const send202DataSchema = (
      sendResponses?.['202'] as
        | {
            content?: {
              'application/json'?: {
                schema?: {
                  properties?: {
                    data?: {
                      required?: string[];
                      properties?: Record<string, { enum?: string[] }>;
                      additionalProperties?: boolean;
                    };
                  };
                };
              };
            };
          }
        | undefined
    )?.content?.['application/json']?.schema?.properties?.data;
    expect(send202DataSchema?.required).toEqual([
      'id',
      'status',
      'to_address',
      'subject',
      'created_at',
    ]);
    expect(send202DataSchema?.properties?.status?.enum).toEqual([
      'pending',
      'sending',
      'sent',
      'failed',
    ]);
    expect(send202DataSchema?.properties?.to_addresses).toBeDefined();
    expect(send202DataSchema?.properties?.template_id).toBeDefined();
    expect(send202DataSchema?.properties?.idempotency_key).toBeDefined();
    expect(sendResponses?.['400']).toBeDefined();
    expect(sendResponses?.['403']).toBeDefined();
    expect(sendResponses?.['404']).toBeDefined();
    expect(sendResponses?.['422']).toBeDefined();

    expect(unscopedPaths['/system/emails']?.get).toBeDefined();
    expect(unscopedPaths['/system/emails']?.delete).toBeDefined();
    expect(unscopedPaths['/system/emails']?.post).toBeUndefined();
    expect(unscopedPaths['/system/emails']?.patch).toBeUndefined();

    expect(unscopedPaths['/system/emails/{id}']?.get).toBeDefined();
    expect(unscopedPaths['/system/emails/{id}']?.delete).toBeDefined();
    expect(unscopedPaths['/system/emails/{id}']?.patch).toBeUndefined();
    expect(unscopedSchemas.SystemEmailsWriteInput).toBeUndefined();

    // 2. SystemEmailsRow conceals text_body, html_body, and template_data
    expect(unscopedSchemas.SystemEmailsRow).toBeDefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.id).toBeDefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.status).toBeDefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.to_address).toBeDefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.subject).toBeDefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.text_body).toBeUndefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.html_body).toBeUndefined();
    expect(unscopedSchemas.SystemEmailsRow?.properties.template_data).toBeUndefined();

    // Nested O2M relation to system_emails never advertises nested create or update
    const usersEmailsRelSchema = unscopedSchemas.SystemUsersWriteInput?.properties
      .system_emails as
      { oneOf?: Array<{ properties?: Record<string, unknown> }> } | undefined;
    const o2mObjectBranch = usersEmailsRelSchema?.oneOf?.find(
      (branch) => branch.properties !== undefined,
    );
    expect(o2mObjectBranch?.properties?.create).toBeUndefined();
    expect(o2mObjectBranch?.properties?.update).toBeUndefined();
    expect(o2mObjectBranch?.properties?.delete).toBeDefined();

    // Admin scoped OpenAPI matches unscoped email paths
    const adminGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: () => [],
      },
    });
    const adminDoc = await generateScopedOpenApiDocument(registry, adminGate, {
      userId: '00000000-0000-0000-0000-000000000001',
      isAdmin: true,
      roleIds: [],
    });
    const adminPaths = adminDoc.paths as Record<string, Record<string, unknown>>;
    expect(adminPaths['/system/emails/send']?.post).toBeDefined();
    expect(adminPaths['/system/emails']?.get).toBeDefined();
    expect(adminPaths['/system/emails']?.delete).toBeDefined();
    expect(adminPaths['/system/emails']?.post).toBeUndefined();
    expect(adminPaths['/system/emails/{id}']?.patch).toBeUndefined();

    // 3. Caller with ONLY create on system_emails sees POST /system/emails/send and NO /system/emails*
    const senderOnlyGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'system_emails' && action === 'create') {
            return [{ table: 'system_emails', action: 'create', columns: '*' }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });
    const senderOnlyDoc = await generateScopedOpenApiDocument(registry, senderOnlyGate, {
      userId: '00000000-0000-0000-0000-000000000021',
      isAdmin: false,
      roleIds: [],
    });
    const senderPaths = senderOnlyDoc.paths as Record<string, Record<string, unknown>>;
    const senderSchemas = (
      senderOnlyDoc.components as { schemas: Record<string, unknown> }
    ).schemas;
    expect(senderPaths['/system/emails/send']?.post).toBeDefined();
    expect(senderPaths['/system/emails']).toBeUndefined();
    expect(senderPaths['/system/emails/{id}']).toBeUndefined();
    expect(senderSchemas.SystemEmailsRow).toBeUndefined();
    expect(senderSchemas.SystemEmailsWriteInput).toBeUndefined();

    // 4. Caller with ONLY read on system_emails sees GET /system/emails* and NO send or delete
    const readerOnlyGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: (_actor, table, action) => {
          if (table === 'system_emails' && action === 'read') {
            return [{ table: 'system_emails', action: 'read', columns: '*' }];
          }
          return [];
        },
        canPerformSystemAction: (_actor, action) => action === 'openapi',
      },
    });
    const readerOnlyDoc = await generateScopedOpenApiDocument(registry, readerOnlyGate, {
      userId: '00000000-0000-0000-0000-000000000022',
      isAdmin: false,
      roleIds: [],
    });
    const readerPaths = readerOnlyDoc.paths as Record<string, Record<string, unknown>>;
    const readerSchemas = (
      readerOnlyDoc.components as {
        schemas: Record<string, { properties: Record<string, unknown> }>;
      }
    ).schemas;
    expect(readerPaths['/system/emails']?.get).toBeDefined();
    expect(readerPaths['/system/emails/{id}']?.get).toBeDefined();
    expect(readerPaths['/system/emails/send']).toBeUndefined();
    expect(readerPaths['/system/emails']?.delete).toBeUndefined();
    expect(readerPaths['/system/emails/{id}']?.delete).toBeUndefined();
    expect(readerSchemas.SystemEmailsRow?.properties.text_body).toBeUndefined();
    expect(readerSchemas.SystemEmailsRow?.properties.html_body).toBeUndefined();

    // 5. enableSystemTables: false omits both /system/emails/send and /system/emails*
    const disabledSystemDoc = generateOpenApiDocument(registry, {
      enableSystemTables: false,
    });
    const disabledSystemPaths = disabledSystemDoc.paths as Record<string, unknown>;
    expect(disabledSystemPaths['/system/emails/send']).toBeUndefined();
    expect(disabledSystemPaths['/system/emails']).toBeUndefined();
    expect(disabledSystemPaths['/system/emails/{id}']).toBeUndefined();
  });
});

describe('Self-hosted Scalar API reference (GET /system/docs)', () => {
  it('builds clean self-hosted HTML5 with Bearer spec reload bar, zero external CDN/proxy URLs, and telemetry disabled', () => {
    const html = buildScalarDocsHtml();

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('id="freebase-api-reference"');
    expect(html).toContain('id="freebase-docs-auth-form"');
    expect(html).toContain('id="freebase-docs-token"');
    expect(html).toContain('id="freebase-docs-clear"');
    expect(html).toContain('data-url="/system/openapi.json"');
    expect(html).toContain('<script src="/system/docs/scalar.js"></script>');
    expect(html).toContain('headers.Authorization = "Bearer " + token');
    expect(html).toContain(
      'placeholder="Paste Bearer token (JWT or freebase_...) to load your tables & routes"',
    );
    expect(html).toContain('window.Scalar.createApiReference');
    expect(html).toContain('window.sessionStorage');

    // Strictly zero external CDN, font, or Scalar proxy URLs
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toContain('cdn.jsdelivr.net');
    expect(html).not.toContain('proxy.scalar.com');
    expect(html).not.toContain('api.scalar.com');

    const configMatch = /data-configuration='([^']+)'/.exec(html);
    expect(configMatch?.[1]).toBeDefined();
    const parsedConfig = JSON.parse(configMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(parsedConfig).toMatchObject({
      showSidebar: true,
      hideClientButton: true,
      telemetry: false,
      showDeveloperTools: 'never',
      authentication: {
        preferredSecurityScheme: 'bearerAuth',
        securitySchemes: {
          bearerAuth: {
            token: '',
          },
        },
      },
    });
    expect(parsedConfig.proxyUrl).toBeUndefined();
  });

  it('resolves and caches a non-empty standalone.js bundle from @scalar/api-reference', async () => {
    const bundlePath = resolveScalarStandaloneBundlePath();
    expect(bundlePath.endsWith('standalone.js')).toBe(true);

    const firstBuffer = await resolveScalarStandaloneBundle();
    const secondBuffer = await resolveScalarStandaloneBundle();

    expect(Buffer.isBuffer(firstBuffer)).toBe(true);
    expect(firstBuffer.byteLength).toBeGreaterThan(100_000);
    expect(secondBuffer).toBe(firstBuffer);
    expect(firstBuffer.subarray(0, 512).toString('utf8').length).toBeGreaterThan(0);
  });

  it('documents GET /system/docs in OpenAPI and reserves /system/docs against table collisions', () => {
    const registry = createFixtureRegistry();
    const collidingSystemDocs = createTable(
      {
        name: 'system_docs',
        routePath: '/system/docs',
        routeSlug: 'docs',
        isSystem: true,
        primaryKey: ['id'],
      },
      [createColumn({ name: 'id', isPrimaryKey: true })],
    );
    const nextTables = new Map(registry.tables);
    nextTables.set('system_docs', collidingSystemDocs);
    const nextSystemRoutes = new Map(registry.systemRouteMap);
    nextSystemRoutes.set('docs', collidingSystemDocs);

    const doc = generateOpenApiDocument({
      ...registry,
      tables: nextTables,
      systemRouteMap: nextSystemRoutes,
    });
    const paths = doc.paths as Record<string, Record<string, unknown>>;
    const docsPath = paths['/system/docs'];

    expect(docsPath?.get).toMatchObject({
      tags: ['Platform'],
      responses: {
        '200': {
          content: {
            'text/html': {
              schema: { type: 'string' },
            },
          },
        },
      },
    });
    expect(docsPath?.post).toBeUndefined();
    expect(docsPath?.delete).toBeUndefined();
  });

  it('serves GET /system/docs and GET /system/docs/scalar.js when authorized and conceals both with 404 when openapi action is denied', async () => {
    const registry = createFixtureRegistry();
    const config = loadServerConfig({
      DATABASE_URL: 'postgres://localhost:5432/freebase_test',
    });

    const stubDbClient = {
      ping: () => Promise.resolve(),
    } as unknown as DatabaseClient;
    const stubTableHandlers = {} as unknown as TableHandlers;

    const createDocsTestApp = (allowOpenApi: boolean) => {
      const app = express();
      app.use(express.json());
      app.use(createAuthMiddleware());
      const gate = createAccessGate({
        bootstrapOpenAccess: false,
        policyProvider: {
          getRulesForActor: () => [],
          canPerformSystemAction: (_actor, action) =>
            action === 'openapi' ? allowOpenApi : false,
        },
      });
      app.use(
        '/system',
        createSystemRouter({
          dbClient: stubDbClient,
          accessGate: gate,
          config,
          getSchemaRegistry: () => registry,
          getOpenApiDocument: () => generateOpenApiDocument(registry),
          refreshSchema: () => Promise.resolve(registry),
          tableHandlers: stubTableHandlers,
          plugins: [],
          authRateLimiter: {
            middleware: (_req, _res, next) => {
              next();
            },
            reset: () => Promise.resolve(),
          },
        }),
      );
      app.use(notFoundHandler);
      app.use(errorHandler);
      return app;
    };

    const allowedApp = createDocsTestApp(true);
    const docsRes = await request(allowedApp).get('/system/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers['content-type']).toContain('text/html');
    expect(docsRes.text).toContain('id="freebase-api-reference"');
    expect(docsRes.text).toContain('id="freebase-docs-token"');
    expect(docsRes.text).toContain('src="/system/docs/scalar.js"');

    const bundleRes = await request(allowedApp).get('/system/docs/scalar.js');
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers['content-type']).toContain('application/javascript');
    expect(Buffer.byteLength(bundleRes.text, 'utf8')).toBeGreaterThan(100_000);

    // Reserved slug 'docs' rejects CRUD mutations even when system tables are enabled
    const postDocsRes = await request(allowedApp).post('/system/docs').send({});
    expect(postDocsRes.status).toBe(404);

    // Denied openapi permission conceals both routes with 404 NOT_FOUND
    const deniedApp = createDocsTestApp(false);
    const deniedDocsRes = await request(deniedApp).get('/system/docs');
    expect(deniedDocsRes.status).toBe(404);

    const deniedBundleRes = await request(deniedApp).get('/system/docs/scalar.js');
    expect(deniedBundleRes.status).toBe(404);
  });
});
