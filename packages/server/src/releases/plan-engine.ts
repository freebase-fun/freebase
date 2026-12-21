import { createHash } from 'node:crypto';
import { extractInlineEnvVarNames } from '../triggers/trigger-env.js';
import {
  canonicalizeSnapshot,
  compareLex,
  extractEnvVarName,
  foreignKeyCanonicalKey,
  indexCanonicalKey,
  type ReleaseChange,
  type ReleasePlan,
  type ReleaseSnapshotV1,
  type ReleaseWarning,
  type SnapshotColumn,
  type SnapshotForeignKey,
  type SnapshotIndex,
  type SnapshotTrigger,
} from './release-types.js';

/**
 * Pure, synchronous diff engine comparing the live target snapshot (`current`)
 * against the submitted desired snapshot (`desired`).
 */
export function computeReleasePlan(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  env: NodeJS.ProcessEnv = process.env,
): ReleasePlan {
  const canonicalCurrent = canonicalizeSnapshot(current);
  const canonicalDesired = canonicalizeSnapshot(desired);

  const changes: ReleaseChange[] = [];
  const warnings: ReleaseWarning[] = [];
  const missingEnvVarsSet = new Set<string>();

  diffEnums(canonicalCurrent, canonicalDesired, changes);
  diffTables(canonicalCurrent, canonicalDesired, changes);
  diffSystemTableExtensions(canonicalCurrent, canonicalDesired, changes);
  diffPolymorphicRelations(canonicalCurrent, canonicalDesired, changes);
  diffPolicies(canonicalCurrent, canonicalDesired, changes);
  diffRoles(canonicalCurrent, canonicalDesired, changes);
  diffRealtime(canonicalCurrent, canonicalDesired, changes);
  diffTriggers(
    canonicalCurrent,
    canonicalDesired,
    env,
    changes,
    warnings,
    missingEnvVarsSet,
  );
  diffTriggerPresets(canonicalCurrent, canonicalDesired, changes);

  const missingEnvVars = Array.from(missingEnvVarsSet).sort(compareLex);
  const hasChanges = changes.length > 0;
  const hasDestructiveChanges = changes.some((c) => c.destructive);

  const planHash = computePlanHash(canonicalCurrent, canonicalDesired, changes);

  return {
    planHash,
    hasChanges,
    hasDestructiveChanges,
    missingEnvVars,
    warnings,
    changes,
  };
}

function computePlanHash(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: readonly ReleaseChange[],
): string {
  const payload = JSON.stringify({ current, desired, changes });
  const digest = createHash('sha256').update(payload).digest('hex');
  return `sha256:${digest}`;
}

function diffEnums(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(current.enums.map((e) => [e.name, e]));
  const desiredMap = new Map(desired.enums.map((e) => [e.name, e]));

  for (const desiredEnum of desired.enums) {
    const existing = currentMap.get(desiredEnum.name);
    if (!existing) {
      changes.push({
        kind: 'enum',
        action: 'create',
        target: desiredEnum.name,
        destructive: false,
        details: { values: desiredEnum.values },
      });
      continue;
    }

    if (arraysEqual(existing.values, desiredEnum.values)) {
      continue;
    }

    const isPureAppend =
      desiredEnum.values.length > existing.values.length &&
      existing.values.every((val, idx) => desiredEnum.values[idx] === val);

    if (isPureAppend) {
      changes.push({
        kind: 'enum',
        action: 'update',
        target: desiredEnum.name,
        destructive: false,
        details: {
          addedValues: desiredEnum.values.slice(existing.values.length),
        },
      });
    } else {
      changes.push({
        kind: 'enum',
        action: 'update',
        target: desiredEnum.name,
        destructive: true,
        details: {
          from: existing.values,
          to: desiredEnum.values,
        },
      });
    }
  }

  for (const currentEnum of current.enums) {
    if (!desiredMap.has(currentEnum.name)) {
      changes.push({
        kind: 'enum',
        action: 'delete',
        target: currentEnum.name,
        destructive: true,
      });
    }
  }
}

function diffTables(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(current.tables.map((t) => [t.name, t]));
  const desiredMap = new Map(desired.tables.map((t) => [t.name, t]));

  for (const desiredTable of desired.tables) {
    const existing = currentMap.get(desiredTable.name);
    if (!existing) {
      changes.push({
        kind: 'table',
        action: 'create',
        target: desiredTable.name,
        destructive: false,
      });
      continue;
    }

    diffColumnLists(
      desiredTable.name,
      existing.columns,
      desiredTable.columns,
      'column',
      changes,
    );
    diffForeignKeyLists(
      desiredTable.name,
      existing.foreignKeys,
      desiredTable.foreignKeys,
      'foreign_key',
      changes,
    );
    diffIndexLists(desiredTable.name, existing.indexes, desiredTable.indexes, changes);
  }

  for (const currentTable of current.tables) {
    if (!desiredMap.has(currentTable.name)) {
      changes.push({
        kind: 'table',
        action: 'delete',
        target: currentTable.name,
        destructive: true,
      });
    }
  }
}

function diffSystemTableExtensions(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  const allSysTables = Array.from(
    new Set([
      ...Object.keys(current.systemTableExtensions),
      ...Object.keys(desired.systemTableExtensions),
    ]),
  ).sort(compareLex);

  for (const sysTable of allSysTables) {
    const curExt = current.systemTableExtensions[sysTable] ?? {
      columns: [],
      foreignKeys: [],
      indexes: [],
    };
    const desExt = desired.systemTableExtensions[sysTable] ?? {
      columns: [],
      foreignKeys: [],
      indexes: [],
    };

    diffColumnLists(sysTable, curExt.columns, desExt.columns, 'system_column', changes);
    diffForeignKeyLists(
      sysTable,
      curExt.foreignKeys,
      desExt.foreignKeys,
      'system_foreign_key',
      changes,
    );
    diffIndexLists(sysTable, curExt.indexes ?? [], desExt.indexes ?? [], changes);
  }
}

function diffColumnLists(
  tableName: string,
  currentColumns: readonly SnapshotColumn[],
  desiredColumns: readonly SnapshotColumn[],
  kind: 'column' | 'system_column',
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(currentColumns.map((c) => [c.name, c]));
  const desiredMap = new Map(desiredColumns.map((c) => [c.name, c]));

  for (const desiredCol of desiredColumns) {
    const existing = currentMap.get(desiredCol.name);
    const target = `${tableName}.${desiredCol.name}`;
    if (!existing) {
      const notNullWithoutDefault =
        !desiredCol.nullable &&
        (desiredCol.default === undefined || desiredCol.default === null) &&
        !desiredCol.identity;

      changes.push({
        kind,
        action: 'create',
        target,
        destructive: false,
        details: {
          type: desiredCol.type,
          nullable: desiredCol.nullable,
          ...(desiredCol.default !== undefined ? { default: desiredCol.default } : {}),
          ...(notNullWithoutDefault ? { notNullWithoutDefault: true } : {}),
        },
      });
      continue;
    }

    if (JSON.stringify(existing) === JSON.stringify(desiredCol)) {
      continue;
    }

    const typeChanged = existing.type !== desiredCol.type;
    const isDestructiveTypeChange =
      typeChanged && !isSafeWideningTypeChange(existing.type, desiredCol.type);

    changes.push({
      kind,
      action: 'update',
      target,
      destructive: isDestructiveTypeChange,
      details: {
        from: existing,
        to: desiredCol,
      },
    });
  }

  for (const currentCol of currentColumns) {
    if (!desiredMap.has(currentCol.name)) {
      changes.push({
        kind,
        action: 'delete',
        target: `${tableName}.${currentCol.name}`,
        destructive: true,
      });
    }
  }
}

function diffForeignKeyLists(
  tableName: string,
  currentFks: readonly SnapshotForeignKey[],
  desiredFks: readonly SnapshotForeignKey[],
  kind: 'foreign_key' | 'system_foreign_key',
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(currentFks.map((fk) => [foreignKeyCanonicalKey(fk), fk]));
  const desiredMap = new Map(desiredFks.map((fk) => [foreignKeyCanonicalKey(fk), fk]));

  for (const desiredFk of desiredFks) {
    const key = foreignKeyCanonicalKey(desiredFk);
    const existing = currentMap.get(key);
    const target = `${tableName}.${key}`;
    if (!existing) {
      changes.push({
        kind,
        action: 'create',
        target,
        destructive: false,
        details: { foreignKey: desiredFk },
      });
      continue;
    }

    if (
      existing.onDelete !== desiredFk.onDelete ||
      existing.onUpdate !== desiredFk.onUpdate
    ) {
      changes.push({
        kind,
        action: 'update',
        target,
        destructive: false,
        details: { from: existing, to: desiredFk },
      });
    }
  }

  for (const currentFk of currentFks) {
    const key = foreignKeyCanonicalKey(currentFk);
    if (!desiredMap.has(key)) {
      changes.push({
        kind,
        action: 'delete',
        target: `${tableName}.${key}`,
        destructive: false,
      });
    }
  }
}

function diffIndexLists(
  tableName: string,
  currentIndexes: readonly SnapshotIndex[],
  desiredIndexes: readonly SnapshotIndex[],
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(currentIndexes.map((idx) => [indexCanonicalKey(idx), idx]));
  const desiredMap = new Map(desiredIndexes.map((idx) => [indexCanonicalKey(idx), idx]));

  for (const desiredIdx of desiredIndexes) {
    const key = indexCanonicalKey(desiredIdx);
    if (!currentMap.has(key)) {
      changes.push({
        kind: 'index',
        action: 'create',
        target: `${tableName}.${key}`,
        destructive: false,
        details: { index: desiredIdx },
      });
    }
  }

  for (const currentIdx of currentIndexes) {
    const key = indexCanonicalKey(currentIdx);
    if (!desiredMap.has(key)) {
      changes.push({
        kind: 'index',
        action: 'delete',
        target: `${tableName}.${key}`,
        destructive: false,
      });
    }
  }
}

function diffPolymorphicRelations(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  const keyOf = (r: { sourceTable: string; name: string }) =>
    `${r.sourceTable}.${r.name}`;
  const currentMap = new Map(current.polymorphicRelations.map((r) => [keyOf(r), r]));
  const desiredMap = new Map(desired.polymorphicRelations.map((r) => [keyOf(r), r]));

  for (const desiredRel of desired.polymorphicRelations) {
    const key = keyOf(desiredRel);
    const existing = currentMap.get(key);
    if (!existing) {
      changes.push({
        kind: 'polymorphic_relation',
        action: 'create',
        target: key,
        destructive: false,
      });
    } else if (JSON.stringify(existing) !== JSON.stringify(desiredRel)) {
      changes.push({
        kind: 'polymorphic_relation',
        action: 'update',
        target: key,
        destructive: false,
        details: { from: existing, to: desiredRel },
      });
    }
  }

  for (const currentRel of current.polymorphicRelations) {
    const key = keyOf(currentRel);
    if (!desiredMap.has(key)) {
      changes.push({
        kind: 'polymorphic_relation',
        action: 'delete',
        target: key,
        destructive: false,
      });
    }
  }
}

function diffPolicies(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(current.policies.map((p) => [p.name, p]));
  const desiredMap = new Map(desired.policies.map((p) => [p.name, p]));

  for (const desiredPolicy of desired.policies) {
    const existing = currentMap.get(desiredPolicy.name);
    if (!existing) {
      changes.push({
        kind: 'policy',
        action: 'create',
        target: desiredPolicy.name,
        destructive: false,
      });
    } else if (JSON.stringify(existing) !== JSON.stringify(desiredPolicy)) {
      changes.push({
        kind: 'policy',
        action: 'update',
        target: desiredPolicy.name,
        destructive: false,
      });
    }
  }

  for (const currentPolicy of current.policies) {
    if (!desiredMap.has(currentPolicy.name)) {
      changes.push({
        kind: 'policy',
        action: 'delete',
        target: currentPolicy.name,
        destructive: true,
      });
    }
  }
}

function diffRoles(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  const currentMap = new Map(current.roles.map((r) => [r.name, r]));
  const desiredMap = new Map(desired.roles.map((r) => [r.name, r]));

  for (const desiredRole of desired.roles) {
    const existing = currentMap.get(desiredRole.name);
    if (!existing) {
      changes.push({
        kind: 'role',
        action: 'create',
        target: desiredRole.name,
        destructive: false,
      });
    } else if (JSON.stringify(existing) !== JSON.stringify(desiredRole)) {
      changes.push({
        kind: 'role',
        action: 'update',
        target: desiredRole.name,
        destructive: false,
        details: { from: existing, to: desiredRole },
      });
    }
  }

  for (const currentRole of current.roles) {
    if (!desiredMap.has(currentRole.name)) {
      changes.push({
        kind: 'role',
        action: 'delete',
        target: currentRole.name,
        destructive: true,
      });
    }
  }
}

function diffRealtime(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  if (current.realtime.enabled !== desired.realtime.enabled) {
    changes.push({
      kind: 'realtime',
      action: 'update',
      target: 'realtime.enabled',
      destructive: false,
      details: {
        from: current.realtime.enabled,
        to: desired.realtime.enabled,
      },
    });
  }

  const allTableNames = Array.from(
    new Set([
      ...Object.keys(current.realtime.tables),
      ...Object.keys(desired.realtime.tables),
    ]),
  ).sort(compareLex);

  for (const tableName of allTableNames) {
    const curVal = current.realtime.tables[tableName] ?? false;
    const desVal = desired.realtime.tables[tableName] ?? false;
    if (curVal !== desVal) {
      changes.push({
        kind: 'realtime',
        action: 'update',
        target: `realtime.tables.${tableName}`,
        destructive: false,
        details: { from: curVal, to: desVal },
      });
    }
  }

  const allUiTables = Array.from(
    new Set([
      ...Object.keys(current.tableUiConfigs ?? {}),
      ...Object.keys(desired.tableUiConfigs ?? {}),
    ]),
  ).sort(compareLex);

  for (const tableName of allUiTables) {
    const curUi = current.tableUiConfigs?.[tableName] ?? {};
    const desUi = desired.tableUiConfigs?.[tableName] ?? {};
    if (JSON.stringify(curUi) !== JSON.stringify(desUi)) {
      changes.push({
        kind: 'table_ui_config',
        action: 'update',
        target: `tableUiConfigs.${tableName}`,
        destructive: false,
        details: { from: curUi, to: desUi },
      });
    }
  }
}

function diffTriggers(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  env: NodeJS.ProcessEnv,
  changes: ReleaseChange[],
  warnings: ReleaseWarning[],
  missingEnvVarsSet: Set<string>,
): void {
  const currentMap = new Map(current.triggers.map((t) => [t.slug, t]));
  const desiredMap = new Map(desired.triggers.map((t) => [t.slug, t]));

  for (const desiredTrigger of desired.triggers) {
    const existing = currentMap.get(desiredTrigger.slug);

    if (!existing) {
      changes.push({
        kind: 'trigger',
        action: 'create',
        target: desiredTrigger.slug,
        destructive: false,
      });
      if (!desiredTrigger.signing_secret) {
        warnings.push({
          code: 'MISSING_TRIGGER_SECRET',
          slug: desiredTrigger.slug,
          message: `New trigger "${desiredTrigger.slug}" has no signing_secret; Apply will reject creating a trigger without a signing_secret.`,
        });
      }
      if (
        desiredTrigger.kind === 'endpoint' &&
        desiredTrigger.endpoint_auth === 'secret' &&
        !desiredTrigger.webhook_secret
      ) {
        warnings.push({
          code: 'MISSING_TRIGGER_SECRET',
          slug: desiredTrigger.slug,
          message: `New secret endpoint trigger "${desiredTrigger.slug}" has no webhook_secret; Apply will reject creating it without a webhook_secret.`,
        });
      }
    } else if (!triggersEqualForPlan(existing, desiredTrigger)) {
      changes.push({
        kind: 'trigger',
        action: 'update',
        target: desiredTrigger.slug,
        destructive: false,
      });
    }

    collectTriggerEnvRefs(desiredTrigger, env, warnings, missingEnvVarsSet);
  }

  for (const currentTrigger of current.triggers) {
    if (!desiredMap.has(currentTrigger.slug)) {
      changes.push({
        kind: 'trigger',
        action: 'delete',
        target: currentTrigger.slug,
        destructive: false,
      });
    }
  }
}

function triggersEqualForPlan(a: SnapshotTrigger, b: SnapshotTrigger): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function diffTriggerPresets(
  current: ReleaseSnapshotV1,
  desired: ReleaseSnapshotV1,
  changes: ReleaseChange[],
): void {
  if (desired.triggerPresets === undefined) {
    return;
  }

  const currentPresets = current.triggerPresets ?? [];
  const currentMap = new Map(currentPresets.map((p) => [p.slug, p]));
  const desiredMap = new Map(desired.triggerPresets.map((p) => [p.slug, p]));

  for (const desiredPreset of desired.triggerPresets) {
    const existing = currentMap.get(desiredPreset.slug);
    if (!existing) {
      changes.push({
        kind: 'trigger_preset',
        action: 'create',
        target: desiredPreset.slug,
        destructive: false,
      });
    } else if (JSON.stringify(existing) !== JSON.stringify(desiredPreset)) {
      changes.push({
        kind: 'trigger_preset',
        action: 'update',
        target: desiredPreset.slug,
        destructive: false,
      });
    }
  }

  for (const currentPreset of currentPresets) {
    if (!desiredMap.has(currentPreset.slug)) {
      changes.push({
        kind: 'trigger_preset',
        action: 'delete',
        target: currentPreset.slug,
        destructive: false,
      });
    }
  }
}

function collectTriggerEnvRefs(
  trigger: SnapshotTrigger,
  env: NodeJS.ProcessEnv,
  warnings: ReleaseWarning[],
  missingEnvVarsSet: Set<string>,
): void {
  const fields: Array<string | null | undefined> = [
    trigger.target_url,
    trigger.signing_secret,
    trigger.webhook_secret,
    trigger.run_as_user_env,
  ];

  const seenForTrigger = new Set<string>();
  const varNames: string[] = [];
  for (const value of fields) {
    const varName = extractEnvVarName(value);
    if (varName) {
      varNames.push(varName);
    }
  }
  if (trigger.custom_headers) {
    for (const headerVal of Object.values(trigger.custom_headers)) {
      for (const varName of extractInlineEnvVarNames(headerVal)) {
        varNames.push(varName);
      }
    }
  }

  for (const varName of varNames) {
    if (seenForTrigger.has(varName)) {
      continue;
    }
    seenForTrigger.add(varName);

    const resolved = env[varName];
    const isPresent = typeof resolved === 'string' && resolved.trim().length > 0;
    if (!isPresent) {
      if (trigger.enabled) {
        missingEnvVarsSet.add(varName);
      } else {
        warnings.push({
          code: 'MISSING_ENV_VAR_DISABLED_TRIGGER',
          slug: trigger.slug,
          target: varName,
          message: `Disabled trigger "${trigger.slug}" references unset environment variable "${varName}".`,
        });
      }
    }
  }
}

/**
 * Returns true for lossless widening conversions in Postgres.
 * Narrowing or incompatible type conversions return false (flagged destructive).
 */
function isSafeWideningTypeChange(fromType: string, toType: string): boolean {
  const from = fromType.toLowerCase().trim();
  const to = toType.toLowerCase().trim();

  if (from === to) {
    return true;
  }

  const safeWideningPairs: ReadonlySet<string> = new Set([
    'smallint->integer',
    'smallint->bigint',
    'smallint->numeric',
    'integer->bigint',
    'integer->numeric',
    'bigint->numeric',
    'real->double precision',
    'real->numeric',
    'double precision->numeric',
    'varchar->text',
    'date->timestamptz',
  ]);

  if (safeWideningPairs.has(`${from}->${to}`)) {
    return true;
  }

  // character varying(N) -> text or varchar
  if (
    /^character varying\(\d+\)$/.test(from) &&
    (to === 'text' || to === 'varchar' || to === 'character varying')
  ) {
    return true;
  }

  return false;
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
