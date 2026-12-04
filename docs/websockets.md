# WebSockets

Push live row changes (`create`, `update`, `delete`) over a single WebSocket connection — filtered per subscriber by the **exact same** `read` policies, row filters, and column masks used on HTTP.

No Postgres triggers, no `LISTEN/NOTIFY`, and no Redis. Global and per-table switches live as plain rows in `system_settings` and `system_tables` — flip them live over HTTP with zero restarts, and tables with no active listeners cost nothing on writes.

```text
Write Commits (REST / Batch / MCP / Files) → onAfterWrite → Subscription Hub → Live Read Policy & Mask → ws://<host>/system/websockets
```

---

## How It Works

1. **Two gates on every subscription:** A client can subscribe to a table only when:
   - **Admin gate:** `system_settings.websockets_enabled` is `true` **and** `system_tables.websockets_enabled` is `true` for that table.
   - **Policy gate:** The caller's live `read` policies allow reading that table.
   - Failing either gate returns `NOT_FOUND` — never leaking whether a private or disabled table exists.
2. **Server-side pub/sub on committed writes:** Every write through the server (`POST`, `PATCH`, `DELETE`, nested writes, `POST /system/batch`, `POST /system/mcp`, `POST /system/files/upload`) fires `onAfterWrite` after Postgres commits. Unwatched tables skip out immediately in memory.
3. **Per-subscriber row & column filtering:** Before pushing an event, the server evaluates the subscriber's live `read` policy (`rowFilter` + per-rule column masks) and optional subscription `filter`. Disallowed columns are stripped (or masked to `null` when allowed by another rule on the same table, matching `GET`).
4. **Instant cutoff:** Flipping `websockets_enabled` off (globally or on a table), suspending a user, revoking an API token, or removing `read` access cuts off affected subscriptions immediately.

---

## Database Schema (`system_settings` & `system_tables`)

When `ENABLE_SYSTEM_TABLES=true` (default), the server bootstraps two tables in `DATABASE_SCHEMA`:

### 1. `system_settings` (Global Singleton)

```sql
CREATE TABLE IF NOT EXISTS system_settings (
  id                 boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  websockets_enabled boolean NOT NULL DEFAULT true
);
```

- Seeded automatically with `{ id: true, websockets_enabled: true }` on boot.
- `id` is an internal singleton constraint and is omitted from HTTP responses.

### 2. `system_tables` (Auto-Synced Table Metadata)

```sql
CREATE TABLE IF NOT EXISTS system_tables (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL UNIQUE,
  websockets_enabled boolean NOT NULL DEFAULT false
);
```

- **What gets synced:** Every writable table in `DATABASE_SCHEMA` — all user tables plus synced exposed `system_*` tables (`system_users`, `system_roles`, `system_policies`, `system_role_policies`, `system_user_roles`, `system_user_policies`, `system_api_tokens`, `system_files`, `system_triggers`). Read-only Postgres views, internal tables (`system_sessions`, `system_password_resets`, `system_identities`, `system_auth_codes`, `system_relations`), and non-synced system tables (`system_settings`, `system_tables`, `system_jobs`, `system_emails`) are excluded.
- **When it syncs:** Automatically on server boot, after any Schema Builder table create/rename/drop (`/system/schema/tables/*`), and on `POST /system/schema/refresh`:
  - **New table discovered:** Inserts `{ name, websockets_enabled: false }`.
  - **Table renamed via Schema Builder:** Updates `system_tables.name` in the same operation, keeping `id` and `websockets_enabled` intact.
  - **Table dropped:** Deletes stale rows not present in Postgres.
- **Surfaced in `GET /system/schema`:** Each table entry in `GET /system/schema` includes `"websocketsEnabled": boolean`.

---

## Admin HTTP API (`/system/settings` & `/system/tables`)

Both routes go through the normal `AccessGate` (`system_settings` and `system_tables` default to admin-only; non-admins receive `404 NOT_FOUND`).

### Global Switch: `/system/settings`

#### `GET /system/settings`

```bash
curl -s http://localhost:3000/system/settings \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

```json
{
  "data": {
    "websockets_enabled": true
  }
}
```

#### `PATCH /system/settings`

```bash
curl -s -X PATCH http://localhost:3000/system/settings \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"websockets_enabled": false}'
```

```json
{
  "data": {
    "websockets_enabled": false
  }
}
```

- Flipping `websockets_enabled` to `false` immediately unsubscribes all active WebSocket subscriptions (`reason: "websockets_disabled"`) while preserving every table's `system_tables.websockets_enabled` value in Postgres.
- `POST /system/settings` and `DELETE /system/settings` return `400 BAD_REQUEST` (singleton row is server-managed).

---

### Per-Table Toggles: `/system/tables`

Treated as plain table data — filter and sort like any other table, and update one, several, or all matching tables via `?filter=` (or a single row by `:id`).

#### `GET /system/tables`

Supports standard `filter`, `sort`, `select`, `limit`, `offset`, `after`, and `count` parameters.

```bash
curl -s "http://localhost:3000/system/tables?sort=name" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

```json
{
  "data": [
    {
      "id": "a1b2c3d4-1111-4000-8000-000000000001",
      "name": "invoices",
      "websockets_enabled": false
    },
    {
      "id": "e5f6a7b8-2222-4000-8000-000000000002",
      "name": "messages",
      "websockets_enabled": true
    }
  ]
}
```

#### `PATCH /system/tables?filter=...` (One, Several, or All Tables)

Requires a `filter` query parameter (matching `DELETE /:table?filter=...` safety rules so an omitted filter never mutates every row by accident). Returns `200` with `{ "data": [ ...updatedRows ] }`.

**Enable one table:**

```bash
curl -s -X PATCH 'http://localhost:3000/system/tables?filter={"name":{"_equals":"messages"}}' \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"websockets_enabled": true}'
```

**Enable several tables at once:**

```bash
curl -s -X PATCH 'http://localhost:3000/system/tables?filter={"name":{"_in":["messages","tasks"]}}' \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"websockets_enabled": true}'
```

**Enable all user tables (excluding `system_*`):**

```bash
curl -s -X PATCH 'http://localhost:3000/system/tables?filter={"_not":{"name":{"_startsWith":"system_"}}}' \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"websockets_enabled": true}'
```

**Update one table by ID (`PATCH /system/tables/:id`):**

```bash
curl -s -X PATCH http://localhost:3000/system/tables/e5f6a7b8-2222-4000-8000-000000000002 \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"websockets_enabled": false}'
```

- **Integrity guardrails:**
  - `name` and `id` are read-only (`422 VALIDATION_ERROR` if included in `PATCH` body).
  - Direct `POST /system/tables` and `DELETE /system/tables*` return `400 BAD_REQUEST` (tables are created and dropped through `/system/schema/tables/*` or SQL migrations).
  - Any table flipped from `true` → `false` immediately unsubscribes active listeners on that table (`reason: "table_disabled"`).

---

## WebSocket API (`ws://<host>/system/websockets`)

Connect over `ws://` (or `wss://` behind TLS) on the same port as the HTTP server. If `CORS_ORIGINS` is set to an explicit list, browser `Origin` headers on the upgrade request are checked against `CORS_ORIGINS` (`403` if disallowed). Exceeding `WEBSOCKETS_MAX_CONNECTIONS` rejects the upgrade with `503`.

Connections start **anonymous** (governed by the `"public"` role, if any) until the client sends an `auth` message (or passes `Authorization: Bearer <token>` on the upgrade request for non-browser clients).

### Client → Server Messages

#### 1. `auth` — Authenticate or Refresh Token

Accepts the same 15-minute JWT access tokens, `freebase_...` API tokens, and external OIDC / SSO Bearer tokens (`AUTH_EXTERNAL_ISSUERS`) used on HTTP. Resend `auth` with a fresh JWT or external SSO token before expiry to keep a long-lived socket authenticated without dropping subscriptions.

```json
{
  "type": "auth",
  "token": "eyJhbGciOi..."
}
```

#### 2. `subscribe` — Watch a Table

```json
{
  "type": "subscribe",
  "id": "sub-1",
  "table": "messages",
  "columns": ["id", "room_id", "body", "author_id", "created_at"],
  "filter": {
    "room_id": { "_equals": "42" }
  }
}
```

| Property  | Required | Description                                                                                                                       |
| --------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `type`    | Yes      | `"subscribe"`                                                                                                                     |
| `id`      | Yes      | Non-empty client-chosen subscription ID (unique per socket). Reusing an active `id` returns `CONFLICT`.                           |
| `table`   | Yes      | Target table name (e.g. `"messages"` or `"system_files"`).                                                                        |
| `columns` | No       | Scalar column names to include on `create`/`update` events. Defaults to all readable scalar columns on the table.                 |
| `filter`  | No       | Plain `@freebase-fun/filters` JSON filter (supports `$USER_ID` and `$NOW`). Referencing unknown or unreadable columns fails fast. |

#### 3. `unsubscribe` — Stop Watching

```json
{
  "type": "unsubscribe",
  "id": "sub-1"
}
```

#### 4. `ping` — Keepalive

```json
{
  "type": "ping"
}
```

---

### Server → Client Messages

#### 1. `auth` — Auth Confirmation

```json
{
  "type": "auth",
  "status": "ok",
  "user_id": "d290f1ee-6c54-4b01-90e6-d701748f0851"
}
```

#### 2. `subscribed` / `unsubscribed` — Lifecycle Notices

```json
{
  "type": "subscribed",
  "id": "sub-1",
  "table": "messages"
}
```

```json
{
  "type": "unsubscribed",
  "id": "sub-1",
  "reason": "client"
}
```

- `reason`: `"client"` | `"table_disabled"` | `"websockets_disabled"` | `"permission_revoked"`

#### 3. `event` — Live Row Change

**On `create` or `update`:** `data` contains the saved row restricted to requested + permitted columns (with write-only secrets like `password_hash` / `token_hash` always stripped, and conditionally readable columns masked to `null` when that rule's `rowFilter` doesn't match):

```json
{
  "type": "event",
  "id": "sub-1",
  "table": "messages",
  "action": "create",
  "data": {
    "id": "109",
    "room_id": "42",
    "body": "Ship it",
    "author_id": "d290f1ee-6c54-4b01-90e6-d701748f0851",
    "created_at": "2026-11-30T19:30:00.000Z"
  }
}
```

**On `delete`:** `data` contains the primary key column(s) of the deleted row — sent **only** if the deleted row matched both the subscriber's `read` policy and subscription `filter` (so deletes never leak private rows):

```json
{
  "type": "event",
  "id": "sub-1",
  "table": "messages",
  "action": "delete",
  "data": {
    "id": "109"
  }
}
```

#### 4. `pong` — Keepalive Reply

```json
{
  "type": "pong"
}
```

#### 5. `error` — Command or Auth Error

Uses the same error codes as HTTP (`BAD_REQUEST`, `UNKNOWN_COLUMN`, `INVALID_FILTER`, `LIMIT_EXCEEDED`, `UNAUTHORIZED`, `NOT_FOUND`, `CONFLICT`):

```json
{
  "type": "error",
  "id": "sub-1",
  "code": "NOT_FOUND",
  "message": "Resource not found"
}
```

---

## Live Filtering, Token Expiry & Instant Revocation

- **Fast in-memory check first, SQL fallback for relation filters:**
  - Scalar filters (`_equals`, `_in`, `_containsInsensitive`, `$USER_ID`, `$NOW`, etc.) on the table's own columns evaluate directly in memory against the committed row — zero extra database queries on fan-out.
  - If a policy `rowFilter` or subscription `filter` traverses a related table (e.g. `project.owner_id = $USER_ID`), the server runs one primary-key lookup through the query engine to verify visibility before delivering.
- **JWT expiry enforcement:** When an authenticated socket's JWT `exp` (or API token `expires_at`) passes without a fresh `auth` message, the server sends `{ "type": "error", "code": "UNAUTHORIZED", "message": "Access token expired" }` and closes the socket (`4401`).
- **Instant user, token & policy revocation:**
  - Suspending or deleting a user (`system_users`) immediately closes all sockets authenticated as that user.
  - Deleting an API token (`system_api_tokens`) immediately closes sockets authenticated with that token.
  - Editing roles, policies, or grants (`system_roles`, `system_policies`, `system_role_policies`, `system_user_roles`, `system_user_policies`) re-checks active subscriptions and drops any subscription the user is no longer allowed to read (`reason: "permission_revoked"`).
  - Dropping or renaming a table via `/system/schema/*` unsubscribes active listeners on the old table name (`reason: "table_disabled"`).

---

## Environment Limits

| Env Var                                       | Default | Purpose                                                                               |
| --------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| `WEBSOCKETS_MAX_CONNECTIONS`                  | `1000`  | Maximum concurrent open WebSocket connections on the server (`503` when full).        |
| `WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION` | `50`    | Maximum active subscriptions allowed on a single socket (`LIMIT_EXCEEDED` when full). |
| `WEBSOCKETS_HEARTBEAT_MS`                     | `30000` | Server WebSocket ping interval in milliseconds; dead peers that miss pong are closed. |
