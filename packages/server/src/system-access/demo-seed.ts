import { sql } from 'kysely';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/index.js';
import { hashPassword } from './password-hash.js';

export const DEMO_MEMBER_EMAIL = 'ada@example.com';
export const DEMO_MEMBER_PASSWORD = 'demo-member-pass';
export const DEMO_BOT_EMAIL = 'bot@example.com';

function requireRowId(rows: readonly { id: string }[], label: string): string {
  const row = rows[0];
  if (!row) {
    throw new Error(`Demo seed failed to resolve id for ${label}`);
  }
  return row.id;
}

/**
 * Seeds a Freebase-native SaaS starter workspace on an empty database when
 * `FREEBASE_DEMO_SEED=true` is set.
 *
 * Idempotent: returns `false` without touching anything if any non-`system_*`
 * user table already exists in the configured schema.
 */
export async function bootstrapDemoSeed(
  dbClient: DatabaseClient,
  config: ServerConfig,
): Promise<boolean> {
  const schema = config.databaseSchema;

  const hasExistingUserTables = await dbClient.withTimeout(async (trx) => {
    const res = await sql<{ table_name: string }>`
      SELECT c.relname AS table_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schema}
        AND c.relkind IN ('r', 'p')
        AND c.relname NOT LIKE 'system\_%' ESCAPE '\'
      LIMIT 1
    `.execute(trx);
    return res.rows.length > 0;
  });

  if (hasExistingUserTables) {
    return false;
  }

  const memberPasswordHash = await hashPassword(DEMO_MEMBER_PASSWORD);

  await dbClient.withTimeout(async (trx) => {
    // 1. User tables (linked to system_users, with indexed FKs)
    await sql`
      CREATE TABLE ${sql.id(schema, 'workspaces')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        slug text NOT NULL UNIQUE,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
        owner_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX ${sql.id('idx_workspaces_owner_id')}
      ON ${sql.id(schema, 'workspaces')} (owner_id)
    `.execute(trx);

    await sql`
      CREATE TABLE ${sql.id(schema, 'tasks')} (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        title text NOT NULL,
        status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
        priority integer NOT NULL DEFAULT 2,
        notes text,
        workspace_id uuid NOT NULL REFERENCES ${sql.id(schema, 'workspaces')}(id) ON DELETE CASCADE,
        assignee_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX ${sql.id('idx_tasks_workspace_id')}
      ON ${sql.id(schema, 'tasks')} (workspace_id)
    `.execute(trx);

    await sql`
      CREATE INDEX ${sql.id('idx_tasks_assignee_id')}
      ON ${sql.id(schema, 'tasks')} (assignee_id)
    `.execute(trx);

    await sql`
      CREATE TABLE ${sql.id(schema, 'tags')} (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        label text NOT NULL UNIQUE
      )
    `.execute(trx);

    await sql`
      CREATE TABLE ${sql.id(schema, 'task_tags')} (
        task_id bigint NOT NULL REFERENCES ${sql.id(schema, 'tasks')}(id) ON DELETE CASCADE,
        tag_id bigint NOT NULL REFERENCES ${sql.id(schema, 'tags')}(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, tag_id)
      )
    `.execute(trx);

    await sql`
      CREATE INDEX ${sql.id('idx_task_tags_tag_id')}
      ON ${sql.id(schema, 'task_tags')} (tag_id)
    `.execute(trx);

    // 2. Starter roles & row-level policies
    const publicRoleRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'system_roles')} (name, description)
      VALUES ('public', 'Anonymous read access to active workspaces')
      ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
      RETURNING id
    `.execute(trx);
    const publicRoleId = requireRowId(publicRoleRes.rows, 'role:public');

    const memberRoleRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'system_roles')} (name, description)
      VALUES ('member', 'Read workspaces and manage your own assigned tasks')
      ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
      RETURNING id
    `.execute(trx);
    const memberRoleId = requireRowId(memberRoleRes.rows, 'role:member');

    const publicRules = JSON.stringify([
      {
        table: 'workspaces',
        action: 'read',
        columns: '*',
        rowFilter: { status: { _equals: 'active' } },
      },
    ]);

    const memberRules = JSON.stringify([
      { table: 'workspaces', action: 'read', columns: '*' },
      { table: 'tags', action: 'read', columns: '*' },
      { table: 'task_tags', action: 'read', columns: '*' },
      {
        table: 'tasks',
        action: '*',
        columns: '*',
        rowFilter: { assignee_id: { _equals: '$USER_ID' } },
      },
    ]);

    const publicPolicyRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'system_policies')} (name, description, rules)
      VALUES (
        'demo-public-workspaces',
        'Allow anyone to read active workspaces',
        ${publicRules}::jsonb
      )
      ON CONFLICT (name) DO UPDATE SET rules = EXCLUDED.rules
      RETURNING id
    `.execute(trx);
    const publicPolicyId = requireRowId(
      publicPolicyRes.rows,
      'policy:demo-public-workspaces',
    );

    const memberPolicyRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'system_policies')} (name, description, rules)
      VALUES (
        'demo-member-access',
        'Read workspaces/tags and manage tasks assigned to $USER_ID',
        ${memberRules}::jsonb
      )
      ON CONFLICT (name) DO UPDATE SET rules = EXCLUDED.rules
      RETURNING id
    `.execute(trx);
    const memberPolicyId = requireRowId(
      memberPolicyRes.rows,
      'policy:demo-member-access',
    );

    await sql`
      INSERT INTO ${sql.id(schema, 'system_role_policies')} (role_id, policy_id)
      VALUES (${publicRoleId}::uuid, ${publicPolicyId}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(trx);

    await sql`
      INSERT INTO ${sql.id(schema, 'system_role_policies')} (role_id, policy_id)
      VALUES (${memberRoleId}::uuid, ${memberPolicyId}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(trx);

    // 3. Starter accounts (1 human member + 1 AI agent)
    const adminRes = await sql<{ id: string }>`
      SELECT id FROM ${sql.id(schema, 'system_users')}
      WHERE is_admin = true
      ORDER BY created_at ASC
      LIMIT 1
    `.execute(trx);
    const adminUserId = adminRes.rows[0]?.id ?? null;

    await sql`
      INSERT INTO ${sql.id(schema, 'system_users')} (email, password_hash, kind, is_admin, status)
      VALUES (${DEMO_MEMBER_EMAIL}, ${memberPasswordHash}, 'human', false, 'active')
      ON CONFLICT DO NOTHING
    `.execute(trx);

    await sql`
      INSERT INTO ${sql.id(schema, 'system_users')} (email, password_hash, kind, is_admin, status)
      VALUES (${DEMO_BOT_EMAIL}, NULL, 'ai', false, 'active')
      ON CONFLICT DO NOTHING
    `.execute(trx);

    const adaRes = await sql<{ id: string }>`
      SELECT id FROM ${sql.id(schema, 'system_users')}
      WHERE LOWER(email) = LOWER(${DEMO_MEMBER_EMAIL})
      LIMIT 1
    `.execute(trx);
    const adaId = requireRowId(adaRes.rows, `user:${DEMO_MEMBER_EMAIL}`);

    const botRes = await sql<{ id: string }>`
      SELECT id FROM ${sql.id(schema, 'system_users')}
      WHERE LOWER(email) = LOWER(${DEMO_BOT_EMAIL})
      LIMIT 1
    `.execute(trx);
    const botId = requireRowId(botRes.rows, `user:${DEMO_BOT_EMAIL}`);

    await sql`
      INSERT INTO ${sql.id(schema, 'system_user_roles')} (user_id, role_id)
      VALUES
        (${adaId}::uuid, ${memberRoleId}::uuid),
        (${botId}::uuid, ${memberRoleId}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(trx);

    // 4. Sample workspaces, tags, tasks, and links
    const wsLaunchRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'workspaces')} (name, slug, status, owner_id)
      VALUES ('Acme Launch', 'acme-launch', 'active', ${adminUserId ?? adaId}::uuid)
      RETURNING id
    `.execute(trx);
    const wsLaunchId = requireRowId(wsLaunchRes.rows, 'workspace:acme-launch');

    const wsMobileRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'workspaces')} (name, slug, status, owner_id)
      VALUES ('Mobile App', 'mobile-app', 'active', ${adaId}::uuid)
      RETURNING id
    `.execute(trx);
    const wsMobileId = requireRowId(wsMobileRes.rows, 'workspace:mobile-app');

    const wsArchiveRes = await sql<{ id: string }>`
      INSERT INTO ${sql.id(schema, 'workspaces')} (name, slug, status, owner_id)
      VALUES ('Legacy Archive', 'legacy-archive', 'archived', ${adminUserId ?? adaId}::uuid)
      RETURNING id
    `.execute(trx);
    const wsArchiveId = requireRowId(wsArchiveRes.rows, 'workspace:legacy-archive');

    const tagsRes = await sql<{ id: string; label: string }>`
      INSERT INTO ${sql.id(schema, 'tags')} (label)
      VALUES ('backend'), ('frontend'), ('urgent'), ('design')
      RETURNING id, label
    `.execute(trx);
    const tagByLabel = new Map(tagsRes.rows.map((row) => [row.label, row.id]));

    const taskRows = [
      {
        title: 'Lock down production secrets',
        status: 'done',
        priority: 1,
        notes: 'Verify 32+ char JWT_SECRET and CURSOR_SECRET on boot.',
        workspaceId: wsLaunchId,
        assigneeId: adminUserId ?? adaId,
        tags: ['backend', 'urgent'],
      },
      {
        title: 'Wire owner-only task policies',
        status: 'in_progress',
        priority: 1,
        notes: 'Members only see and edit tasks assigned to $USER_ID.',
        workspaceId: wsLaunchId,
        assigneeId: adaId,
        tags: ['backend'],
      },
      {
        title: 'Build workspace switcher UI',
        status: 'todo',
        priority: 2,
        notes: 'Show active workspaces first with live search.',
        workspaceId: wsLaunchId,
        assigneeId: adaId,
        tags: ['frontend', 'design'],
      },
      {
        title: 'Triage incoming beta bug reports',
        status: 'in_progress',
        priority: 2,
        notes: 'Automated daily triage via MCP token.',
        workspaceId: wsLaunchId,
        assigneeId: botId,
        tags: ['urgent'],
      },
      {
        title: 'Add offline push notifications',
        status: 'todo',
        priority: 3,
        notes: null,
        workspaceId: wsMobileId,
        assigneeId: adaId,
        tags: ['frontend'],
      },
      {
        title: 'Export legacy v0 billing records',
        status: 'done',
        priority: 3,
        notes: 'Archived after migration to Postgres 16.',
        workspaceId: wsArchiveId,
        assigneeId: adminUserId ?? adaId,
        tags: ['backend'],
      },
    ];

    for (const item of taskRows) {
      const inserted = await sql<{ id: string }>`
        INSERT INTO ${sql.id(schema, 'tasks')} (
          title,
          status,
          priority,
          notes,
          workspace_id,
          assignee_id
        )
        VALUES (
          ${item.title},
          ${item.status},
          ${item.priority},
          ${item.notes},
          ${item.workspaceId}::uuid,
          ${item.assigneeId}::uuid
        )
        RETURNING id
      `.execute(trx);

      const taskId = requireRowId(inserted.rows, `task:${item.title}`);
      for (const label of item.tags) {
        const tagId = tagByLabel.get(label);
        if (tagId) {
          await sql`
            INSERT INTO ${sql.id(schema, 'task_tags')} (task_id, tag_id)
            VALUES (${taskId}::bigint, ${tagId}::bigint)
            ON CONFLICT DO NOTHING
          `.execute(trx);
        }
      }
    }
  });

  return true;
}
