export const ERROR_CATALOG = {
  BAD_REQUEST: { status: 400, defaultMessage: 'Invalid request' },
  UNKNOWN_COLUMN: { status: 400, defaultMessage: 'Unknown column or relation' },
  INVALID_FILTER: { status: 400, defaultMessage: 'Invalid filter expression' },
  INVALID_CURSOR: {
    status: 400,
    defaultMessage: 'Invalid or tampered pagination cursor',
  },
  LIMIT_EXCEEDED: { status: 400, defaultMessage: 'Request exceeds server limits' },
  UNAUTHORIZED: { status: 401, defaultMessage: 'Authentication required' },
  FORBIDDEN: { status: 403, defaultMessage: 'Access forbidden' },
  READ_ONLY_VIEW: { status: 403, defaultMessage: 'Views are read-only' },
  RESERVED_TABLE: {
    status: 403,
    defaultMessage: 'Table name is reserved by the platform',
  },
  RESERVED_COLUMN: {
    status: 403,
    defaultMessage: 'Column or relationship is reserved by the platform',
  },
  INSUFFICIENT_DB_PRIVILEGES: {
    status: 403,
    defaultMessage: 'Database user lacks privileges for this schema operation',
  },
  NOT_FOUND: { status: 404, defaultMessage: 'Resource not found' },
  CONFLICT: { status: 409, defaultMessage: 'Record conflicts with an existing value' },
  VALIDATION_ERROR: { status: 422, defaultMessage: 'Data failed validation constraints' },
  RATE_LIMITED: { status: 429, defaultMessage: 'Too many requests' },
  UPSTREAM_ERROR: { status: 502, defaultMessage: 'Upstream automation target failed' },
  DATABASE_UNAVAILABLE: { status: 503, defaultMessage: 'Database is unavailable' },
  QUERY_TIMEOUT: { status: 504, defaultMessage: 'Database query timed out' },
  INTERNAL_ERROR: { status: 500, defaultMessage: 'Internal server error' },
} as const;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export interface ErrorCatalogEntry {
  readonly code: ErrorCode;
  readonly status: number;
  readonly defaultMessage: string;
  readonly whenSeen: string;
}

const ERROR_WHEN_SEEN: Readonly<Record<ErrorCode, string>> = {
  BAD_REQUEST:
    'Malformed JSON body, invalid query parameter syntax, invalid identifier, empty update payload, missing required collection delete filter, or invalid batch `$ref`.',
  UNKNOWN_COLUMN:
    'Query `select`, `sort`, `groupBy`, `aggregate`, `filter`, or write payload references a column/relation that does not exist or is concealed by column-level permissions.',
  INVALID_FILTER:
    'Query `filter` or `include.<relation>.filter` fails JSON filter AST parsing or uses an unsupported operator/operand type.',
  INVALID_CURSOR:
    'Keyset pagination `after` cursor is malformed, signed with a different `CURSOR_SECRET`, or does not match the current `table`/`sort` specification.',
  LIMIT_EXCEEDED:
    'Requested `limit`, `include.<relation>.limit`, `select` count, or relation nesting depth exceeds configured server limits (`MAX_PAGE_LIMIT`, `MAX_COLUMNS_PER_REQUEST`, `MAX_NESTING_DEPTH`).',
  UNAUTHORIZED:
    'Missing/invalid/expired Bearer JWT or API token when authenticating, invalid login credentials, or expired/revoked refresh token.',
  FORBIDDEN:
    'Authenticated caller is not permitted to access an account-kind-restricted endpoint (such as calling `/system/mcp` with a `"human"` user token instead of an `"ai"` user token).',
  READ_ONLY_VIEW:
    'Caller attempted a `POST`, `PATCH`, `DELETE`, or Schema Builder mutation against a PostgreSQL view.',
  RESERVED_TABLE:
    'Schema Builder request attempted to create, rename, or drop a reserved `system_*`, `system`, or `admin` table, or alter a non-extensible `system_*` table.',
  RESERVED_COLUMN:
    'Schema Builder request attempted to add, rename, alter, or drop a built-in column, virtual credential field, or built-in relationship on a `system_*` table.',
  INSUFFICIENT_DB_PRIVILEGES:
    'Connected PostgreSQL role lacks DDL privileges for the requested Schema Builder operation (PostgreSQL `42501`).',
  NOT_FOUND:
    'Target table, record, or constraint does not exist, OR caller lacks permission for the table/row/system route (concealed as 404 to prevent enumeration).',
  CONFLICT:
    'Unique constraint violation (`23505`), duplicate table/column/relationship name, non-empty table/column delete without `confirmDelete: true`, dependent DB objects, or lock/serialization contention.',
  VALIDATION_ERROR:
    'Foreign key violation (`23503`), `NOT NULL` violation (`23502`), check constraint failure (`23514`), invalid column value/default format, or post-write `checkFilter` policy failure.',
  RATE_LIMITED:
    'Too many attempts on a sensitive auth route (login, password reset, magic link, or open signup) from one IP or email within `AUTH_RATE_LIMIT_WINDOW_MS`; retry after the `Retry-After` header.',
  UPSTREAM_ERROR:
    'Synchronous automation endpoint (`POST /system/automations/:idOrSlug`) received a non-2xx HTTP status or network error from `target_url`.',
  DATABASE_UNAVAILABLE:
    'PostgreSQL connection failed or was terminated (`08xxx` / `57Pxx`), or `/system/health` could not reach the database.',
  QUERY_TIMEOUT:
    'Transaction exceeded `QUERY_TIMEOUT_MS` (`statement_timeout`, PostgreSQL `57014`).',
  INTERNAL_ERROR:
    'Unhandled server or unexpected database error that could not be mapped to a domain error code.',
};

export const ERROR_CATALOG_ENTRIES: readonly ErrorCatalogEntry[] = (
  Object.keys(ERROR_CATALOG) as ErrorCode[]
).map((code) => ({
  code,
  status: ERROR_CATALOG[code].status,
  defaultMessage: ERROR_CATALOG[code].defaultMessage,
  whenSeen: ERROR_WHEN_SEEN[code],
}));

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message?: string, details?: Record<string, unknown>) {
    const entry = ERROR_CATALOG[code];
    super(message ?? entry.defaultMessage);
    this.name = 'AppError';
    this.code = code;
    this.status = entry.status;
    this.details = details;
  }

  public toResponseBody(): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function mapDatabaseError(
  err: unknown,
  contextDetails?: Record<string, unknown>,
): AppError {
  if (err instanceof AppError) {
    if (contextDetails) {
      return new AppError(err.code, err.message, {
        ...contextDetails,
        ...err.details,
      });
    }
    return err;
  }

  if (isPostgresDatabaseError(err)) {
    const pgCode = err.code;
    const baseDetails: Record<string, unknown> = {
      ...contextDetails,
      ...(err.constraint ? { constraint: err.constraint } : {}),
      ...(err.column ? { column: err.column } : {}),
    };

    switch (pgCode) {
      case '23505':
        return new AppError(
          'CONFLICT',
          'Duplicate value violates unique constraint',
          baseDetails,
        );
      case '2BP01':
        return new AppError(
          'CONFLICT',
          'Cannot delete because other database objects depend on it',
          baseDetails,
        );
      case '42P07':
      case '42701':
      case '42710':
        return new AppError('CONFLICT', 'Schema object already exists', baseDetails);
      case '42501':
        return new AppError(
          'INSUFFICIENT_DB_PRIVILEGES',
          'Database user lacks privileges for this schema operation',
          baseDetails,
        );
      case '23503':
        return new AppError(
          'VALIDATION_ERROR',
          'Referenced record does not exist or is still referenced',
          baseDetails,
        );
      case '23502':
        return new AppError(
          'VALIDATION_ERROR',
          err.column
            ? `Column "${err.column}" cannot be null`
            : 'Required column cannot be null',
          baseDetails,
        );
      case '23514':
        return new AppError(
          'VALIDATION_ERROR',
          'Value violates table check constraint',
          baseDetails,
        );
      case '22P02':
      case '22P05':
      case '22001':
      case '22003':
      case '22007':
      case '22008':
      case '22021':
      case '42804':
      case '42846':
        return new AppError(
          'VALIDATION_ERROR',
          'Invalid value format or range for column type',
          baseDetails,
        );
      case '42830':
        return new AppError(
          'VALIDATION_ERROR',
          'Referenced column must have a primary key or unique constraint',
          baseDetails,
        );
      case '0A000':
        return new AppError(
          'CONFLICT',
          'Operation not supported because another database object (such as a view) depends on this column',
          baseDetails,
        );
      case '42704':
        return new AppError(
          'BAD_REQUEST',
          'Column type does not support B-tree indexing or unique constraints',
          baseDetails,
        );
      case '42P01':
      case '42703':
        return new AppError(
          'NOT_FOUND',
          pgCode === '42P01' ? 'Table not found' : 'Column not found',
          baseDetails,
        );
      case '54000':
        return new AppError(
          'VALIDATION_ERROR',
          'Existing values exceed Postgres index size limit',
          baseDetails,
        );
      case '55P03':
      case '40P01':
        return new AppError(
          'CONFLICT',
          'Table is busy with active queries; please retry',
          baseDetails,
        );
      case '57014':
        return new AppError(
          'QUERY_TIMEOUT',
          'Database query exceeded the maximum allowed execution time',
          contextDetails,
        );
      case '08000':
      case '08003':
      case '08006':
      case '57P01':
      case '57P03':
        return new AppError(
          'DATABASE_UNAVAILABLE',
          'Database connection failed',
          contextDetails,
        );
      default:
        break;
    }
  }

  return new AppError('INTERNAL_ERROR', 'Unexpected database error', contextDetails);
}

function isPostgresDatabaseError(err: unknown): err is PostgresErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
  );
}

export interface PostgresErrorLike {
  code: string;
  detail?: string;
  constraint?: string;
  column?: string;
  table?: string;
}

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}
