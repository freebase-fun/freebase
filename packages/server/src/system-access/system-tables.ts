import { sql } from 'kysely';
import { INTERNAL_SYSTEM_TABLES, isWriteOnlyColumn } from '../access/access-gate.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { pickUniqueTriggerSlug } from '../triggers/trigger-env.js';
import { hashPassword } from './password-hash.js';

export const SYSTEM_TABLE_NAMES = [
  'system_users',
  'system_roles',
  'system_policies',
  'system_role_policies',
  'system_user_roles',
  'system_user_policies',
  'system_sessions',
  'system_password_resets',
  'system_identities',
  'system_auth_codes',
  'system_relations',
  'system_files',
  'system_api_tokens',
  'system_settings',
  'system_tables',
  'system_triggers',
  'system_trigger_presets',
  'system_jobs',
  'system_job_attempts',
  'system_trigger_stats_hourly',
  'system_emails',
] as const;

export type SystemTableName = (typeof SYSTEM_TABLE_NAMES)[number];

const NON_SYNCED_SYSTEM_TABLE_NAMES: ReadonlySet<string> = new Set([
  'system_settings',
  'system_tables',
  'system_jobs',
  'system_job_attempts',
  'system_trigger_stats_hourly',
  'system_emails',
]);

export function isSystemTablesSyncedTableName(tableName: string): boolean {
  const lower = tableName.toLowerCase();
  return !INTERNAL_SYSTEM_TABLES.has(lower) && !NON_SYNCED_SYSTEM_TABLE_NAMES.has(lower);
}

export const EXTENSIBLE_SYSTEM_TABLES: ReadonlySet<string> = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

export const BUILTIN_SYSTEM_TABLE_COLUMNS: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([
  [
    'system_users',
    new Set([
      'id',
      'email',
      'password_hash',
      'kind',
      'is_admin',
      'status',
      'avatar_file_id',
      'created_at',
      'updated_at',
    ]),
  ],
  ['system_roles', new Set(['id', 'name', 'description', 'created_at'])],
  [
    'system_files',
    new Set([
      'id',
      'storage',
      'storage_key',
      'original_filename',
      'title',
      'mime_type',
      'size_bytes',
      'checksum_sha256',
      'uploaded_by',
      'metadata',
      'created_at',
      'updated_at',
    ]),
  ],
]);

export const VIRTUAL_SYSTEM_TABLE_FIELDS: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([
  ['system_users', new Set(['password'])],
  ['system_triggers', new Set(['webhook_secret'])],
]);

export const BUILTIN_SYSTEM_TABLE_RELATIONS: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([
  [
    'system_users',
    new Set([
      'system_roles',
      'system_policies',
      'system_files',
      'system_user_roles',
      'system_user_policies',
      'system_api_tokens',
      'system_triggers',
      'system_emails',
      'system_jobs_by_actor_user_id',
      'system_jobs_by_target_user_id',
    ]),
  ],
  ['system_files', new Set(['system_users_uploaded_by'])],
  [
    'system_roles',
    new Set([
      'system_users',
      'system_policies',
      'system_user_roles',
      'system_role_policies',
    ]),
  ],
]);

/**
 * Checks whether `tableName` is an extensible system table using an exact canonical lowercase match.
 */
export function isExtensibleSystemTable(tableName: string): boolean {
  return EXTENSIBLE_SYSTEM_TABLES.has(tableName);
}

export function isVirtualSystemField(tableName: string, fieldName: string): boolean {
  return (
    VIRTUAL_SYSTEM_TABLE_FIELDS.get(tableName.toLowerCase())?.has(
      fieldName.toLowerCase(),
    ) === true
  );
}

export function isBuiltInSystemRelation(
  tableName: string,
  relationName: string,
): boolean {
  return (
    BUILTIN_SYSTEM_TABLE_RELATIONS.get(tableName.toLowerCase())?.has(
      relationName.toLowerCase(),
    ) === true
  );
}

export function isBuiltInSystemColumn(tableName: string, columnName: string): boolean {
  const lowerTable = tableName.toLowerCase();
  if (!lowerTable.startsWith('system_')) {
    return false;
  }
  const builtInSet = BUILTIN_SYSTEM_TABLE_COLUMNS.get(lowerTable);
  if (builtInSet) {
    return builtInSet.has(columnName.toLowerCase());
  }
  return true;
}

export function isReservedSystemColumnOrVirtualField(
  tableName: string,
  fieldName: string,
): boolean {
  return (
    isBuiltInSystemColumn(tableName, fieldName) ||
    isWriteOnlyColumn(tableName, fieldName) ||
    isVirtualSystemField(tableName, fieldName) ||
    isBuiltInSystemRelation(tableName, fieldName)
  );
}

export interface SystemUserRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  kind: 'human' | 'ai';
  is_admin: boolean;
  status: 'active' | 'suspended';
  created_at: string;
  updated_at: string;
}

export interface SystemIdentityRow {
  id: string;
  user_id: string;
  provider: string;
  provider_user_id: string;
  created_at: string;
}

export interface SystemAuthCodeRow {
  id: string;
  kind: 'magic_link' | 'oauth_code';
  token_hash: string;
  user_id: string | null;
  email: string | null;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface SystemRoleRow {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
}

export interface PolicyRuleDefinition {
  table: string;
  action: 'read' | 'create' | 'update' | 'delete' | '*';
  columns: '*' | string[];
  rowFilter?: Record<string, unknown> | null;
  checkFilter?: Record<string, unknown> | null;
}

export interface SystemPolicyRow {
  id: string;
  name: string;
  description: string | null;
  rules: PolicyRuleDefinition[];
  created_at: string;
}

export interface SystemFileRow {
  id: string;
  storage: 'local' | 's3';
  storage_key: string;
  original_filename: string;
  title: string | null;
  mime_type: string;
  size_bytes: string;
  checksum_sha256: string;
  uploaded_by: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SystemApiTokenRow {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  token_hash: string;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface SystemSettingsRow {
  id: boolean;
  websockets_enabled: boolean;
}

export interface SystemTableRow {
  id: string;
  name: string;
  websockets_enabled: boolean;
}

export interface SystemEmailRow {
  id: string;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  to_address: string;
  to_addresses: string[];
  from_address: string | null;
  reply_to: string | null;
  cc_addresses: string[] | null;
  bcc_addresses: string[] | null;
  subject: string;
  template_id: string | null;
  attachment_file_ids: string[] | null;
  idempotency_key: string | null;
  provider: string | null;
  provider_message_id: string | null;
  sent_by_user_id: string | null;
  attempts: number;
  next_run_at: string;
  locked_at: string | null;
  last_error: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface SystemTriggerPresetRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  kind: 'data' | 'auth' | 'schedule' | 'endpoint';
  default_trigger_name: string | null;
  target_url_placeholder: string | null;
  custom_headers: Record<string, string> | null;
  payload_template: Record<string, unknown> | null;
  helper_note: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface DefaultTriggerPresetSeed {
  slug: string;
  name: string;
  description: string;
  kind: 'data' | 'auth' | 'schedule' | 'endpoint';
  default_trigger_name: string | null;
  target_url_placeholder: string | null;
  custom_headers: Record<string, string> | null;
  payload_template: Record<string, unknown> | null;
  helper_note: string | null;
  sort_order: number;
}

const DEFAULT_TRIGGER_PRESETS: readonly DefaultTriggerPresetSeed[] = [
  {
    slug: 'slack',
    name: 'Slack',
    description: 'Team alerts via Slack Incoming Webhook',
    kind: 'data',
    default_trigger_name: 'Notify Slack',
    target_url_placeholder: '$ENV.SLACK_WEBHOOK_URL',
    custom_headers: null,
    payload_template: {
      text: 'New {{data.table}} event ({{data.action}}): #{{data.record.id}}',
    },
    helper_note: null,
    sort_order: 10,
  },
  {
    slug: 'discord',
    name: 'Discord',
    description: 'Channel alerts via Discord Webhook',
    kind: 'data',
    default_trigger_name: 'Notify Discord',
    target_url_placeholder: '$ENV.DISCORD_WEBHOOK_URL',
    custom_headers: null,
    payload_template: {
      content: 'New {{data.table}} event ({{data.action}}): #{{data.record.id}}',
    },
    helper_note: null,
    sort_order: 20,
  },
  {
    slug: 'n8n',
    name: 'n8n / Zapier / Make',
    description: 'No-code automation webhook using the default Freebase JSON envelope',
    kind: 'data',
    default_trigger_name: 'Send to automation',
    target_url_placeholder: '$ENV.AUTOMATION_WEBHOOK_URL',
    custom_headers: null,
    payload_template: null,
    helper_note:
      'Use Authorization: Bearer {{ $json.auth.token }} in HTTP Request steps to call back into Freebase.',
    sort_order: 30,
  },
  {
    slug: 'hatchet',
    name: 'Hatchet',
    description: 'Durable multi-step workflow runner',
    kind: 'endpoint',
    default_trigger_name: 'Trigger Hatchet workflow',
    target_url_placeholder: '$ENV.HATCHET_WEBHOOK_URL',
    custom_headers: null,
    payload_template: null,
    helper_note:
      'Event key: input.event · Idempotency: input.id · Header: X-Freebase-Signature-256 (HMAC SHA256 HEX)',
    sort_order: 40,
  },
  {
    slug: 'lambda',
    name: 'AWS Lambda / Serverless',
    description: 'Signed serverless function with live callback token',
    kind: 'data',
    default_trigger_name: 'Run Lambda function',
    target_url_placeholder: '$ENV.LAMBDA_FUNCTION_URL',
    custom_headers: null,
    payload_template: null,
    helper_note:
      'Verify X-Freebase-Signature (t=...,v1=...) with HMAC-SHA256 and use auth.token to write back.',
    sort_order: 50,
  },
];

export interface WebsocketsSystemState {
  globalWebsocketsEnabled: boolean;
  tableWebsocketsEnabled: Map<string, boolean>;
}

export async function bootstrapSystemTables(
  dbClient: DatabaseClient,
  config: ServerConfig,
): Promise<void> {
  const schema = config.databaseSchema;

  await dbClient.ensureSystemTableCreateRights(schema);

  await dbClient.withTimeout(async (trx) => {
    const renameColumnIfLegacyExists = async (
      tableName: string,
      oldColumn: string,
      newColumn: string,
    ): Promise<void> => {
      const colCheck = await sql<{ column_name: string }>`
        SELECT a.attname AS column_name
        FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${schema}
          AND c.relname = ${tableName}
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.attname IN (${oldColumn}, ${newColumn})
      `.execute(trx);

      const present = new Set(colCheck.rows.map((r) => r.column_name));
      if (present.has(oldColumn) && !present.has(newColumn)) {
        await sql`
          ALTER TABLE ${sql.id(schema, tableName)}
          RENAME COLUMN ${sql.id(oldColumn)} TO ${sql.id(newColumn)}
        `.execute(trx);
      }
    };

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_users')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE,
        password_hash text,
        kind text NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'ai')),
        is_admin boolean NOT NULL DEFAULT false,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_system_users_email_lower
      ON ${sql.id(schema, 'system_users')} (LOWER(email))
      WHERE email IS NOT NULL
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_roles')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE,
        description text,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_policies')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE,
        description text,
        rules jsonb NOT NULL DEFAULT '[]'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_role_policies')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        role_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_roles')}(id) ON DELETE CASCADE,
        policy_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_policies')}(id) ON DELETE CASCADE,
        UNIQUE (role_id, policy_id)
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_role_policies_role_id')}
      ON ${sql.id(schema, 'system_role_policies')} (role_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_role_policies_policy_id')}
      ON ${sql.id(schema, 'system_role_policies')} (policy_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_user_roles')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        role_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_roles')}(id) ON DELETE CASCADE,
        UNIQUE (user_id, role_id)
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_user_roles_user_id')}
      ON ${sql.id(schema, 'system_user_roles')} (user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_user_roles_role_id')}
      ON ${sql.id(schema, 'system_user_roles')} (role_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_user_policies')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        policy_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_policies')}(id) ON DELETE CASCADE,
        UNIQUE (user_id, policy_id)
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_user_policies_user_id')}
      ON ${sql.id(schema, 'system_user_policies')} (user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_user_policies_policy_id')}
      ON ${sql.id(schema, 'system_user_policies')} (policy_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_sessions')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        refresh_token_hash text NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_sessions_user_id')}
      ON ${sql.id(schema, 'system_sessions')} (user_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_password_resets')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        token_hash text NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_password_resets_user_id')}
      ON ${sql.id(schema, 'system_password_resets')} (user_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_identities')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        provider text NOT NULL,
        provider_user_id text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (provider, provider_user_id)
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_identities_user_id')}
      ON ${sql.id(schema, 'system_identities')} (user_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_auth_codes')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind text NOT NULL CHECK (kind IN ('magic_link', 'oauth_code')),
        token_hash text NOT NULL UNIQUE,
        user_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        email text,
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_auth_codes_user_id')}
      ON ${sql.id(schema, 'system_auth_codes')} (user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_auth_codes_email_kind')}
      ON ${sql.id(schema, 'system_auth_codes')} (LOWER(email), kind)
      WHERE email IS NOT NULL
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS idx_system_auth_codes_expires_at
      ON ${sql.id(schema, 'system_auth_codes')} (expires_at)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_relations')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        source_table text NOT NULL,
        type_column text NOT NULL,
        key_column text NOT NULL,
        allowed_tables text[] NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (source_table, name)
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_relations_source_table')}
      ON ${sql.id(schema, 'system_relations')} (source_table)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_files')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        storage text NOT NULL CHECK (storage IN ('local', 's3')),
        storage_key text NOT NULL UNIQUE,
        original_filename text NOT NULL,
        title text,
        mime_type text NOT NULL,
        size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
        checksum_sha256 text NOT NULL,
        uploaded_by uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_files_uploaded_by')}
      ON ${sql.id(schema, 'system_files')} (uploaded_by)
    `.execute(trx);

    await sql`
      ALTER TABLE ${sql.id(schema, 'system_users')}
      ADD COLUMN IF NOT EXISTS avatar_file_id uuid
      REFERENCES ${sql.id(schema, 'system_files')}(id) ON DELETE SET NULL
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_users_avatar_file_id')}
      ON ${sql.id(schema, 'system_users')} (avatar_file_id)
    `.execute(trx);

    // Idempotent column rename for databases bootstrapped before API naming cleanup.
    await renameColumnIfLegacyExists(
      'system_files',
      'filename_download',
      'original_filename',
    );

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_api_tokens')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE CASCADE,
        name text NOT NULL,
        token_prefix text NOT NULL,
        token_hash text NOT NULL UNIQUE,
        expires_at timestamptz,
        last_used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_api_tokens_user_id')}
      ON ${sql.id(schema, 'system_api_tokens')} (user_id)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_settings')} (
        id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
        websockets_enabled boolean NOT NULL DEFAULT true
      )
    `.execute(trx);

    await sql`
      INSERT INTO ${sql.id(schema, 'system_settings')} (id, websockets_enabled)
      VALUES (true, true)
      ON CONFLICT (id) DO NOTHING
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_tables')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE,
        websockets_enabled boolean NOT NULL DEFAULT false,
        ui_config jsonb NOT NULL DEFAULT '{}'::jsonb
      )
    `.execute(trx);

    // Idempotent column upgrade for databases bootstrapped before Studio ui_config.
    await sql`
      ALTER TABLE ${sql.id(schema, 'system_tables')}
        ADD COLUMN IF NOT EXISTS ui_config jsonb NOT NULL DEFAULT '{}'::jsonb
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_triggers')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        slug text UNIQUE,
        enabled boolean NOT NULL DEFAULT true,
        kind text NOT NULL CHECK (kind IN ('data', 'auth', 'schedule', 'endpoint')),
        table_name text,
        actions text[],
        filter jsonb,
        watch_columns text[],
        cron text,
        endpoint_auth text NOT NULL DEFAULT 'policy' CHECK (endpoint_auth IN ('public', 'authenticated', 'policy', 'secret')),
        endpoint_mode text NOT NULL DEFAULT 'async' CHECK (endpoint_mode IN ('async', 'sync')),
        webhook_secret_hash text,
        webhook_secret_env text,
        run_as text NOT NULL DEFAULT 'actor' CHECK (run_as IN ('actor', 'user', 'none')),
        run_as_user_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        run_as_user_env text,
        token_ttl_seconds integer NOT NULL DEFAULT 600 CHECK (token_ttl_seconds >= 10 AND token_ttl_seconds <= 86400),
        target_url text NOT NULL,
        signing_secret text NOT NULL,
        custom_headers jsonb,
        payload_template jsonb,
        consecutive_failures integer NOT NULL DEFAULT 0,
        paused_at timestamptz,
        disabled_reason text,
        max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1 AND max_attempts <= 20),
        timeout_ms integer NOT NULL DEFAULT 10000 CHECK (timeout_ms >= 500 AND timeout_ms <= 30000),
        last_scheduled_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    // Idempotent column upgrades for databases bootstrapped before Portable Triggers & Direct Webhooks.
    await sql`
      ALTER TABLE ${sql.id(schema, 'system_triggers')}
        ADD COLUMN IF NOT EXISTS webhook_secret_env text,
        ADD COLUMN IF NOT EXISTS run_as_user_env text,
        ADD COLUMN IF NOT EXISTS custom_headers jsonb,
        ADD COLUMN IF NOT EXISTS payload_template jsonb,
        ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS paused_at timestamptz,
        ADD COLUMN IF NOT EXISTS disabled_reason text
    `.execute(trx);

    // Idempotent column rename for databases bootstrapped before API naming cleanup.
    await renameColumnIfLegacyExists(
      'system_triggers',
      'token_ttl_sec',
      'token_ttl_seconds',
    );

    // Backfill missing slugs on existing system_triggers rows deterministically.
    const missingSlugRows = await sql<{ id: string; name: string }>`
      SELECT id, name
      FROM ${sql.id(schema, 'system_triggers')}
      WHERE slug IS NULL
      ORDER BY created_at ASC, id ASC
    `.execute(trx);

    if (missingSlugRows.rows.length > 0) {
      const existingSlugsRes = await sql<{ slug: string }>`
        SELECT slug
        FROM ${sql.id(schema, 'system_triggers')}
        WHERE slug IS NOT NULL
      `.execute(trx);
      const usedSlugs = new Set<string>(existingSlugsRes.rows.map((r) => r.slug));

      for (const row of missingSlugRows.rows) {
        const generatedSlug = pickUniqueTriggerSlug(row.name, usedSlugs);
        usedSlugs.add(generatedSlug);
        await sql`
          UPDATE ${sql.id(schema, 'system_triggers')}
          SET slug = ${generatedSlug}
          WHERE id = ${row.id}::uuid
            AND slug IS NULL
        `.execute(trx);
      }
    }

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_triggers_run_as_user_id')}
      ON ${sql.id(schema, 'system_triggers')} (run_as_user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_triggers_kind_enabled')}
      ON ${sql.id(schema, 'system_triggers')} (kind, enabled)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_triggers_data_table')}
      ON ${sql.id(schema, 'system_triggers')} (table_name)
      WHERE kind = 'data' AND enabled = true
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_trigger_presets')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug text NOT NULL UNIQUE,
        name text NOT NULL,
        description text NOT NULL DEFAULT '',
        kind text NOT NULL DEFAULT 'data' CHECK (kind IN ('data', 'auth', 'schedule', 'endpoint')),
        default_trigger_name text,
        target_url_placeholder text,
        custom_headers jsonb,
        payload_template jsonb,
        helper_note text,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    const existingPresetsCheck = await sql<{ exists: number }>`
      SELECT 1 AS exists
      FROM ${sql.id(schema, 'system_trigger_presets')}
      LIMIT 1
    `.execute(trx);

    if (existingPresetsCheck.rows.length === 0) {
      for (const preset of DEFAULT_TRIGGER_PRESETS) {
        await sql`
          INSERT INTO ${sql.id(schema, 'system_trigger_presets')} (
            slug,
            name,
            description,
            kind,
            default_trigger_name,
            target_url_placeholder,
            custom_headers,
            payload_template,
            helper_note,
            sort_order
          )
          VALUES (
            ${preset.slug},
            ${preset.name},
            ${preset.description},
            ${preset.kind},
            ${preset.default_trigger_name},
            ${preset.target_url_placeholder},
            ${preset.custom_headers !== null ? JSON.stringify(preset.custom_headers) : null}::jsonb,
            ${preset.payload_template !== null ? JSON.stringify(preset.payload_template) : null}::jsonb,
            ${preset.helper_note},
            ${preset.sort_order}
          )
          ON CONFLICT (slug) DO NOTHING
        `.execute(trx);
      }
    }

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_jobs')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        trigger_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_triggers')}(id) ON DELETE CASCADE,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
        event_type text NOT NULL,
        actor_user_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        target_user_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        trigger_depth integer NOT NULL DEFAULT 1,
        trigger_chain text[] NOT NULL DEFAULT '{}'::text[],
        payload jsonb NOT NULL,
        response_body jsonb,
        attempts integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 5,
        next_run_at timestamptz NOT NULL DEFAULT now(),
        locked_at timestamptz,
        last_status_code integer,
        last_error text,
        completed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_jobs_trigger_id')}
      ON ${sql.id(schema, 'system_jobs')} (trigger_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_jobs_actor_user_id')}
      ON ${sql.id(schema, 'system_jobs')} (actor_user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_jobs_target_user_id')}
      ON ${sql.id(schema, 'system_jobs')} (target_user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_jobs_poll')}
      ON ${sql.id(schema, 'system_jobs')} (status, next_run_at)
    `.execute(trx);

    // Idempotent column rename for databases bootstrapped before API naming cleanup.
    await renameColumnIfLegacyExists('system_jobs', 'attempt', 'attempts');

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_trigger_stats_hourly')} (
        trigger_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_triggers')}(id) ON DELETE CASCADE,
        bucket_hour timestamptz NOT NULL,
        success_count integer NOT NULL DEFAULT 0,
        failed_count integer NOT NULL DEFAULT 0,
        total_duration_ms bigint NOT NULL DEFAULT 0,
        last_fired_at timestamptz,
        PRIMARY KEY (trigger_id, bucket_hour)
      )
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_job_attempts')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL REFERENCES ${sql.id(schema, 'system_jobs')}(id) ON DELETE CASCADE,
        attempt_number integer NOT NULL,
        status_code integer,
        duration_ms integer NOT NULL,
        error text,
        response_body jsonb,
        started_at timestamptz NOT NULL,
        finished_at timestamptz NOT NULL
      )
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_job_attempts_job_id')}
      ON ${sql.id(schema, 'system_job_attempts')} (job_id, attempt_number ASC)
    `.execute(trx);

    await sql`
      CREATE TABLE IF NOT EXISTS ${sql.id(schema, 'system_emails')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
        to_address text NOT NULL,
        to_addresses text[] NOT NULL DEFAULT '{}'::text[],
        from_address text,
        reply_to text,
        cc_addresses text[],
        bcc_addresses text[],
        subject text NOT NULL,
        text_body text,
        html_body text,
        template_id text,
        template_data jsonb,
        attachment_file_ids uuid[],
        idempotency_key text,
        request_hash text,
        provider text,
        provider_message_id text,
        sent_by_user_id uuid REFERENCES ${sql.id(schema, 'system_users')}(id) ON DELETE SET NULL,
        attempts integer NOT NULL DEFAULT 0,
        next_run_at timestamptz NOT NULL DEFAULT now(),
        locked_at timestamptz,
        last_error text,
        sent_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `.execute(trx);

    // Idempotent column upgrades for databases bootstrapped before Email Pro Integrations.
    await sql`
      ALTER TABLE ${sql.id(schema, 'system_emails')}
        ADD COLUMN IF NOT EXISTS to_addresses text[] NOT NULL DEFAULT '{}'::text[],
        ADD COLUMN IF NOT EXISTS from_address text,
        ADD COLUMN IF NOT EXISTS reply_to text,
        ADD COLUMN IF NOT EXISTS cc_addresses text[],
        ADD COLUMN IF NOT EXISTS bcc_addresses text[],
        ADD COLUMN IF NOT EXISTS template_id text,
        ADD COLUMN IF NOT EXISTS template_data jsonb,
        ADD COLUMN IF NOT EXISTS attachment_file_ids uuid[],
        ADD COLUMN IF NOT EXISTS idempotency_key text,
        ADD COLUMN IF NOT EXISTS request_hash text,
        ADD COLUMN IF NOT EXISTS provider text,
        ADD COLUMN IF NOT EXISTS provider_message_id text
    `.execute(trx);

    await sql`
      UPDATE ${sql.id(schema, 'system_emails')}
      SET to_addresses = ARRAY[to_address]
      WHERE cardinality(to_addresses) = 0
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_emails_sent_by_user_id')}
      ON ${sql.id(schema, 'system_emails')} (sent_by_user_id)
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_emails_poll')}
      ON ${sql.id(schema, 'system_emails')} (status, next_run_at)
    `.execute(trx);

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS ${sql.id('idx_system_emails_sender_idempotency')}
      ON ${sql.id(schema, 'system_emails')} (
        COALESCE(sent_by_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
        idempotency_key
      )
      WHERE idempotency_key IS NOT NULL
    `.execute(trx);

    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.id('idx_system_emails_provider_message_id')}
      ON ${sql.id(schema, 'system_emails')} (provider_message_id)
      WHERE provider_message_id IS NOT NULL
    `.execute(trx);
  });

  const rawAdminEmail = config.adminEmail?.trim();
  const rawAdminPassword = config.adminPassword;

  if (rawAdminEmail && rawAdminPassword) {
    const normalizedEmail = rawAdminEmail.toLowerCase();

    const existingAdminCheck = await dbClient.withTimeout(async (trx) => {
      return sql<{ id: string }>`
        SELECT id
        FROM ${sql.id(schema, 'system_users')}
        WHERE is_admin = true OR LOWER(email) = LOWER(${normalizedEmail})
        LIMIT 1
      `.execute(trx);
    });

    if (existingAdminCheck.rows.length === 0) {
      const passwordHash = await hashPassword(rawAdminPassword);

      await dbClient.withTimeout(async (trx) => {
        const recheck = await sql<{ id: string }>`
          SELECT id
          FROM ${sql.id(schema, 'system_users')}
          WHERE is_admin = true OR LOWER(email) = LOWER(${normalizedEmail})
          LIMIT 1
        `.execute(trx);

        if (recheck.rows.length === 0) {
          await sql`
            INSERT INTO ${sql.id(schema, 'system_users')} (
              email,
              password_hash,
              kind,
              is_admin,
              status
            )
            VALUES (
              ${normalizedEmail},
              ${passwordHash},
              'human',
              true,
              'active'
            )
            ON CONFLICT DO NOTHING
          `.execute(trx);
        }
      });
    }
  }
}

export async function syncSystemTables(
  dbClient: DatabaseClient,
  schemaName = 'public',
): Promise<void> {
  await dbClient.withTimeout(async (trx) => {
    const tablesRes = await sql<{ table_name: string }>`
      SELECT c.relname AS table_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND c.relkind IN ('r', 'p')
      ORDER BY c.relname ASC
    `.execute(trx);

    const existingTableNames = new Set(tablesRes.rows.map((r) => r.table_name));
    if (!existingTableNames.has('system_tables')) {
      return;
    }

    const eligibleNames = tablesRes.rows
      .map((r) => r.table_name)
      .filter((name) => isSystemTablesSyncedTableName(name));

    if (eligibleNames.length === 0) {
      await sql`
        DELETE FROM ${sql.id(schemaName, 'system_tables')}
      `.execute(trx);
      return;
    }

    await sql`
      DELETE FROM ${sql.id(schemaName, 'system_tables')}
      WHERE name NOT IN (${sql.join(
        eligibleNames.map((name) => sql`${name}`),
        sql`, `,
      )})
    `.execute(trx);

    const insertTuples = eligibleNames.map((name) => sql`(${name}, false)`);
    await sql`
      INSERT INTO ${sql.id(schemaName, 'system_tables')} (name, websockets_enabled)
      VALUES ${sql.join(insertTuples, sql`, `)}
      ON CONFLICT (name) DO NOTHING
    `.execute(trx);
  });
}

export async function loadWebsocketsSystemState(
  dbClient: DatabaseClient,
  schemaName = 'public',
): Promise<WebsocketsSystemState> {
  return dbClient.withTimeout(async (trx) => {
    const tablesCheck = await sql<{ table_name: string }>`
      SELECT c.relname AS table_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND c.relkind IN ('r', 'p')
        AND c.relname IN ('system_settings', 'system_tables')
    `.execute(trx);

    const present = new Set(tablesCheck.rows.map((r) => r.table_name));
    let globalWebsocketsEnabled = true;

    if (present.has('system_settings')) {
      const settingsRes = await sql<{ websockets_enabled: boolean }>`
        SELECT websockets_enabled
        FROM ${sql.id(schemaName, 'system_settings')}
        WHERE id = true
        LIMIT 1
      `.execute(trx);
      globalWebsocketsEnabled = settingsRes.rows[0]?.websockets_enabled ?? true;
    }

    const tableWebsocketsEnabled = new Map<string, boolean>();
    if (present.has('system_tables')) {
      const rowsRes = await sql<{ name: string; websockets_enabled: boolean }>`
        SELECT name, websockets_enabled
        FROM ${sql.id(schemaName, 'system_tables')}
        ORDER BY name ASC
      `.execute(trx);
      for (const row of rowsRes.rows) {
        tableWebsocketsEnabled.set(row.name, row.websockets_enabled);
      }
    }

    return {
      globalWebsocketsEnabled,
      tableWebsocketsEnabled,
    };
  });
}
