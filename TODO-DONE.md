# Completed TODOs

> Finished milestones moved from [`TODO.md`](TODO.md). Architecture & roadmap: [`docs/architecture.md`](docs/architecture.md)

### Dev-to-Prod Workflow (Completed 2026-12-03)

> goal: Ship schema and config from Dev to Prod (`Snapshot → Plan → Apply`) over HTTP or MCP. Zero migration files.

- [x] Write Dev-to-Prod spec (`docs/specs/dev-to-prod.md`) and end-user docs (`docs/dev-to-prod.md`)
- [x] Make triggers portable across environments
  - [x] auto-generate unique `slug` on every trigger
  - [x] support `$ENV.VAR_NAME` for trigger URLs, secrets, and bot user IDs (plain values still work locally)
- [x] Build release engine (HTTP + MCP)
  - [x] **Snapshot:** export ID-free JSON of tables, links, indexes, enums, custom columns/links on core `system_` tables, roles, policies, realtime switches, and triggers (no users, bots, tokens, row data, or views)
  - [x] **Plan:** diff snapshot against live Prod without writing — list adds, updates, drops, and missing `$ENV` vars
  - [x] **Apply:** ship diff all-or-nothing behind a deploy lock, requiring confirm before dropping tables, columns, or roles
        Definition of Done: You can export Dev's blueprint as JSON, preview the diff against Prod, and apply schema + config all-or-nothing without touching Prod by hand.

### 60-Second Docker Setup (Completed 2026-12-03)

> goal: Give strangers a one-command way to run Freebase without cloning or building from source.

- [x] Connect GitHub remote and verify CI on Postgres 14 + 17
- [x] Publish multi-arch beta Docker image via GitHub Actions (`ghcr.io/freebase-fun/freebase`)
  - [x] Add multi-arch GitHub Actions workflow (`amd64` + `arm64`)
  - [x] Merge to `main` and verify first image publish on GHCR
- [x] Ship 3-mode `docker-compose.yml` (move dev-only Postgres to `docker-compose.dev.yml`)
  - [x] bundled database (default): Freebase + fresh Postgres + persistent volumes
  - [x] existing database (`--profile external`): Freebase pointed at user's `DATABASE_URL`
  - [x] SaaS starter demo (`--profile demo`): Freebase + Postgres auto-seeded via `FREEBASE_DEMO_SEED=true` (workspaces, tasks, tags, roles, and `$USER_ID` policies)
- [x] Add lightweight interactive setup wizard (picks mode, prompts for DB/admin, auto-generates strong secrets, writes `.env`)
- [x] Update README and Quickstart to lead with the published Docker image, not `git clone`
      Definition of Done: Anyone can boot Freebase in 60 seconds — bundled, existing Postgres, or SaaS starter demo — with zero manual secret editing.

### Brand Rename & Repo Setup (Completed 2026-12-03)

> goal: Move into the `freebase-fun` org and lock every name and prefix before anyone pulls the image.

- [x] Buy `freebase.fun` and create `freebase-fun` GitHub org
- [x] Transfer repo to `github.com/freebase-fun/freebase` and update local git remote
- [x] Rename codebase, packages, and docs to Freebase
  - [x] packages: `@freebase-fun/server`, `@freebase-fun/filters`, `freebase-mcp`
  - [x] tokens & headers: `freebase_...`, `X-Freebase-Signature`, `freebase_url`
  - [x] env vars: `FREEBASE_PUBLIC_URL`, `FREEBASE_URL`, `FREEBASE_TOKEN`
  - [x] Docker image: `ghcr.io/freebase-fun/freebase`
        Definition of Done: Repo lives at `freebase-fun/freebase`, every prefix and doc says Freebase, and CI is green on Postgres 14 + 17.

### Email Pro Integrations (Completed 2026-12-02)

> goal: Plug into pro email services (Resend, Postmark, SendGrid, Mailgun, SES, or your own relay) in 2 minutes via `.env` — don't reinvent email.

- [x] Plug-and-play pro providers
  - [x] add Postmark, SendGrid, Mailgun, and AWS SES alongside Resend, SMTP, and webhook
  - [x] save the provider's message ID so you can look up delivery and bounces in their dashboard
- [x] Sign custom email webhooks
  - [x] add an optional secret so forwarding to your own relay or worker is safe in production
- [x] Standard pro email options
  - [x] reply-to, custom sender, CC/BCC, multiple recipients, and duplicate-send protection
  - [x] pass through your provider's hosted templates + variables (no built-in template engine)
  - [x] attach files straight from `system_files`
- [x] Branded auth emails
  - [x] point password reset and magic-link emails at your provider's template, or swap in custom text/HTML without breaking the link
        Definition of Done: Plugging in any major email service takes a few env vars, supports hosted templates and standard email options, brands auth emails cleanly, and leaves bounces and template design to the email service.

### API & Naming Cleanup (Completed 2026-12-02)

> goal: Clean up awkward names so the API reads like plain English and matches Postgres 1-to-1.

- [x] Rename "fields" -> `columns` (nouns) and `select` (reads)
  - [x] `?fields=...` -> `?select=...` (REST `GET` & MCP `query_records` / `get_record`)
  - [x] policy rule `fields` -> `columns`
  - [x] `POST /system/schema/tables` body `fields` -> `columns`
  - [x] `/system/schema/tables/:table/fields[/:field]` -> `/system/schema/tables/:table/columns[/:column]`
  - [x] MCP `add_field` / `update_field` / `delete_field` (`field`) -> `add_column` / `update_column` / `delete_column` (`column`)
  - [x] WebSocket `subscribe.fields` -> `subscribe.columns`
  - [x] `UNKNOWN_FIELD` -> `UNKNOWN_COLUMN`; `MAX_FIELDS_PER_REQUEST` -> `MAX_COLUMNS_PER_REQUEST`
- [x] Swap jargon for plain English
  - [x] `system_files.filename_download` -> `original_filename`
  - [x] `system_jobs.attempt` -> `attempts` (match `system_emails.attempts`)
  - [x] `system_triggers.token_ttl_sec` -> `token_ttl_seconds` (match `expires_in_seconds` & `*_TTL_SECONDS`)
  - [x] leftover `m2a` internal/test names -> `polymorphic`
- [x] Unify system routes to `snake_case` + plural resource slugs
  - [x] `POST /system/api-tokens` -> `POST /system/api_tokens`
  - [x] `POST /system/email/send` -> `POST /system/emails/send`
  - [x] `POST /system/password-reset/request|confirm` -> `POST /system/password_reset/request|confirm`
  - [x] `POST /system/magic-link/request` -> `POST /system/magic_link/request`
- [x] Simplify nested queries (`deep` -> `include`)
  - [x] `?deep={"comments":{"_sort":"...","_limit":3,"_filter":{...}}}` -> `?include={"comments":{"sort":"...","limit":3,"filter":{...}}}` (REST & MCP; keep dot-paths and `subject:posts.title` inside `select`)
- [x] Simplify pagination flags
  - [x] `?meta=total_count,cursor` -> always return `meta.next_cursor` on list queries; opt in to `?count=true` only
- [x] Align filter placeholders and nested write verbs with our docs
  - [x] `$CURRENT_USER` -> `$USER_ID` (covers both `human` and `ai` `system_users`; keep `$NOW` and camelCase `_equals` operators)
  - [x] nested write `connect` / `disconnect` -> `link` / `unlink` (and shorthand `_disconnect` -> `_unlink`)
- [x] Update `README.md` and `docs/` to match the renamed routes, columns, and params (no copy rewrites)
      Definition of Done: Names and query params feel clean and consistent across the API, MCP, OpenAPI, docs, and tests.

### Full Schema Management API (Completed 2026-12-01)

> goal: Manage 100% of the schema over HTTP & MCP (ready for the ERD GUI) — full CRUD on user tables, custom columns on core `system_*` tables with built-in columns locked, and clean naming.

- [x] Custom columns & links on core `system_*` tables (`system_users`, `system_files`, `system_roles`)
  - [x] add, edit, and remove custom columns and links on `system_users`, `system_files`, and `system_roles`
  - [x] lock built-in columns and built-in links (`403 RESERVED_COLUMN`) so nobody (even admins) can edit or delete them
  - [x] require custom `system_*` columns to allow `null` or have a default so signups and uploads never break
  - [x] flag built-in vs custom columns (`isSystem`) in `GET /system/schema` for the GUI
  - [x] custom columns work out of the box across REST, MCP, and OpenAPI
- [x] Complete schema CRUD across HTTP & MCP
  - [x] add single-table inspect (`GET /system/schema/tables/:table` + MCP `inspect_table`)
  - [x] edit links in place (`PATCH /system/schema/relationships/:table/:constraintName` + MCP `update_relationship`) for FK `onDelete` and polymorphic `allowedTables`
- [x] Rename `many-to-any` -> `polymorphic` across the API, MCP, OpenAPI, docs, and tests
      Definition of Done: Admins have 100% API & MCP control over user tables and custom columns/links on `system_users`, `system_files`, and `system_roles`, built-in columns stay locked, and `polymorphic` replaces `many-to-any` everywhere.

### External Auth & Enterprise SSO (Completed 2026-12-01)

> goal: Trust tokens from Clerk and company SSO providers without making users sign in twice.

- [x] Write external auth & SSO spec (`docs/auth.md`)
- [x] Unify HTTP and WebSocket Bearer token checks behind one shared verifier
- [x] Verify Clerk and OIDC / JWKS company SSO tokens (Okta, Auth0, Microsoft, Google Workspace) and map them via `system_identities`
      Definition of Done: External Clerk and SSO tokens work across REST and live WebSockets, map cleanly to `system_users`, and cut off immediately on token expiry or user suspension.

### Passwordless & Social Sign-In (Completed 2026-11-30)

> goal: Let people sign in with magic links, Google, or GitHub while landing on one user account.

- [x] Lock down MVP choices (`.env` config, `system_identities`, verified-email auto-link, 60s OAuth handoff code, invite-only first)
- [x] Write passwordless & social sign-in spec (`docs/auth.md` & `docs/permissions.md`)
- [x] Add `system_identities` linking verified logins to one user (starting invite-only)
- [x] Add single-use magic-link sign-in queued through `system_emails`
- [x] Add Google and GitHub redirect sign-in (60s handoff code → `POST /system/login`)
- [x] Add configurable open sign-up (`AUTH_SIGNUP_MODE=open`) with an optional default role
- [x] Update relevant docs.
      Definition of Done: Users can sign in with magic links, Google, or GitHub via `.env` config (invite-only by default or open sign-up when enabled), auto-link verified emails safely via `system_identities`, and get the exact same session and permission check.

### Project Setup & Architecture Specs (Completed 2026-11-25)

> goal: Set up license, architecture rules, monorepo build, code checks, and real-Postgres test runner.

- [x] Pick working name (`Backend-in-a-Box`) and add Apache-2.0 `LICENSE`
- [x] Capture core design decisions in `docs/architecture.md` and defer magic links to Future Milestones
- [x] Write `README.md` plus API and access guides under `docs/`
- [x] Set up `pnpm` workspace, TypeScript build, linter, formatter, and real-Postgres test runner
      Definition of Done: Repo builds cleanly, passes lint, and runs integration tests against real Postgres.

### Server Foundation (Completed 2026-11-26)

> goal: Run every request through one safe front door — logged, signed-in, access-checked, and returning clean errors.

- [x] Write request path & error rules (`docs/architecture.md`, `docs/reference.md`)
- [x] Build request pipeline: HTTP → sign-in check → access check → query/write → Postgres
- [x] Add post-write hooks so realtime, workflows, and file storage can plug in later
- [x] Log method, route, status, duration, and user ID on every request (never secrets)
- [x] Add health check verifying live Postgres connectivity
- [x] Return one consistent JSON error format (`409` duplicate, `422` invalid data, `504` timeout)
- [x] Run CI integration tests against Postgres 14 and latest
      Definition of Done: Every route clears the access check, health check pings Postgres, errors and logs stay clean, and CI tests pass on real Postgres.

### Database Connection & Schema Discovery (Completed 2026-11-26)

> goal: Point at any Postgres 14+ database and learn its tables, views, keys, and links automatically.

- [x] Write database & schema discovery guide (`docs/tables-and-links.md`)
- [x] Connect with configurable pool size, SSL + custom CA cert, startup retries, and clean shutdown
- [x] Enforce per-request query timeouts safely with connection poolers
- [x] Block user routes from touching platform tables and check create rights on startup
- [x] Discover tables (read/write), views (read-only), keys, and column types (64-bit IDs as strings, dates as UTC ISO strings)
- [x] Warn on startup when a foreign key column has no index
- [x] Reload live database schema changes without restarting the server
      Definition of Done: Pointing at an existing Postgres discovers schema and missing-index warnings automatically, and schema refresh reloads changes live.

### Instant REST API — CRUD (Completed 2026-11-26)

> goal: Give every table working list, read, create, update, and delete HTTP routes right away.

- [x] Write CRUD & write rules guide (`docs/writing-data.md`)
- [x] Route user tables at root and exposed platform tables under `/system`, hiding internal tables
- [x] Build parameterized SQL on the fly for list, read, create, update, and delete (by ID or filter)
- [x] Reject unknown columns, keep views read-only, and return the saved row on writes
- [x] Run single writes and batch writes through one shared write path
- [x] Return large 64-bit IDs as strings, dates as UTC ISO strings, and cap default list size at `100`
      Definition of Done: Every exposed table supports full CRUD over HTTP, protects views, preserves large IDs in JS clients, and passes concurrent write tests.

### Instant REST API — Filtering, Linked Data & Paging (Completed 2026-11-26)

> goal: Filter, sort, pull related records in one query, page deep tables fast, and compute summaries.

- [x] Write filtering, relation, and paging guide (`docs/reading-data.md`)
- [x] Compile full-word camelCase JSON filters and live user/time placeholders into safe SQL parameters
- [x] Filter across linked tables (such as filtering posts by their author's name)
- [x] Discover parent, child, and join-table links and fetch nested records in one SQL query with per-link sort/limit and 60+ column wide-table support
- [x] Support field picking and multi-column sorting
- [x] Support offset paging, tamper-proof signed bookmarks for fast deep pages, and optional total counts
- [x] Support counts, totals, averages, mins/maxes, and grouped breakdowns while enforcing caps on nesting depth, field count, and page size
      Definition of Done: Linked reads run in one query with permissions checked at every level, bookmarks stay fast and reject tampering, and summaries match real Postgres data.

### Instant REST API — Batch Writes & Live Docs (Completed 2026-11-26)

> goal: Save multi-step changes all-or-nothing and keep API docs synced with the live database.

- [x] Write batch & OpenAPI guide (`docs/writing-data.md`, `docs/reference.md`)
- [x] Run multi-step creates, updates, and deletes together in one transaction
- [x] Let later steps reference IDs created in earlier steps and report the exact failing step on rollback
- [x] Serve caller-scoped OpenAPI 3.1 docs and update them automatically when the schema refreshes
      Definition of Done: Multi-step batches commit together or roll back cleanly with step details, and OpenAPI docs stay synced and permission-filtered.

### Access — Users, Roles & Policies (Completed 2026-11-26)

> goal: Control which rows and fields each user can see or edit using live allow-only rules in Postgres.

- [x] Write users, roles & policies guide (`docs/permissions.md`)
- [x] Create platform tables for users, roles, policies, and assignments with indexed foreign keys
- [x] Check allow-only additive rules (role policies + direct user policies) live on every request
- [x] Enforce allowed fields, row filters, and after-save checks (rolling back disallowed writes) at every nesting level
- [x] Return identical `404` responses for "not allowed" and "not found" so private rows stay invisible
- [x] Create the first admin account on startup when configured
      Definition of Done: Users only see and edit rows/fields their rules allow, removing a direct grant leaves roles intact, disallowed writes roll back, and unauthorized single-row calls return `404`.

### Access — Sign-In & Sessions (Completed 2026-11-26)

> goal: Sign users in with email + password, keep requests fast with short tokens, allow instant logout, and handle password resets.

- [x] Write sign-in & session guide (`docs/auth.md`)
- [x] Build pluggable sign-in interface starting with email and password (plus server-hashed passwords when admins create or update users)
- [x] Issue 15-minute access tokens (carrying only user ID) paired with hashed refresh sessions in Postgres
- [x] Support login, token refresh, and instant logout by deleting the session row
- [x] Support password reset requests and confirmation with single-use expiring tokens and email delivery
      Definition of Done: Users can sign in, call protected routes, rotate tokens, log out right away, and reset a forgotten password end-to-end.

### Platform & Docker Deploy (Completed 2026-11-26)

> goal: Configure browser origins and email via env vars and ship one production-ready Docker image.

- [x] Write platform & deploy guide (`docs/deploying.md`)
- [x] Support outbound email (SMTP, webhook, or local console log) via env vars
- [x] Configure allowed browser origins via env vars
- [x] Build multi-stage `Dockerfile` with a built-in health check and document every setting in `.env.example`
      Definition of Done: CORS and email run purely from env vars, `.env.example` covers every V1 setting, and the Docker container builds and passes its health check.

### V1 Schema Builder API (Completed 2026-11-26)

> goal: Let admins create, edit, and delete tables, fields, and relationships over HTTP — with live routes and OpenAPI updating right away.

- [x] Write V1 Schema Builder API guide (`docs/tables-and-links.md`)
- [x] Build `/system/schema/*` endpoints for inspecting schema and creating, renaming, updating, and deleting tables, fields, indexes, and relationships (many-to-one & many-to-many join tables) with row-count delete guards
- [x] Verify table, field, and relationship mutations end-to-end against real Postgres (including automatic foreign-key indexing, `system_*` protection, and live OpenAPI sync)
      Definition of Done: Admins can create/edit/delete tables, fields, and relationships over `/system/schema/*`, `system_*` tables stay protected, non-empty drops require confirmation, and real-Postgres tests pass.

### Polymorphic Relations & Nested Writes (Completed 2026-11-29)

> goal: Support fields that point to multiple tables (many-to-any) and nested create/update payloads in a single request.

- [x] Write polymorphic relations & nested writes guides (`docs/tables-and-links.md`, `docs/reading-data.md`, `docs/writing-data.md`)
- [x] Support many-to-any relations with per-table permissions and guards against malformed IDs
- [x] Convert nested write payloads into transactional batches and report nested error paths (`posts.author`)
      Definition of Done: Many-to-any reads and nested create/read/update/delete payloads pass integration tests on real Postgres.

### File Storage (Completed 2026-11-30)

> goal: Handle file uploads to S3-compatible storage (or local disk in dev) tracked in a `system_` table under standard policies.

- [x] Confirm feature behavior & `system_files` schema and write guide (`docs/file-storage.md`)
- [x] Build S3 / local-disk storage adapter and `system_files` metadata & upload/download endpoints
      Definition of Done: Authenticated users can upload and fetch files governed by `system_files` policies against S3 or local disk.

### AI / MCP Server (Completed 2026-11-30)

> goal: Let AI agents interact with the backend safely as `"ai"` users governed by the exact same roles and policies.

- [x] Document AI user workflow, MCP tool scoping, and destructive-action safeguards (`docs/ai-mcp.md`)
- [x] Add revocable long-lived API tokens (`system_api_tokens` + `POST /system/api-tokens`) for AI and human users
- [x] Build built-in MCP server at `POST /system/mcp` enforcing `"ai"` user auth, role/policy tool scoping, and `confirmDelete` safeguards
- [x] Build standalone stdio MCP package (`packages/mcp`) for local MCP clients (Cursor, Claude Desktop)
- [x] Verify end-to-end on real Postgres: create `"ai"` user, assign roles & policies, mint token, and run scoped MCP calls
      Definition of Done: An MCP client can inspect schema and read/write permitted tables strictly within its AI user's policies, and revoking the token or suspending the AI user cuts off access right away.

### WebSockets (Completed 2026-11-30)

> goal: Push live row changes over WebSockets filtered by each user's read policies, with global and per-table controls in `system_settings` and `system_tables`.

- [x] Write WebSockets spec (`docs/websockets.md`) covering `system_settings`, auto-synced `system_tables`, `ws://<host>/system/websockets` protocol, live policy filtering, and connection caps
- [x] Add `system_settings` (`GET`/`PATCH /system/settings` with `websockets_enabled`, default `true`) and auto-synced `system_tables` (`GET`/`PATCH /system/tables?filter=...` and `PATCH /system/tables/:id` with `id`, `name`, `websockets_enabled`, default `false`) — blocking direct `POST`/`DELETE` and keeping `system_tables` synced on boot, Schema Builder edits, and `/system/schema/refresh`
- [x] Build `ws://<host>/system/websockets` pub/sub server firing from committed writes, enforcing live `read` policies, column masking, instant cutoff on toggle-off/revocation, and connection/subscription limits (`WEBSOCKETS_MAX_CONNECTIONS`, `WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION`, `WEBSOCKETS_HEARTBEAT_MS`)
      Definition of Done: Admins can toggle WebSockets globally via `/system/settings` or for one/many/all tables via `/system/tables?filter=...`, and subscribed clients on `ws://<host>/system/websockets` receive live creates, updates, and deletes strictly within their policies — cutting off immediately when toggled off or revoked.

### Workflows & Triggers (Completed 2026-11-30)

> goal: Catch data changes, auth events, schedules, and custom automation endpoints in Postgres, and hand off workflow steps to external tools (Lambda, Hatchet, etc.) under the right user or bot permissions.

- [x] Pick workflow approach: reliable triggers and events in Postgres, offload workflow execution to external tools (local file-based workflows optional later)
- [x] Write triggers & events spec (`docs/triggers.md`)
  - [x] Trigger types (data changes, auth events, cron schedules, and access-scoped sync/async automation endpoints)
  - [x] Outbound event contract, short-lived user/bot tokens, and infinite loop protection
- [x] Write simple "Hello World" setup guides for AWS Lambda and Hatchet, plus a note on archiving old jobs via cron
- [x] Build trigger management, Postgres delivery queue with retries and crash recovery, and failed-job replay
- [x] Wire up data, auth, schedule, and automation endpoint triggers with live permission filtering and loop protection
- [x] Test it in sandbox and stress-test under burst, slow-webhook, sync-spike, and multi-node load (`docs/benchmarks/triggers-without-redis/`)
      Definition of Done: Events, schedules, and automation endpoints reliably kick off external tools across server restarts, enforce user/bot policies on every run, and ship with Hello World guides for AWS Lambda and Hatchet.

### Email Basic (Completed 2026-11-30)

> goal: Minimum reliable email service so apps, bots, workflows, and auth flows can send emails without dropping messages.

- [x] Lock down MVP choices
- [x] Write spec (`docs/email.md`)
- [x] Access-scoped send endpoint (`POST /system/email/send`) + MCP tool (`send_email`)
- [x] Postgres send queue (`system_emails`) with automatic retries (skipping permanent rejections) and safe envelope logs
- [x] Generic email provider registry (`log`, `smtp`, `webhook`, plus `resend` as the first cloud HTTPS provider)
- [x] Run unit and real-Postgres integration testing, plus 2-minute Resend smoke-test instructions (`docs/email.md`)
      Definition of Done: Authorized apps, bots, and auth flows send emails reliably through a generic provider registry with smart retries and safe delivery logs.
