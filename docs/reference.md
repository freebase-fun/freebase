<!-- AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY. Run "pnpm docs:generate" to regenerate from source. -->

# API & Configuration Reference

Complete technical reference for **Backend-in-a-Box**, generated directly from the live TypeScript source code (`@baas/server` and `@baas/filters`).

## Table of Contents

1. [Interactive API Explorer & OpenAPI](#1-interactive-api-explorer--openapi)
2. [Filter Operators & Server Placeholders](#2-filter-operators--server-placeholders)
3. [Schema Builder Column Types & Relationship Actions](#3-schema-builder-column-types--relationship-actions)
4. [Environment Variables](#4-environment-variables)
5. [Error Codes](#5-error-codes)

---

## 1. Interactive API Explorer & OpenAPI

Every running server instance exposes both a live, permission-scoped OpenAPI 3.1.0 specification and a self-hosted MIT Scalar interactive API explorer:

- **`GET /system/docs`** — Self-hosted Scalar interactive API UI (`text/html; charset=utf-8`). Serves the local `@scalar/api-reference` standalone bundle from **`GET /system/docs/scalar.js`** with **zero** external CDN links, **zero** external proxy URLs (`proxyUrl` omitted so browser requests execute directly against your server), and telemetry disabled (`telemetry: false`). Includes a built-in Bearer token bar (accepting short-lived JWTs, `baas_...` API tokens, or external OIDC / SSO tokens) that re-fetches `/system/openapi.json` with `Authorization: Bearer <token>` (revealing caller-scoped tables and admin routes) and pre-populates `bearerAuth` for interactive Try-It requests.
- **`GET /system/openapi.json`** — Live OpenAPI 3.1.0 JSON document (`application/json`) generated from the introspected PostgreSQL catalog and filtered through `AccessGate` for the requesting caller. Unpermitted tables, views, columns, nested write relations, and administrative system routes are omitted automatically.
- Both endpoints are gated by the `openapi` system action (`AccessGate.authorizeSystemAction(actor, "openapi")`) and return `404 NOT_FOUND` when concealed by policy.

### Built-in `/system/*` Endpoints

| Category               | Method   | Path                                                    | Summary                                                                                                                                                                                    |
| ---------------------- | -------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| System Tables          | `GET`    | `/system/api_tokens`                                    | List system_api_tokens records                                                                                                                                                             |
| Auth                   | `POST`   | `/system/api_tokens`                                    | Mint a revocable baas_... API token for an AI or human user                                                                                                                                |
| System Tables          | `DELETE` | `/system/api_tokens`                                    | Delete system_api_tokens records matching filter                                                                                                                                           |
| System Tables          | `GET`    | `/system/api_tokens/{id}`                               | Get a single system_api_tokens record by ID                                                                                                                                                |
| System Tables          | `PATCH`  | `/system/api_tokens/{id}`                               | Update a system_api_tokens record by ID                                                                                                                                                    |
| System Tables          | `DELETE` | `/system/api_tokens/{id}`                               | Delete a system_api_tokens record by ID                                                                                                                                                    |
| System Tables          | `GET`    | `/system/emails`                                        | List system_emails records                                                                                                                                                                 |
| System Tables          | `DELETE` | `/system/emails`                                        | Delete system_emails records matching filter                                                                                                                                               |
| Outbound Email         | `POST`   | `/system/emails/send`                                   | Queue an email for background delivery                                                                                                                                                     |
| System Tables          | `GET`    | `/system/emails/{id}`                                   | Get a single system_emails record by ID                                                                                                                                                    |
| System Tables          | `DELETE` | `/system/emails/{id}`                                   | Delete a system_emails record by ID                                                                                                                                                        |
| System Tables          | `GET`    | `/system/files`                                         | List system_files records                                                                                                                                                                  |
| System Tables          | `DELETE` | `/system/files`                                         | Delete system_files records matching filter                                                                                                                                                |
| File Storage           | `POST`   | `/system/files/upload`                                  | Upload a file (multipart/form-data or raw binary stream)                                                                                                                                   |
| System Tables          | `GET`    | `/system/files/{id}`                                    | Get a single system_files record by ID                                                                                                                                                     |
| System Tables          | `PATCH`  | `/system/files/{id}`                                    | Update a system_files record by ID                                                                                                                                                         |
| System Tables          | `DELETE` | `/system/files/{id}`                                    | Delete a system_files record by ID                                                                                                                                                         |
| File Storage           | `GET`    | `/system/files/{id}/content`                            | Download or stream file bytes (supports ETag & Range)                                                                                                                                      |
| System Tables          | `GET`    | `/system/jobs`                                          | List system_jobs records                                                                                                                                                                   |
| System Tables          | `DELETE` | `/system/jobs`                                          | Delete system_jobs records matching filter                                                                                                                                                 |
| System Tables          | `GET`    | `/system/jobs/{id}`                                     | Get a single system_jobs record by ID                                                                                                                                                      |
| System Tables          | `DELETE` | `/system/jobs/{id}`                                     | Delete a system_jobs record by ID                                                                                                                                                          |
| Triggers & Automations | `POST`   | `/system/jobs/{id}/retry`                               | Replay a failed trigger delivery job immediately                                                                                                                                           |
| System Tables          | `GET`    | `/system/settings`                                      | Get global platform settings (WebSockets toggle)                                                                                                                                           |
| System Tables          | `PATCH`  | `/system/settings`                                      | Update global platform settings (WebSockets toggle)                                                                                                                                        |
| System Tables          | `GET`    | `/system/tables`                                        | List system_tables records                                                                                                                                                                 |
| System Tables          | `PATCH`  | `/system/tables`                                        | Update system_tables records matching filter                                                                                                                                               |
| System Tables          | `GET`    | `/system/tables/{id}`                                   | Get a single system_tables record by ID                                                                                                                                                    |
| System Tables          | `PATCH`  | `/system/tables/{id}`                                   | Update a system_tables record by ID                                                                                                                                                        |
| System Tables          | `GET`    | `/system/triggers`                                      | List system_triggers records                                                                                                                                                               |
| System Tables          | `POST`   | `/system/triggers`                                      | Create a system_triggers record                                                                                                                                                            |
| System Tables          | `PATCH`  | `/system/triggers`                                      | Update system_triggers records matching filter                                                                                                                                             |
| System Tables          | `DELETE` | `/system/triggers`                                      | Delete system_triggers records matching filter                                                                                                                                             |
| System Tables          | `GET`    | `/system/triggers/{id}`                                 | Get a single system_triggers record by ID                                                                                                                                                  |
| System Tables          | `PATCH`  | `/system/triggers/{id}`                                 | Update a system_triggers record by ID                                                                                                                                                      |
| System Tables          | `DELETE` | `/system/triggers/{id}`                                 | Delete a system_triggers record by ID                                                                                                                                                      |
| Platform               | `GET`    | `/system/health`                                        | Database and server health check                                                                                                                                                           |
| Platform               | `GET`    | `/system/openapi.json`                                  | Live OpenAPI 3.1.0 specification                                                                                                                                                           |
| Platform               | `GET`    | `/system/docs`                                          | Interactive API reference UI (self-hosted Scalar)                                                                                                                                          |
| Platform               | `POST`   | `/system/schema/refresh`                                | Re-introspect PostgreSQL schema and refresh routes/OpenAPI                                                                                                                                 |
| Schema Builder         | `GET`    | `/system/schema`                                        | Inspect live tables, columns, defaults, indexes, foreign keys, and relations                                                                                                               |
| Schema Builder         | `POST`   | `/system/schema/tables`                                 | Create a new user table with primary key, timestamps, and initial columns                                                                                                                  |
| Schema Builder         | `GET`    | `/system/schema/tables/{table}`                         | Inspect schema metadata for a single table or view                                                                                                                                         |
| Schema Builder         | `PATCH`  | `/system/schema/tables/{table}`                         | Rename an existing user table                                                                                                                                                              |
| Schema Builder         | `DELETE` | `/system/schema/tables/{table}`                         | Delete a user table with non-empty row-count guard                                                                                                                                         |
| Schema Builder         | `POST`   | `/system/schema/tables/{table}/columns`                 | Add a custom column to a user table or extensible system table (system_users, system_files, system_roles)                                                                                  |
| Schema Builder         | `PATCH`  | `/system/schema/tables/{table}/columns/{column}`        | Update a non-primary-key custom column on a user table or extensible system table (system_users, system_files, system_roles)                                                               |
| Schema Builder         | `DELETE` | `/system/schema/tables/{table}/columns/{column}`        | Delete a non-primary-key custom column from a user table or extensible system table (system_users, system_files, system_roles)                                                             |
| Schema Builder         | `POST`   | `/system/schema/relationships`                          | Create a many-to-one, many-to-many, or polymorphic relationship on user tables or extensible system tables (system_users, system_files, system_roles) with covering indexes                |
| Schema Builder         | `PATCH`  | `/system/schema/relationships/{table}/{constraintName}` | Update a foreign key onDelete rule or polymorphic allowedTables list in place                                                                                                              |
| Schema Builder         | `DELETE` | `/system/schema/relationships/{table}/{constraintName}` | Delete a custom foreign key or polymorphic relationship on a user table or extensible system table (system_users, system_files, system_roles) and optionally drop its underlying column(s) |
| Platform               | `POST`   | `/system/batch`                                         | Execute multiple writes atomically in one transaction with step output references                                                                                                          |
| Auth                   | `POST`   | `/system/login`                                         | Sign in with email/password, single-use magic link, or 60-second OAuth handoff code                                                                                                        |
| Auth                   | `POST`   | `/system/refresh`                                       | Rotate refresh token and issue a new access token                                                                                                                                          |
| Auth                   | `POST`   | `/system/logout`                                        | Revoke refresh token session                                                                                                                                                               |
| Auth                   | `POST`   | `/system/password_reset/request`                        | Request a password reset link by email                                                                                                                                                     |
| Auth                   | `POST`   | `/system/password_reset/confirm`                        | Reset password using a valid reset token                                                                                                                                                   |
| Auth                   | `POST`   | `/system/magic_link/request`                            | Request a single-use magic-link sign-in email                                                                                                                                              |
| Auth                   | `GET`    | `/system/oauth/{provider}`                              | Start Google or GitHub OAuth redirect sign-in                                                                                                                                              |
| Auth                   | `GET`    | `/system/oauth/{provider}/callback`                     | Complete Google or GitHub OAuth callback and redirect with 60s handoff code                                                                                                                |
| AI / MCP               | `POST`   | `/system/mcp`                                           | Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint for "ai" users                                                                                                          |
| Triggers & Automations | `POST`   | `/system/automations/{idOrSlug}`                        | Invoke an enabled endpoint automation trigger by ID or slug                                                                                                                                |

> **Asset helper route:** `GET /system/docs/scalar.js` serves the cached local `@scalar/api-reference` browser bundle (`application/javascript; charset=utf-8`) under the same `openapi` permission check as `GET /system/docs`.

### Dynamic Table & View CRUD Route Patterns

Every non-internal PostgreSQL table and view in `DATABASE_SCHEMA` is automatically mounted as REST endpoints:

| Target                        | Method                           | Path Pattern                         | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------- | -------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User table                    | `GET`                            | `/:table`                            | List rows (pagination, filtering, sorting, nested relational reads) or run grouped aggregations (`aggregate` / `groupBy`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| User table                    | `POST`                           | `/:table`                            | Create a record (supports transactional nested M2O, O2M, and M2M writes). Returns `201 Created`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| User table                    | `DELETE`                         | `/:table?filter=...`                 | Bulk-delete rows matching a required non-empty JSON `filter` expression. Returns `{ data, meta: { deleted_count } }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| User table (single-column PK) | `GET`                            | `/:table/:id`                        | Fetch one record by primary key with optional `select` and `include` nested projections.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| User table (single-column PK) | `PATCH`                          | `/:table/:id`                        | Partially update a record (and optional nested relations) in a single transaction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| User table (single-column PK) | `DELETE`                         | `/:table/:id`                        | Delete a single record by primary key and return the permitted deleted projection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| PostgreSQL view               | `GET`                            | `/:view`, `/:view/:id`               | Read-only collection and single-row queries (`POST`, `PATCH`, and `DELETE` return `403 READ_ONLY_VIEW`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Exposed system table          | `GET`, `POST`, `PATCH`, `DELETE` | `/system/:slug`, `/system/:slug/:id` | Same CRUD contract for exposed `system_*` tables (such as `/system/users`, `/system/roles`, `/system/policies`, `/system/user_roles`, `/system/files`, `/system/api_tokens`, `/system/triggers`, `/system/jobs`, `/system/emails`) when `ENABLE_SYSTEM_TABLES=true` (`system_files` creates go through `POST /system/files/upload`; `system_api_tokens` creates go through `POST /system/api_tokens`; `system_jobs` rows are created only by triggers and retried via `POST /system/jobs/:id/retry`; `system_emails` rows are queued via `POST /system/emails/send`). Internal tables (`system_sessions`, `system_password_resets`, `system_identities`, `system_auth_codes`, `system_relations`) are never exposed. |

### Collection Query Parameters (`GET /:table` & `GET /system/:slug`)

| Parameter   | Type      | Description                                                                          |
| ----------- | --------- | ------------------------------------------------------------------------------------ |
| `select`    | `string`  | Comma-separated scalar columns and nested relation paths (e.g. id,title,author.name) |
| `filter`    | `string`  | JSON-encoded filter expression (e.g. {"status":{"_equals":"published"}})             |
| `sort`      | `string`  | Comma-separated sort columns; prefix with "-" for DESC                               |
| `limit`     | `integer` | Maximum number of rows to return                                                     |
| `offset`    | `integer` | Row offset for offset pagination                                                     |
| `after`     | `string`  | Signed cursor bookmark from meta.next_cursor                                         |
| `include`   | `string`  | JSON-encoded per-relation query options (filter, sort, limit)                        |
| `count`     | `boolean` | Set to true to include meta.total_count in the response                              |
| `aggregate` | `string`  | JSON-encoded aggregate specification (count, sum, avg, min, max)                     |
| `groupBy`   | `string`  | Comma-separated columns for grouped aggregations                                     |

---

## 2. Filter Operators & Server Placeholders

The JSON filter AST (`@baas/filters`) is shared identically across REST `filter` / `include.<rel>.filter` query parameters, collection `DELETE ?filter=...` guards, `/system/batch` filter deletes, and `system_policies` row/check rules.

### Logical Operators

| Operator | Syntax                                    | Description                                                                                                                                                |
| -------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_and`   | `{ "_and": [ <filter>, <filter>, ... ] }` | Requires every child filter expression in the non-empty array to match (`AND`). Multiple keys in the same filter object also combine with implicit `_and`. |
| `_or`    | `{ "_or": [ <filter>, <filter>, ... ] }`  | Matches when at least one child filter expression in the non-empty array matches (`OR`).                                                                   |
| `_not`   | `{ "_not": <filter> }`                    | Negates the nested filter object (`NOT (...)`).                                                                                                            |

### Comparison Operators

| Operator               | Operand Type                      | SQL Semantics                                       | Example                                                                | Description                                                                                         |
| ---------------------- | --------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `_equals`              | `scalar \| "$ACTOR_ID" \| "$NOW"` | `= $1`                                              | `{ "status": { "_equals": "published" } }`                             | Exact equality comparison. Use `_isNull` rather than `null` to test SQL `NULL`.                     |
| `_notEquals`           | `scalar \| "$ACTOR_ID" \| "$NOW"` | `<> $1`                                             | `{ "status": { "_notEquals": "archived" } }`                           | Inequality comparison on non-null column values.                                                    |
| `_lessThan`            | `number \| string \| "$NOW"`      | `< $1`                                              | `{ "views": { "_lessThan": 100 } }`                                    | Strictly less than operand.                                                                         |
| `_lessThanOrEquals`    | `number \| string \| "$NOW"`      | `<= $1`                                             | `{ "published_at": { "_lessThanOrEquals": "$NOW" } }`                  | Less than or equal to operand.                                                                      |
| `_greaterThan`         | `number \| string \| "$NOW"`      | `> $1`                                              | `{ "score": { "_greaterThan": 50 } }`                                  | Strictly greater than operand.                                                                      |
| `_greaterThanOrEquals` | `number \| string \| "$NOW"`      | `>= $1`                                             | `{ "created_at": { "_greaterThanOrEquals": "2026-01-01T00:00:00Z" } }` | Greater than or equal to operand.                                                                   |
| `_in`                  | `array (max 5,000 items)`         | `IN ($1, $2, ...)`                                  | `{ "status": { "_in": ["draft", "published"] } }`                      | Matches when the column equals any value in the array (an empty array safely evaluates to `FALSE`). |
| `_notIn`               | `array (max 5,000 items)`         | `NOT IN ($1, $2, ...)`                              | `{ "role": { "_notIn": ["banned", "suspended"] } }`                    | Matches when the column does not match any value in the array (an empty array evaluates to `TRUE`). |
| `_isNull`              | `boolean`                         | `IS NULL / IS NOT NULL`                             | `{ "deleted_at": { "_isNull": true } }`                                | Checks whether the column is `NULL` (`true` -> `IS NULL`, `false` -> `IS NOT NULL`).                |
| `_isNotNull`           | `boolean`                         | `IS NOT NULL / IS NULL`                             | `{ "published_at": { "_isNotNull": true } }`                           | Checks whether the column is non-null (`true` -> `IS NOT NULL`, `false` -> `IS NULL`).              |
| `_contains`            | `string`                          | `LIKE '%' \|\| escaped($1) \|\| '%' ESCAPE '\'`     | `{ "title": { "_contains": "Postgres" } }`                             | Case-sensitive substring match with `%`, `_`, and `\` metacharacters escaped automatically.         |
| `_notContains`         | `string`                          | `NOT LIKE '%' \|\| escaped($1) \|\| '%' ESCAPE '\'` | `{ "title": { "_notContains": "WIP" } }`                               | Case-sensitive negative substring match with wildcard metacharacters escaped automatically.         |
| `_containsInsensitive` | `string`                          | `ILIKE '%' \|\| escaped($1) \|\| '%' ESCAPE '\'`    | `{ "email": { "_containsInsensitive": "@example.com" } }`              | Case-insensitive substring match (`ILIKE`) with wildcard metacharacters escaped automatically.      |
| `_startsWith`          | `string`                          | `LIKE escaped($1) \|\| '%' ESCAPE '\'`              | `{ "slug": { "_startsWith": "2026-" } }`                               | Case-sensitive prefix match with wildcard metacharacters escaped.                                   |
| `_endsWith`            | `string`                          | `LIKE '%' \|\| escaped($1) ESCAPE '\'`              | `{ "filename": { "_endsWith": ".pdf" } }`                              | Case-sensitive suffix match with wildcard metacharacters escaped.                                   |

### Relational & Polymorphic Filtering

- **Standard relations (`many-to-one`, `one-to-many`, `many-to-many`):** Nest a filter object under the relation name (for example, `{ "author": { "name": { "_equals": "Ada" } } }`). Compiled into permission-enforced `EXISTS (...)` subqueries up to `MAX_NESTING_DEPTH`.
- **Polymorphic relations (`polymorphic`):** Filter across allowed target tables or narrow by target table using the reserved `_table` discriminator key (for example, `{ "subject": { "_table": { "_equals": "posts" }, "title": { "_containsInsensitive": "launch" } } }`).

### Server-Side Filter Placeholders

| Placeholder | Resolved Value                                                                     | Anonymous / Edge Behavior                                                                                                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `$ACTOR_ID` | Authenticated `actor.userId` bound as a SQL parameter (`$1`).                      | Never interpolated into SQL text. When the caller is unauthenticated (`userId === null`), scalar comparisons safely evaluate to `FALSE` (never matching `IS NULL` rows) and `$ACTOR_ID` entries are stripped from `_in` / `_notIn` arrays. |
| `$NOW`      | Server UTC timestamp (`new Date().toISOString()`) bound as a SQL parameter (`$1`). | Evaluated consistently across the query execution so date/timestamp comparisons remain deterministic.                                                                                                                                      |

### `include` Nested Relation Modifiers

Pass a JSON object in `?include=...` keyed by relation name to filter, sort, or cap nested records (modifiers can also be nested inside deeper child relations):

| Modifier | Type                          | Example                                                             | Description                                                                                  |
| -------- | ----------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `filter` | `Filter JSON object`          | `{ "comments": { "filter": { "approved": { "_equals": true } } } }` | Applies a scoped filter expression to the nested relation without filtering out parent rows. |
| `sort`   | `string (comma-separated)`    | `{ "comments": { "sort": "-created_at,id" } }`                      | Orders nested relation records; prefix a column name with `-` for `DESC` ordering.           |
| `limit`  | `integer (0..MAX_PAGE_LIMIT)` | `{ "comments": { "limit": 5 } }`                                    | Caps how many nested rows come back per parent row.                                          |

---

## 3. Schema Builder Column Types & Relationship Actions

Runtime DDL endpoints under `/system/schema/*` execute inside serialized transactions, validate all identifiers against `/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`, and automatically refresh the live `SchemaRegistry` and OpenAPI document upon commit.

### Managed Column Types

| Column Type   | PostgreSQL DDL Type          | JSON / OpenAPI Type  | Special `defaultValue` Tokens | Description                                                                                          |
| ------------- | ---------------------------- | -------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `text`        | `TEXT`                       | `string`             | —                             | Variable-length UTF-8 text string.                                                                   |
| `integer`     | `INTEGER`                    | `integer`            | —                             | Signed 32-bit integer (-2,147,483,648 to 2,147,483,647).                                             |
| `bigint`      | `BIGINT`                     | `string (int8)`      | —                             | Signed 64-bit integer serialized as a JSON string so JavaScript clients never lose precision.        |
| `numeric`     | `NUMERIC`                    | `number`             | —                             | Arbitrary-precision exact decimal; accepts finite numbers or numeric strings in defaults and writes. |
| `boolean`     | `BOOLEAN`                    | `boolean`            | —                             | Logical true or false value.                                                                         |
| `uuid`        | `UUID`                       | `string (uuid)`      | `$UUID`                       | UUID identifier; setting defaultValue to "$UUID" compiles to PostgreSQL gen_random_uuid().           |
| `timestamptz` | `TIMESTAMPTZ`                | `string (date-time)` | `$NOW`                        | UTC ISO-8601 timestamp with time zone; setting defaultValue to "$NOW" compiles to PostgreSQL now().  |
| `date`        | `DATE`                       | `string (date)`      | `$NOW`                        | Calendar date (YYYY-MM-DD); setting defaultValue to "$NOW" compiles to PostgreSQL CURRENT_DATE.      |
| `jsonb`       | `JSONB`                      | `object`             | —                             | Structured binary JSON value (object, array, string, number, boolean, or null).                      |
| `enum`        | `ENUM (<table_column_enum>)` | `string (enum)`      | —                             | Managed PostgreSQL ENUM type created from a required non-empty enumValues string array.              |

### Table Primary Key & Timestamp Options (`POST /system/schema/tables`)

- **`primaryKey: "bigint"` (default):** Creates `id BIGSERIAL PRIMARY KEY` (returned as a JSON string to preserve 64-bit integer precision).
- **`primaryKey: "uuid"`:** Creates `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`.
- **`timestamps: true` (default `true`):** Appends `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` and `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

### Relationship Kinds (`POST /system/schema/relationships`)

| Kind           | Required Payload Fields                                                                                 | Database Objects Created                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `many-to-one`  | `kind`, `sourceTable`, `sourceColumn`, `targetTable` (optional: `targetColumn`, `nullable`, `onDelete`) | Adds `sourceColumn` (if not already present) with matching target type, `FOREIGN KEY` constraint, and covering B-tree index; exposes both M2O on `sourceTable` and reverse O2M on `targetTable`. |
| `many-to-many` | `kind`, `sourceTable`, `targetTable` (optional: `junctionTable`, `sourceColumn`, `targetColumn`)        | Creates the junction table with composite primary key, cascading foreign keys to both tables, and reverse covering index; exposes M2M relation on both tables.                                   |
| `polymorphic`  | `kind`, `name`, `sourceTable`, `allowedTables` (optional: `typeColumn`, `keyColumn`, `nullable`)        | Adds `<name>_table` (`TEXT` + `CHECK` constraint for `allowedTables`), `<name>_id` (`TEXT`), composite index, and registers polymorphic metadata in `system_relations`.                          |

### Foreign Key `onDelete` Actions

| Action        | PostgreSQL Clause       | Accepted on Create (`onDelete`) | Behavior                                                                                                                                                                                              |
| ------------- | ----------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restrict`    | `ON DELETE RESTRICT`    | Yes                             | Default for user-table relationships; prevents deleting a referenced row while child rows point to it (links to system_users, system_files, and system_roles default to set_null or cascade instead). |
| `cascade`     | `ON DELETE CASCADE`     | Yes                             | Automatically deletes referencing child rows when the parent row is deleted.                                                                                                                          |
| `set_null`    | `ON DELETE SET NULL`    | Yes                             | Sets the referencing foreign key column to NULL when the parent row is deleted (requires nullable: true).                                                                                             |
| `no_action`   | `ON DELETE NO ACTION`   | Introspection only              | Reported during schema introspection for existing PostgreSQL constraints using NO ACTION.                                                                                                             |
| `set_default` | `ON DELETE SET DEFAULT` | Introspection only              | Reported during schema introspection for existing PostgreSQL constraints using SET DEFAULT.                                                                                                           |

---

## 4. Environment Variables

All **64** configuration variables loaded by `loadServerConfig()` in `packages/server/src/config/server-config.ts` are listed below. Setting `NODE_ENV=production` activates strict startup checks rejecting missing, short (< 32 chars), or default placeholder secrets.

### HTTP Server

| Variable       | Default | Production Requirement                      | Description                                                                                                       |
| -------------- | ------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PORT`         | `3000`  | Optional                                    | TCP port that the Express HTTP server listens on.                                                                 |
| `CORS_ORIGINS` | `*`     | Optional (explicit origin list recommended) | Allowed CORS origins (`*` for wildcard without credentials, or comma-separated origins with credentials enabled). |
| `LOG_REQUESTS` | `true`  | Optional                                    | Enables structured request logging for incoming HTTP calls.                                                       |

### PostgreSQL Connection

| Variable                   | Default           | Production Requirement | Description                                                                                             |
| -------------------------- | ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`             | `None (required)` | Always required        | PostgreSQL 14+ connection string (`postgres://user:pass@host:port/db`).                                 |
| `DATABASE_SCHEMA`          | `public`          | Optional               | PostgreSQL schema introspected for dynamic CRUD routes, OpenAPI generation, and Schema Builder DDL.     |
| `DATABASE_SSL`             | `false`           | Optional               | Enables TLS/SSL for PostgreSQL connection pool sockets.                                                 |
| `DATABASE_SSL_CA`          | `Unset`           | Optional               | Filesystem path to a PEM CA certificate bundle verified when `DATABASE_SSL=true`.                       |
| `DATABASE_POOL_MAX`        | `20`              | Optional               | Maximum concurrent clients held in the PostgreSQL connection pool.                                      |
| `DATABASE_IDLE_TIMEOUT_MS` | `30000`           | Optional               | Milliseconds an idle PostgreSQL client stays open in the pool before closing.                           |
| `QUERY_TIMEOUT_MS`         | `10000`           | Optional               | Per-transaction PostgreSQL `statement_timeout` in milliseconds before failing with `504 QUERY_TIMEOUT`. |
| `STARTUP_MAX_RETRIES`      | `5`               | Optional               | Maximum PostgreSQL connection retry attempts during initial startup.                                    |
| `STARTUP_RETRY_DELAY_MS`   | `500`             | Optional               | Delay in milliseconds between initial PostgreSQL startup retry attempts.                                |

### API Limits & Signed Pagination

| Variable                  | Default                                  | Production Requirement                                         | Description                                                                                               |
| ------------------------- | ---------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `CURSOR_SECRET`           | `dev-cursor-secret-change-in-production` | Required (32+ chars, non-placeholder) when NODE_ENV=production | HMAC-SHA256 secret used to sign and tamper-check keyset pagination `after` cursors.                       |
| `DEFAULT_PAGE_LIMIT`      | `100`                                    | Optional                                                       | Default row count returned by collection `GET` endpoints when `limit` is omitted.                         |
| `MAX_PAGE_LIMIT`          | `1000`                                   | Optional                                                       | Upper bound for `limit` and nested `include.<relation>.limit` before rejecting with `400 LIMIT_EXCEEDED`. |
| `MAX_NESTING_DEPTH`       | `5`                                      | Optional                                                       | Maximum relation traversal depth permitted in `select`, `filter`, `include`, and nested writes.           |
| `MAX_COLUMNS_PER_REQUEST` | `100`                                    | Optional                                                       | Maximum total scalar and nested selections allowed in `select`.                                           |

### Auth, JWT & Bootstrap

| Variable                     | Default                               | Production Requirement                                                                                              | Description                                                                                                                                 |
| ---------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ENABLE_SYSTEM_TABLES`       | `true`                                | Optional                                                                                                            | Bootstraps `system_*` tables and enables built-in authentication, session, and RBAC routes.                                                 |
| `BOOTSTRAP_OPEN_ACCESS`      | `false`                               | Optional (keep false in production)                                                                                 | Permits unauthenticated CRUD on user tables for local prototyping while keeping `system_*` and schema management gated.                     |
| `JWT_SECRET`                 | `dev-jwt-secret-change-in-production` | Required (32+ chars, non-placeholder) when NODE_ENV=production and ENABLE_SYSTEM_TABLES=true (or JWT_SECRET is set) | HMAC-SHA256 secret used to sign and verify Bearer JWT access tokens.                                                                        |
| `ACCESS_TOKEN_TTL_SECONDS`   | `900`                                 | Optional                                                                                                            | Lifetime in seconds for issued Bearer JWT access tokens (15 minutes).                                                                       |
| `REFRESH_TOKEN_TTL_SECONDS`  | `2592000`                             | Optional                                                                                                            | Lifetime in seconds for rotating refresh token sessions (30 days).                                                                          |
| `PASSWORD_RESET_TTL_SECONDS` | `3600`                                | Optional                                                                                                            | Lifetime in seconds for one-time password reset tokens (1 hour).                                                                            |
| `MAGIC_LINK_TTL_SECONDS`     | `900`                                 | Optional                                                                                                            | Lifetime in seconds for single-use magic-link sign-in tokens (15 minutes).                                                                  |
| `AUTH_SIGNUP_MODE`           | `invite_only`                         | Optional                                                                                                            | Controls whether unknown users on magic-link, social, and external OIDC sign-in are rejected (`invite_only`) or auto-registered (`open`).   |
| `AUTH_DEFAULT_ROLE`          | `Unset`                               | Optional                                                                                                            | Optional role name in `system_roles` automatically assigned when `AUTH_SIGNUP_MODE=open` creates a new user.                                |
| `AUTH_REDIRECT_URLS`         | `Unset`                               | Required when Google or GitHub OAuth is enabled                                                                     | Comma-separated allowlist of frontend callback URLs permitted for OAuth redirects and `redirect_to` overrides.                              |
| `AUTH_EXTERNAL_ISSUERS`      | `Unset`                               | Must use https:// when set and NODE_ENV=production                                                                  | Comma-separated trusted external OIDC / JWKS issuer URLs (Clerk, Auth0, Okta, Microsoft Entra, Google Workspace) accepted as Bearer tokens. |
| `AUTH_EXTERNAL_AUDIENCE`     | `Unset`                               | Optional (recommended for enterprise OIDC providers)                                                                | Optional comma-separated expected `aud` claim values required when verifying external OIDC Bearer tokens.                                   |
| `GOOGLE_CLIENT_ID`           | `Unset`                               | Paired with GOOGLE_CLIENT_SECRET when Google OAuth is enabled                                                       | OAuth 2.0 client ID enabling `GET /system/oauth/google` redirect sign-in.                                                                   |
| `GOOGLE_CLIENT_SECRET`       | `Unset`                               | Paired with GOOGLE_CLIENT_ID when Google OAuth is enabled                                                           | OAuth 2.0 client secret used during the Google authorization-code exchange.                                                                 |
| `GITHUB_CLIENT_ID`           | `Unset`                               | Paired with GITHUB_CLIENT_SECRET when GitHub OAuth is enabled                                                       | OAuth app client ID enabling `GET /system/oauth/github` redirect sign-in.                                                                   |
| `GITHUB_CLIENT_SECRET`       | `Unset`                               | Paired with GITHUB_CLIENT_ID when GitHub OAuth is enabled                                                           | OAuth app client secret used during the GitHub authorization-code exchange.                                                                 |
| `ADMIN_EMAIL`                | `Unset`                               | Optional                                                                                                            | Email address for seeding an initial admin user on boot when paired with `ADMIN_PASSWORD`.                                                  |
| `ADMIN_PASSWORD`             | `Unset`                               | Must not use default placeholder password when NODE_ENV=production                                                  | Plaintext password hashed at boot when seeding the initial `ADMIN_EMAIL` administrator.                                                     |

### Outbound Email

| Variable                  | Default                                | Production Requirement                                | Description                                                                                 |
| ------------------------- | -------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `EMAIL_TRANSPORT`         | `log`                                  | Optional (`resend`, `smtp`, or `webhook` recommended) | Outbound email transport mode (`log`, `resend`, `smtp`, or `webhook`).                      |
| `EMAIL_FROM`              | `noreply@localhost`                    | Optional                                              | Sender `From` address used on password reset, magic-link sign-in, and transactional emails. |
| `EMAIL_API_KEY`           | `Unset`                                | Required when EMAIL_TRANSPORT=resend                  | API key for the active cloud HTTPS email provider (required when `EMAIL_TRANSPORT=resend`). |
| `PASSWORD_RESET_URL_BASE` | `http://localhost:3000/reset-password` | Optional                                              | Base URL used to construct password reset links (`?token=<token>`).                         |
| `MAGIC_LINK_URL_BASE`     | `http://localhost:3000/login`          | Optional                                              | Default frontend URL used to construct magic-link sign-in links (`?token=<token>`).         |
| `SMTP_HOST`               | `Unset`                                | Required when EMAIL_TRANSPORT=smtp                    | SMTP relay hostname used when `EMAIL_TRANSPORT=smtp`.                                       |
| `SMTP_PORT`               | `587`                                  | Optional                                              | SMTP relay port used when `EMAIL_TRANSPORT=smtp`.                                           |
| `SMTP_SECURE`             | `false`                                | Optional                                              | Enables implicit TLS (`SMTPS`) when connecting to `SMTP_HOST`.                              |
| `SMTP_USER`               | `Unset`                                | Optional                                              | Optional username for SMTP server authentication.                                           |
| `SMTP_PASS`               | `Unset`                                | Optional                                              | Optional password for SMTP server authentication.                                           |
| `EMAIL_WEBHOOK_URL`       | `Unset`                                | Required when EMAIL_TRANSPORT=webhook                 | HTTP(S) endpoint receiving JSON email payloads when `EMAIL_TRANSPORT=webhook`.              |

### File Storage

| Variable                 | Default     | Production Requirement                                        | Description                                                                                           |
| ------------------------ | ----------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`         | `local`     | Optional (`s3` recommended for multi-node or ephemeral hosts) | Object storage backend used for `system_files` uploads and downloads (`local` or `s3`).               |
| `STORAGE_LOCAL_DIR`      | `./storage` | Optional                                                      | Filesystem directory storing uploaded objects when `STORAGE_DRIVER=local`.                            |
| `STORAGE_MAX_FILE_BYTES` | `52428800`  | Optional                                                      | Maximum upload size in bytes enforced while streaming (`52428800` = 50 MB; `0` means unlimited).      |
| `S3_BUCKET`              | `Unset`     | Required when STORAGE_DRIVER=s3                               | Target S3 (or S3-compatible) bucket name when `STORAGE_DRIVER=s3`.                                    |
| `S3_REGION`              | `us-east-1` | Optional                                                      | AWS Signature V4 region (such as `us-east-1` or `auto` for Cloudflare R2) when `STORAGE_DRIVER=s3`.   |
| `S3_ENDPOINT`            | `Unset`     | Optional                                                      | Custom S3-compatible endpoint URL for Cloudflare R2, MinIO, Tigris, or Supabase Storage.              |
| `S3_ACCESS_KEY_ID`       | `Unset`     | Required when STORAGE_DRIVER=s3                               | AWS Signature V4 access key ID used to sign S3 `PUT`, `GET`, and `DELETE` requests.                   |
| `S3_SECRET_ACCESS_KEY`   | `Unset`     | Required when STORAGE_DRIVER=s3                               | AWS Signature V4 secret access key used to sign S3 `PUT`, `GET`, and `DELETE` requests.               |
| `S3_FORCE_PATH_STYLE`    | `false`     | Optional                                                      | Forces `<endpoint>/<bucket>/<key>` path-style addressing instead of virtual-hosted bucket subdomains. |

### WebSockets

| Variable                                      | Default | Production Requirement | Description                                                                                                 |
| --------------------------------------------- | ------- | ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| `WEBSOCKETS_MAX_CONNECTIONS`                  | `1000`  | Optional               | Maximum concurrent open WebSocket connections on `/system/websockets` before rejecting upgrades with `503`. |
| `WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION` | `50`    | Optional               | Maximum active table subscriptions permitted on a single WebSocket connection (`LIMIT_EXCEEDED` when full). |
| `WEBSOCKETS_HEARTBEAT_MS`                     | `30000` | Optional               | Interval in milliseconds between server WebSocket heartbeat pings; unresponsive peers are terminated.       |

### Triggers & Automations

| Variable                    | Default                   | Production Requirement | Description                                                                                                                                                                                                           |
| --------------------------- | ------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BAAS_PUBLIC_URL`           | `http://localhost:<PORT>` | Optional               | Base URL sent in outbound trigger `auth.baas_url` payloads, used to build `${BAAS_PUBLIC_URL}/system/oauth/:provider/callback` redirect URIs and `Secure` OAuth state cookies (`http://localhost:<PORT>` when unset). |
| `TRIGGERS_WORKER_ENABLED`   | `true`                    | Optional               | Starts the background PostgreSQL trigger delivery and cron scheduler loop on server boot.                                                                                                                             |
| `TRIGGERS_POLL_INTERVAL_MS` | `1000`                    | Optional               | Poll interval in milliseconds for due trigger retries, stale locks, and cron ticks.                                                                                                                                   |
| `TRIGGERS_CONCURRENCY`      | `5`                       | Optional               | Maximum concurrent outbound HTTP trigger deliveries per server process.                                                                                                                                               |
| `TRIGGERS_STALE_LOCK_MS`    | `60000`                   | Optional               | Milliseconds before a `"running"` job in `system_jobs` from a crashed process is reclaimed.                                                                                                                           |
| `TRIGGERS_MAX_CHAIN_DEPTH`  | `3`                       | Optional               | Maximum nested trigger-to-trigger callback depth before suppressing downstream triggers.                                                                                                                              |

---

## 5. Error Codes

Every error response uses a consistent JSON envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Column \"title\" cannot be null",
    "details": {
      "column": "title"
    }
  }
}
```

| Error Code                   | HTTP Status | Default Message                                          | When Callers See It                                                                                                                                                                                   |
| ---------------------------- | ----------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BAD_REQUEST`                | `400`       | Invalid request                                          | Malformed JSON body, invalid query parameter syntax, invalid identifier, empty update payload, missing required collection delete filter, or invalid batch `$ref`.                                    |
| `UNKNOWN_COLUMN`             | `400`       | Unknown column or relation                               | Query `select`, `sort`, `groupBy`, `aggregate`, `filter`, or write payload references a column/relation that does not exist or is concealed by column-level permissions.                              |
| `INVALID_FILTER`             | `400`       | Invalid filter expression                                | Query `filter` or `include.<relation>.filter` fails JSON filter AST parsing or uses an unsupported operator/operand type.                                                                             |
| `INVALID_CURSOR`             | `400`       | Invalid or tampered pagination cursor                    | Keyset pagination `after` cursor is malformed, signed with a different `CURSOR_SECRET`, or does not match the current `table`/`sort` specification.                                                   |
| `LIMIT_EXCEEDED`             | `400`       | Request exceeds server limits                            | Requested `limit`, `include.<relation>.limit`, `select` count, or relation nesting depth exceeds configured server limits (`MAX_PAGE_LIMIT`, `MAX_COLUMNS_PER_REQUEST`, `MAX_NESTING_DEPTH`).         |
| `UNAUTHORIZED`               | `401`       | Authentication required                                  | Missing/invalid/expired Bearer JWT or API token when authenticating, invalid login credentials, or expired/revoked refresh token.                                                                     |
| `FORBIDDEN`                  | `403`       | Access forbidden                                         | Authenticated caller is not permitted to access an account-kind-restricted endpoint (such as calling `/system/mcp` with a `"human"` user token instead of an `"ai"` user token).                      |
| `READ_ONLY_VIEW`             | `403`       | Views are read-only                                      | Caller attempted a `POST`, `PATCH`, `DELETE`, or Schema Builder mutation against a PostgreSQL view.                                                                                                   |
| `RESERVED_TABLE`             | `403`       | Table name is reserved by the platform                   | Schema Builder request attempted to create, rename, or drop a reserved `system_*`, `system`, or `admin` table, or alter a non-extensible `system_*` table.                                            |
| `RESERVED_COLUMN`            | `403`       | Column or relationship is reserved by the platform       | Schema Builder request attempted to add, rename, alter, or drop a built-in column, virtual credential field, or built-in relationship on a `system_*` table.                                          |
| `INSUFFICIENT_DB_PRIVILEGES` | `403`       | Database user lacks privileges for this schema operation | Connected PostgreSQL role lacks DDL privileges for the requested Schema Builder operation (PostgreSQL `42501`).                                                                                       |
| `NOT_FOUND`                  | `404`       | Resource not found                                       | Target table, record, or constraint does not exist, OR caller lacks permission for the table/row/system route (concealed as 404 to prevent enumeration).                                              |
| `CONFLICT`                   | `409`       | Record conflicts with an existing value                  | Unique constraint violation (`23505`), duplicate table/column/relationship name, non-empty table/column delete without `confirmDelete: true`, dependent DB objects, or lock/serialization contention. |
| `VALIDATION_ERROR`           | `422`       | Data failed validation constraints                       | Foreign key violation (`23503`), `NOT NULL` violation (`23502`), check constraint failure (`23514`), invalid column value/default format, or post-write `checkFilter` policy failure.                 |
| `UPSTREAM_ERROR`             | `502`       | Upstream automation target failed                        | Synchronous automation endpoint (`POST /system/automations/:idOrSlug`) received a non-2xx HTTP status or network error from `target_url`.                                                             |
| `DATABASE_UNAVAILABLE`       | `503`       | Database is unavailable                                  | PostgreSQL connection failed or was terminated (`08xxx` / `57Pxx`), or `/system/health` could not reach the database.                                                                                 |
| `QUERY_TIMEOUT`              | `504`       | Database query timed out                                 | Transaction exceeded `QUERY_TIMEOUT_MS` (`statement_timeout`, PostgreSQL `57014`).                                                                                                                    |
| `INTERNAL_ERROR`             | `500`       | Internal server error                                    | Unhandled server or unexpected database error that could not be mapped to a domain error code.                                                                                                        |
