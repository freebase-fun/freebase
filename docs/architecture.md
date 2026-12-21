# Architecture & Design Rules

Point one Node + TypeScript server at an existing Postgres 14+ database and get a complete, permission-checked backend right away. No Redis, no sidecar workers, no code generation, and nothing proprietary installed inside your database. Permissions and relationship metadata live as plain rows in `system_*` tables so people, scripts, and AI tools all work through the same front door.

## How a Request Flows

Every HTTP call runs through one straight pipeline before touching Postgres:

```text
Caller → HTTP → Sign-In → Access Check → Query or Write → Postgres
```

1. **Request log & CORS:** Logs method, route, status, duration, request ID, and user ID (never tokens, passwords, or query values) and checks `CORS_ORIGINS`.
2. **Sign-in check:** Verifies any `Authorization: Bearer <token>` in memory and checks active user status, or marks the caller anonymous.
3. **Access check:** Loads the caller's live allow-only rules for the target table and action. No bypass routes exist anywhere in the server.
4. **Query or write engine:** Compiles parameterized SQL on the fly with Kysely inside a per-request timeout (`QUERY_TIMEOUT_MS`, default `10s`).
5. **Post-write hooks & error mapper:** Cleans up deleted storage files, fans out live WebSocket events (`ws://<host>/system/websockets`), wakes background trigger deliveries (`system_jobs`), and maps server or Postgres failures into one predictable `{ error: { code, message, details } }` JSON shape.

---

## The 10 Core Rules (and Why)

### 1. One access gate in the server — no Postgres RLS

Permissions run in TypeScript right before the query or write engine instead of using Postgres Row-Level Security or database roles.

- **Real-world impact:** Works out of the box with transaction poolers like PgBouncer and Supabase Pooler (zero `SET ROLE` session state), leaves your database clean, and lets REST callers, AI agents over MCP, realtime WebSocket streams, and external workflows share the exact same permission check.

### 2. Allow-only permissions

Access starts denied. A caller receives the union of their assigned roles (`system_user_roles`), direct grants (`system_user_policies`), and any `"public"` role policies.

- **Real-world impact:** Adding a role or direct policy only ever opens access. You never have to debug competing "allow vs deny" precedence chains, and removing a temporary direct grant leaves a user's roles untouched.

### 3. "Not allowed" looks identical to "not found" (`404`)

When a caller lacks table access or fails a row's `rowFilter` on `GET`, `PATCH`, or `DELETE /:table/:id`, the server returns `404 NOT_FOUND`. List queries quietly skip disallowed rows.

- **Real-world impact:** Attackers and curious users can't loop through IDs to learn whether private records or admin-only tables exist.

### 4. Live policy lookup on every request

User status, roles, and policies are queried live per request (reusing the request's database transaction so heavy load never deadlocks the pool).

- **Real-world impact:** Suspending a user or revoking a role takes effect on the very next HTTP call — no waiting for cached permissions to expire.

### 5. One camelCase JSON filter format everywhere

REST queries, row-level permission rules, filtered deletes, and future admin grids or AI tools all share `@freebase-fun/filters`: full-word camelCase operators (`_equals`, `_notEquals`, `_lessThanOrEquals`, `_containsInsensitive`) plus server placeholders (`$USER_ID`, `$NOW`).

- **Real-world impact:** Learn one readable filter syntax once. Every value and placeholder is bound as a SQL parameter — never pasted into SQL strings.

### 6. Single-query nested and polymorphic joins

Parent (`many-to-one`), child (`one-to-many`), join-table (`many-to-many`), and `polymorphic` reads compile into correlated JSON subqueries inside a single SQL statement, chunking wide 60+ column tables automatically.

- **Real-world impact:** Fetching 50 projects with their authors, tags, and top 3 comments takes **1 database round-trip** instead of 151 queries, with exact per-link sorting, limits, and row/column permissions enforced at every hop.

### 7. Signed bookmarks with a leading-column hint

Cursor pagination (`meta.next_cursor` / `after=...`) appends the primary key as a deterministic tiebreaker, signs the bookmark with `CURSOR_SECRET`, and emits a leading-column range hint alongside the tuple comparison.

- **Real-world impact:** Deep pages stay fast (~2.5 ms vs ~149 ms `OFFSET` scans on 200k rows), Postgres uses composite B-tree indexes cleanly even with mixed `ASC`/`DESC` sorts, and tampered or sort-mismatched cursors fail immediately (`400 INVALID_CURSOR`).

### 8. One shared write path for single, nested, and batch saves

Single-row `POST`/`PATCH`/`DELETE`, nested relation payloads, and multi-step `POST /system/batch` requests all run through the same core write executor inside a single transaction.

- **Real-world impact:** Column allowlists, foreign-key checks, write-only secret stripping, and after-save `checkFilter` rollbacks behave identically everywhere. If step 4 or a nested child fails, the entire save rolls back cleanly.

### 9. 15-minute access tokens, DB refresh sessions, revocable API tokens, and external OIDC tokens

Access tokens (`JWT_SECRET`, `15 min` default) carry only `{ sub: userId, iat, exp }` and verify in memory without hitting a session table. Refresh tokens (`30 days` default) store only a SHA-256 hash in `system_sessions` and rotate on every refresh, long-lived `freebase_...` API tokens store only a SHA-256 hash in `system_api_tokens` for AI agents and scripts, and external OIDC / JWKS Bearer tokens (`AUTH_EXTERNAL_ISSUERS`) verify against cached public keys and resolve via `system_identities` in 1 indexed read.

- **Real-world impact:** Fast token verification on browser and SSO hot paths, while deleting a `system_sessions` or `system_api_tokens` row — or suspending a user — cuts off sessions, external SSO callers, and agents right away.

### 10. Pooler-safe timeouts and string 64-bit IDs

Per-request SQL timeouts (`QUERY_TIMEOUT_MS`) stay scoped inside transactions rather than altering connection state, timestamps return as UTC ISO 8601 strings, and 64-bit `bigint` values serialize as strings.

- **Real-world impact:** Runaway queries get cut off (`504 QUERY_TIMEOUT`) without poisoning pooled connections, and JavaScript clients never corrupt IDs above `Number.MAX_SAFE_INTEGER`.

---

## URL Routing

- **User tables live at root:** `posts` → `/posts` and `/posts/:id`
- **Exposed `system_*` tables live under `/system` (`system_` stripped, underscores kept):** `system_user_roles` → `/system/user_roles`
- **Internal `system_*` tables have no HTTP route:** `system_sessions`, `system_password_resets`, `system_identities`, `system_auth_codes`, and `system_relations` stay completely off the wire
- **User routes block `system_*` names:** Attempting to write or create `system_*` at root returns `403 RESERVED_TABLE`

| Resource or Action               | HTTP Route                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| User table (`posts`)             | `GET`, `POST`, `DELETE /posts` · `GET`, `PATCH`, `DELETE /posts/:id`                                  |
| Users (`system_users`)           | `/system/users`, `/system/users/:id`                                                                  |
| Roles (`system_roles`)           | `/system/roles`, `/system/roles/:id`                                                                  |
| Policies & grants                | `/system/policies`, `/system/role_policies`, `/system/user_roles`, `/system/user_policies`            |
| Files (`system_files`)           | `POST /system/files/upload`, `GET /system/files/:id/content`, `/system/files`, `/system/files/:id`    |
| Interactive API explorer         | `GET /system/docs`                                                                                    |
| Live caller OpenAPI 3.1          | `GET /system/openapi.json`                                                                            |
| Health check                     | `GET /system/health`                                                                                  |
| Schema inspect & builder         | `GET /system/schema`, `/system/schema/tables/*`, `/system/schema/relationships/*`                     |
| Live schema reload               | `POST /system/schema/refresh`                                                                         |
| Multi-step batch writes          | `POST /system/batch`                                                                                  |
| Sign-in & session refresh        | `GET /system/auth/config`, `POST /system/login`, `POST /system/refresh`, `POST /system/logout`        |
| Magic-link & social sign-in      | `POST /system/magic_link/request` · `GET /system/oauth/:provider`, `/system/oauth/:provider/callback` |
| Password reset                   | `POST /system/password_reset/request`, `POST /system/password_reset/confirm`                          |
| API tokens                       | `GET`, `POST`, `DELETE /system/api_tokens`, `/system/api_tokens/:id`                                  |
| AI / MCP server                  | `POST /system/mcp`                                                                                    |
| WebSocket switches               | `GET`, `PATCH /system/settings` · `GET`, `PATCH /system/tables?filter=...`, `/system/tables/:id`      |
| Live WebSockets                  | `ws://<host>/system/websockets`                                                                       |
| Triggers (`system_triggers`)     | `/system/triggers`, `/system/triggers/:id`                                                            |
| Custom automations               | `POST /system/automations/:idOrSlug`                                                                  |
| Trigger jobs (`system_jobs`)     | `GET`, `DELETE /system/jobs`, `/system/jobs/:id` · `POST /system/jobs/:id/retry`                      |
| Outbound email (`system_emails`) | `POST /system/emails/send` · `GET`, `DELETE /system/emails`, `/system/emails/:id`                     |

---

## Built Today vs Planned Roadmap

### Built and Verified Today (V1)

Tested across Postgres 14, 16, and 17 with 305 automated unit and real-Postgres integration tests:

- **Database & schema discovery:** Live table/view/key/enum/link introspection, missing FK index warnings, SSL + custom CA support, boot retries, pooler-safe timeouts, and zero-restart `POST /system/schema/refresh`.
- **Schema Builder API (`/system/schema/*`):** Admin-only HTTP & MCP creation, inspection (`GET /system/schema` & `GET /system/schema/tables/:table`), renaming, in-place editing, and deletion of user tables, columns, and `many-to-one`, `many-to-many`, and `polymorphic` relationships — plus custom columns and custom links on core `system_*` tables (`system_users`, `system_files`, `system_roles`) with built-in columns/links locked (`403 RESERVED_COLUMN`), `isSystem` column flags for the Admin UI, automatic FK indexes, and row-count delete brakes.
- **Instant REST API:** Full CRUD, filter-based deletes (including two-key join tables), single-query nested & polymorphic reads, full-word camelCase filtering, multi-column sorting, signed `after` bookmarks, grouped math summaries, transactional nested writes with exact error paths, and `$ref` batch writes.
- **Auth, permissions & deploy:** `system_*` users (`human` and `ai`), roles, and allow-only policies with per-rule column masking and after-save `checkFilter` rollback; first-boot admin; email + password login, single-use magic links, Google & GitHub redirect sign-in, and external Clerk & OIDC / JWKS company SSO token verification (`AUTH_EXTERNAL_ISSUERS`, `AUTH_EXTERNAL_AUDIENCE`) across REST and live WebSockets (with `system_identities` verified-email auto-linking and configurable `invite_only` vs `open` sign-up); rotating refresh sessions, password reset emails, and revocable `freebase_...` API tokens (`system_api_tokens`); caller-scoped OpenAPI + `/system/docs`; production Alpine `Dockerfile`.
- **AI / MCP Server (`/system/mcp` & `freebase-mcp`):** Built-in Streamable HTTP MCP endpoint plus standalone zero-dependency stdio runner (`packages/mcp`) authenticating strictly as `"ai"` users via `freebase_...` API tokens, scoping listed tools and schema visibility to that AI user's live policies, and enforcing `confirmDelete: true` brakes on destructive actions.
- **File storage (`/system/files`):** Streaming `multipart/form-data` and binary uploads to local disk or zero-SDK SigV4 S3/R2/MinIO buckets, `system_files` policy governance + `checkFilter` orphan-free rollback, `ETag` + `Range` (`206`) downloads with XSS-safe headers, user-table FK links, and automatic storage cleanup on delete.
- **WebSockets (`ws://<host>/system/websockets`):** Server-side pub/sub pushing live `create`, `update`, and `delete` events from committed writes with zero Postgres triggers or Redis, governed by global (`system_settings`) and auto-synced per-table (`system_tables`) switches, per-subscriber `read` policies + column masking, fast in-memory scalar filtering with SQL fallback for relation filters, and instant cutoff on toggle-off, token expiry, user suspension, or policy revocation.
- **Workflows & Triggers (`/system/triggers`, `/system/automations/:idOrSlug`, `/system/jobs`):** Postgres-backed `data`, `auth`, `schedule` (5-field UTC cron), and sync/async `endpoint` triggers with `FOR UPDATE SKIP LOCKED` retries and crash recovery, failed-job replay, outbound read-policy row/column masking, fresh short-lived `actor` or `user` callback JWTs, and three-layer loop protection.
- **Email Service (`POST /system/emails/send`, `/system/emails`, MCP `send_email`):** Postgres-backed outbound email queue and provider registry (`log`, `resend`, `postmark`, `sendgrid`, `mailgun`, `ses`, `smtp`, HMAC-signed `webhook`) shared by apps, AI bots, and brandable built-in auth emails (password resets and magic links via custom copy or hosted templates) — supporting multiple recipients, `cc`/`bcc`, `from`/`replyTo`, `idempotencyKey`, hosted templates, policy-checked `system_files` attachments, smart transient retries, crash recovery, `provider_message_id` lookup, and privacy-safe envelope logs that wipe bodies and template data after delivery or permanent failure.
- **Admin UI (`packages/admin-ui` / `@freebase-fun/admin-ui`):** Self-contained grayscale L1–L5 Admin GUI on React 19, Vite, TanStack Router & Query, Zustand, React Flow (`@xyflow/react`), and `@freetalk/design-system` — covering auth, tabular Data browsing with FK jumps, visual ERD Schema editing, local/S3 File management, Human & AI Users with inline `freebase_...` API tokens, role-centric Roles & Permissions matrix with `BrainZone` custom rule inspector, and `system_settings` / WebSocket switches.

### Planned Next ([`TODO.md`](../TODO.md))

These plug into the existing access gate and post-write hooks without changing how tables or policies work:

- **Hosted Docs Site:** Public documentation site built from `docs/` Markdown + live OpenAPI explorer.

## Next Steps

- **Model or introspect your database:** [`tables-and-links.md`](tables-and-links.md)
- **Query, filter, and page records:** [`reading-data.md`](reading-data.md)
- **Save nested and batched data:** [`writing-data.md`](writing-data.md)
- **Sign in users & mint API tokens:** [`auth.md`](auth.md)
- **Configure roles and row rules:** [`permissions.md`](permissions.md)
- **Stream live changes over WebSockets:** [`websockets.md`](websockets.md)
- **Collaborate live on columns and files (Yjs rooms):** [`realtime.md`](realtime.md)
- **Automate workflows and webhooks:** [`triggers.md`](triggers.md)
- **Send emails from apps and bots:** [`email.md`](email.md)
- **Connect AI agents safely over MCP:** [`ai-mcp.md`](ai-mcp.md)
- **Upload and stream files:** [`file-storage.md`](file-storage.md)
- **Check full env vars, operators, and error codes:** [`reference.md`](reference.md) or `GET /system/docs`
