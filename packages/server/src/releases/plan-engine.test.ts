import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.js';
import { computeReleasePlan } from './plan-engine.js';
import {
  canonicalizeSnapshot,
  ReleaseError,
  validateReleaseSnapshot,
  type ReleaseSnapshotV1,
  type SnapshotTrigger,
} from './release-types.js';

function createBaseSnapshot(
  overrides: Partial<ReleaseSnapshotV1> = {},
): ReleaseSnapshotV1 {
  return {
    version: 1,
    generatedAt: '2026-12-03T12:00:00.000Z',
    enums: [
      {
        name: 'post_status',
        values: ['draft', 'published'],
      },
    ],
    tables: [
      {
        name: 'posts',
        columns: [
          {
            name: 'id',
            type: 'bigint',
            nullable: false,
            primaryKey: true,
            default: "nextval('posts_id_seq'::regclass)",
          },
          {
            name: 'title',
            type: 'text',
            nullable: false,
          },
          {
            name: 'status',
            type: 'enum:post_status',
            nullable: false,
            default: "'draft'::post_status",
          },
          {
            name: 'author_id',
            type: 'uuid',
            nullable: true,
          },
        ],
        foreignKeys: [
          {
            columns: ['author_id'],
            referencedTable: 'system_users',
            referencedColumns: ['id'],
            onDelete: 'set_null',
            onUpdate: 'no_action',
          },
        ],
        indexes: [
          {
            columns: ['author_id'],
            unique: false,
          },
        ],
      },
    ],
    systemTableExtensions: {
      system_users: {
        columns: [
          {
            name: 'display_name',
            type: 'text',
            nullable: true,
          },
        ],
        foreignKeys: [],
      },
    },
    polymorphicRelations: [],
    policies: [
      {
        name: 'public_read_posts',
        description: 'Anyone can read published posts',
        rules: [
          {
            table: 'posts',
            action: 'read',
            columns: '*',
            rowFilter: { status: { _eq: 'published' } },
          },
        ],
      },
    ],
    roles: [
      {
        name: 'viewer',
        description: 'Read-only role',
        policies: ['public_read_posts'],
      },
    ],
    realtime: {
      enabled: true,
      tables: {
        posts: true,
      },
    },
    triggers: [],
    ...overrides,
  };
}

function createSampleTrigger(overrides: Partial<SnapshotTrigger> = {}): SnapshotTrigger {
  return {
    slug: 'notify-post-created',
    name: 'Notify Post Created',
    enabled: true,
    kind: 'data',
    table_name: 'posts',
    actions: ['create'],
    filter: null,
    watch_columns: null,
    cron: null,
    endpoint_auth: 'policy',
    endpoint_mode: 'async',
    run_as: 'actor',
    token_ttl_seconds: 600,
    target_url: '$ENV.POST_WEBHOOK_URL',
    signing_secret: '$ENV.POST_WEBHOOK_SECRET',
    max_attempts: 5,
    timeout_ms: 10000,
    ...overrides,
  };
}

describe('validateReleaseSnapshot', () => {
  it('accepts a valid ReleaseSnapshotV1', () => {
    const input = createBaseSnapshot({
      triggers: [createSampleTrigger()],
    });
    const validated = validateReleaseSnapshot(input);
    expect(validated.version).toBe(1);
    expect(validated.tables).toHaveLength(1);
    expect(validated.triggers).toHaveLength(1);
  });

  it('rejects unsupported snapshot version with 400 INVALID_SNAPSHOT', () => {
    const bad = { ...createBaseSnapshot(), version: 2 };
    let caught: unknown;
    try {
      validateReleaseSnapshot(bad);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ReleaseError);
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as ReleaseError).status).toBe(400);
    expect((caught as ReleaseError).code).toBe('INVALID_SNAPSHOT');
  });

  it('rejects reserved system_* tables inside tables', () => {
    const bad = createBaseSnapshot({
      tables: [
        {
          name: 'system_users',
          columns: [{ name: 'id', type: 'uuid', nullable: false, primaryKey: true }],
          foreignKeys: [],
          indexes: [],
        },
      ],
    });
    expect(() => validateReleaseSnapshot(bad)).toThrowError(ReleaseError);
    try {
      validateReleaseSnapshot(bad);
    } catch (err) {
      expect((err as ReleaseError).code).toBe('INVALID_SNAPSHOT');
    }
  });

  it('rejects non-extensible system_* tables in systemTableExtensions', () => {
    const bad = createBaseSnapshot({
      systemTableExtensions: {
        system_sessions: {
          columns: [{ name: 'custom_note', type: 'text', nullable: true }],
          foreignKeys: [],
        },
      },
    });
    expect(() => validateReleaseSnapshot(bad)).toThrowError(
      /not an extensible system table/,
    );
  });

  it('rejects built-in columns inside systemTableExtensions', () => {
    const bad = createBaseSnapshot({
      systemTableExtensions: {
        system_users: {
          columns: [{ name: 'email', type: 'text', nullable: true }],
          foreignKeys: [],
        },
      },
    });
    expect(() => validateReleaseSnapshot(bad)).toThrowError(/Built-in column "email"/);
  });

  it('rejects roles referencing an unknown policy name', () => {
    const bad = createBaseSnapshot({
      roles: [
        {
          name: 'editor',
          description: null,
          policies: ['nonexistent_policy'],
        },
      ],
    });
    expect(() => validateReleaseSnapshot(bad)).toThrowError(
      /unknown policy "nonexistent_policy"/,
    );
  });

  it('rejects invalid $ENV reference syntax in trigger fields', () => {
    const badTargetUrl = createBaseSnapshot({
      triggers: [createSampleTrigger({ target_url: '$ENV.lowercase_var' })],
    });
    expect(() => validateReleaseSnapshot(badTargetUrl)).toThrowError(/invalid \$ENV/);

    const badSecret = createBaseSnapshot({
      triggers: [createSampleTrigger({ signing_secret: '$ENV.' })],
    });
    expect(() => validateReleaseSnapshot(badSecret)).toThrowError(/invalid \$ENV/);

    const badRunAs = createBaseSnapshot({
      triggers: [
        createSampleTrigger({ run_as: 'user', run_as_user_env: 'not-an-env-ref' }),
      ],
    });
    expect(() => validateReleaseSnapshot(badRunAs)).toThrowError(/\$ENV\.<VAR_NAME>/);
  });

  it('rejects invalid trigger slugs (uppercase or UUID)', () => {
    const badSlug = createBaseSnapshot({
      triggers: [createSampleTrigger({ slug: 'Invalid_Slug' })],
    });
    expect(() => validateReleaseSnapshot(badSlug)).toThrowError(/slug/);

    const uuidSlug = createBaseSnapshot({
      triggers: [createSampleTrigger({ slug: '550e8400-e29b-41d4-a716-446655440000' })],
    });
    expect(() => validateReleaseSnapshot(uuidSlug)).toThrowError(/slug/);
  });

  it('rejects SQL injection payloads in column.type', () => {
    const payloads = [
      'text REFERENCES system_users',
      'text CHECK (1 = 1)',
      'text GENERATED ALWAYS AS (1) STORED',
      'text; DROP TABLE system_users',
      'not_a_real_pg_type',
    ];
    for (const badType of payloads) {
      const bad = createBaseSnapshot({
        tables: [
          {
            name: 'evil',
            columns: [
              { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
              { name: 'col', type: badType, nullable: true },
            ],
            foreignKeys: [],
            indexes: [],
          },
        ],
      });
      expect(() => validateReleaseSnapshot(bad)).toThrowError(ReleaseError);
    }
  });

  it('rejects SQL injection payloads in column.default while allowing safe defaults', () => {
    const safeDefaults = [
      'now()',
      'gen_random_uuid()',
      'CURRENT_TIMESTAMP',
      'CURRENT_DATE',
      'true',
      'false',
      '0',
      '(-1)',
      '3.14::numeric',
      "'hello''s world'::text",
      "'{}'::jsonb",
      "'[]'::jsonb",
      "'draft'::post_status",
      'ARRAY[]::text[]',
      "nextval('posts_id_seq'::regclass)",
    ];
    for (const def of safeDefaults) {
      const ok = createBaseSnapshot({
        tables: [
          {
            name: 'posts',
            columns: [
              { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
              { name: 'val', type: 'text', nullable: true, default: def },
            ],
            foreignKeys: [],
            indexes: [],
          },
        ],
      });
      expect(() => validateReleaseSnapshot(ok)).not.toThrow();
    }

    const maliciousDefaults = [
      "'' ); DROP TABLE system_users; --",
      'now(); DROP TABLE system_users; --',
      "pg_read_file('/etc/passwd')",
      "current_setting('app.secret')",
      '(SELECT password_hash FROM system_users LIMIT 1)',
      "'ok'::text; DELETE FROM system_users",
    ];
    for (const badDef of maliciousDefaults) {
      const bad = createBaseSnapshot({
        tables: [
          {
            name: 'posts',
            columns: [
              { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
              { name: 'val', type: 'text', nullable: true, default: badDef },
            ],
            foreignKeys: [],
            indexes: [],
          },
        ],
      });
      expect(() => validateReleaseSnapshot(bad)).toThrowError(ReleaseError);
    }
  });

  it('rejects SQL injection payloads in index.where while allowing valid partial index predicates', () => {
    const validPredicates = [
      '(author_id IS NOT NULL)',
      "((status = 'draft'::post_status) AND (title <> ''::text))",
      "(status = ANY (ARRAY['draft'::post_status, 'published'::post_status]))",
      "title IN ('a', 'b') AND author_id IS NULL",
    ];
    for (const pred of validPredicates) {
      const ok = createBaseSnapshot();
      const firstTable = ok.tables[0];
      if (!firstTable) {
        throw new Error('Expected base snapshot to include a table');
      }
      firstTable.indexes.push({
        columns: ['title'],
        unique: false,
        where: pred,
      });
      expect(() => validateReleaseSnapshot(ok)).not.toThrow();
    }

    const maliciousPredicates = [
      'author_id IS NOT NULL; DROP TABLE system_users; --',
      'author_id IS NOT NULL) ; DROP TABLE system_users --',
      'pg_sleep(10) IS NULL',
      'author_id IN (SELECT id FROM system_users)',
      'author_id IS NOT NULL /* comment */',
      'nonexistent_col IS NOT NULL',
    ];
    for (const badPred of maliciousPredicates) {
      const bad = createBaseSnapshot();
      const firstTable = bad.tables[0];
      if (!firstTable) {
        throw new Error('Expected base snapshot to include a table');
      }
      firstTable.indexes.push({
        columns: ['title'],
        unique: false,
        where: badPred,
      });
      expect(() => validateReleaseSnapshot(bad)).toThrowError(ReleaseError);
    }
  });

  it('rejects NOT NULL custom columns without default and primaryKey columns in systemTableExtensions', () => {
    const notNullNoDefault = createBaseSnapshot({
      systemTableExtensions: {
        system_users: {
          columns: [{ name: 'org_code', type: 'text', nullable: false }],
          foreignKeys: [],
        },
      },
    });
    expect(() => validateReleaseSnapshot(notNullNoDefault)).toThrowError(
      /must be nullable or define a default/,
    );

    const notNullWithDefault = createBaseSnapshot({
      systemTableExtensions: {
        system_users: {
          columns: [
            {
              name: 'org_code',
              type: 'text',
              nullable: false,
              default: "'default'::text",
            },
          ],
          foreignKeys: [],
        },
      },
    });
    expect(() => validateReleaseSnapshot(notNullWithDefault)).not.toThrow();

    const customPk = createBaseSnapshot({
      systemTableExtensions: {
        system_users: {
          columns: [
            {
              name: 'extra_pk',
              type: 'text',
              nullable: true,
              primaryKey: true,
            },
          ],
          foreignKeys: [],
        },
      },
    });
    expect(() => validateReleaseSnapshot(customPk)).toThrowError(
      /cannot be a primary key/,
    );
  });

  it('validates trigger table_name, watch_columns, filter concealed columns, and never echoes secret values in errors', () => {
    // Data trigger targeting system_jobs is rejected
    const internalTarget = createBaseSnapshot({
      triggers: [createSampleTrigger({ table_name: 'system_jobs' })],
    });
    expect(() => validateReleaseSnapshot(internalTarget)).toThrowError(
      /cannot target internal table/,
    );

    // Data trigger watching concealed column is rejected
    const concealedWatch = createBaseSnapshot({
      triggers: [
        createSampleTrigger({
          table_name: 'system_triggers',
          watch_columns: ['webhook_secret_env'],
        }),
      ],
    });
    expect(() => validateReleaseSnapshot(concealedWatch)).toThrowError(
      /concealed column/,
    );

    // Data trigger filtering on concealed column is rejected
    const concealedFilter = createBaseSnapshot({
      triggers: [
        createSampleTrigger({
          table_name: 'system_users',
          filter: { password_hash: { _equals: 'abc' } },
        }),
      ],
    });
    expect(() => validateReleaseSnapshot(concealedFilter)).toThrowError(
      /concealed column/,
    );

    // Invalid $ENV secret syntax does NOT echo the secret string in error details
    const badSecretVal = '$ENV.bad_secret_should_not_leak_12345';
    const badSecretSnap = createBaseSnapshot({
      triggers: [createSampleTrigger({ signing_secret: badSecretVal })],
    });
    let caught: ReleaseError | undefined;
    try {
      validateReleaseSnapshot(badSecretSnap);
    } catch (err) {
      caught = err as ReleaseError;
    }
    expect(caught).toBeInstanceOf(ReleaseError);
    expect(JSON.stringify(caught?.details ?? {})).not.toContain(badSecretVal);
    expect(caught?.message).not.toContain(badSecretVal);
  });
});

describe('computeReleasePlan', () => {
  it('returns hasChanges: false on identical snapshots', () => {
    const snap = createBaseSnapshot();
    const plan = computeReleasePlan(snap, snap, {});

    expect(plan.hasChanges).toBe(false);
    expect(plan.hasDestructiveChanges).toBe(false);
    expect(plan.changes).toEqual([]);
    expect(plan.missingEnvVars).toEqual([]);
    expect(plan.planHash).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('produces identical planHash regardless of array order or generatedAt', () => {
    const snapA = createBaseSnapshot({
      generatedAt: '2026-01-01T00:00:00.000Z',
      policies: [
        { name: 'policy_b', description: null, rules: [] },
        { name: 'policy_a', description: null, rules: [] },
      ],
      roles: [
        { name: 'role_z', description: null, policies: ['policy_b', 'policy_a'] },
        { name: 'role_a', description: null, policies: ['policy_a'] },
      ],
    });

    const snapB = createBaseSnapshot({
      generatedAt: '2026-12-03T23:59:59.000Z',
      policies: [
        { name: 'policy_a', description: null, rules: [] },
        { name: 'policy_b', description: null, rules: [] },
      ],
      roles: [
        { name: 'role_a', description: null, policies: ['policy_a'] },
        { name: 'role_z', description: null, policies: ['policy_a', 'policy_b'] },
      ],
    });

    const plan1 = computeReleasePlan(snapA, snapB, {});
    const plan2 = computeReleasePlan(snapB, snapA, {});

    expect(plan1.hasChanges).toBe(false);
    expect(plan2.hasChanges).toBe(false);
    expect(plan1.planHash).toBe(plan2.planHash);
    expect(canonicalizeSnapshot(snapA)).toEqual(canonicalizeSnapshot(snapB));
  });

  it('detects non-destructive creates and updates across schema and config', () => {
    const current = createBaseSnapshot();
    const baseTable = current.tables[0];
    if (!baseTable) {
      throw new Error('Expected base snapshot to include a table');
    }
    const desired = createBaseSnapshot({
      enums: [
        { name: 'post_status', values: ['draft', 'published', 'archived'] },
        { name: 'priority', values: ['low', 'high'] },
      ],
      tables: [
        {
          ...baseTable,
          columns: [
            ...baseTable.columns,
            { name: 'views', type: 'integer', nullable: false, default: '0' },
          ],
          indexes: [...baseTable.indexes, { columns: ['status'], unique: false }],
        },
        {
          name: 'comments',
          columns: [
            { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
            { name: 'body', type: 'text', nullable: false },
          ],
          foreignKeys: [],
          indexes: [],
        },
      ],
      policies: [
        ...current.policies,
        {
          name: 'read_comments',
          description: null,
          rules: [{ table: 'comments', action: 'read', columns: '*' }],
        },
      ],
      roles: [
        {
          name: 'viewer',
          description: 'Read-only role',
          policies: ['public_read_posts', 'read_comments'],
        },
        {
          name: 'commenter',
          description: null,
          policies: ['read_comments'],
        },
      ],
      realtime: {
        enabled: false,
        tables: {
          posts: true,
          comments: true,
        },
      },
      triggers: [createSampleTrigger()],
    });

    const plan = computeReleasePlan(current, desired, {
      POST_WEBHOOK_URL: 'https://hooks.example.com/posts',
      POST_WEBHOOK_SECRET: 'super-secret',
    });

    expect(plan.hasChanges).toBe(true);
    expect(plan.hasDestructiveChanges).toBe(false);
    expect(plan.missingEnvVars).toEqual([]);

    const summary = plan.changes.map((c) => `${c.kind}:${c.action}:${c.target}`);
    expect(summary).toContain('enum:create:priority');
    expect(summary).toContain('enum:update:post_status');
    expect(summary).toContain('table:create:comments');
    expect(summary).toContain('column:create:posts.views');
    expect(summary).toContain('index:create:posts.index(status)');
    expect(summary).toContain('policy:create:read_comments');
    expect(summary).toContain('role:update:viewer');
    expect(summary).toContain('role:create:commenter');
    expect(summary).toContain('realtime:update:realtime.enabled');
    expect(summary).toContain('realtime:update:realtime.tables.comments');
    expect(summary).toContain('trigger:create:notify-post-created');
  });

  it('flags destructive drops and narrowing column changes', () => {
    const current = createBaseSnapshot({
      tables: [
        {
          name: 'posts',
          columns: [
            { name: 'id', type: 'bigint', nullable: false, primaryKey: true },
            { name: 'score', type: 'bigint', nullable: true },
            { name: 'legacy_col', type: 'text', nullable: true },
          ],
          foreignKeys: [],
          indexes: [],
        },
        {
          name: 'obsolete_table',
          columns: [{ name: 'id', type: 'bigint', nullable: false, primaryKey: true }],
          foreignKeys: [],
          indexes: [],
        },
      ],
    });

    const desired = createBaseSnapshot({
      enums: [{ name: 'post_status', values: ['published'] }], // removed 'draft'
      tables: [
        {
          name: 'posts',
          columns: [
            { name: 'id', type: 'bigint', nullable: false, primaryKey: true },
            { name: 'score', type: 'integer', nullable: true }, // narrowed bigint -> integer
          ],
          foreignKeys: [],
          indexes: [],
        },
      ],
      systemTableExtensions: {}, // dropped system_users.display_name
      policies: [], // dropped public_read_posts
      roles: [], // dropped viewer
    });

    const plan = computeReleasePlan(current, desired, {});

    expect(plan.hasChanges).toBe(true);
    expect(plan.hasDestructiveChanges).toBe(true);

    const destructiveTargets = plan.changes
      .filter((c) => c.destructive)
      .map((c) => `${c.kind}:${c.action}:${c.target}`);

    expect(destructiveTargets).toContain('enum:update:post_status');
    expect(destructiveTargets).toContain('table:delete:obsolete_table');
    expect(destructiveTargets).toContain('column:delete:posts.legacy_col');
    expect(destructiveTargets).toContain('column:update:posts.score');
    expect(destructiveTargets).toContain(
      'system_column:delete:system_users.display_name',
    );
    expect(destructiveTargets).toContain('policy:delete:public_read_posts');
    expect(destructiveTargets).toContain('role:delete:viewer');
  });

  it('treats safe column type widening (integer -> bigint) as non-destructive', () => {
    const current = createBaseSnapshot({
      tables: [
        {
          name: 'metrics',
          columns: [
            { name: 'id', type: 'bigint', nullable: false, primaryKey: true },
            { name: 'count', type: 'integer', nullable: false },
          ],
          foreignKeys: [],
          indexes: [],
        },
      ],
    });
    const desired = createBaseSnapshot({
      tables: [
        {
          name: 'metrics',
          columns: [
            { name: 'id', type: 'bigint', nullable: false, primaryKey: true },
            { name: 'count', type: 'bigint', nullable: false },
          ],
          foreignKeys: [],
          indexes: [],
        },
      ],
    });

    const plan = computeReleasePlan(current, desired, {});
    expect(plan.hasChanges).toBe(true);
    expect(plan.hasDestructiveChanges).toBe(false);
    expect(plan.changes).toEqual([
      expect.objectContaining({
        kind: 'column',
        action: 'update',
        target: 'metrics.count',
        destructive: false,
      }),
    ]);
  });

  it('reports missingEnvVars for enabled triggers and warnings for disabled triggers or missing secret', () => {
    const current = createBaseSnapshot();
    const desired = createBaseSnapshot({
      triggers: [
        createSampleTrigger({
          slug: 'active-hook',
          enabled: true,
          target_url: '$ENV.ACTIVE_URL',
          signing_secret: '$ENV.ACTIVE_SECRET',
          run_as: 'user',
          run_as_user_env: '$ENV.BOT_USER_ID',
        }),
        createSampleTrigger({
          slug: 'disabled-hook',
          enabled: false,
          target_url: '$ENV.DISABLED_URL',
          signing_secret: undefined,
        }),
      ],
    });

    const plan = computeReleasePlan(current, desired, {
      ACTIVE_URL: 'https://hooks.example.com/active',
      // ACTIVE_SECRET and BOT_USER_ID intentionally missing
      // DISABLED_URL intentionally missing
    });

    expect(plan.missingEnvVars).toEqual(['ACTIVE_SECRET', 'BOT_USER_ID']);

    const warningCodes = plan.warnings.map((w) => `${w.code}:${w.slug}`);
    expect(warningCodes).toContain('MISSING_ENV_VAR_DISABLED_TRIGGER:disabled-hook');
    expect(warningCodes).toContain('MISSING_TRIGGER_SECRET:disabled-hook');
  });
});
