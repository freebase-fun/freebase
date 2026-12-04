import {
  combineFiltersWithOr,
  resolveFilterValue,
  type ComparisonOperator,
  type FieldComparisonNode,
  type FilterNode,
  type RelationFilterNode,
} from '@freebase-fun/filters';
import {
  sql,
  type Expression,
  type OperationNode,
  type RawBuilder,
  type SqlBool,
} from 'kysely';
import { isWriteOnlyColumn, type AccessDecision } from '../access/access-gate.js';
import type {
  CompileFilterContext,
  FilterSqlCompiler,
} from '../access/filter-compiler-contract.js';
import { AppError } from '../errors/app-error.js';
import type {
  ColumnSchema,
  PolymorphicRelation,
  TableSchema,
} from '../schema/schema-types.js';

export interface ExtendedCompileFilterContext extends CompileFilterContext {
  /**
   * When true (client-supplied filters), every referenced column must be permitted
   * by the actor's read AccessDecision (`allowedFields`), and unauthorized target
   * relations throw `UNKNOWN_COLUMN`.
   *
   * When false (default, used for server-defined policy rowFilter / checkFilter),
   * filters may reference columns hidden from client output (e.g. `owner_id`).
   */
  enforceFieldVisibility?: boolean;
  /**
   * Optional timestamp used when resolving `$NOW`.
   */
  now?: Date;
  /**
   * Set when compiling the immediate inner filter of a `polymorphic` relation
   * against one specific target table so `_table` pseudo-field comparisons work.
   */
  polymorphicTargetTableName?: string;
  /**
   * When true, fields/relations that belong to sibling target tables in a
   * `polymorphic` relation evaluate to `false` on targets that lack them
   * (after cross-target validation has already verified at least one readable target exposes them).
   */
  lenientPolymorphicFieldCheck?: boolean;
}

interface InternalCompileState {
  nextSubqueryId: number;
  now: Date;
  readDecisionCache: Map<string, Promise<AccessDecision>>;
}

const DEFAULT_MAX_FILTER_DEPTH = 5;

const UUID_SQL_REGEX = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const INT2_SQL_REGEX = '^-?[0-9]{1,5}$';
const INT4_SQL_REGEX = '^-?[0-9]{1,10}$';
const INT8_SQL_REGEX = '^-?[0-9]{1,19}$';
const NUMERIC_SQL_REGEX = '^-?[0-9]{1,200}(\\.[0-9]{1,200})?$';
const INT8_MIN_STR = '-9223372036854775808';
const INT8_MAX_STR = '9223372036854775807';

const POLYMORPHIC_TABLE_PSEUDO_COLUMN: ColumnSchema = {
  name: '_table',
  dataType: 'text',
  udtName: 'text',
  jsonType: 'string',
  isNullable: false,
  hasDefault: false,
  isPrimaryKey: false,
  isEnum: false,
  isLargeInteger: false,
};

/**
 * Builds a crash-proof, index-friendly join predicate matching `(sourceAlias.typeColumn, sourceAlias.keyColumn)`
 * against `(targetTable, targetAlias.<pk>)`.
 *
 * Uses sequential `CASE WHEN` branches so PostgreSQL NEVER evaluates `::uuid`, `::bigint`, `::integer`,
 * `::smallint`, or `::numeric` on rows belonging to other target tables or on malformed/out-of-range IDs
 * (preventing `22P02` and `22003`), while keeping `= targetAlias.<pk>` on the outside so PostgreSQL
 * uses primary-key B-tree index scans.
 */
export function buildSafePolymorphicJoinCondition(
  sourceAlias: string,
  typeColumn: string,
  keyColumn: string,
  targetTable: TableSchema,
  targetAlias: string,
  typeExprOverride?: Expression<unknown>,
  keyExprOverride?: Expression<unknown>,
): Expression<SqlBool> {
  const pkName = targetTable.primaryKey[0];
  const pkCol = pkName ? targetTable.columns.get(pkName) : undefined;
  if (targetTable.primaryKey.length !== 1 || !pkName || !pkCol) {
    return toSafeExpression(sql<SqlBool>`false`);
  }

  const typeRef = typeExprOverride ?? sql.id(sourceAlias, typeColumn);
  const keyRef = keyExprOverride ?? sql.id(sourceAlias, keyColumn);
  const targetPkRef = sql.id(targetAlias, pkName);

  if (pkCol.isEnum) {
    if (!pkCol.enumValues || pkCol.enumValues.length === 0) {
      return toSafeExpression(sql<SqlBool>`false`);
    }
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND ${keyRef} IN (${sql.join(
        pkCol.enumValues.map((v) => sql`${v}`),
        sql`, `,
      )}) AND (${targetPkRef})::text = ${keyRef}`,
    );
  }

  const udt = pkCol.udtName.toLowerCase();
  const dataType = pkCol.dataType.toLowerCase();

  if (udt === 'uuid' || dataType === 'uuid') {
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND (CASE WHEN ${typeRef} IS DISTINCT FROM ${targetTable.name} OR ${keyRef} IS NULL THEN NULL WHEN ${keyRef} !~* ${UUID_SQL_REGEX} THEN NULL ELSE (${keyRef})::uuid END) = ${targetPkRef}`,
    );
  }

  if (udt === 'int2' || dataType === 'smallint') {
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND (CASE WHEN ${typeRef} IS DISTINCT FROM ${targetTable.name} OR ${keyRef} IS NULL THEN NULL WHEN ${keyRef} !~ ${INT2_SQL_REGEX} THEN NULL WHEN (${keyRef})::integer < -32768 OR (${keyRef})::integer > 32767 THEN NULL ELSE (${keyRef})::smallint END) = ${targetPkRef}`,
    );
  }

  if (udt === 'int4' || dataType === 'integer') {
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND (CASE WHEN ${typeRef} IS DISTINCT FROM ${targetTable.name} OR ${keyRef} IS NULL THEN NULL WHEN ${keyRef} !~ ${INT4_SQL_REGEX} THEN NULL WHEN (${keyRef})::bigint < -2147483648 OR (${keyRef})::bigint > 2147483647 THEN NULL ELSE (${keyRef})::integer END) = ${targetPkRef}`,
    );
  }

  if (udt === 'int8' || dataType === 'bigint') {
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND (CASE WHEN ${typeRef} IS DISTINCT FROM ${targetTable.name} OR ${keyRef} IS NULL THEN NULL WHEN ${keyRef} !~ ${INT8_SQL_REGEX} THEN NULL WHEN (${keyRef})::numeric < (${INT8_MIN_STR})::numeric OR (${keyRef})::numeric > (${INT8_MAX_STR})::numeric THEN NULL ELSE (${keyRef})::bigint END) = ${targetPkRef}`,
    );
  }

  if (
    udt === 'numeric' ||
    udt === 'decimal' ||
    dataType === 'numeric' ||
    dataType === 'decimal'
  ) {
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND (CASE WHEN ${typeRef} IS DISTINCT FROM ${targetTable.name} OR ${keyRef} IS NULL THEN NULL WHEN ${keyRef} !~ ${NUMERIC_SQL_REGEX} THEN NULL ELSE (${keyRef})::numeric END) = ${targetPkRef}`,
    );
  }

  if (udt === 'text' || udt === 'varchar' || udt === 'bpchar') {
    return toSafeExpression(
      sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND ${targetPkRef} = ${keyRef}`,
    );
  }

  return toSafeExpression(
    sql<SqlBool>`${typeRef} = ${targetTable.name} AND ${keyRef} IS NOT NULL AND (${targetPkRef})::text = ${keyRef}`,
  );
}

class SafeSqlExpression<T> implements Expression<T> {
  readonly #node: OperationNode;

  constructor(source: Expression<T>) {
    this.#node = source.toOperationNode();
  }

  get expressionType(): T | undefined {
    return undefined;
  }

  toOperationNode(): OperationNode {
    return this.#node;
  }
}

function toSafeExpression<T>(builder: RawBuilder<T>): Expression<T> {
  return new SafeSqlExpression(builder);
}

/**
 * Compiles a `FilterNode` AST into a parameterized Kysely boolean SQL expression.
 *
 * Security invariants:
 * - Every table, schema, alias, and column name is emitted exclusively through `sql.id(...)`.
 * - Every operand value (including resolved `$USER_ID` and `$NOW`) is bound as a SQL parameter.
 * - Nested relation filters enforce read `AccessDecision` + `rowFilter` at every hop.
 */
export async function compileFilterToSql(
  filter: FilterNode,
  table: TableSchema,
  context: ExtendedCompileFilterContext,
): Promise<Expression<SqlBool>> {
  const state: InternalCompileState = {
    nextSubqueryId: 0,
    now: context.now ?? new Date(),
    readDecisionCache: new Map(),
  };

  return compileFilterNode(filter, table, context, state);
}

// Compile-time verification against FilterSqlCompiler contract
function assertFilterCompilerContract(_fn: FilterSqlCompiler): void {
  // Intentionally empty — ensures compileFilterToSql satisfies FilterSqlCompiler
}
assertFilterCompilerContract(compileFilterToSql);

export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

/**
 * Returns true if `columnName` is only granted by a strict subset of restricted rules
 * in `readDecision.rules` and therefore requires `CASE WHEN` row-level masking.
 */
export function columnRequiresRuleMasking(
  columnName: string,
  readDecision: AccessDecision,
  isAdmin: boolean,
): boolean {
  if (isAdmin || !readDecision.rules || readDecision.rules.length === 0) {
    return false;
  }

  let grantingCount = 0;
  for (const rule of readDecision.rules) {
    if (rule.columns === '*' || rule.columns.has(columnName)) {
      if (rule.rowFilter === null) {
        return false;
      }
      grantingCount += 1;
    }
  }

  return grantingCount < readDecision.rules.length;
}

/**
 * Wraps `columnRef` in `(CASE WHEN <grantingRuleRowFilters> THEN <columnRef> ELSE NULL END)`
 * whenever `columnName` is only granted by a subset of restricted rules in `readDecision.rules`.
 * Returns `columnRef` wrapped as a safe `Expression` when no masking is needed.
 */
export async function buildRuleMaskedColumnSql(
  columnRef: Expression<unknown>,
  columnName: string,
  tableSchema: TableSchema,
  readDecision: AccessDecision,
  compileContext: ExtendedCompileFilterContext,
): Promise<Expression<unknown>> {
  const state: InternalCompileState = {
    nextSubqueryId: 0,
    now: compileContext.now ?? new Date(),
    readDecisionCache: new Map(),
  };

  return buildInternalRuleMaskedColumnSql(
    columnRef,
    columnName,
    tableSchema,
    readDecision,
    compileContext,
    state,
  );
}

async function buildInternalRuleMaskedColumnSql(
  columnRef: Expression<unknown>,
  columnName: string,
  tableSchema: TableSchema,
  readDecision: AccessDecision,
  compileContext: ExtendedCompileFilterContext,
  state: InternalCompileState,
): Promise<Expression<unknown>> {
  if (
    compileContext.actor.isAdmin ||
    !readDecision.rules ||
    readDecision.rules.length === 0
  ) {
    return new SafeSqlExpression(columnRef);
  }

  const rules = readDecision.rules;
  const grantingRowFilters: FilterNode[] = [];
  let grantingCount = 0;

  for (const rule of rules) {
    if (rule.columns === '*' || rule.columns.has(columnName)) {
      grantingCount += 1;
      if (rule.rowFilter === null) {
        return new SafeSqlExpression(columnRef);
      }
      grantingRowFilters.push(rule.rowFilter);
    }
  }

  if (grantingCount === rules.length) {
    return new SafeSqlExpression(columnRef);
  }

  if (grantingCount === 0) {
    return toSafeExpression(sql`NULL`);
  }

  const combinedGrantFilter = combineFiltersWithOr(grantingRowFilters);
  if (!combinedGrantFilter) {
    return new SafeSqlExpression(columnRef);
  }

  const grantingCond = await compileFilterNode(
    combinedGrantFilter,
    tableSchema,
    {
      ...compileContext,
      depth: 0,
      enforceFieldVisibility: false,
    },
    state,
  );

  return toSafeExpression(
    sql`(CASE WHEN ${grantingCond} THEN ${columnRef} ELSE NULL END)`,
  );
}

async function compileFilterNode(
  node: FilterNode,
  table: TableSchema,
  context: ExtendedCompileFilterContext,
  state: InternalCompileState,
): Promise<Expression<SqlBool>> {
  const depth = context.depth ?? 0;
  const maxDepth = context.maxDepth ?? DEFAULT_MAX_FILTER_DEPTH;

  if (depth > maxDepth) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Filter nesting depth exceeds maximum of ${maxDepth}`,
      { maxDepth },
    );
  }

  switch (node.kind) {
    case 'logical': {
      if (node.children.length === 0) {
        return toSafeExpression(
          node.operator === '_and' ? sql<SqlBool>`true` : sql<SqlBool>`false`,
        );
      }

      const compiledChildren: Expression<SqlBool>[] = [];
      for (const child of node.children) {
        compiledChildren.push(await compileFilterNode(child, table, context, state));
      }

      if (compiledChildren.length === 1 && compiledChildren[0]) {
        return compiledChildren[0];
      }

      const separator = node.operator === '_and' ? sql` AND ` : sql` OR `;
      return toSafeExpression(sql<SqlBool>`(${sql.join(compiledChildren, separator)})`);
    }

    case 'not': {
      const compiledChild = await compileFilterNode(node.child, table, context, state);
      return toSafeExpression(sql<SqlBool>`NOT (${compiledChild})`);
    }

    case 'comparison': {
      return compileComparisonNode(node, table, context, state);
    }

    case 'relation': {
      return compileRelationNode(node, table, context, state);
    }
  }
}

async function compileComparisonNode(
  node: FieldComparisonNode,
  table: TableSchema,
  context: ExtendedCompileFilterContext,
  state: InternalCompileState,
): Promise<Expression<SqlBool>> {
  if (node.field === '_table' && context.polymorphicTargetTableName !== undefined) {
    const resolvedTableVal = resolveFilterValue(node.value, {
      currentUserId: context.actor.userId,
      now: state.now,
    });
    assertValidPolymorphicTableFilterOperand(node.operator, resolvedTableVal, table.name);
    return toSafeExpression(
      buildComparisonSql(
        sql`${context.polymorphicTargetTableName}::text`,
        POLYMORPHIC_TABLE_PSEUDO_COLUMN,
        node.operator,
        resolvedTableVal,
        table.name,
        false,
      ),
    );
  }

  const column = table.columns.get(node.field);
  if (!column) {
    if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.field}" on table "${table.name}"`,
        { table: table.name, column: node.field },
      );
    }
    return toSafeExpression(sql<SqlBool>`false`);
  }

  if (
    isWriteOnlyColumn(table.name, column.name) ||
    (table.name === 'system_settings' &&
      column.name === 'id' &&
      context.enforceFieldVisibility)
  ) {
    if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.field}" on table "${table.name}"`,
        { table: table.name, column: node.field },
      );
    }
    return toSafeExpression(sql<SqlBool>`false`);
  }

  let decision: AccessDecision | undefined;
  if (context.enforceFieldVisibility) {
    decision = await getCachedReadDecision(context, table.name, state);
    if (
      !decision.allowed ||
      (decision.allowedFields !== '*' && !decision.allowedFields.has(column.name))
    ) {
      if (context.lenientPolymorphicFieldCheck) {
        return toSafeExpression(sql<SqlBool>`false`);
      }
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.field}" on table "${table.name}"`,
        { table: table.name, column: node.field },
      );
    }
  }

  let rawValue = node.value;
  if (context.actor.userId === null) {
    if (rawValue === '$USER_ID') {
      if (
        node.operator !== '_in' &&
        node.operator !== '_notIn' &&
        node.operator !== '_isNull' &&
        node.operator !== '_isNotNull'
      ) {
        return toSafeExpression(sql<SqlBool>`false`);
      }
    } else if (Array.isArray(rawValue)) {
      rawValue = rawValue.filter((item) => item !== '$USER_ID');
    }
  }

  const rawColRef = sql.id(context.alias, column.name);
  let colRef: Expression<unknown> = rawColRef;
  let isMasked = false;

  if (
    context.enforceFieldVisibility &&
    decision &&
    columnRequiresRuleMasking(column.name, decision, context.actor.isAdmin)
  ) {
    colRef = await buildInternalRuleMaskedColumnSql(
      rawColRef,
      column.name,
      table,
      decision,
      context,
      state,
    );
    isMasked = true;
  }

  const resolvedValue = resolveFilterValue(rawValue, {
    currentUserId: context.actor.userId,
    now: state.now,
  });

  return toSafeExpression(
    buildComparisonSql(
      colRef,
      column,
      node.operator,
      resolvedValue,
      table.name,
      isMasked,
    ),
  );
}

function buildComparisonSql(
  colRef: Expression<unknown>,
  column: ColumnSchema,
  operator: ComparisonOperator,
  value: unknown,
  tableName: string,
  isMasked = false,
): RawBuilder<SqlBool> {
  const effectiveNullable = column.isNullable || isMasked;
  switch (operator) {
    case '_equals': {
      if (value === undefined) {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "_equals" on "${column.name}" requires a defined value`,
          { table: tableName, field: column.name, operator },
        );
      }
      if (value === null) {
        return sql<SqlBool>`${colRef} IS NULL`;
      }
      assertScalarComparable(value, operator, column.name, tableName);
      return sql<SqlBool>`${colRef} = ${value}`;
    }

    case '_notEquals': {
      if (value === undefined) {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "_notEquals" on "${column.name}" requires a defined value`,
          { table: tableName, field: column.name, operator },
        );
      }
      if (value === null) {
        return sql<SqlBool>`${colRef} IS NOT NULL`;
      }
      assertScalarComparable(value, operator, column.name, tableName);
      if (effectiveNullable) {
        return sql<SqlBool>`(${colRef} <> ${value} OR ${colRef} IS NULL)`;
      }
      return sql<SqlBool>`${colRef} <> ${value}`;
    }

    case '_lessThan': {
      assertNonNullScalarComparable(value, operator, column.name, tableName);
      return sql<SqlBool>`${colRef} < ${value}`;
    }

    case '_lessThanOrEquals': {
      assertNonNullScalarComparable(value, operator, column.name, tableName);
      return sql<SqlBool>`${colRef} <= ${value}`;
    }

    case '_greaterThan': {
      assertNonNullScalarComparable(value, operator, column.name, tableName);
      return sql<SqlBool>`${colRef} > ${value}`;
    }

    case '_greaterThanOrEquals': {
      assertNonNullScalarComparable(value, operator, column.name, tableName);
      return sql<SqlBool>`${colRef} >= ${value}`;
    }

    case '_in': {
      if (!Array.isArray(value)) {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "_in" on "${column.name}" requires an array`,
          { table: tableName, field: column.name, operator },
        );
      }
      if (value.length === 0) {
        return sql<SqlBool>`false`;
      }
      const nonNullItems: unknown[] = [];
      let hasNull = false;
      for (const item of value) {
        if (item === null) {
          hasNull = true;
        } else {
          assertScalarComparable(item, operator, column.name, tableName);
          nonNullItems.push(item);
        }
      }
      if (nonNullItems.length === 0) {
        return sql<SqlBool>`${colRef} IS NULL`;
      }
      const inClause = sql<SqlBool>`${colRef} IN (${sql.join(
        nonNullItems.map((item) => sql`${item}`),
        sql`, `,
      )})`;
      return hasNull ? sql<SqlBool>`(${inClause} OR ${colRef} IS NULL)` : inClause;
    }

    case '_notIn': {
      if (!Array.isArray(value)) {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "_notIn" on "${column.name}" requires an array`,
          { table: tableName, field: column.name, operator },
        );
      }
      if (value.length === 0) {
        return sql<SqlBool>`true`;
      }
      const nonNullItems: unknown[] = [];
      let hasNull = false;
      for (const item of value) {
        if (item === null) {
          hasNull = true;
        } else {
          assertScalarComparable(item, operator, column.name, tableName);
          nonNullItems.push(item);
        }
      }
      if (nonNullItems.length === 0) {
        return sql<SqlBool>`${colRef} IS NOT NULL`;
      }
      const notInClause = sql<SqlBool>`${colRef} NOT IN (${sql.join(
        nonNullItems.map((item) => sql`${item}`),
        sql`, `,
      )})`;
      if (hasNull) {
        return sql<SqlBool>`(${notInClause} AND ${colRef} IS NOT NULL)`;
      }
      return effectiveNullable
        ? sql<SqlBool>`(${notInClause} OR ${colRef} IS NULL)`
        : notInClause;
    }

    case '_isNull': {
      if (typeof value !== 'boolean') {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "_isNull" on "${column.name}" requires a boolean`,
          { table: tableName, field: column.name, operator },
        );
      }
      return value
        ? sql<SqlBool>`${colRef} IS NULL`
        : sql<SqlBool>`${colRef} IS NOT NULL`;
    }

    case '_isNotNull': {
      if (typeof value !== 'boolean') {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "_isNotNull" on "${column.name}" requires a boolean`,
          { table: tableName, field: column.name, operator },
        );
      }
      return value
        ? sql<SqlBool>`${colRef} IS NOT NULL`
        : sql<SqlBool>`${colRef} IS NULL`;
    }

    case '_contains': {
      assertStringOperand(value, operator, column.name, tableName);
      const pattern = `%${escapeLikePattern(value)}%`;
      return sql<SqlBool>`(${colRef})::text LIKE ${pattern} ESCAPE '\\'`;
    }

    case '_notContains': {
      assertStringOperand(value, operator, column.name, tableName);
      const pattern = `%${escapeLikePattern(value)}%`;
      return sql<SqlBool>`(${colRef})::text NOT LIKE ${pattern} ESCAPE '\\'`;
    }

    case '_containsInsensitive': {
      assertStringOperand(value, operator, column.name, tableName);
      const pattern = `%${escapeLikePattern(value)}%`;
      return sql<SqlBool>`(${colRef})::text ILIKE ${pattern} ESCAPE '\\'`;
    }

    case '_startsWith': {
      assertStringOperand(value, operator, column.name, tableName);
      const pattern = `${escapeLikePattern(value)}%`;
      return sql<SqlBool>`(${colRef})::text LIKE ${pattern} ESCAPE '\\'`;
    }

    case '_endsWith': {
      assertStringOperand(value, operator, column.name, tableName);
      const pattern = `%${escapeLikePattern(value)}`;
      return sql<SqlBool>`(${colRef})::text LIKE ${pattern} ESCAPE '\\'`;
    }
  }
}

async function compileRelationNode(
  node: RelationFilterNode,
  table: TableSchema,
  context: ExtendedCompileFilterContext,
  state: InternalCompileState,
): Promise<Expression<SqlBool>> {
  const depth = context.depth ?? 0;
  const maxDepth = context.maxDepth ?? DEFAULT_MAX_FILTER_DEPTH;
  const nextDepth = depth + 1;

  if (nextDepth > maxDepth) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Filter relation nesting exceeds maximum depth of ${maxDepth}`,
      { maxDepth },
    );
  }

  const relation = table.relations.get(node.relation);
  if (!relation) {
    if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.relation}" on table "${table.name}"`,
        { table: table.name, column: node.relation },
      );
    }
    return toSafeExpression(sql<SqlBool>`false`);
  }

  if (relation.kind === 'polymorphic') {
    return compilePolymorphicRelationNode(
      node,
      relation,
      table,
      nextDepth,
      maxDepth,
      context,
      state,
    );
  }

  const targetTable = context.schemaRegistry.tables.get(relation.targetTable);
  if (!targetTable) {
    if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.relation}" on table "${table.name}"`,
        { table: table.name, column: node.relation },
      );
    }
    return toSafeExpression(sql<SqlBool>`false`);
  }

  const targetDecision = await getCachedReadDecision(context, targetTable.name, state);
  if (!targetDecision.allowed) {
    if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.relation}" on table "${table.name}"`,
        { table: table.name, column: node.relation },
      );
    }
    return toSafeExpression(sql<SqlBool>`false`);
  }

  let junctionTable: TableSchema | undefined;
  let junctionDecision: AccessDecision | undefined;
  if (relation.kind === 'many-to-many') {
    junctionTable = context.schemaRegistry.tables.get(relation.junctionTable);
    if (!junctionTable) {
      if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${node.relation}" on table "${table.name}"`,
          { table: table.name, column: node.relation },
        );
      }
      return toSafeExpression(sql<SqlBool>`false`);
    }

    junctionDecision = await getCachedReadDecision(context, junctionTable.name, state);
    if (!junctionDecision.allowed) {
      if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${node.relation}" on table "${table.name}"`,
          { table: table.name, column: node.relation },
        );
      }
      return toSafeExpression(sql<SqlBool>`false`);
    }
  }

  state.nextSubqueryId += 1;
  const subId = state.nextSubqueryId;
  const subAlias = `__fsub_${subId}`;

  const compiledNestedFilter = await compileFilterNode(
    node.filter,
    targetTable,
    {
      ...context,
      executor: context.executor,
      alias: subAlias,
      depth: nextDepth,
      maxDepth,
      polymorphicTargetTableName: undefined,
    },
    state,
  );

  const extraPredicates: Expression<SqlBool>[] = [compiledNestedFilter];

  if (targetDecision.rowFilter) {
    const compiledTargetPolicy = await compileFilterNode(
      targetDecision.rowFilter,
      targetTable,
      {
        ...context,
        executor: context.executor,
        alias: subAlias,
        depth: nextDepth,
        maxDepth,
        enforceFieldVisibility: false,
        polymorphicTargetTableName: undefined,
        lenientPolymorphicFieldCheck: false,
      },
      state,
    );
    extraPredicates.push(compiledTargetPolicy);
  }

  const targetTableIdent = sql.id(targetTable.schemaName, targetTable.name);

  if (relation.kind === 'many-to-one' || relation.kind === 'one-to-many') {
    const joinPredicate = sql<SqlBool>`${sql.id(subAlias, relation.targetColumn)} = ${sql.id(context.alias, relation.sourceColumn)}`;
    const allPredicates = [joinPredicate, ...extraPredicates];

    return toSafeExpression(
      sql<SqlBool>`EXISTS (SELECT 1 FROM ${targetTableIdent} AS ${sql.id(subAlias)} WHERE ${sql.join(
        allPredicates,
        sql` AND `,
      )})`,
    );
  }

  if (!junctionTable) {
    return toSafeExpression(sql<SqlBool>`false`);
  }

  const juncAlias = `__fjunc_${subId}`;
  const junctionTableIdent = sql.id(junctionTable.schemaName, junctionTable.name);

  const outerJoinPredicate = sql<SqlBool>`${sql.id(juncAlias, relation.junctionSourceColumn)} = ${sql.id(context.alias, relation.sourceColumn)}`;
  const allPredicates: Expression<SqlBool>[] = [outerJoinPredicate, ...extraPredicates];

  if (junctionDecision?.rowFilter) {
    const compiledJunctionPolicy = await compileFilterNode(
      junctionDecision.rowFilter,
      junctionTable,
      {
        ...context,
        executor: context.executor,
        alias: juncAlias,
        depth: nextDepth,
        maxDepth,
        enforceFieldVisibility: false,
      },
      state,
    );
    allPredicates.push(compiledJunctionPolicy);
  }

  return toSafeExpression(
    sql<SqlBool>`EXISTS (SELECT 1 FROM ${junctionTableIdent} AS ${sql.id(juncAlias)} INNER JOIN ${targetTableIdent} AS ${sql.id(subAlias)} ON ${sql.id(subAlias, relation.targetColumn)} = ${sql.id(juncAlias, relation.junctionTargetColumn)} WHERE ${sql.join(
      allPredicates,
      sql` AND `,
    )})`,
  );
}

interface PermittedPolymorphicTarget {
  table: TableSchema;
  decision: AccessDecision;
}

function canReadPolymorphicSourceColumns(
  sourceTable: TableSchema,
  sourceDecision: AccessDecision,
  relation: PolymorphicRelation,
): boolean {
  if (!sourceDecision.allowed) {
    return false;
  }
  if (
    isWriteOnlyColumn(sourceTable.name, relation.typeColumn) ||
    isWriteOnlyColumn(sourceTable.name, relation.keyColumn)
  ) {
    return false;
  }
  return (
    sourceDecision.allowedFields === '*' ||
    (sourceDecision.allowedFields.has(relation.typeColumn) &&
      sourceDecision.allowedFields.has(relation.keyColumn))
  );
}

async function compilePolymorphicRelationNode(
  node: RelationFilterNode,
  relation: PolymorphicRelation,
  sourceTable: TableSchema,
  nextDepth: number,
  maxDepth: number,
  context: ExtendedCompileFilterContext,
  state: InternalCompileState,
): Promise<Expression<SqlBool>> {
  let typeExprOverride: Expression<unknown> | undefined;
  let keyExprOverride: Expression<unknown> | undefined;

  if (context.enforceFieldVisibility) {
    const sourceDecision = await getCachedReadDecision(context, sourceTable.name, state);
    if (!canReadPolymorphicSourceColumns(sourceTable, sourceDecision, relation)) {
      if (!context.lenientPolymorphicFieldCheck) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${node.relation}" on table "${sourceTable.name}"`,
          { table: sourceTable.name, column: node.relation },
        );
      }
      return toSafeExpression(sql<SqlBool>`false`);
    }

    if (
      columnRequiresRuleMasking(
        relation.typeColumn,
        sourceDecision,
        context.actor.isAdmin,
      )
    ) {
      typeExprOverride = await buildInternalRuleMaskedColumnSql(
        sql.id(context.alias, relation.typeColumn),
        relation.typeColumn,
        sourceTable,
        sourceDecision,
        context,
        state,
      );
    }

    if (
      columnRequiresRuleMasking(relation.keyColumn, sourceDecision, context.actor.isAdmin)
    ) {
      keyExprOverride = await buildInternalRuleMaskedColumnSql(
        sql.id(context.alias, relation.keyColumn),
        relation.keyColumn,
        sourceTable,
        sourceDecision,
        context,
        state,
      );
    }
  }

  const permittedTargets: PermittedPolymorphicTarget[] = [];

  for (const allowedName of relation.allowedTables) {
    const targetTable = context.schemaRegistry.tables.get(allowedName);
    if (!targetTable || targetTable.primaryKey.length !== 1) {
      continue;
    }
    const targetDecision = await getCachedReadDecision(context, targetTable.name, state);
    if (!targetDecision.allowed) {
      continue;
    }
    permittedTargets.push({ table: targetTable, decision: targetDecision });
  }

  if (permittedTargets.length === 0) {
    if (context.enforceFieldVisibility && !context.lenientPolymorphicFieldCheck) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${node.relation}" on table "${sourceTable.name}"`,
        { table: sourceTable.name, column: node.relation },
      );
    }
    return toSafeExpression(sql<SqlBool>`false`);
  }

  if (context.enforceFieldVisibility) {
    await validatePolymorphicFilterFields(
      node.filter,
      permittedTargets,
      sourceTable.name,
      node.relation,
      true,
      nextDepth,
      maxDepth,
      context,
      state,
    );
  }

  const existsBranches: Expression<SqlBool>[] = [];

  for (const { table: targetTable, decision: targetDecision } of permittedTargets) {
    state.nextSubqueryId += 1;
    const subId = state.nextSubqueryId;
    const subAlias = `__fsub_${subId}`;

    const compiledNestedFilter = await compileFilterNode(
      node.filter,
      targetTable,
      {
        ...context,
        executor: context.executor,
        alias: subAlias,
        depth: nextDepth,
        maxDepth,
        polymorphicTargetTableName: targetTable.name,
        lenientPolymorphicFieldCheck: true,
      },
      state,
    );

    const safeJoinCond = buildSafePolymorphicJoinCondition(
      context.alias,
      relation.typeColumn,
      relation.keyColumn,
      targetTable,
      subAlias,
      typeExprOverride,
      keyExprOverride,
    );

    const predicates: Expression<SqlBool>[] = [safeJoinCond, compiledNestedFilter];

    if (targetDecision.rowFilter) {
      const compiledTargetPolicy = await compileFilterNode(
        targetDecision.rowFilter,
        targetTable,
        {
          ...context,
          executor: context.executor,
          alias: subAlias,
          depth: nextDepth,
          maxDepth,
          enforceFieldVisibility: false,
          polymorphicTargetTableName: undefined,
          lenientPolymorphicFieldCheck: false,
        },
        state,
      );
      predicates.push(compiledTargetPolicy);
    }

    const targetTableIdent = sql.id(targetTable.schemaName, targetTable.name);
    existsBranches.push(
      toSafeExpression(
        sql<SqlBool>`EXISTS (SELECT 1 FROM ${targetTableIdent} AS ${sql.id(subAlias)} WHERE ${sql.join(
          predicates,
          sql` AND `,
        )})`,
      ),
    );
  }

  if (existsBranches.length === 1 && existsBranches[0]) {
    return existsBranches[0];
  }

  return toSafeExpression(sql<SqlBool>`(${sql.join(existsBranches, sql` OR `)})`);
}

async function validatePolymorphicFilterFields(
  filter: FilterNode,
  candidateTargets: readonly PermittedPolymorphicTarget[],
  sourceTableName: string,
  relationName: string,
  allowTablePseudoField: boolean,
  currentDepth: number,
  maxDepth: number,
  context: ExtendedCompileFilterContext,
  state: InternalCompileState,
): Promise<void> {
  if (currentDepth > maxDepth) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Filter relation nesting exceeds maximum depth of ${maxDepth}`,
      { maxDepth },
    );
  }

  switch (filter.kind) {
    case 'logical': {
      for (const child of filter.children) {
        await validatePolymorphicFilterFields(
          child,
          candidateTargets,
          sourceTableName,
          relationName,
          allowTablePseudoField,
          currentDepth,
          maxDepth,
          context,
          state,
        );
      }
      return;
    }

    case 'not': {
      await validatePolymorphicFilterFields(
        filter.child,
        candidateTargets,
        sourceTableName,
        relationName,
        allowTablePseudoField,
        currentDepth,
        maxDepth,
        context,
        state,
      );
      return;
    }

    case 'comparison': {
      if (allowTablePseudoField && filter.field === '_table') {
        return;
      }

      const matchedAny = candidateTargets.some(({ table, decision }) => {
        const col = table.columns.get(filter.field);
        if (!col || isWriteOnlyColumn(table.name, col.name)) {
          return false;
        }
        return decision.allowedFields === '*' || decision.allowedFields.has(col.name);
      });

      if (!matchedAny) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${filter.field}" on polymorphic relation "${relationName}"`,
          { table: sourceTableName, relation: relationName, column: filter.field },
        );
      }
      return;
    }

    case 'relation': {
      const nextDepth = currentDepth + 1;
      if (nextDepth > maxDepth) {
        throw new AppError(
          'LIMIT_EXCEEDED',
          `Filter relation nesting exceeds maximum depth of ${maxDepth}`,
          { maxDepth },
        );
      }

      const nextTargets: PermittedPolymorphicTarget[] = [];
      let nextAllowTablePseudo = false;

      for (const { table, decision } of candidateTargets) {
        const subRel = table.relations.get(filter.relation);
        if (!subRel) {
          continue;
        }

        if (subRel.kind === 'polymorphic') {
          if (!canReadPolymorphicSourceColumns(table, decision, subRel)) {
            continue;
          }
          nextAllowTablePseudo = true;
          for (const allowedName of subRel.allowedTables) {
            const subTarget = context.schemaRegistry.tables.get(allowedName);
            if (!subTarget || subTarget.primaryKey.length !== 1) {
              continue;
            }
            const subDecision = await getCachedReadDecision(
              context,
              subTarget.name,
              state,
            );
            if (subDecision.allowed) {
              nextTargets.push({ table: subTarget, decision: subDecision });
            }
          }
          continue;
        }

        const subTarget = context.schemaRegistry.tables.get(subRel.targetTable);
        if (!subTarget) {
          continue;
        }
        const subDecision = await getCachedReadDecision(context, subTarget.name, state);
        if (!subDecision.allowed) {
          continue;
        }

        if (subRel.kind === 'many-to-many') {
          const juncTable = context.schemaRegistry.tables.get(subRel.junctionTable);
          if (!juncTable) {
            continue;
          }
          const juncDecision = await getCachedReadDecision(
            context,
            juncTable.name,
            state,
          );
          if (!juncDecision.allowed) {
            continue;
          }
        }

        nextTargets.push({ table: subTarget, decision: subDecision });
      }

      if (nextTargets.length === 0) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${filter.relation}" on polymorphic relation "${relationName}"`,
          { table: sourceTableName, relation: relationName, column: filter.relation },
        );
      }

      await validatePolymorphicFilterFields(
        filter.filter,
        nextTargets,
        sourceTableName,
        filter.relation,
        nextAllowTablePseudo,
        nextDepth,
        maxDepth,
        context,
        state,
      );
      return;
    }
  }
}

function getCachedReadDecision(
  context: ExtendedCompileFilterContext,
  tableName: string,
  state: InternalCompileState,
): Promise<AccessDecision> {
  const existing = state.readDecisionCache.get(tableName);
  if (existing) {
    return existing;
  }
  const promise = context.accessGate.authorizeTableAction(
    context.actor,
    tableName,
    'read',
    context.executor,
  );
  state.readDecisionCache.set(tableName, promise);
  return promise;
}

function assertScalarComparable(
  value: unknown,
  operator: ComparisonOperator,
  fieldName: string,
  tableName: string,
): void {
  const valueType = typeof value;
  if (
    valueType !== 'string' &&
    valueType !== 'number' &&
    valueType !== 'boolean' &&
    valueType !== 'bigint' &&
    !(value instanceof Date)
  ) {
    throw new AppError(
      'INVALID_FILTER',
      `Filter operator "${operator}" on "${fieldName}" requires a scalar value`,
      { table: tableName, field: fieldName, operator },
    );
  }
}

function assertNonNullScalarComparable(
  value: unknown,
  operator: ComparisonOperator,
  fieldName: string,
  tableName: string,
): void {
  if (value === null || value === undefined) {
    throw new AppError(
      'INVALID_FILTER',
      `Filter operator "${operator}" on "${fieldName}" cannot compare against null`,
      { table: tableName, field: fieldName, operator },
    );
  }
  assertScalarComparable(value, operator, fieldName, tableName);
}

function assertStringOperand(
  value: unknown,
  operator: ComparisonOperator,
  fieldName: string,
  tableName: string,
): asserts value is string {
  if (typeof value !== 'string') {
    throw new AppError(
      'INVALID_FILTER',
      `Filter operator "${operator}" on "${fieldName}" requires a string value`,
      { table: tableName, field: fieldName, operator },
    );
  }
}

function assertValidPolymorphicTableFilterOperand(
  operator: ComparisonOperator,
  value: unknown,
  tableName: string,
): void {
  if (operator === '_isNull' || operator === '_isNotNull') {
    if (typeof value !== 'boolean') {
      throw new AppError(
        'INVALID_FILTER',
        `Filter operator "${operator}" on "_table" requires a boolean`,
        { table: tableName, field: '_table', operator },
      );
    }
    return;
  }

  if (operator === '_in' || operator === '_notIn') {
    if (!Array.isArray(value)) {
      throw new AppError(
        'INVALID_FILTER',
        `Filter operator "${operator}" on "_table" requires an array`,
        { table: tableName, field: '_table', operator },
      );
    }
    for (const item of value) {
      if (item !== null && typeof item !== 'string') {
        throw new AppError(
          'INVALID_FILTER',
          `Filter operator "${operator}" on "_table" requires string values`,
          { table: tableName, field: '_table', operator },
        );
      }
    }
    return;
  }

  if (operator === '_equals' || operator === '_notEquals') {
    if (value !== null && typeof value !== 'string') {
      throw new AppError(
        'INVALID_FILTER',
        `Filter operator "${operator}" on "_table" requires a string or null value`,
        { table: tableName, field: '_table', operator },
      );
    }
    return;
  }

  if (typeof value !== 'string') {
    throw new AppError(
      'INVALID_FILTER',
      `Filter operator "${operator}" on "_table" requires a string value`,
      { table: tableName, field: '_table', operator },
    );
  }
}
