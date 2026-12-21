import { sql, type RawBuilder, type Transaction } from 'kysely';
import type { DatabaseClient, DynamicDatabase } from '../db/database-types.js';
import {
  allocateSchemaObjectName,
  buildEscapedStringLiteralSql,
  buildSafeIdentifierBase,
  mapPgConfDelType,
} from '../schema-manager/ddl-helpers.js';
import { hashWebhookSecret } from '../triggers/webhook-signer.js';
import {
  extractNextvalSequenceName,
  renderSafeColumnDefaultSql,
  renderSafeColumnTypeSql,
  renderSafeIndexWhereSql,
} from './ddl-sql-validator.js';
import { computeReleasePlan } from './plan-engine.js';
import {
  canonicalizeSnapshot,
  foreignKeyCanonicalKey,
  indexCanonicalKey,
  isEnvVarReference,
  ReleaseError,
  validateReleaseSnapshot,
  type ReleaseApplyResult,
  type ReleasePlan,
  type ReleaseSnapshotV1,
  type SnapshotColumn,
  type SnapshotEnum,
  type SnapshotForeignKey,
  type SnapshotForeignKeyAction,
  type SnapshotIndex,
  type SnapshotTable,
  type SnapshotTrigger,
} from './release-types.js';
import {
  exportReleaseSnapshot,
  normalizeSchemaQualifiedExpression,
} from './snapshot-exporter.js';

function invalidSnapshotError(
  message: string,
  details?: Record<string, unknown>,
): ReleaseError {
  return new ReleaseError(400, 'INVALID_SNAPSHOT', message, details);
}

export interface ApplyReleaseSnapshotOptions {
  dbClient: DatabaseClient;
  schemaName: string;
  desiredSnapshot: unknown;
  expectedPlanHash?: string;
  allowDestructive?: boolean;
  env?: NodeJS.ProcessEnv;
  refreshSchema?: () => Promise<unknown>;
  reloadWebsocketsState?: () => Promise<void>;
}

interface TransactionApplyOutcome {
  applied: boolean;
  plan: ReleasePlan;
}

/**
 * Applies a validated `ReleaseSnapshotV1` atomically inside a single Postgres
 * transaction protected by a transactional advisory lock.
 */
export async function applyReleaseSnapshot(
  options: ApplyReleaseSnapshotOptions,
): Promise<ReleaseApplyResult> {
  const {
    dbClient,
    schemaName,
    expectedPlanHash,
    allowDestructive = false,
    env = process.env,
    refreshSchema,
    reloadWebsocketsState,
  } = options;

  const desired = canonicalizeSnapshot(validateReleaseSnapshot(options.desiredSnapshot));

  const outcome: TransactionApplyOutcome = await dbClient.db
    .transaction()
    .execute(async (trx) => {
      // 1. Acquire transactional advisory lock (2-key namespace + schema; auto-released on commit/rollback)
      const lockRes = await sql<{ locked: boolean }>`
        SELECT pg_try_advisory_xact_lock(
          hashtext('freebase_release'),
          hashtext(${schemaName})
        ) AS locked
      `.execute(trx);

      if (!lockRes.rows[0]?.locked) {
        throw new ReleaseError(
          409,
          'DEPLOY_IN_PROGRESS',
          'Another release apply is currently in progress',
        );
      }

      // 2. Export live target snapshot inside the locked transaction
      const { snapshot: rawCurrent } = await exportReleaseSnapshot(trx, schemaName);
      const current = canonicalizeSnapshot(rawCurrent);

      // 3. Compute fresh plan
      const plan = computeReleasePlan(current, desired, env);

      // 4. Stale-plan optimistic concurrency guard
      if (expectedPlanHash !== undefined && expectedPlanHash !== plan.planHash) {
        throw new ReleaseError(
          409,
          'PLAN_STALE',
          'Target environment changed since plan was generated',
          { plan },
        );
      }

      // 5. No-op fast path
      if (!plan.hasChanges) {
        return { applied: false, plan };
      }

      // 6. Missing $ENV variables guard
      if (plan.missingEnvVars.length > 0) {
        throw new ReleaseError(
          400,
          'MISSING_ENV_VARS',
          'Target environment is missing required $ENV variables',
          { missingEnvVars: plan.missingEnvVars },
        );
      }

      // 7. Destructive confirmation guard
      if (plan.hasDestructiveChanges && !allowDestructive) {
        throw new ReleaseError(
          400,
          'DESTRUCTIVE_CONFIRMATION_REQUIRED',
          'Release contains destructive changes; set allowDestructive: true to proceed',
          { destructiveChanges: plan.changes.filter((c) => c.destructive) },
        );
      }

      // 8. Brand-new trigger missing required secret guard
      const missingSecretWarning = plan.warnings.find(
        (w) => w.code === 'MISSING_TRIGGER_SECRET',
      );
      if (missingSecretWarning) {
        throw new ReleaseError(400, 'INVALID_SNAPSHOT', missingSecretWarning.message, {
          slug: missingSecretWarning.slug,
        });
      }

      const desiredEnumNames = new Set(desired.enums.map((e) => e.name));
      const reservedObjectNames = new Set<string>();

      // Step 1: Enums (create new & update existing)
      await applyEnumsStep(
        trx,
        schemaName,
        current.enums,
        desired.enums,
        allowDestructive,
      );

      // Step 2: Create new user tables & add new columns (user tables + systemTableExtensions)
      await applyCreateTablesAndColumnsStep(
        trx,
        schemaName,
        current,
        desired,
        desiredEnumNames,
      );

      // Step 3: Column updates (type, default, nullability, unique)
      await applyColumnUpdatesStep(trx, schemaName, current, desired, desiredEnumNames);

      // Step 4: Foreign keys & indexes (new and updated)
      await applyConstraintsAndIndexesStep(
        trx,
        schemaName,
        current,
        desired,
        desiredEnumNames,
        reservedObjectNames,
      );

      // Step 5: Config sync (system_* tables)
      await applyConfigSyncStep(trx, schemaName, current, desired);

      // Step 6: Removals & destructive drops
      await applyDropsStep(trx, schemaName, current, desired, allowDestructive);

      return { applied: true, plan };
    });

  if (outcome.applied) {
    if (refreshSchema) {
      await refreshSchema();
    }
    if (reloadWebsocketsState) {
      await reloadWebsocketsState();
    }
  }

  return {
    applied: outcome.applied,
    planHash: outcome.plan.planHash,
    changes: outcome.applied ? outcome.plan.changes : [],
    refreshedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Step 1: Enums
// ---------------------------------------------------------------------------

async function applyEnumsStep(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  currentEnums: readonly SnapshotEnum[],
  desiredEnums: readonly SnapshotEnum[],
  allowDestructive: boolean,
): Promise<void> {
  const currentMap = new Map(currentEnums.map((e) => [e.name, e]));

  for (const desiredEnum of desiredEnums) {
    const existing = currentMap.get(desiredEnum.name);
    if (!existing) {
      const valueFragments = desiredEnum.values.map((v) =>
        buildEscapedStringLiteralSql(v),
      );
      await sql`
        CREATE TYPE ${sql.id(schemaName, desiredEnum.name)}
        AS ENUM (${sql.join(valueFragments, sql`, `)})
      `.execute(trx);
      continue;
    }

    if (arraysEqual(existing.values, desiredEnum.values)) {
      continue;
    }

    const isPureAppend =
      desiredEnum.values.length > existing.values.length &&
      existing.values.every((val, idx) => desiredEnum.values[idx] === val);

    if (isPureAppend) {
      const addedValues = desiredEnum.values.slice(existing.values.length);
      for (const val of addedValues) {
        await sql`
          ALTER TYPE ${sql.id(schemaName, desiredEnum.name)}
          ADD VALUE IF NOT EXISTS ${buildEscapedStringLiteralSql(val)}
        `.execute(trx);
      }
      continue;
    }

    if (!allowDestructive) {
      continue;
    }

    // Destructive enum rewrite (values removed or reordered):
    // rename old type, create new type, cast dependent columns via text, drop old type.
    const tempOldName = await allocateSchemaObjectName(
      trx,
      schemaName,
      buildSafeIdentifierBase([desiredEnum.name, 'old'], 56),
    );

    const depColsRes = await sql<{
      table_name: string;
      column_name: string;
      has_default: boolean;
    }>`
      SELECT
        c.relname AS table_name,
        a.attname AS column_name,
        (d.adbin IS NOT NULL) AS has_default
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
      JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
      JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE cn.nspname = ${schemaName}
        AND tn.nspname = ${schemaName}
        AND t.typname = ${desiredEnum.name}
        AND c.relkind = 'r'
        AND a.attnum > 0
        AND NOT a.attisdropped
    `.execute(trx);

    await sql`
      ALTER TYPE ${sql.id(schemaName, desiredEnum.name)}
      RENAME TO ${sql.id(tempOldName)}
    `.execute(trx);

    const valueFragments = desiredEnum.values.map((v) => buildEscapedStringLiteralSql(v));
    await sql`
      CREATE TYPE ${sql.id(schemaName, desiredEnum.name)}
      AS ENUM (${sql.join(valueFragments, sql`, `)})
    `.execute(trx);

    for (const dep of depColsRes.rows) {
      if (dep.has_default) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, dep.table_name)}
          ALTER COLUMN ${sql.id(dep.column_name)} DROP DEFAULT
        `.execute(trx);
      }
      await sql`
        ALTER TABLE ${sql.id(schemaName, dep.table_name)}
        ALTER COLUMN ${sql.id(dep.column_name)}
        TYPE ${sql.id(schemaName, desiredEnum.name)}
        USING ${sql.id(dep.column_name)}::text::${sql.id(schemaName, desiredEnum.name)}
      `.execute(trx);
    }

    await sql`DROP TYPE ${sql.id(schemaName, tempOldName)}`.execute(trx);
  }
}

// ---------------------------------------------------------------------------
// Step 2: Create new user tables & add new columns
// ---------------------------------------------------------------------------

async function applyCreateTablesAndColumnsStep(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  desiredEnumNames: ReadonlySet<string>,
): Promise<void> {
  const currentTableMap = new Map(current.tables.map((t) => [t.name, t]));

  // 2a. User tables (create new tables, or add missing columns to existing tables)
  for (const desiredTable of desired.tables) {
    const existingTable = currentTableMap.get(desiredTable.name);
    if (!existingTable) {
      await createUserTable(trx, schemaName, desiredTable, desiredEnumNames);
      continue;
    }

    const existingColNames = new Set(existingTable.columns.map((c) => c.name));
    for (const desiredCol of desiredTable.columns) {
      if (!existingColNames.has(desiredCol.name)) {
        await addColumnToTable(
          trx,
          schemaName,
          desiredTable.name,
          desiredCol,
          desiredEnumNames,
        );
      }
    }
  }

  // 2b. Extensible system_* tables: add new custom columns
  for (const [sysTable, desExt] of Object.entries(desired.systemTableExtensions)) {
    const curCols = current.systemTableExtensions[sysTable]?.columns ?? [];
    const existingColNames = new Set(curCols.map((c) => c.name));
    for (const desiredCol of desExt.columns) {
      if (!existingColNames.has(desiredCol.name)) {
        await addColumnToTable(trx, schemaName, sysTable, desiredCol, desiredEnumNames);
      }
    }
  }
}

async function createUserTable(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  table: SnapshotTable,
  desiredEnumNames: ReadonlySet<string>,
): Promise<void> {
  const createdSequences: Array<{ seqName: string; colName: string }> = [];

  for (const col of table.columns) {
    const seqName = extractNextvalSequenceName(col.default);
    if (seqName) {
      await sql`
        CREATE SEQUENCE IF NOT EXISTS ${sql.id(schemaName, seqName)}
      `.execute(trx);
      createdSequences.push({ seqName, colName: col.name });
    }
  }

  const colDefs: RawBuilder<unknown>[] = table.columns.map((col) =>
    buildColumnDefinitionSql(col, schemaName, desiredEnumNames),
  );

  const pkCols = table.columns.filter((c) => c.primaryKey);
  if (pkCols.length > 0) {
    colDefs.push(
      sql`PRIMARY KEY (${sql.join(
        pkCols.map((c) => sql.id(c.name)),
        sql`, `,
      )})`,
    );
  }

  await sql`
    CREATE TABLE ${sql.id(schemaName, table.name)} (
      ${sql.join(colDefs, sql`, `)}
    )
  `.execute(trx);

  for (const { seqName, colName } of createdSequences) {
    await sql`
      ALTER SEQUENCE ${sql.id(schemaName, seqName)}
      OWNED BY ${sql.id(schemaName, table.name)}.${sql.id(colName)}
    `.execute(trx);
  }
}

async function addColumnToTable(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  col: SnapshotColumn,
  desiredEnumNames: ReadonlySet<string>,
): Promise<void> {
  const seqName = extractNextvalSequenceName(col.default);
  if (seqName) {
    await sql`
      CREATE SEQUENCE IF NOT EXISTS ${sql.id(schemaName, seqName)}
    `.execute(trx);
  }

  const colDef = buildColumnDefinitionSql(col, schemaName, desiredEnumNames);
  await sql`
    ALTER TABLE ${sql.id(schemaName, tableName)}
    ADD COLUMN ${colDef}
  `.execute(trx);

  if (seqName) {
    await sql`
      ALTER SEQUENCE ${sql.id(schemaName, seqName)}
      OWNED BY ${sql.id(schemaName, tableName)}.${sql.id(col.name)}
    `.execute(trx);
  }
}

function buildColumnDefinitionSql(
  col: SnapshotColumn,
  schemaName: string,
  desiredEnumNames: ReadonlySet<string>,
): RawBuilder<unknown> {
  const parts: RawBuilder<unknown>[] = [
    sql.id(col.name),
    renderColumnTypeSql(col.type, schemaName),
  ];

  if (col.identity) {
    parts.push(sql`GENERATED BY DEFAULT AS IDENTITY`);
  }

  if (!col.nullable || col.primaryKey) {
    parts.push(sql`NOT NULL`);
  }

  if (col.unique && !col.primaryKey) {
    parts.push(sql`UNIQUE`);
  }

  if (!col.identity && col.default !== undefined && col.default !== null) {
    parts.push(
      sql`DEFAULT ${renderColumnDefaultSql(col.default, schemaName, desiredEnumNames)}`,
    );
  }

  return sql.join(parts, sql` `);
}

// ---------------------------------------------------------------------------
// Step 3: Column updates (type, default, nullability, single-column unique)
// ---------------------------------------------------------------------------

async function applyColumnUpdatesStep(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  desiredEnumNames: ReadonlySet<string>,
): Promise<void> {
  const currentTableMap = new Map(current.tables.map((t) => [t.name, t]));

  for (const desiredTable of desired.tables) {
    const existingTable = currentTableMap.get(desiredTable.name);
    if (!existingTable) {
      continue;
    }
    await applyTableColumnUpdates(
      trx,
      schemaName,
      desiredTable.name,
      existingTable.columns,
      desiredTable.columns,
      desiredEnumNames,
    );
  }

  for (const [sysTable, desExt] of Object.entries(desired.systemTableExtensions)) {
    const curCols = current.systemTableExtensions[sysTable]?.columns ?? [];
    await applyTableColumnUpdates(
      trx,
      schemaName,
      sysTable,
      curCols,
      desExt.columns,
      desiredEnumNames,
    );
  }
}

async function applyTableColumnUpdates(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  currentCols: readonly SnapshotColumn[],
  desiredCols: readonly SnapshotColumn[],
  desiredEnumNames: ReadonlySet<string>,
): Promise<void> {
  const currentMap = new Map(currentCols.map((c) => [c.name, c]));

  for (const desiredCol of desiredCols) {
    const existingCol = currentMap.get(desiredCol.name);
    if (!existingCol) {
      continue;
    }
    if (JSON.stringify(existingCol) === JSON.stringify(desiredCol)) {
      continue;
    }

    const typeChanged = existingCol.type !== desiredCol.type;
    const hadDefault = existingCol.default !== undefined && existingCol.default !== null;
    const desiredDefault =
      desiredCol.default !== undefined && desiredCol.default !== null
        ? desiredCol.default
        : null;
    const defaultChanged = (existingCol.default ?? null) !== desiredDefault;

    if (typeChanged) {
      if (hadDefault) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          ALTER COLUMN ${sql.id(desiredCol.name)} DROP DEFAULT
        `.execute(trx);
      }

      const targetTypeSql = renderColumnTypeSql(desiredCol.type, schemaName);
      const usingExpr =
        existingCol.type.startsWith('enum:') && desiredCol.type.startsWith('enum:')
          ? sql`${sql.id(desiredCol.name)}::text::${targetTypeSql}`
          : sql`${sql.id(desiredCol.name)}::${targetTypeSql}`;

      await sql`
        ALTER TABLE ${sql.id(schemaName, tableName)}
        ALTER COLUMN ${sql.id(desiredCol.name)}
        TYPE ${targetTypeSql}
        USING ${usingExpr}
      `.execute(trx);
    }

    // Re-apply or update default (also needed after typeChanged dropped old default)
    if (
      !desiredCol.identity &&
      (defaultChanged || (typeChanged && desiredDefault !== null))
    ) {
      if (desiredDefault !== null) {
        const seqName = extractNextvalSequenceName(desiredDefault);
        if (seqName) {
          await sql`
            CREATE SEQUENCE IF NOT EXISTS ${sql.id(schemaName, seqName)}
          `.execute(trx);
        }
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          ALTER COLUMN ${sql.id(desiredCol.name)}
          SET DEFAULT ${renderColumnDefaultSql(desiredDefault, schemaName, desiredEnumNames)}
        `.execute(trx);
      } else if (!typeChanged) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          ALTER COLUMN ${sql.id(desiredCol.name)} DROP DEFAULT
        `.execute(trx);
      }
    }

    if (existingCol.nullable !== desiredCol.nullable) {
      if (!desiredCol.nullable) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          ALTER COLUMN ${sql.id(desiredCol.name)} SET NOT NULL
        `.execute(trx);
      } else {
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          ALTER COLUMN ${sql.id(desiredCol.name)} DROP NOT NULL
        `.execute(trx);
      }
    }

    if (Boolean(existingCol.unique) !== Boolean(desiredCol.unique)) {
      if (desiredCol.unique) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          ADD UNIQUE (${sql.id(desiredCol.name)})
        `.execute(trx);
      } else {
        const uniqueConRes = await sql<{ conname: string }>`
          SELECT con.conname
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ${schemaName}
            AND c.relname = ${tableName}
            AND con.contype = 'u'
            AND ARRAY(
              SELECT a.attname::text
              FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_catalog.pg_attribute a
                ON a.attrelid = con.conrelid AND a.attnum = k.attnum
              ORDER BY k.ord
            ) = ARRAY[${desiredCol.name}]::text[]
        `.execute(trx);

        for (const row of uniqueConRes.rows) {
          await sql`
            ALTER TABLE ${sql.id(schemaName, tableName)}
            DROP CONSTRAINT IF EXISTS ${sql.id(row.conname)}
          `.execute(trx);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Step 4: Foreign keys & indexes (create new & recreate updated FKs)
// ---------------------------------------------------------------------------

async function applyConstraintsAndIndexesStep(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  desiredEnumNames: ReadonlySet<string>,
  reservedObjectNames: Set<string>,
): Promise<void> {
  const currentTableMap = new Map(current.tables.map((t) => [t.name, t]));

  // 4a. User tables
  for (const desiredTable of desired.tables) {
    const existingTable = currentTableMap.get(desiredTable.name);
    await syncTableForeignKeysAndIndexes(
      trx,
      schemaName,
      desiredTable.name,
      existingTable?.foreignKeys ?? [],
      desiredTable.foreignKeys,
      existingTable?.indexes ?? [],
      desiredTable.indexes,
      desiredEnumNames,
      new Set(desiredTable.columns.map((c) => c.name)),
      reservedObjectNames,
    );
  }

  // 4b. Extensible system_* tables
  for (const [sysTable, desExt] of Object.entries(desired.systemTableExtensions)) {
    const curExt = current.systemTableExtensions[sysTable];
    await syncTableForeignKeysAndIndexes(
      trx,
      schemaName,
      sysTable,
      curExt?.foreignKeys ?? [],
      desExt.foreignKeys,
      curExt?.indexes ?? [],
      desExt.indexes ?? [],
      desiredEnumNames,
      undefined,
      reservedObjectNames,
    );
  }
}

async function syncTableForeignKeysAndIndexes(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  currentFks: readonly SnapshotForeignKey[],
  desiredFks: readonly SnapshotForeignKey[],
  currentIndexes: readonly SnapshotIndex[],
  desiredIndexes: readonly SnapshotIndex[],
  desiredEnumNames: ReadonlySet<string>,
  allowedColumns: ReadonlySet<string> | undefined,
  reservedObjectNames: Set<string>,
): Promise<void> {
  const currentFkMap = new Map(currentFks.map((fk) => [foreignKeyCanonicalKey(fk), fk]));

  for (const desiredFk of desiredFks) {
    const key = foreignKeyCanonicalKey(desiredFk);
    const existing = currentFkMap.get(key);
    if (!existing) {
      await createForeignKey(trx, schemaName, tableName, desiredFk, reservedObjectNames);
      continue;
    }

    if (
      existing.onDelete !== desiredFk.onDelete ||
      existing.onUpdate !== desiredFk.onUpdate
    ) {
      await dropForeignKeyByCanonicalKey(trx, schemaName, tableName, key);
      await createForeignKey(trx, schemaName, tableName, desiredFk, reservedObjectNames);
    }
  }

  const currentIdxSet = new Set(currentIndexes.map((idx) => indexCanonicalKey(idx)));
  for (const desiredIdx of desiredIndexes) {
    const key = indexCanonicalKey(desiredIdx);
    if (!currentIdxSet.has(key)) {
      await createIndex(
        trx,
        schemaName,
        tableName,
        desiredIdx,
        desiredEnumNames,
        allowedColumns,
        reservedObjectNames,
      );
    }
  }
}

async function createForeignKey(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  fk: SnapshotForeignKey,
  reservedObjectNames: Set<string>,
): Promise<void> {
  const constraintName = await allocateSchemaObjectName(
    trx,
    schemaName,
    buildSafeIdentifierBase(['fk', tableName, ...fk.columns], 56),
    reservedObjectNames,
  );

  await sql`
    ALTER TABLE ${sql.id(schemaName, tableName)}
    ADD CONSTRAINT ${sql.id(constraintName)}
    FOREIGN KEY (${sql.join(
      fk.columns.map((c) => sql.id(c)),
      sql`, `,
    )})
    REFERENCES ${sql.id(schemaName, fk.referencedTable)} (${sql.join(
      fk.referencedColumns.map((c) => sql.id(c)),
      sql`, `,
    )})
    ON DELETE ${renderFkActionSql(fk.onDelete)}
    ON UPDATE ${renderFkActionSql(fk.onUpdate)}
  `.execute(trx);
}

async function createIndex(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  idx: SnapshotIndex,
  desiredEnumNames: ReadonlySet<string>,
  allowedColumns: ReadonlySet<string> | undefined,
  reservedObjectNames: Set<string>,
): Promise<void> {
  const indexName = await allocateSchemaObjectName(
    trx,
    schemaName,
    buildSafeIdentifierBase([idx.unique ? 'uidx' : 'idx', tableName, ...idx.columns], 56),
    reservedObjectNames,
  );

  const uniqueClause = idx.unique ? sql`UNIQUE ` : sql``;
  const whereClause = idx.where
    ? sql` WHERE ${renderSafeIndexWhereSql(idx.where, schemaName, {
        knownEnumNames: desiredEnumNames,
        allowedColumns,
        makeError: invalidSnapshotError,
      })}`
    : sql``;

  await sql`
    CREATE ${uniqueClause}INDEX ${sql.id(indexName)}
    ON ${sql.id(schemaName, tableName)} (${sql.join(
      idx.columns.map((c) => sql.id(c)),
      sql`, `,
    )})${whereClause}
  `.execute(trx);
}

// ---------------------------------------------------------------------------
// Step 5: Config sync (system_* tables)
// ---------------------------------------------------------------------------

async function applyConfigSyncStep(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
): Promise<void> {
  const presentSystemTables = await loadPresentSystemTables(trx, schemaName);

  // 5a. system_relations
  if (presentSystemTables.has('system_relations')) {
    for (const rel of desired.polymorphicRelations) {
      await sql`
        INSERT INTO ${sql.id(schemaName, 'system_relations')} (
          name,
          source_table,
          type_column,
          key_column,
          allowed_tables
        )
        VALUES (
          ${rel.name},
          ${rel.sourceTable},
          ${rel.typeColumn},
          ${rel.keyColumn},
          ${rel.allowedTables}
        )
        ON CONFLICT (source_table, name) DO UPDATE SET
          type_column = EXCLUDED.type_column,
          key_column = EXCLUDED.key_column,
          allowed_tables = EXCLUDED.allowed_tables
      `.execute(trx);
    }
  }

  // 5b. system_policies
  if (presentSystemTables.has('system_policies')) {
    for (const policy of desired.policies) {
      await sql`
        INSERT INTO ${sql.id(schemaName, 'system_policies')} (
          name,
          description,
          rules
        )
        VALUES (
          ${policy.name},
          ${policy.description},
          ${JSON.stringify(policy.rules)}::jsonb
        )
        ON CONFLICT (name) DO UPDATE SET
          description = EXCLUDED.description,
          rules = EXCLUDED.rules
      `.execute(trx);
    }
  }

  // 5c. system_roles
  if (presentSystemTables.has('system_roles')) {
    for (const role of desired.roles) {
      await sql`
        INSERT INTO ${sql.id(schemaName, 'system_roles')} (
          name,
          description
        )
        VALUES (
          ${role.name},
          ${role.description}
        )
        ON CONFLICT (name) DO UPDATE SET
          description = EXCLUDED.description
      `.execute(trx);
    }
  }

  // 5d. system_role_policies (exact policy links per desired role)
  if (
    presentSystemTables.has('system_roles') &&
    presentSystemTables.has('system_policies') &&
    presentSystemTables.has('system_role_policies')
  ) {
    const rolesRes = await sql<{ id: string; name: string }>`
      SELECT id, name FROM ${sql.id(schemaName, 'system_roles')}
    `.execute(trx);
    const policiesRes = await sql<{ id: string; name: string }>`
      SELECT id, name FROM ${sql.id(schemaName, 'system_policies')}
    `.execute(trx);

    const roleIdByName = new Map(rolesRes.rows.map((r) => [r.name, r.id]));
    const policyIdByName = new Map(policiesRes.rows.map((p) => [p.name, p.id]));

    for (const role of desired.roles) {
      const roleId = roleIdByName.get(role.name);
      if (!roleId) {
        continue;
      }

      const desiredPolicyIds: string[] = [];
      for (const policyName of role.policies) {
        const policyId = policyIdByName.get(policyName);
        if (policyId) {
          desiredPolicyIds.push(policyId);
          await sql`
            INSERT INTO ${sql.id(schemaName, 'system_role_policies')} (role_id, policy_id)
            VALUES (${roleId}::uuid, ${policyId}::uuid)
            ON CONFLICT (role_id, policy_id) DO NOTHING
          `.execute(trx);
        }
      }

      if (desiredPolicyIds.length === 0) {
        await sql`
          DELETE FROM ${sql.id(schemaName, 'system_role_policies')}
          WHERE role_id = ${roleId}::uuid
        `.execute(trx);
      } else {
        await sql`
          DELETE FROM ${sql.id(schemaName, 'system_role_policies')}
          WHERE role_id = ${roleId}::uuid
            AND policy_id NOT IN (${sql.join(
              desiredPolicyIds.map((pid) => sql`${pid}::uuid`),
              sql`, `,
            )})
        `.execute(trx);
      }
    }
  }

  // 5e. system_settings (websockets_enabled)
  if (presentSystemTables.has('system_settings')) {
    await sql`
      INSERT INTO ${sql.id(schemaName, 'system_settings')} (id, websockets_enabled)
      VALUES (true, ${desired.realtime.enabled})
      ON CONFLICT (id) DO UPDATE SET
        websockets_enabled = EXCLUDED.websockets_enabled
    `.execute(trx);
  }

  // 5f. system_tables (per-table websockets_enabled + ui_config)
  if (presentSystemTables.has('system_tables')) {
    const allManagedTables = Array.from(
      new Set([
        ...Object.keys(desired.realtime.tables),
        ...Object.keys(desired.tableUiConfigs ?? {}),
      ]),
    );
    for (const tableName of allManagedTables) {
      const enabled = desired.realtime.tables[tableName] ?? false;
      const uiConfigJson = JSON.stringify(desired.tableUiConfigs?.[tableName] ?? {});
      await sql`
        INSERT INTO ${sql.id(schemaName, 'system_tables')} (name, websockets_enabled, ui_config)
        VALUES (${tableName}, ${enabled}, ${uiConfigJson}::jsonb)
        ON CONFLICT (name) DO UPDATE SET
          websockets_enabled = EXCLUDED.websockets_enabled,
          ui_config = EXCLUDED.ui_config
      `.execute(trx);
    }

    const desiredTableSet = new Set(allManagedTables);
    const currentKnownTables = new Set([
      ...Object.keys(current.realtime.tables),
      ...Object.keys(current.tableUiConfigs ?? {}),
    ]);
    for (const currentTableName of currentKnownTables) {
      if (!desiredTableSet.has(currentTableName)) {
        await sql`
          UPDATE ${sql.id(schemaName, 'system_tables')}
          SET websockets_enabled = false, ui_config = '{}'::jsonb
          WHERE name = ${currentTableName}
        `.execute(trx);
      }
    }
  }

  // 5g. system_triggers (upsert by slug, preserving Prod secrets when omitted on update)
  if (presentSystemTables.has('system_triggers')) {
    const currentTriggerMap = new Map(current.triggers.map((t) => [t.slug, t]));

    for (const trigger of desired.triggers) {
      const existing = currentTriggerMap.get(trigger.slug);
      if (!existing) {
        await insertTrigger(trx, schemaName, trigger);
      } else {
        await updateTrigger(trx, schemaName, trigger);
      }
    }
  }

  // 5h. system_trigger_presets (upsert by slug)
  if (
    presentSystemTables.has('system_trigger_presets') &&
    desired.triggerPresets !== undefined
  ) {
    for (const preset of desired.triggerPresets) {
      await sql`
        INSERT INTO ${sql.id(schemaName, 'system_trigger_presets')} (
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
          ${preset.custom_headers !== undefined && preset.custom_headers !== null ? JSON.stringify(preset.custom_headers) : null}::jsonb,
          ${preset.payload_template !== undefined && preset.payload_template !== null ? JSON.stringify(preset.payload_template) : null}::jsonb,
          ${preset.helper_note},
          ${preset.sort_order}
        )
        ON CONFLICT (slug) DO UPDATE SET
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          kind = EXCLUDED.kind,
          default_trigger_name = EXCLUDED.default_trigger_name,
          target_url_placeholder = EXCLUDED.target_url_placeholder,
          custom_headers = EXCLUDED.custom_headers,
          payload_template = EXCLUDED.payload_template,
          helper_note = EXCLUDED.helper_note,
          sort_order = EXCLUDED.sort_order,
          updated_at = now()
      `.execute(trx);
    }
  }
}

async function insertTrigger(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  trigger: SnapshotTrigger,
): Promise<void> {
  if (!trigger.signing_secret) {
    throw new ReleaseError(
      400,
      'INVALID_SNAPSHOT',
      `New trigger "${trigger.slug}" requires signing_secret ($ENV.VAR_NAME)`,
      { slug: trigger.slug },
    );
  }
  if (
    trigger.kind === 'endpoint' &&
    trigger.endpoint_auth === 'secret' &&
    !trigger.webhook_secret
  ) {
    throw new ReleaseError(
      400,
      'INVALID_SNAPSHOT',
      `New secret endpoint trigger "${trigger.slug}" requires webhook_secret ($ENV.VAR_NAME)`,
      { slug: trigger.slug },
    );
  }

  let webhookSecretEnv: string | null = null;
  let webhookSecretHash: string | null = null;
  if (trigger.webhook_secret) {
    if (isEnvVarReference(trigger.webhook_secret)) {
      webhookSecretEnv = trigger.webhook_secret;
    } else {
      webhookSecretHash = hashWebhookSecret(trigger.webhook_secret);
    }
  }

  const runAsUserEnv =
    trigger.run_as_user_env && isEnvVarReference(trigger.run_as_user_env)
      ? trigger.run_as_user_env
      : null;

  await sql`
    INSERT INTO ${sql.id(schemaName, 'system_triggers')} (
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
      webhook_secret_env,
      run_as,
      run_as_user_env,
      token_ttl_seconds,
      target_url,
      signing_secret,
      custom_headers,
      payload_template,
      max_attempts,
      timeout_ms
    )
    VALUES (
      ${trigger.slug},
      ${trigger.name},
      ${trigger.enabled},
      ${trigger.kind},
      ${trigger.table_name},
      ${trigger.actions},
      ${trigger.filter !== null ? JSON.stringify(trigger.filter) : null}::jsonb,
      ${trigger.watch_columns},
      ${trigger.cron},
      ${trigger.endpoint_auth},
      ${trigger.endpoint_mode},
      ${webhookSecretHash},
      ${webhookSecretEnv},
      ${trigger.run_as},
      ${runAsUserEnv},
      ${trigger.token_ttl_seconds},
      ${trigger.target_url},
      ${trigger.signing_secret},
      ${trigger.custom_headers !== undefined && trigger.custom_headers !== null ? JSON.stringify(trigger.custom_headers) : null}::jsonb,
      ${trigger.payload_template !== undefined && trigger.payload_template !== null ? JSON.stringify(trigger.payload_template) : null}::jsonb,
      ${trigger.max_attempts},
      ${trigger.timeout_ms}
    )
  `.execute(trx);
}

async function updateTrigger(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  trigger: SnapshotTrigger,
): Promise<void> {
  const setClauses: RawBuilder<unknown>[] = [
    sql`name = ${trigger.name}`,
    sql`enabled = ${trigger.enabled}`,
    sql`kind = ${trigger.kind}`,
    sql`table_name = ${trigger.table_name}`,
    sql`actions = ${trigger.actions}`,
    sql`filter = ${trigger.filter !== null ? JSON.stringify(trigger.filter) : null}::jsonb`,
    sql`watch_columns = ${trigger.watch_columns}`,
    sql`cron = ${trigger.cron}`,
    sql`endpoint_auth = ${trigger.endpoint_auth}`,
    sql`endpoint_mode = ${trigger.endpoint_mode}`,
    sql`run_as = ${trigger.run_as}`,
    sql`token_ttl_seconds = ${trigger.token_ttl_seconds}`,
    sql`target_url = ${trigger.target_url}`,
    sql`custom_headers = ${trigger.custom_headers !== undefined && trigger.custom_headers !== null ? JSON.stringify(trigger.custom_headers) : null}::jsonb`,
    sql`payload_template = ${trigger.payload_template !== undefined && trigger.payload_template !== null ? JSON.stringify(trigger.payload_template) : null}::jsonb`,
    sql`max_attempts = ${trigger.max_attempts}`,
    sql`timeout_ms = ${trigger.timeout_ms}`,
    sql`updated_at = now()`,
  ];

  // Preserve existing Prod signing_secret if omitted from snapshot
  if (trigger.signing_secret) {
    setClauses.push(sql`signing_secret = ${trigger.signing_secret}`);
  }

  // Preserve existing Prod webhook_secret_env / webhook_secret_hash if omitted
  if (trigger.webhook_secret) {
    if (isEnvVarReference(trigger.webhook_secret)) {
      setClauses.push(sql`webhook_secret_env = ${trigger.webhook_secret}`);
      setClauses.push(sql`webhook_secret_hash = NULL`);
    } else {
      setClauses.push(
        sql`webhook_secret_hash = ${hashWebhookSecret(trigger.webhook_secret)}`,
      );
      setClauses.push(sql`webhook_secret_env = NULL`);
    }
  }

  // Preserve existing Prod run_as_user_env / run_as_user_id if omitted
  if (trigger.run_as_user_env) {
    setClauses.push(sql`run_as_user_env = ${trigger.run_as_user_env}`);
    setClauses.push(sql`run_as_user_id = NULL`);
  }

  await sql`
    UPDATE ${sql.id(schemaName, 'system_triggers')}
    SET ${sql.join(setClauses, sql`, `)}
    WHERE slug = ${trigger.slug}
  `.execute(trx);
}

// ---------------------------------------------------------------------------
// Step 6: Removals & destructive drops
// ---------------------------------------------------------------------------

async function applyDropsStep(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  allowDestructive: boolean,
): Promise<void> {
  const presentSystemTables = await loadPresentSystemTables(trx, schemaName);

  // 6a. Removed triggers (non-destructive)
  if (presentSystemTables.has('system_triggers')) {
    const desiredTriggerSlugs = new Set(desired.triggers.map((t) => t.slug));
    for (const currentTrigger of current.triggers) {
      if (!desiredTriggerSlugs.has(currentTrigger.slug)) {
        await sql`
          DELETE FROM ${sql.id(schemaName, 'system_triggers')}
          WHERE slug = ${currentTrigger.slug}
        `.execute(trx);
      }
    }
  }

  // 6a-2. Removed trigger presets (non-destructive)
  if (
    presentSystemTables.has('system_trigger_presets') &&
    desired.triggerPresets !== undefined
  ) {
    const desiredPresetSlugs = new Set(desired.triggerPresets.map((p) => p.slug));
    for (const currentPreset of current.triggerPresets ?? []) {
      if (!desiredPresetSlugs.has(currentPreset.slug)) {
        await sql`
          DELETE FROM ${sql.id(schemaName, 'system_trigger_presets')}
          WHERE slug = ${currentPreset.slug}
        `.execute(trx);
      }
    }
  }

  // 6b. Removed polymorphic relations (non-destructive)
  if (presentSystemTables.has('system_relations')) {
    const desiredRelKeys = new Set(
      desired.polymorphicRelations.map((r) => `${r.sourceTable}.${r.name}`),
    );
    for (const currentRel of current.polymorphicRelations) {
      const key = `${currentRel.sourceTable}.${currentRel.name}`;
      if (!desiredRelKeys.has(key)) {
        await sql`
          DELETE FROM ${sql.id(schemaName, 'system_relations')}
          WHERE source_table = ${currentRel.sourceTable}
            AND name = ${currentRel.name}
        `.execute(trx);
      }
    }
  }

  // 6c. Removed roles & policies (destructive — requires allowDestructive)
  if (allowDestructive) {
    if (presentSystemTables.has('system_roles')) {
      const desiredRoleNames = new Set(desired.roles.map((r) => r.name));
      for (const currentRole of current.roles) {
        if (!desiredRoleNames.has(currentRole.name)) {
          await sql`
            DELETE FROM ${sql.id(schemaName, 'system_roles')}
            WHERE name = ${currentRole.name}
          `.execute(trx);
        }
      }
    }

    if (presentSystemTables.has('system_policies')) {
      const desiredPolicyNames = new Set(desired.policies.map((p) => p.name));
      for (const currentPolicy of current.policies) {
        if (!desiredPolicyNames.has(currentPolicy.name)) {
          await sql`
            DELETE FROM ${sql.id(schemaName, 'system_policies')}
            WHERE name = ${currentPolicy.name}
          `.execute(trx);
        }
      }
    }
  }

  // 6d. Removed indexes & foreign keys on surviving user tables and systemTableExtensions
  const desiredTableMap = new Map(desired.tables.map((t) => [t.name, t]));

  for (const currentTable of current.tables) {
    const desiredTable = desiredTableMap.get(currentTable.name);
    if (!desiredTable) {
      continue; // whole table drop handled below
    }

    const desiredIdxKeys = new Set(desiredTable.indexes.map((i) => indexCanonicalKey(i)));
    for (const curIdx of currentTable.indexes) {
      const key = indexCanonicalKey(curIdx);
      if (!desiredIdxKeys.has(key)) {
        await dropIndexByCanonicalKey(trx, schemaName, currentTable.name, key);
      }
    }

    const desiredFkKeys = new Set(
      desiredTable.foreignKeys.map((fk) => foreignKeyCanonicalKey(fk)),
    );
    for (const curFk of currentTable.foreignKeys) {
      const key = foreignKeyCanonicalKey(curFk);
      if (!desiredFkKeys.has(key)) {
        await dropForeignKeyByCanonicalKey(trx, schemaName, currentTable.name, key);
      }
    }
  }

  for (const [sysTable, curExt] of Object.entries(current.systemTableExtensions)) {
    const desExt = desired.systemTableExtensions[sysTable] ?? {
      columns: [],
      foreignKeys: [],
      indexes: [],
    };

    const desiredIdxKeys = new Set(
      (desExt.indexes ?? []).map((i) => indexCanonicalKey(i)),
    );
    for (const curIdx of curExt.indexes ?? []) {
      const key = indexCanonicalKey(curIdx);
      if (!desiredIdxKeys.has(key)) {
        await dropIndexByCanonicalKey(trx, schemaName, sysTable, key);
      }
    }

    const desiredFkKeys = new Set(
      desExt.foreignKeys.map((fk) => foreignKeyCanonicalKey(fk)),
    );
    for (const curFk of curExt.foreignKeys) {
      const key = foreignKeyCanonicalKey(curFk);
      if (!desiredFkKeys.has(key)) {
        await dropForeignKeyByCanonicalKey(trx, schemaName, sysTable, key);
      }
    }
  }

  // 6e. Destructive schema drops: columns, tables, enums
  if (!allowDestructive) {
    return;
  }

  // Drop removed columns on surviving user tables
  for (const currentTable of current.tables) {
    const desiredTable = desiredTableMap.get(currentTable.name);
    if (!desiredTable) {
      continue;
    }
    const desiredColNames = new Set(desiredTable.columns.map((c) => c.name));
    for (const curCol of currentTable.columns) {
      if (!desiredColNames.has(curCol.name)) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, currentTable.name)}
          DROP COLUMN IF EXISTS ${sql.id(curCol.name)}
        `.execute(trx);
      }
    }
  }

  // Drop removed custom columns on systemTableExtensions
  for (const [sysTable, curExt] of Object.entries(current.systemTableExtensions)) {
    const desColNames = new Set(
      (desired.systemTableExtensions[sysTable]?.columns ?? []).map((c) => c.name),
    );
    for (const curCol of curExt.columns) {
      if (!desColNames.has(curCol.name)) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, sysTable)}
          DROP COLUMN IF EXISTS ${sql.id(curCol.name)}
        `.execute(trx);
      }
    }
  }

  // Drop removed user tables (drop FKs on/referencing removed tables first to avoid ordering cycles)
  const removedTableNames = current.tables
    .map((t) => t.name)
    .filter((name) => !desiredTableMap.has(name));

  if (removedTableNames.length > 0) {
    const fkOnRemovedRes = await sql<{ table_name: string; conname: string }>`
      SELECT c.relname AS table_name, con.conname
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND con.contype = 'f'
        AND c.relname IN (${sql.join(
          removedTableNames.map((name) => sql`${name}`),
          sql`, `,
        )})
    `.execute(trx);

    for (const fkRow of fkOnRemovedRes.rows) {
      await sql`
        ALTER TABLE ${sql.id(schemaName, fkRow.table_name)}
        DROP CONSTRAINT IF EXISTS ${sql.id(fkRow.conname)}
      `.execute(trx);
    }

    for (const tableName of removedTableNames) {
      await sql`DROP TABLE IF EXISTS ${sql.id(schemaName, tableName)}`.execute(trx);
    }
  }

  // Drop removed enums
  const desiredEnumNames = new Set(desired.enums.map((e) => e.name));
  for (const currentEnum of current.enums) {
    if (!desiredEnumNames.has(currentEnum.name)) {
      await sql`DROP TYPE IF EXISTS ${sql.id(schemaName, currentEnum.name)}`.execute(trx);
    }
  }
}

// ---------------------------------------------------------------------------
// Catalog lookup & SQL rendering helpers
// ---------------------------------------------------------------------------

async function loadPresentSystemTables(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
): Promise<Set<string>> {
  const res = await sql<{ table_name: string }>`
    SELECT c.relname AS table_name
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relkind = 'r'
      AND c.relname LIKE 'system_%'
  `.execute(trx);

  return new Set(res.rows.map((r) => r.table_name));
}

async function dropForeignKeyByCanonicalKey(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  targetCanonicalKey: string,
): Promise<void> {
  const res = await sql<{
    conname: string;
    key_columns: string[];
    ref_table_name: string;
    ref_columns: string[];
    conf_del_type: string;
    conf_upd_type: string;
  }>`
    SELECT
      con.conname,
      ARRAY(
        SELECT a.attname::text
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum
        ORDER BY k.ord
      ) AS key_columns,
      fc.relname AS ref_table_name,
      ARRAY(
        SELECT a.attname::text
        FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.confrelid AND a.attnum = k.attnum
        ORDER BY k.ord
      ) AS ref_columns,
      con.confdeltype AS conf_del_type,
      con.confupdtype AS conf_upd_type
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class fc ON fc.oid = con.confrelid
    JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
    WHERE n.nspname = ${schemaName}
      AND fn.nspname = ${schemaName}
      AND c.relname = ${tableName}
      AND con.contype = 'f'
  `.execute(trx);

  for (const row of res.rows) {
    const key = foreignKeyCanonicalKey({
      columns: row.key_columns,
      referencedTable: row.ref_table_name,
      referencedColumns: row.ref_columns,
      onDelete: mapPgConfDelType(row.conf_del_type),
      onUpdate: mapPgConfDelType(row.conf_upd_type),
    });
    if (key === targetCanonicalKey) {
      await sql`
        ALTER TABLE ${sql.id(schemaName, tableName)}
        DROP CONSTRAINT IF EXISTS ${sql.id(row.conname)}
      `.execute(trx);
    }
  }
}

async function dropIndexByCanonicalKey(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  targetCanonicalKey: string,
): Promise<void> {
  const res = await sql<{
    index_name: string;
    is_unique: boolean;
    where_clause: string | null;
    key_columns: string[];
    backing_constraint: string | null;
  }>`
    SELECT
      ic.relname AS index_name,
      i.indisunique AS is_unique,
      pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS where_clause,
      ARRAY(
        SELECT COALESCE(a.attname::text, '')
        FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
        LEFT JOIN pg_catalog.pg_attribute a
          ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND k.attnum > 0
        WHERE k.ord <= i.indnkeyatts
        ORDER BY k.ord
      ) AS key_columns,
      con.conname AS backing_constraint
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_constraint con
      ON con.conindid = i.indexrelid AND con.contype = 'u'
    WHERE n.nspname = ${schemaName}
      AND c.relname = ${tableName}
      AND NOT i.indisprimary
      AND i.indisvalid
      AND i.indisready
  `.execute(trx);

  for (const row of res.rows) {
    if (row.key_columns.length === 0 || row.key_columns.some((c) => c.length === 0)) {
      continue;
    }
    const normalizedWhere = row.where_clause
      ? normalizeSchemaQualifiedExpression(row.where_clause, schemaName)
      : '';
    const key = indexCanonicalKey({
      columns: row.key_columns,
      unique: row.is_unique,
      ...(normalizedWhere ? { where: normalizedWhere } : {}),
    });
    if (key === targetCanonicalKey) {
      if (row.backing_constraint) {
        await sql`
          ALTER TABLE ${sql.id(schemaName, tableName)}
          DROP CONSTRAINT IF EXISTS ${sql.id(row.backing_constraint)}
        `.execute(trx);
      } else {
        await sql`DROP INDEX IF EXISTS ${sql.id(schemaName, row.index_name)}`.execute(
          trx,
        );
      }
    }
  }
}

function renderColumnTypeSql(type: string, schemaName: string): RawBuilder<unknown> {
  return renderSafeColumnTypeSql(type, schemaName, invalidSnapshotError);
}

function renderColumnDefaultSql(
  defaultExpr: string,
  schemaName: string,
  desiredEnumNames: ReadonlySet<string>,
): RawBuilder<unknown> {
  return renderSafeColumnDefaultSql(
    defaultExpr,
    schemaName,
    desiredEnumNames,
    invalidSnapshotError,
  );
}

function renderFkActionSql(action: SnapshotForeignKeyAction): RawBuilder<unknown> {
  switch (action) {
    case 'no_action':
      return sql`NO ACTION`;
    case 'restrict':
      return sql`RESTRICT`;
    case 'cascade':
      return sql`CASCADE`;
    case 'set_null':
      return sql`SET NULL`;
    case 'set_default':
      return sql`SET DEFAULT`;
  }
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
