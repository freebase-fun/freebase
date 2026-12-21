import { sql } from 'kysely';
import type { KyselyExecutor } from '../db/database-types.js';
import { normalizeTableUiConfig, type TableUiConfig } from '../schema/schema-types.js';
import { mapPgConfDelType } from '../schema-manager/ddl-helpers.js';
import {
  isBuiltInSystemColumn,
  isExtensibleSystemTable,
  type PolicyRuleDefinition,
} from '../system-access/system-tables.js';
import { hasInlineEnvRef } from '../triggers/trigger-env.js';
import type {
  EndpointAuthMode,
  EndpointExecutionMode,
  TriggerKind,
  TriggerRunAsMode,
} from '../triggers/trigger-types.js';
import {
  canonicalizeSnapshot,
  isEnvVarReference,
  type ReleaseSnapshotV1,
  type ReleaseWarning,
  type SnapshotColumn,
  type SnapshotEnum,
  type SnapshotForeignKey,
  type SnapshotIndex,
  type SnapshotPolicy,
  type SnapshotPolymorphicRelation,
  type SnapshotRole,
  type SnapshotSystemTableExtension,
  type SnapshotTable,
  type SnapshotTrigger,
  type SnapshotTriggerPreset,
} from './release-types.js';

export interface ExportReleaseSnapshotResult {
  snapshot: ReleaseSnapshotV1;
  warnings: ReleaseWarning[];
}

interface RawEnumRow {
  enum_name: string;
  enum_label: string;
}

interface RawTableRow {
  oid: string;
  table_name: string;
}

interface RawColumnRow {
  table_name: string;
  attnum: number;
  column_name: string;
  not_null: boolean;
  att_identity: string;
  udt_name: string;
  typ_type: string;
  type_schema: string;
  formatted_type: string;
  column_default: string | null;
}

interface RawConstraintRow {
  constraint_name: string;
  constraint_type: string;
  table_name: string;
  index_oid: string;
  key_columns: string[];
  ref_table_name: string | null;
  ref_schema_name: string | null;
  ref_columns: string[];
  conf_del_type: string;
  conf_upd_type: string;
}

interface RawIndexRow {
  index_oid: string;
  table_name: string;
  is_unique: boolean;
  where_clause: string | null;
  key_columns: string[];
}

interface RawSystemRelationRow {
  name: string;
  source_table: string;
  type_column: string;
  key_column: string;
  allowed_tables: string[];
}

interface RawSystemPolicyRow {
  name: string;
  description: string | null;
  rules: PolicyRuleDefinition[];
}

interface RawSystemRoleRow {
  id: string;
  name: string;
  description: string | null;
}

interface RawRolePolicyJoinRow {
  role_name: string;
  policy_name: string;
}

interface RawSystemSettingsRow {
  websockets_enabled: boolean;
}

interface RawSystemTableRow {
  name: string;
  websockets_enabled: boolean;
  ui_config: unknown;
}

interface RawSystemTriggerRow {
  slug: string | null;
  name: string;
  enabled: boolean;
  kind: TriggerKind;
  table_name: string | null;
  actions: string[] | null;
  filter: Record<string, unknown> | null;
  watch_columns: string[] | null;
  cron: string | null;
  endpoint_auth: EndpointAuthMode;
  endpoint_mode: EndpointExecutionMode;
  webhook_secret_hash: string | null;
  webhook_secret_env?: string | null;
  run_as: TriggerRunAsMode;
  run_as_user_id: string | null;
  run_as_user_env?: string | null;
  token_ttl_seconds: number;
  target_url: string;
  signing_secret: string;
  custom_headers?: Record<string, string> | null;
  payload_template?: Record<string, unknown> | null;
  max_attempts: number;
  timeout_ms: number;
}

interface RawSystemTriggerPresetRow {
  slug: string;
  name: string;
  description: string;
  kind: TriggerKind;
  default_trigger_name: string | null;
  target_url_placeholder: string | null;
  custom_headers: Record<string, string> | null;
  payload_template: Record<string, unknown> | null;
  helper_note: string | null;
  sort_order: number;
}

/**
 * Exports the live Postgres schema and platform configuration for `schemaName`
 * into a deterministic, ID-free `ReleaseSnapshotV1`.
 *
 * Accepts either a `Kysely` instance or a Kysely `Transaction` so `ApplyEngine`
 * can run it inside a locked transaction.
 */
export async function exportReleaseSnapshot(
  db: KyselyExecutor,
  schemaName: string,
): Promise<ExportReleaseSnapshotResult> {
  const warnings: ReleaseWarning[] = [];

  // 1. Enums in schemaName
  const enumsRes = await sql<RawEnumRow>`
    SELECT
      t.typname AS enum_name,
      e.enumlabel AS enum_label
    FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid
    WHERE n.nspname = ${schemaName}
      AND t.typtype = 'e'
    ORDER BY t.typname ASC, e.enumsortorder ASC
  `.execute(db);

  const enumMap = new Map<string, string[]>();
  for (const row of enumsRes.rows) {
    let list = enumMap.get(row.enum_name);
    if (!list) {
      list = [];
      enumMap.set(row.enum_name, list);
    }
    list.push(row.enum_label);
  }
  const enums: SnapshotEnum[] = Array.from(enumMap.entries()).map(([name, values]) => ({
    name,
    values,
  }));

  // 2. Base tables (relkind = 'r' only; excludes views and materialized views)
  const tablesRes = await sql<RawTableRow>`
    SELECT
      c.oid::text AS oid,
      c.relname AS table_name
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relkind = 'r'
    ORDER BY c.relname ASC
  `.execute(db);

  const presentTables = new Set(tablesRes.rows.map((r) => r.table_name));
  const userTableNames = tablesRes.rows
    .map((r) => r.table_name)
    .filter((name) => !name.toLowerCase().startsWith('system_'));
  const extensibleSystemTableNames = tablesRes.rows
    .map((r) => r.table_name)
    .filter((name) => isExtensibleSystemTable(name));

  // 3. Columns
  const columnsRes = await sql<RawColumnRow>`
    SELECT
      c.relname AS table_name,
      a.attnum::int AS attnum,
      a.attname AS column_name,
      a.attnotnull AS not_null,
      a.attidentity AS att_identity,
      t.typname AS udt_name,
      t.typtype AS typ_type,
      tn.nspname AS type_schema,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS formatted_type,
      pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS column_default
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace
    LEFT JOIN pg_catalog.pg_attrdef d
      ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = ${schemaName}
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
    ORDER BY c.relname ASC, a.attnum ASC
  `.execute(db);

  const columnsByTable = new Map<string, RawColumnRow[]>();
  for (const row of columnsRes.rows) {
    let list = columnsByTable.get(row.table_name);
    if (!list) {
      list = [];
      columnsByTable.set(row.table_name, list);
    }
    list.push(row);
  }

  // 4. Constraints (PK, UNIQUE, FK)
  const constraintsRes = await sql<RawConstraintRow>`
    SELECT
      con.conname AS constraint_name,
      con.contype AS constraint_type,
      c.relname AS table_name,
      con.conindid::text AS index_oid,
      ARRAY(
        SELECT a.attname::text
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum
        ORDER BY k.ord
      ) AS key_columns,
      fc.relname AS ref_table_name,
      fn.nspname AS ref_schema_name,
      CASE
        WHEN con.contype = 'f' THEN ARRAY(
          SELECT a.attname::text
          FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = con.confrelid AND a.attnum = k.attnum
          ORDER BY k.ord
        )
        ELSE ARRAY[]::text[]
      END AS ref_columns,
      con.confdeltype AS conf_del_type,
      con.confupdtype AS conf_upd_type
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_class fc ON fc.oid = con.confrelid
    LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relkind = 'r'
      AND con.contype IN ('p', 'u', 'f')
    ORDER BY c.relname ASC, con.conname ASC
  `.execute(db);

  const pkColsByTable = new Map<string, Set<string>>();
  const singleColUniqueByTable = new Map<string, Set<string>>();
  const singleColUniqueIndexOids = new Set<string>();
  const fksByTable = new Map<string, SnapshotForeignKey[]>();

  for (const row of constraintsRes.rows) {
    if (row.constraint_type === 'p') {
      pkColsByTable.set(row.table_name, new Set(row.key_columns));
      continue;
    }

    if (row.constraint_type === 'u') {
      if (row.key_columns.length === 1 && row.key_columns[0]) {
        let set = singleColUniqueByTable.get(row.table_name);
        if (!set) {
          set = new Set<string>();
          singleColUniqueByTable.set(row.table_name, set);
        }
        set.add(row.key_columns[0]);
        if (row.index_oid && row.index_oid !== '0') {
          singleColUniqueIndexOids.add(row.index_oid);
        }
      }
      continue;
    }

    if (
      row.constraint_type === 'f' &&
      row.ref_table_name &&
      row.ref_schema_name === schemaName
    ) {
      let list = fksByTable.get(row.table_name);
      if (!list) {
        list = [];
        fksByTable.set(row.table_name, list);
      }
      list.push({
        columns: row.key_columns,
        referencedTable: row.ref_table_name,
        referencedColumns: row.ref_columns,
        onDelete: mapPgConfDelType(row.conf_del_type),
        onUpdate: mapPgConfDelType(row.conf_upd_type),
      });
    }
  }

  // 5. Secondary indexes (non-PK, valid & ready)
  const indexesRes = await sql<RawIndexRow>`
    SELECT
      i.indexrelid::text AS index_oid,
      c.relname AS table_name,
      i.indisunique AS is_unique,
      pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS where_clause,
      ARRAY(
        SELECT COALESCE(a.attname::text, '')
        FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
        LEFT JOIN pg_catalog.pg_attribute a
          ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND k.attnum > 0
        WHERE k.ord <= i.indnkeyatts
        ORDER BY k.ord
      ) AS key_columns
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relkind = 'r'
      AND NOT i.indisprimary
      AND i.indisvalid
      AND i.indisready
    ORDER BY c.relname ASC, i.indexrelid ASC
  `.execute(db);

  const indexesByTable = new Map<string, SnapshotIndex[]>();
  const seenIndexKeyByTable = new Map<string, Set<string>>();

  for (const row of indexesRes.rows) {
    // Skip indexes already represented as column-level `unique: true`
    if (singleColUniqueIndexOids.has(row.index_oid)) {
      continue;
    }
    // Skip expression indexes (where any key attribute is 0 / empty string)
    if (row.key_columns.length === 0 || row.key_columns.some((c) => c.length === 0)) {
      continue;
    }
    // Skip single-column non-partial unique index duplicating column.unique
    const tableSingleUniqueCols = singleColUniqueByTable.get(row.table_name);
    if (
      row.is_unique &&
      !row.where_clause &&
      row.key_columns.length === 1 &&
      row.key_columns[0] &&
      tableSingleUniqueCols?.has(row.key_columns[0])
    ) {
      continue;
    }

    const whereTrimmed = row.where_clause
      ? normalizeSchemaQualifiedExpression(row.where_clause, schemaName)
      : null;
    const dedupKey = `${row.is_unique ? '1' : '0'}:${row.key_columns.join(',')}:${whereTrimmed ?? ''}`;
    let seen = seenIndexKeyByTable.get(row.table_name);
    if (!seen) {
      seen = new Set<string>();
      seenIndexKeyByTable.set(row.table_name, seen);
    }
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);

    let list = indexesByTable.get(row.table_name);
    if (!list) {
      list = [];
      indexesByTable.set(row.table_name, list);
    }
    list.push({
      columns: row.key_columns,
      unique: row.is_unique,
      ...(whereTrimmed ? { where: whereTrimmed } : {}),
    });
  }

  // Build user tables
  const tables: SnapshotTable[] = userTableNames.map((tableName) => {
    const rawCols = columnsByTable.get(tableName) ?? [];
    const pkCols = pkColsByTable.get(tableName) ?? new Set<string>();
    const uniqueCols = singleColUniqueByTable.get(tableName) ?? new Set<string>();

    const columns: SnapshotColumn[] = rawCols.map((row) =>
      buildSnapshotColumn(row, schemaName, pkCols, uniqueCols),
    );

    return {
      name: tableName,
      columns,
      foreignKeys: fksByTable.get(tableName) ?? [],
      indexes: indexesByTable.get(tableName) ?? [],
    };
  });

  // Build extensible system_* table extensions (custom columns/FKs/indexes only)
  const systemTableExtensions: Record<string, SnapshotSystemTableExtension> = {};
  for (const sysTableName of extensibleSystemTableNames) {
    const rawCols = columnsByTable.get(sysTableName) ?? [];
    const pkCols = pkColsByTable.get(sysTableName) ?? new Set<string>();
    const uniqueCols = singleColUniqueByTable.get(sysTableName) ?? new Set<string>();

    const customColumns: SnapshotColumn[] = rawCols
      .filter((row) => !isBuiltInSystemColumn(sysTableName, row.column_name))
      .map((row) => buildSnapshotColumn(row, schemaName, pkCols, uniqueCols));

    const customForeignKeys = (fksByTable.get(sysTableName) ?? []).filter((fk) =>
      fk.columns.some((c) => !isBuiltInSystemColumn(sysTableName, c)),
    );

    const customIndexes = (indexesByTable.get(sysTableName) ?? []).filter((idx) =>
      idx.columns.some((c) => !isBuiltInSystemColumn(sysTableName, c)),
    );

    if (
      customColumns.length > 0 ||
      customForeignKeys.length > 0 ||
      customIndexes.length > 0
    ) {
      systemTableExtensions[sysTableName] = {
        columns: customColumns,
        foreignKeys: customForeignKeys,
        ...(customIndexes.length > 0 ? { indexes: customIndexes } : {}),
      };
    }
  }

  // 6. Polymorphic relations (`system_relations`)
  const polymorphicRelations: SnapshotPolymorphicRelation[] = [];
  if (presentTables.has('system_relations')) {
    const relRes = await sql<RawSystemRelationRow>`
      SELECT name, source_table, type_column, key_column, allowed_tables
      FROM ${sql.id(schemaName, 'system_relations')}
      ORDER BY source_table ASC, name ASC
    `.execute(db);

    for (const row of relRes.rows) {
      polymorphicRelations.push({
        name: row.name,
        sourceTable: row.source_table,
        typeColumn: row.type_column,
        keyColumn: row.key_column,
        allowedTables: Array.isArray(row.allowed_tables) ? row.allowed_tables : [],
      });
    }
  }

  // 7. Policies (`system_policies`)
  const policies: SnapshotPolicy[] = [];
  if (presentTables.has('system_policies')) {
    const polRes = await sql<RawSystemPolicyRow>`
      SELECT name, description, rules
      FROM ${sql.id(schemaName, 'system_policies')}
      ORDER BY name ASC
    `.execute(db);

    for (const row of polRes.rows) {
      policies.push({
        name: row.name,
        description: row.description ?? null,
        rules: Array.isArray(row.rules) ? row.rules : [],
      });
    }
  }

  // 8. Roles (`system_roles` + `system_role_policies`)
  const roles: SnapshotRole[] = [];
  if (presentTables.has('system_roles')) {
    const rolesRes = await sql<RawSystemRoleRow>`
      SELECT id, name, description
      FROM ${sql.id(schemaName, 'system_roles')}
      ORDER BY name ASC
    `.execute(db);

    const policiesByRole = new Map<string, string[]>();
    if (
      presentTables.has('system_role_policies') &&
      presentTables.has('system_policies')
    ) {
      const joinRes = await sql<RawRolePolicyJoinRow>`
        SELECT r.name AS role_name, p.name AS policy_name
        FROM ${sql.id(schemaName, 'system_role_policies')} rp
        JOIN ${sql.id(schemaName, 'system_roles')} r ON r.id = rp.role_id
        JOIN ${sql.id(schemaName, 'system_policies')} p ON p.id = rp.policy_id
        ORDER BY r.name ASC, p.name ASC
      `.execute(db);

      for (const row of joinRes.rows) {
        let list = policiesByRole.get(row.role_name);
        if (!list) {
          list = [];
          policiesByRole.set(row.role_name, list);
        }
        list.push(row.policy_name);
      }
    }

    for (const row of rolesRes.rows) {
      roles.push({
        name: row.name,
        description: row.description ?? null,
        policies: policiesByRole.get(row.name) ?? [],
      });
    }
  }

  // 9. Realtime (`system_settings` + `system_tables`)
  let realtimeEnabled = true;
  if (presentTables.has('system_settings')) {
    const settingsRes = await sql<RawSystemSettingsRow>`
      SELECT websockets_enabled
      FROM ${sql.id(schemaName, 'system_settings')}
      WHERE id = true
      LIMIT 1
    `.execute(db);
    realtimeEnabled = settingsRes.rows[0]?.websockets_enabled ?? true;
  }

  const realtimeTables: Record<string, boolean> = {};
  const tableUiConfigs: Record<string, TableUiConfig> = {};
  if (presentTables.has('system_tables')) {
    const sysTableColNames = new Set(
      (columnsByTable.get('system_tables') ?? []).map((c) => c.column_name),
    );
    const hasUiConfig = sysTableColNames.has('ui_config');
    const rtTablesRes = await sql<RawSystemTableRow>`
      SELECT
        name,
        websockets_enabled,
        ${hasUiConfig ? sql`ui_config` : sql`'{}'::jsonb AS ui_config`}
      FROM ${sql.id(schemaName, 'system_tables')}
      ORDER BY name ASC
    `.execute(db);
    for (const row of rtTablesRes.rows) {
      realtimeTables[row.name] = row.websockets_enabled;
      const normalizedUi = normalizeTableUiConfig(row.ui_config);
      if (Object.keys(normalizedUi).length > 0) {
        tableUiConfigs[row.name] = normalizedUi;
      }
    }
  }

  // 10. Triggers (`system_triggers`)
  const triggers: SnapshotTrigger[] = [];
  if (presentTables.has('system_triggers')) {
    const triggerColNames = new Set(
      (columnsByTable.get('system_triggers') ?? []).map((c) => c.column_name),
    );
    const hasWebhookSecretEnv = triggerColNames.has('webhook_secret_env');
    const hasRunAsUserEnv = triggerColNames.has('run_as_user_env');
    const hasCustomHeaders = triggerColNames.has('custom_headers');
    const hasPayloadTemplate = triggerColNames.has('payload_template');

    const webhookSecretEnvSelect = hasWebhookSecretEnv
      ? sql`webhook_secret_env`
      : sql`NULL::text AS webhook_secret_env`;
    const runAsUserEnvSelect = hasRunAsUserEnv
      ? sql`run_as_user_env`
      : sql`NULL::text AS run_as_user_env`;
    const customHeadersSelect = hasCustomHeaders
      ? sql`custom_headers`
      : sql`NULL::jsonb AS custom_headers`;
    const payloadTemplateSelect = hasPayloadTemplate
      ? sql`payload_template`
      : sql`NULL::jsonb AS payload_template`;

    const triggersRes = await sql<RawSystemTriggerRow>`
      SELECT
        slug,
        name,
        enabled,
        kind,
        table_name,
        actions,
        filter,
        watch_columns,
        cron,
        endpoint_auth,
        endpoint_mode,
        webhook_secret_hash,
        ${webhookSecretEnvSelect},
        run_as,
        run_as_user_id,
        ${runAsUserEnvSelect},
        token_ttl_seconds,
        target_url,
        signing_secret,
        ${customHeadersSelect},
        ${payloadTemplateSelect},
        max_attempts,
        timeout_ms
      FROM ${sql.id(schemaName, 'system_triggers')}
      ORDER BY slug ASC NULLS LAST, name ASC
    `.execute(db);

    for (const row of triggersRes.rows) {
      if (!row.slug) {
        warnings.push({
          code: 'MISSING_TRIGGER_SLUG',
          target: row.name,
          message: `Trigger "${row.name}" has no slug and was skipped during snapshot export.`,
        });
        continue;
      }

      const slug = row.slug;
      let signingSecret: string | undefined;
      if (isEnvVarReference(row.signing_secret)) {
        signingSecret = row.signing_secret;
      } else {
        warnings.push({
          code: 'LITERAL_TRIGGER_SECRET',
          slug,
          message: `Trigger "${slug}" uses a literal signing_secret; omitted from snapshot. Switch to $ENV.<VAR_NAME> for portable deploys.`,
        });
      }

      let webhookSecret: string | undefined;
      if (row.webhook_secret_env && isEnvVarReference(row.webhook_secret_env)) {
        webhookSecret = row.webhook_secret_env;
      } else if (row.endpoint_auth === 'secret' && row.webhook_secret_hash) {
        warnings.push({
          code: 'LITERAL_TRIGGER_SECRET',
          slug,
          message: `Trigger "${slug}" uses a literal webhook_secret; omitted from snapshot. Switch to $ENV.<VAR_NAME> for portable deploys.`,
        });
      }

      let runAsUserEnv: string | undefined;
      if (row.run_as_user_env && isEnvVarReference(row.run_as_user_env)) {
        runAsUserEnv = row.run_as_user_env;
      } else if (row.run_as === 'user' && row.run_as_user_id) {
        warnings.push({
          code: 'LITERAL_TRIGGER_USER_ID',
          slug,
          message: `Trigger "${slug}" pins a literal run_as_user_id; omitted from snapshot. Switch to run_as_user_env ($ENV.<VAR_NAME>) for portable deploys.`,
        });
      }

      const customHeaders =
        row.custom_headers &&
        typeof row.custom_headers === 'object' &&
        !Array.isArray(row.custom_headers)
          ? row.custom_headers
          : undefined;
      if (customHeaders) {
        for (const [headerName, headerValue] of Object.entries(customHeaders)) {
          if (
            typeof headerValue === 'string' &&
            headerValue.trim().length > 0 &&
            !hasInlineEnvRef(headerValue) &&
            isSecretLookingHeaderName(headerName)
          ) {
            warnings.push({
              code: 'LITERAL_TRIGGER_HEADER_SECRET',
              slug,
              target: headerName,
              message: `Trigger "${slug}" has custom_headers entry "${headerName}" with a literal value that looks like a secret. Use $ENV.<VAR_NAME> for portable deploys.`,
            });
          }
        }
      }

      const payloadTemplate =
        row.payload_template &&
        typeof row.payload_template === 'object' &&
        !Array.isArray(row.payload_template)
          ? row.payload_template
          : undefined;

      triggers.push({
        slug,
        name: row.name,
        enabled: row.enabled,
        kind: row.kind,
        table_name: row.table_name ?? null,
        actions: Array.isArray(row.actions) ? row.actions : null,
        filter: row.filter ?? null,
        watch_columns: Array.isArray(row.watch_columns) ? row.watch_columns : null,
        cron: row.cron ?? null,
        endpoint_auth: row.endpoint_auth,
        endpoint_mode: row.endpoint_mode,
        run_as: row.run_as,
        ...(runAsUserEnv ? { run_as_user_env: runAsUserEnv } : {}),
        token_ttl_seconds: row.token_ttl_seconds,
        target_url: row.target_url,
        ...(signingSecret ? { signing_secret: signingSecret } : {}),
        ...(webhookSecret ? { webhook_secret: webhookSecret } : {}),
        ...(customHeaders ? { custom_headers: customHeaders } : {}),
        ...(payloadTemplate ? { payload_template: payloadTemplate } : {}),
        max_attempts: row.max_attempts,
        timeout_ms: row.timeout_ms,
      });
    }
  }

  // 11. Trigger presets (`system_trigger_presets`)
  let triggerPresets: SnapshotTriggerPreset[] | undefined;
  if (presentTables.has('system_trigger_presets')) {
    triggerPresets = [];
    const presetsRes = await sql<RawSystemTriggerPresetRow>`
      SELECT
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
      FROM ${sql.id(schemaName, 'system_trigger_presets')}
      ORDER BY slug ASC
    `.execute(db);

    for (const row of presetsRes.rows) {
      const customHeaders =
        row.custom_headers &&
        typeof row.custom_headers === 'object' &&
        !Array.isArray(row.custom_headers)
          ? row.custom_headers
          : undefined;
      const payloadTemplate =
        row.payload_template &&
        typeof row.payload_template === 'object' &&
        !Array.isArray(row.payload_template)
          ? row.payload_template
          : undefined;

      triggerPresets.push({
        slug: row.slug,
        name: row.name,
        description: row.description,
        kind: row.kind,
        default_trigger_name: row.default_trigger_name ?? null,
        target_url_placeholder: row.target_url_placeholder ?? null,
        ...(customHeaders ? { custom_headers: customHeaders } : {}),
        ...(payloadTemplate ? { payload_template: payloadTemplate } : {}),
        helper_note: row.helper_note ?? null,
        sort_order: row.sort_order,
      });
    }
  }

  const canonical = canonicalizeSnapshot({
    version: 1,
    enums,
    tables,
    systemTableExtensions,
    polymorphicRelations,
    policies,
    roles,
    realtime: {
      enabled: realtimeEnabled,
      tables: realtimeTables,
    },
    ...(Object.keys(tableUiConfigs).length > 0 ? { tableUiConfigs } : {}),
    triggers,
    ...(triggerPresets !== undefined ? { triggerPresets } : {}),
  });

  return {
    snapshot: {
      ...canonical,
      generatedAt: new Date().toISOString(),
    },
    warnings,
  };
}

function buildSnapshotColumn(
  row: RawColumnRow,
  schemaName: string,
  pkCols: ReadonlySet<string>,
  uniqueCols: ReadonlySet<string>,
): SnapshotColumn {
  const isPrimaryKey = pkCols.has(row.column_name);
  const isIdentity = row.att_identity === 'a' || row.att_identity === 'd';
  const isUnique = !isPrimaryKey && uniqueCols.has(row.column_name);
  const normalizedType = normalizeSnapshotColumnType(row, schemaName);

  const col: SnapshotColumn = {
    name: row.column_name,
    type: normalizedType,
    nullable: !row.not_null,
  };

  if (isPrimaryKey) {
    col.primaryKey = true;
  }
  if (isIdentity) {
    col.identity = true;
  }
  if (isUnique) {
    col.unique = true;
  }
  if (!isIdentity && row.column_default !== null) {
    col.default = normalizeColumnDefault(row.column_default, schemaName);
  }

  return col;
}

function normalizeSnapshotColumnType(row: RawColumnRow, schemaName: string): string {
  if (row.typ_type === 'e' && row.type_schema === schemaName) {
    return `enum:${row.udt_name}`;
  }

  switch (row.udt_name) {
    case 'int8':
      return 'bigint';
    case 'int4':
      return 'integer';
    case 'int2':
      return 'smallint';
    case 'bool':
      return 'boolean';
    case 'text':
      return 'text';
    case 'uuid':
      return 'uuid';
    case 'date':
      return 'date';
    case 'timestamptz':
      return 'timestamptz';
    case 'jsonb':
      return 'jsonb';
    case 'bytea':
      return 'bytea';
    case 'float4':
      return 'real';
    case 'float8':
      return 'double precision';
    case 'numeric':
      return row.formatted_type === 'numeric' ? 'numeric' : row.formatted_type;
    case 'varchar':
      return row.formatted_type === 'character varying' ? 'varchar' : row.formatted_type;
    default:
      return row.formatted_type;
  }
}

/**
 * Strips schema qualification from `nextval('schema.seq'::regclass)` or enum
 * casts `::schema.enum_name` so identical Dev/Prod schemas in different
 * Postgres namespaces produce 0-change round-trip diffs.
 */
export function normalizeSchemaQualifiedExpression(
  rawExpr: string,
  schemaName: string,
): string {
  const escapedSchema = schemaName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let normalized = rawExpr.trim();
  // Strip explicit schema prefix in nextval('schema.seq'::regclass)
  normalized = normalized.replace(
    new RegExp(`nextval\\('"?${escapedSchema}"?\\.`, 'g'),
    "nextval('",
  );
  // Strip explicit schema prefix in ::schema.type casts
  normalized = normalized.replace(new RegExp(`::"?${escapedSchema}"?\\.`, 'g'), '::');
  return normalized;
}

function normalizeColumnDefault(rawDefault: string, schemaName: string): string {
  return normalizeSchemaQualifiedExpression(rawDefault, schemaName);
}

const SECRET_LOOKING_HEADER_PATTERN =
  /(auth|token|secret|key|password|credential|cookie)/i;

function isSecretLookingHeaderName(headerName: string): boolean {
  return SECRET_LOOKING_HEADER_PATTERN.test(headerName);
}
