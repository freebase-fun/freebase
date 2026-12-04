import { sql, type RawBuilder } from 'kysely';
import {
  buildEscapedStringLiteralSql,
  IDENTIFIER_PATTERN,
} from '../schema-manager/ddl-helpers.js';

/**
 * Callback invoked when a snapshot DDL fragment fails strict allowlist validation.
 * Allows `release-types.ts` and `apply-engine.ts` to throw `ReleaseError(400, 'INVALID_SNAPSHOT', ...)`
 * without circular imports.
 */
export type DdlValidationErrorFactory = (
  message: string,
  details?: Record<string, unknown>,
) => Error;

const SIMPLE_PG_TYPES: Readonly<Record<string, string>> = {
  smallint: 'smallint',
  int2: 'smallint',
  integer: 'integer',
  int: 'integer',
  int4: 'integer',
  bigint: 'bigint',
  int8: 'bigint',
  real: 'real',
  float4: 'real',
  'double precision': 'double precision',
  float8: 'double precision',
  boolean: 'boolean',
  bool: 'boolean',
  text: 'text',
  uuid: 'uuid',
  date: 'date',
  json: 'json',
  jsonb: 'jsonb',
  bytea: 'bytea',
  inet: 'inet',
  cidr: 'cidr',
  macaddr: 'macaddr',
  macaddr8: 'macaddr8',
  tsvector: 'tsvector',
  tsquery: 'tsquery',
  xml: 'xml',
  citext: 'citext',
  money: 'money',
  oid: 'oid',
  regclass: 'regclass',
  point: 'point',
  line: 'line',
  lseg: 'lseg',
  box: 'box',
  path: 'path',
  polygon: 'polygon',
  circle: 'circle',
};

const LENGTH_MODIFIER_TYPES: Readonly<Record<string, string>> = {
  varchar: 'character varying',
  'character varying': 'character varying',
  char: 'character',
  character: 'character',
  bpchar: 'character',
  bit: 'bit',
  varbit: 'bit varying',
  'bit varying': 'bit varying',
};

const PRECISION_SCALE_TYPES: Readonly<Record<string, string>> = {
  numeric: 'numeric',
  decimal: 'numeric',
};

const TIME_PRECISION_TYPES: Readonly<Record<string, string>> = {
  time: 'time without time zone',
  'time without time zone': 'time without time zone',
  timetz: 'time with time zone',
  'time with time zone': 'time with time zone',
  timestamp: 'timestamp without time zone',
  'timestamp without time zone': 'timestamp without time zone',
  timestamptz: 'timestamp with time zone',
  'timestamp with time zone': 'timestamp with time zone',
  interval: 'interval',
};

const SAFE_ZERO_ARG_DEFAULTS: Readonly<Record<string, string>> = {
  'now()': 'now()',
  'gen_random_uuid()': 'gen_random_uuid()',
  'uuid_generate_v4()': 'uuid_generate_v4()',
  current_timestamp: 'CURRENT_TIMESTAMP',
  current_date: 'CURRENT_DATE',
  current_time: 'CURRENT_TIME',
  'clock_timestamp()': 'clock_timestamp()',
  'statement_timestamp()': 'statement_timestamp()',
  'transaction_timestamp()': 'transaction_timestamp()',
};

export const NEXTVAL_SEQUENCE_PATTERN =
  /^nextval\('(?:"?[a-zA-Z_][a-zA-Z0-9_]*"?\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?'::regclass\)$/;

const NUMBER_LITERAL_PATTERN = /^-?\d+(?:\.\d+)?$/;

export type ParsedPgType =
  | {
      kind: 'enum';
      enumName: string;
      arrayDimensions: number;
    }
  | {
      kind: 'builtin';
      canonicalSql: string;
      arrayDimensions: number;
    };

/**
 * Strictly validates and parses a PostgreSQL column or cast type against an explicit
 * allowlist of safe built-in types (and optional `enum:<name>` or known schema enums).
 * Rejects any constraint injection (e.g. `text REFERENCES ...`, `text CHECK (...)`).
 */
export function parseSafePgType(
  rawType: string,
  options: {
    knownEnumNames?: ReadonlySet<string>;
    allowBareEnumName?: boolean;
    makeError: DdlValidationErrorFactory;
  },
): ParsedPgType {
  const { knownEnumNames, allowBareEnumName = false, makeError } = options;
  let trimmed = rawType.trim();
  if (trimmed.length === 0 || trimmed.includes('\0')) {
    throw makeError('Column or cast type must be a non-empty string');
  }

  let arrayDimensions = 0;
  while (trimmed.endsWith('[]')) {
    arrayDimensions += 1;
    trimmed = trimmed.slice(0, -2).trim();
    if (arrayDimensions > 4) {
      throw makeError(`Too many array dimensions in type "${rawType}"`, {
        type: rawType,
      });
    }
  }

  if (trimmed.startsWith('enum:')) {
    const enumName = trimmed.slice('enum:'.length);
    if (!IDENTIFIER_PATTERN.test(enumName)) {
      throw makeError(`Invalid enum type name "${enumName}"`, { type: rawType });
    }
    return { kind: 'enum', enumName, arrayDimensions };
  }

  // Strip optional schema qualification on cast enum types if bare enum names are allowed
  if (allowBareEnumName) {
    const bareIdent = stripOptionalQuotes(trimmed);
    if (knownEnumNames?.has(bareIdent) && IDENTIFIER_PATTERN.test(bareIdent)) {
      return { kind: 'enum', enumName: bareIdent, arrayDimensions };
    }
  }

  const normalized = trimmed.toLowerCase().replace(/\s+/g, ' ');

  const simple = SIMPLE_PG_TYPES[normalized];
  if (simple) {
    return { kind: 'builtin', canonicalSql: simple, arrayDimensions };
  }

  // Check length-modifier types: varchar, varchar(255), character varying(255), etc.
  const lenMatch =
    /^(character varying|bit varying|character|varchar|char|bpchar|varbit|bit)(?:\(\s*(\d+)\s*\))?$/.exec(
      normalized,
    );
  if (lenMatch) {
    const baseKey = lenMatch[1];
    const canonicalBase = baseKey ? LENGTH_MODIFIER_TYPES[baseKey] : undefined;
    if (!canonicalBase) {
      throw makeError(`Unsupported or unsafe column type "${rawType}"`, {
        type: rawType,
      });
    }
    const lenStr = lenMatch[2];
    if (lenStr !== undefined) {
      const lenNum = Number(lenStr);
      if (!Number.isInteger(lenNum) || lenNum < 1 || lenNum > 10_485_760) {
        throw makeError(`Invalid type length modifier in "${rawType}"`, {
          type: rawType,
        });
      }
      return {
        kind: 'builtin',
        canonicalSql: `${canonicalBase}(${lenNum})`,
        arrayDimensions,
      };
    }
    return { kind: 'builtin', canonicalSql: canonicalBase, arrayDimensions };
  }

  // Check numeric / decimal with optional (p) or (p, s)
  const numMatch = /^(numeric|decimal)(?:\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\))?$/.exec(
    normalized,
  );
  if (numMatch) {
    const baseKey = numMatch[1];
    const canonicalBase = baseKey ? PRECISION_SCALE_TYPES[baseKey] : undefined;
    if (!canonicalBase) {
      throw makeError(`Unsupported or unsafe column type "${rawType}"`, {
        type: rawType,
      });
    }
    const pStr = numMatch[2];
    const sStr = numMatch[3];
    if (pStr !== undefined) {
      const p = Number(pStr);
      if (!Number.isInteger(p) || p < 1 || p > 1000) {
        throw makeError(`Invalid numeric precision in "${rawType}"`, { type: rawType });
      }
      if (sStr !== undefined) {
        const s = Number(sStr);
        if (!Number.isInteger(s) || s < 0 || s > p) {
          throw makeError(`Invalid numeric scale in "${rawType}"`, { type: rawType });
        }
        return {
          kind: 'builtin',
          canonicalSql: `${canonicalBase}(${p},${s})`,
          arrayDimensions,
        };
      }
      return {
        kind: 'builtin',
        canonicalSql: `${canonicalBase}(${p})`,
        arrayDimensions,
      };
    }
    return { kind: 'builtin', canonicalSql: canonicalBase, arrayDimensions };
  }

  // Check time / timestamp / interval with optional (p) precision (0..6)
  const timeMatch =
    /^(timestamp|time|timestamptz|timetz|interval)(?:\(\s*(\d+)\s*\))?(?: (with|without) time zone)?$/.exec(
      normalized,
    );
  if (timeMatch && timeMatch[1]) {
    const base = timeMatch[1];
    const precStr = timeMatch[2];
    const tzClause = timeMatch[3];

    // `timestamptz` / `timetz` / `interval` cannot also have `with/without time zone`
    if (
      tzClause &&
      (base === 'timestamptz' || base === 'timetz' || base === 'interval')
    ) {
      throw makeError(`Unsupported or unsafe column type "${rawType}"`, {
        type: rawType,
      });
    }

    const fullKey = tzClause ? `${base} ${tzClause} time zone` : base;
    const canonical = TIME_PRECISION_TYPES[fullKey];
    if (!canonical) {
      throw makeError(`Unsupported or unsafe column type "${rawType}"`, {
        type: rawType,
      });
    }

    if (precStr !== undefined) {
      const prec = Number(precStr);
      if (!Number.isInteger(prec) || prec < 0 || prec > 6) {
        throw makeError(`Invalid time precision in "${rawType}"`, { type: rawType });
      }
      if (canonical === 'timestamp without time zone') {
        return {
          kind: 'builtin',
          canonicalSql: `timestamp(${prec}) without time zone`,
          arrayDimensions,
        };
      }
      if (canonical === 'timestamp with time zone') {
        return {
          kind: 'builtin',
          canonicalSql: `timestamp(${prec}) with time zone`,
          arrayDimensions,
        };
      }
      if (canonical === 'time without time zone') {
        return {
          kind: 'builtin',
          canonicalSql: `time(${prec}) without time zone`,
          arrayDimensions,
        };
      }
      if (canonical === 'time with time zone') {
        return {
          kind: 'builtin',
          canonicalSql: `time(${prec}) with time zone`,
          arrayDimensions,
        };
      }
      return {
        kind: 'builtin',
        canonicalSql: `interval(${prec})`,
        arrayDimensions,
      };
    }

    return { kind: 'builtin', canonicalSql: canonical, arrayDimensions };
  }

  throw makeError(`Unsupported or unsafe column type "${rawType}"`, { type: rawType });
}

export function renderParsedPgTypeSql(
  parsed: ParsedPgType,
  schemaName: string,
): RawBuilder<unknown> {
  const arraySuffix =
    parsed.arrayDimensions > 0 ? '[]'.repeat(parsed.arrayDimensions) : '';
  if (parsed.kind === 'enum') {
    return arraySuffix.length > 0
      ? sql`${sql.id(schemaName, parsed.enumName)}${sql.raw(arraySuffix)}`
      : sql.id(schemaName, parsed.enumName);
  }
  return sql.raw(`${parsed.canonicalSql}${arraySuffix}`);
}

export function renderSafeColumnTypeSql(
  rawType: string,
  schemaName: string,
  makeError: DdlValidationErrorFactory,
  knownEnumNames?: ReadonlySet<string>,
): RawBuilder<unknown> {
  const parsed = parseSafePgType(rawType, {
    knownEnumNames,
    allowBareEnumName: false,
    makeError,
  });
  return renderParsedPgTypeSql(parsed, schemaName);
}

// ---------------------------------------------------------------------------
// Column DEFAULT expression validator & safe renderer
// ---------------------------------------------------------------------------

export function extractNextvalSequenceName(
  defaultExpr: string | null | undefined,
): string | null {
  if (!defaultExpr) {
    return null;
  }
  const match = NEXTVAL_SEQUENCE_PATTERN.exec(defaultExpr.trim());
  return match?.[1] ?? null;
}

/**
 * Validates a PostgreSQL column `DEFAULT` expression and renders it using ONLY
 * safe Kysely fragments (`buildEscapedStringLiteralSql`, `sql.id`, allowlisted
 * literals/functions/casts). Rejects arbitrary SQL expressions.
 */
export function renderSafeColumnDefaultSql(
  defaultExpr: string,
  schemaName: string,
  knownEnumNames: ReadonlySet<string>,
  makeError: DdlValidationErrorFactory,
): RawBuilder<unknown> {
  const trimmed = defaultExpr.trim();
  if (trimmed.length === 0 || trimmed.includes('\0')) {
    throw makeError('Column default expression must be a non-empty string');
  }

  // 1. nextval('seq'::regclass)
  const seqName = extractNextvalSequenceName(trimmed);
  if (seqName) {
    const qualifiedSeqLiteral = buildEscapedStringLiteralSql(
      `"${schemaName}"."${seqName}"`,
    );
    return sql`nextval(${qualifiedSeqLiteral}::regclass)`;
  }

  // 2. ARRAY[]::<safe_type>[]
  const emptyArrayMatch = /^ARRAY\[\s*\]::(.+)$/i.exec(trimmed);
  if (emptyArrayMatch && emptyArrayMatch[1]) {
    const castType = parseSafePgType(emptyArrayMatch[1], {
      knownEnumNames,
      allowBareEnumName: true,
      makeError,
    });
    if (castType.arrayDimensions < 1) {
      throw makeError(`ARRAY[] default must cast to an array type: "${defaultExpr}"`);
    }
    return sql`ARRAY[]::${renderParsedPgTypeSql(castType, schemaName)}`;
  }

  // 3. Single-quoted string literal, optionally followed by ::type cast
  if (trimmed.startsWith("'")) {
    const parsedStr = readSingleQuotedLiteral(trimmed, 0, makeError);
    const literalSql = buildEscapedStringLiteralSql(parsedStr.value);
    const rest = trimmed.slice(parsedStr.endIndex).trim();
    if (rest.length === 0) {
      return literalSql;
    }
    const castType = parseOptionalCastSuffix(rest, knownEnumNames, makeError);
    return sql`${literalSql}::${renderParsedPgTypeSql(castType, schemaName)}`;
  }

  // 4. Split optional trailing ::cast on non-string defaults
  const { baseExpr, castType } = splitDefaultCast(trimmed, knownEnumNames, makeError);
  const unwrapped = unwrapSingleParens(baseExpr);
  const lower = unwrapped.toLowerCase().replace(/\s+/g, ' ');

  let valueSql: RawBuilder<unknown> | null = null;

  if (lower === 'null') {
    valueSql = sql`NULL`;
  } else if (lower === 'true') {
    valueSql = sql`TRUE`;
  } else if (lower === 'false') {
    valueSql = sql`FALSE`;
  } else if (NUMBER_LITERAL_PATTERN.test(unwrapped)) {
    valueSql = unwrapped.startsWith('-')
      ? sql`(${sql.raw(unwrapped)})`
      : sql.raw(unwrapped);
  } else {
    const safeFn = SAFE_ZERO_ARG_DEFAULTS[lower];
    if (safeFn) {
      valueSql = sql.raw(safeFn);
    }
  }

  if (!valueSql) {
    throw makeError(`Unsupported or unsafe column default expression "${defaultExpr}"`, {
      default: defaultExpr,
    });
  }

  if (castType) {
    return sql`${valueSql}::${renderParsedPgTypeSql(castType, schemaName)}`;
  }
  return valueSql;
}

/**
 * Validation-only wrapper for `validateReleaseSnapshot` (uses a placeholder schema name).
 */
export function validateSafeColumnDefault(
  defaultExpr: string,
  knownEnumNames: ReadonlySet<string>,
  makeError: DdlValidationErrorFactory,
): void {
  renderSafeColumnDefaultSql(defaultExpr, 'public', knownEnumNames, makeError);
}

// ---------------------------------------------------------------------------
// Partial Index WHERE predicate parser & safe renderer
// ---------------------------------------------------------------------------

type WhereToken =
  | { kind: 'ident'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: string }
  | { kind: 'op'; value: '=' | '<>' | '!=' | '<' | '<=' | '>' | '>=' | '::' }
  | { kind: 'punct'; value: '(' | ')' | '[' | ']' | ',' };

const WHERE_KEYWORDS = new Set([
  'AND',
  'OR',
  'NOT',
  'IS',
  'NULL',
  'TRUE',
  'FALSE',
  'IN',
  'DISTINCT',
  'FROM',
  'ANY',
  'ALL',
  'ARRAY',
]);

/**
 * Parses and safely renders a partial index `WHERE` predicate using ONLY Kysely
 * `sql.id(...)`, `buildEscapedStringLiteralSql(...)`, and fixed SQL operators/keywords.
 * Rejects semicolons, comments, function calls, subqueries, and arbitrary SQL.
 */
export function renderSafeIndexWhereSql(
  whereExpr: string,
  schemaName: string,
  options: {
    knownEnumNames: ReadonlySet<string>;
    allowedColumns?: ReadonlySet<string>;
    makeError: DdlValidationErrorFactory;
  },
): RawBuilder<unknown> {
  const { knownEnumNames, allowedColumns, makeError } = options;
  const trimmed = whereExpr.trim();
  if (trimmed.length === 0 || trimmed.includes('\0')) {
    throw makeError('Index WHERE predicate must be a non-empty string');
  }

  const tokens = tokenizeWherePredicate(trimmed, makeError);
  let pos = 0;

  const peek = (): WhereToken | undefined => tokens[pos];
  const consume = (): WhereToken => {
    const tok = tokens[pos];
    if (!tok) {
      throw makeError(`Unexpected end of index WHERE predicate "${whereExpr}"`);
    }
    pos += 1;
    return tok;
  };
  const matchKeyword = (kw: string): boolean => {
    const tok = peek();
    if (tok?.kind === 'ident' && tok.value.toUpperCase() === kw) {
      pos += 1;
      return true;
    }
    return false;
  };
  const expectPunct = (ch: '(' | ')' | '[' | ']' | ','): void => {
    const tok = consume();
    if (tok.kind !== 'punct' || tok.value !== ch) {
      throw makeError(`Expected "${ch}" in index WHERE predicate "${whereExpr}"`);
    }
  };

  const parseTypeCast = (): RawBuilder<unknown> => {
    // Collect tokens forming a PG type name (e.g. `text`, `character varying`, `timestamp with time zone`, `text[]`, `my_enum`)
    const parts: string[] = [];
    const first = consume();
    if (first.kind !== 'ident') {
      throw makeError(
        `Expected type name after "::" in index WHERE predicate "${whereExpr}"`,
      );
    }
    parts.push(first.value);

    // Handle multi-word PG types like `double precision`, `character varying`, `timestamp with time zone`, `bit varying`
    while (pos < tokens.length) {
      const next = peek();
      if (next?.kind === 'ident') {
        const nextUpper = next.value.toUpperCase();
        if (
          nextUpper === 'PRECISION' ||
          nextUpper === 'VARYING' ||
          nextUpper === 'WITH' ||
          nextUpper === 'WITHOUT' ||
          nextUpper === 'TIME' ||
          nextUpper === 'ZONE'
        ) {
          parts.push(consume().value);
          continue;
        }
      }
      break;
    }

    // Optional (n) or (p, s)
    if (peek()?.kind === 'punct' && peek()?.value === '(') {
      consume();
      const n1 = consume();
      if (n1.kind !== 'number') {
        throw makeError(`Invalid type modifier in index WHERE predicate "${whereExpr}"`);
      }
      if (peek()?.kind === 'punct' && peek()?.value === ',') {
        consume();
        const n2 = consume();
        if (n2.kind !== 'number') {
          throw makeError(
            `Invalid type modifier in index WHERE predicate "${whereExpr}"`,
          );
        }
        parts.push(`(${n1.value},${n2.value})`);
      } else {
        parts.push(`(${n1.value})`);
      }
      expectPunct(')');
    }

    // Optional [] array dimensions
    let arraySuffix = '';
    while (
      peek()?.kind === 'punct' &&
      peek()?.value === '[' &&
      tokens[pos + 1]?.kind === 'punct' &&
      tokens[pos + 1]?.value === ']'
    ) {
      consume();
      consume();
      arraySuffix += '[]';
    }

    const rawTypeName = `${parts.join(' ')}${arraySuffix}`;
    const parsed = parseSafePgType(rawTypeName, {
      knownEnumNames,
      allowBareEnumName: true,
      makeError,
    });
    return renderParsedPgTypeSql(parsed, schemaName);
  };

  const parsePrimary = (): RawBuilder<unknown> => {
    const tok = peek();
    if (!tok) {
      throw makeError(`Unexpected end of index WHERE predicate "${whereExpr}"`);
    }

    let node: RawBuilder<unknown>;

    if (tok.kind === 'punct' && tok.value === '(') {
      consume();
      const inner = parseOr();
      expectPunct(')');
      node = sql`(${inner})`;
    } else if (tok.kind === 'string') {
      consume();
      node = buildEscapedStringLiteralSql(tok.value);
    } else if (tok.kind === 'number') {
      consume();
      if (!NUMBER_LITERAL_PATTERN.test(tok.value)) {
        throw makeError(
          `Invalid numeric literal "${tok.value}" in index WHERE predicate`,
        );
      }
      node = sql.raw(tok.value);
    } else if (tok.kind === 'ident') {
      const upper = tok.value.toUpperCase();
      if (upper === 'TRUE') {
        consume();
        node = sql`TRUE`;
      } else if (upper === 'FALSE') {
        consume();
        node = sql`FALSE`;
      } else if (upper === 'NULL') {
        consume();
        node = sql`NULL`;
      } else if (WHERE_KEYWORDS.has(upper)) {
        throw makeError(
          `Unexpected keyword "${tok.value}" in index WHERE predicate "${whereExpr}"`,
        );
      } else {
        consume();
        // Reject function calls like `foo(...)`
        if (peek()?.kind === 'punct' && peek()?.value === '(') {
          throw makeError(
            `Function calls are not allowed in index WHERE predicate "${whereExpr}"`,
          );
        }
        if (!IDENTIFIER_PATTERN.test(tok.value)) {
          throw makeError(
            `Invalid column identifier "${tok.value}" in index WHERE predicate`,
          );
        }
        if (allowedColumns && !allowedColumns.has(tok.value)) {
          throw makeError(
            `Unknown column "${tok.value}" in index WHERE predicate "${whereExpr}"`,
            { column: tok.value },
          );
        }
        node = sql.id(tok.value);
      }
    } else {
      throw makeError(
        `Unexpected token "${tok.value}" in index WHERE predicate "${whereExpr}"`,
      );
    }

    // Optional chained ::type casts
    while (peek()?.kind === 'op' && peek()?.value === '::') {
      consume();
      const castSql = parseTypeCast();
      node = sql`${node}::${castSql}`;
    }

    return node;
  };

  const parseComparison = (): RawBuilder<unknown> => {
    const left = parsePrimary();

    // IS [NOT] NULL | TRUE | FALSE | DISTINCT FROM <primary>
    if (matchKeyword('IS')) {
      const negated = matchKeyword('NOT');
      if (matchKeyword('NULL')) {
        return negated ? sql`${left} IS NOT NULL` : sql`${left} IS NULL`;
      }
      if (matchKeyword('TRUE')) {
        return negated ? sql`${left} IS NOT TRUE` : sql`${left} IS TRUE`;
      }
      if (matchKeyword('FALSE')) {
        return negated ? sql`${left} IS NOT FALSE` : sql`${left} IS FALSE`;
      }
      if (matchKeyword('DISTINCT')) {
        if (!matchKeyword('FROM')) {
          throw makeError(`Expected "FROM" after "IS DISTINCT" in index WHERE predicate`);
        }
        const right = parsePrimary();
        return negated
          ? sql`${left} IS NOT DISTINCT FROM ${right}`
          : sql`${left} IS DISTINCT FROM ${right}`;
      }
      throw makeError(`Invalid IS predicate in index WHERE predicate "${whereExpr}"`);
    }

    // [NOT] IN (p1, p2, ...)
    const isNotIn =
      peek()?.kind === 'ident' &&
      peek()?.value.toUpperCase() === 'NOT' &&
      tokens[pos + 1]?.kind === 'ident' &&
      tokens[pos + 1]?.value.toUpperCase() === 'IN';
    if (isNotIn) {
      consume(); // NOT
      consume(); // IN
      expectPunct('(');
      const items: RawBuilder<unknown>[] = [parsePrimary()];
      while (peek()?.kind === 'punct' && peek()?.value === ',') {
        consume();
        items.push(parsePrimary());
      }
      expectPunct(')');
      return sql`${left} NOT IN (${sql.join(items, sql`, `)})`;
    }
    if (matchKeyword('IN')) {
      expectPunct('(');
      const items: RawBuilder<unknown>[] = [parsePrimary()];
      while (peek()?.kind === 'punct' && peek()?.value === ',') {
        consume();
        items.push(parsePrimary());
      }
      expectPunct(')');
      return sql`${left} IN (${sql.join(items, sql`, `)})`;
    }

    // Binary comparison operator: =, <>, !=, <, <=, >, >=
    const opTok = peek();
    if (opTok?.kind === 'op' && opTok.value !== '::') {
      consume();
      const opSql = renderComparisonOpSql(opTok.value);

      // Postgres pg_get_expr form: `col = ANY (ARRAY['a'::text, 'b'::text])`
      if (matchKeyword('ANY') || matchKeyword('ALL')) {
        const prevTok = tokens[pos - 1];
        const quantifier = (prevTok?.value ?? 'ANY').toUpperCase();
        const quantSql = quantifier === 'ANY' ? sql`ANY` : sql`ALL`;
        expectPunct('(');
        if (!matchKeyword('ARRAY')) {
          throw makeError(
            `Expected ARRAY[...] inside ${quantifier}(...) in index WHERE predicate`,
          );
        }
        expectPunct('[');
        const items: RawBuilder<unknown>[] = [parsePrimary()];
        while (peek()?.kind === 'punct' && peek()?.value === ',') {
          consume();
          items.push(parsePrimary());
        }
        expectPunct(']');
        let arrayNode: RawBuilder<unknown> = sql`ARRAY[${sql.join(items, sql`, `)}]`;
        while (peek()?.kind === 'op' && peek()?.value === '::') {
          consume();
          const castSql = parseTypeCast();
          arrayNode = sql`${arrayNode}::${castSql}`;
        }
        expectPunct(')');
        return sql`${left} ${opSql} ${quantSql} (${arrayNode})`;
      }

      const right = parsePrimary();
      return sql`${left} ${opSql} ${right}`;
    }

    return left;
  };

  const parseNot = (): RawBuilder<unknown> => {
    if (matchKeyword('NOT')) {
      return sql`NOT ${parseNot()}`;
    }
    return parseComparison();
  };

  const parseAnd = (): RawBuilder<unknown> => {
    let left = parseNot();
    while (matchKeyword('AND')) {
      const right = parseNot();
      left = sql`${left} AND ${right}`;
    }
    return left;
  };

  const parseOr = (): RawBuilder<unknown> => {
    let left = parseAnd();
    while (matchKeyword('OR')) {
      const right = parseAnd();
      left = sql`${left} OR ${right}`;
    }
    return left;
  };

  const result = parseOr();
  if (pos !== tokens.length) {
    throw makeError(
      `Unexpected trailing token "${tokens[pos]?.value ?? ''}" in index WHERE predicate "${whereExpr}"`,
    );
  }
  return result;
}

export function validateSafeIndexWhere(
  whereExpr: string,
  options: {
    knownEnumNames: ReadonlySet<string>;
    allowedColumns?: ReadonlySet<string>;
    makeError: DdlValidationErrorFactory;
  },
): void {
  renderSafeIndexWhereSql(whereExpr, 'public', options);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function renderComparisonOpSql(
  op: '=' | '<>' | '!=' | '<' | '<=' | '>' | '>=',
): RawBuilder<unknown> {
  switch (op) {
    case '=':
      return sql`=`;
    case '<>':
      return sql`<>`;
    case '!=':
      return sql`!=`;
    case '<':
      return sql`<`;
    case '<=':
      return sql`<=`;
    case '>':
      return sql`>`;
    case '>=':
      return sql`>=`;
  }
}

function readSingleQuotedLiteral(
  input: string,
  startIndex: number,
  makeError: DdlValidationErrorFactory,
): { value: string; endIndex: number } {
  let i = startIndex + 1;
  let value = '';
  while (i < input.length) {
    const ch = input.charAt(i);
    if (ch === "'") {
      if (input[i + 1] === "'") {
        value += "'";
        i += 2;
        continue;
      }
      return { value, endIndex: i + 1 };
    }
    value += ch;
    i += 1;
  }
  throw makeError('Unterminated string literal in SQL expression');
}

function parseOptionalCastSuffix(
  rest: string,
  knownEnumNames: ReadonlySet<string>,
  makeError: DdlValidationErrorFactory,
): ParsedPgType {
  if (!rest.startsWith('::')) {
    throw makeError(`Unexpected trailing content in default expression: "${rest}"`);
  }
  const typeText = rest.slice(2).trim();
  return parseSafePgType(typeText, {
    knownEnumNames,
    allowBareEnumName: true,
    makeError,
  });
}

function splitDefaultCast(
  expr: string,
  knownEnumNames: ReadonlySet<string>,
  makeError: DdlValidationErrorFactory,
): { baseExpr: string; castType: ParsedPgType | null } {
  const castIdx = expr.indexOf('::');
  if (castIdx === -1) {
    return { baseExpr: expr, castType: null };
  }
  const baseExpr = expr.slice(0, castIdx).trim();
  const typeText = expr.slice(castIdx + 2).trim();
  const castType = parseSafePgType(typeText, {
    knownEnumNames,
    allowBareEnumName: true,
    makeError,
  });
  return { baseExpr, castType };
}

function unwrapSingleParens(expr: string): string {
  let current = expr.trim();
  while (current.startsWith('(') && current.endsWith(')')) {
    // Only unwrap if the opening paren matches the final closing paren
    let depth = 0;
    let matchesEnd = true;
    for (let i = 0; i < current.length - 1; i += 1) {
      const ch = current.charAt(i);
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          matchesEnd = false;
          break;
        }
      }
    }
    if (!matchesEnd) {
      break;
    }
    current = current.slice(1, -1).trim();
  }
  return current;
}

function stripOptionalQuotes(ident: string): string {
  if (ident.startsWith('"') && ident.endsWith('"') && ident.length >= 2) {
    return ident.slice(1, -1);
  }
  return ident;
}

function tokenizeWherePredicate(
  input: string,
  makeError: DdlValidationErrorFactory,
): WhereToken[] {
  const tokens: WhereToken[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input.charAt(i);

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Reject SQL comments explicitly
    if ((ch === '-' && input[i + 1] === '-') || (ch === '/' && input[i + 1] === '*')) {
      throw makeError('SQL comments are not allowed in index WHERE predicate');
    }

    // Punctuation
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === ',') {
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }

    // Cast operator ::
    if (ch === ':' && input[i + 1] === ':') {
      tokens.push({ kind: 'op', value: '::' });
      i += 2;
      continue;
    }

    // Two-char comparison operators
    const two = input.slice(i, i + 2);
    if (two === '<>' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }

    // Single-char comparison operators
    if (ch === '=' || ch === '<' || ch === '>') {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      const parsed = readSingleQuotedLiteral(input, i, makeError);
      tokens.push({ kind: 'string', value: parsed.value });
      i = parsed.endIndex;
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      let j = i + 1;
      let ident = '';
      while (j < input.length && input.charAt(j) !== '"') {
        ident += input.charAt(j);
        j += 1;
      }
      if (j >= input.length || !IDENTIFIER_PATTERN.test(ident)) {
        throw makeError(`Invalid quoted identifier in index WHERE predicate "${input}"`);
      }
      tokens.push({ kind: 'ident', value: ident });
      i = j + 1;
      continue;
    }

    // Numeric literal (including optional leading '-' when not followed by '-')
    if (/\d/.test(ch) || (ch === '-' && /\d/.test(input.charAt(i + 1)))) {
      let j = ch === '-' ? i + 1 : i;
      while (j < input.length && /\d/.test(input.charAt(j))) {
        j += 1;
      }
      if (input.charAt(j) === '.' && /\d/.test(input.charAt(j + 1))) {
        j += 1;
        while (j < input.length && /\d/.test(input.charAt(j))) {
          j += 1;
        }
      }
      tokens.push({ kind: 'number', value: input.slice(i, j) });
      i = j;
      continue;
    }

    // Unquoted identifier / keyword
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i + 1;
      while (j < input.length && /[a-zA-Z0-9_]/.test(input.charAt(j))) {
        j += 1;
      }
      tokens.push({ kind: 'ident', value: input.slice(i, j) });
      i = j;
      continue;
    }

    throw makeError(`Disallowed character "${ch}" in index WHERE predicate "${input}"`);
  }

  return tokens;
}
