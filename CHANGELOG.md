# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/).

## Versioning & Releases

- **Lockstep versions** — All workspace packages (`freebase`, `@freebase-fun/server`, `@freebase-fun/admin-ui`, `@freebase-fun/filters`, `freebase-mcp`) share one version.
- **Pre-1.0 (`0.x.y`)** — `patch` (`0.1.x`) for fixes and polish, `minor` (`0.x.0`) for new features or breaking beta changes, `1.0.0` for the stable launch.
- **Day-to-day** — Log notable user-facing changes under `## [Unreleased]` as we go.
- **Cutting a release** — Bump the version across all `package.json` files, move `[Unreleased]` into a dated `## [X.Y.Z]` section, and push a `vX.Y.Z` git tag (Docker CI publishes `:beta` on `main` and prerelease tags, and `:X.Y.Z` / `:latest` on stable tags).

## [Unreleased]

### Added

- Instant REST API (`GET`, `POST`, `PATCH`, `DELETE`, `POST /system/batch`) for any Postgres 14+ table or view, with zero database setup.
- Live admin schema builder (`/system/schema/*` and MCP schema tools) to inspect (`GET /system/schema`, `GET /system/schema/tables/:table`), create, rename, edit in place, and drop user tables, columns, and relationships (`many-to-one`, `many-to-many`, `polymorphic`) — plus custom columns and custom links on core `system_*` tables (`system_users`, `system_files`, `system_roles`) with built-in columns/links locked (`403 RESERVED_COLUMN`), `isSystem` column flags, automatic foreign-key indexes, and non-empty delete safety checks.
- Single-query relational reads across parent, child, join-table, and `polymorphic` links, plus all-or-nothing transactional nested writes.
- Plain JSON filter language (`_and`, `_or`, `_not`, `_equals`, `_contains`, `_in`, and dynamic `$USER_ID` / `$NOW` values), sorting, offset and signed cursor paging (`meta.next_cursor` returned automatically on list queries, opt-in `?count=true`), nested `?include=` options, and grouped summaries.
- Email/password sign-in, short-lived access tokens, revocable refresh sessions, password reset emails (`POST /system/password_reset/request|confirm`), and revocable `freebase_...` API tokens (`POST /system/api_tokens`).
- Default-deny, allow-only roles and policies stored in Postgres — supporting row filters, column allowlists, multi-rule column masking, and strict `404` responses to prevent existence leaks.
- Local disk and S3-compatible file storage (`POST /system/files/upload`, `GET /system/files/:id/content`) governed by `system_files` policies, with `ETag`/`Range` streaming, safe headers, and orphan-free cleanup.
- Built-in Streamable HTTP MCP server (`POST /system/mcp`) and standalone zero-dependency stdio bridge (`freebase-mcp`) so AI agents operate strictly as `"ai"` users under live row/column policies with `confirmDelete` brakes.
- Live WebSockets pub/sub (`ws://<host>/system/websockets`) firing from committed writes with global (`system_settings`) and auto-synced per-table (`system_tables`) toggles, live per-subscriber `read` policies and column masking, and instant revocation.
- Triggers & Automations (`system_triggers`, `system_jobs`, `POST /system/automations/:idOrSlug`) catching data changes, auth events, 5-field UTC cron schedules, and custom sync/async endpoints in Postgres — with signed webhook retries, failed-job replay, outbound policy masking, fresh short-lived user/bot tokens, and three-layer loop protection.
- Outbound Email Service (`POST /system/emails/send`, `system_emails`, and MCP `send_email`) queueing app, AI agent, and password-reset emails in Postgres behind a generic provider registry (`log`, `resend`, `smtp`, `webhook`) with smart transient retries, crash recovery, and privacy-safe envelope logs that wipe message bodies on completion.
- Passwordless & Social Sign-In (`POST /system/magic_link/request`, `GET /system/oauth/:provider` and `/callback` for Google and GitHub with 60s PKCE handoff codes, `POST /system/login` token/code exchange) with `system_identities` verified-email auto-linking, configurable `AUTH_SIGNUP_MODE=invite_only|open` + `AUTH_DEFAULT_ROLE`, and split `docs/auth.md` & `docs/permissions.md` guides.
- External Auth & Enterprise SSO unifying HTTP and WebSocket Bearer token verification and trusting external OIDC / JWKS tokens (`AUTH_EXTERNAL_ISSUERS`, `AUTH_EXTERNAL_AUDIENCE`) from Clerk, Auth0, Okta, Microsoft Entra ID, and Google Workspace — enforcing asymmetric signatures, SSRF-safe JWKS caching with rotation cooldown, `system_identities` mapping + verified-email auto-linking, and live WebSocket expiry timers.
- Email Pro Integrations expanding `EMAIL_TRANSPORT` with built-in zero-SDK providers (`postmark`, `sendgrid`, `mailgun`, SigV4 AWS `ses`) and HMAC-signed `webhook` delivery (`EMAIL_WEBHOOK_SECRET`), adding `provider` and `provider_message_id` delivery lookup, multi-recipient `to`/`cc`/`bcc`, `from`/`replyTo`, `idempotencyKey`, hosted `templateId`/`templateData` (wiped after send), policy-checked `system_files` `attachments`, and brandable password-reset and magic-link auth emails (`EMAIL_PASSWORD_RESET_*`, `EMAIL_MAGIC_LINK_*`).
- Caller-scoped OpenAPI 3.1 spec (`GET /system/openapi.json`) and self-hosted interactive API docs (`GET /system/docs`).
- Admin UI MVP (`@baas/admin-ui` in `packages/admin-ui`, built on Vite, TanStack Router & Query, Zustand, React Flow, and `@freetalk/design-system` in grayscale under strict L1–L5 boundaries): sign-in/sign-up/password-reset flows, spreadsheet-style Data browser with 3-dot cell actions and FK jumps, interactive React Flow ERD Schema builder, local/S3 Files manager with inline previews, Human & AI Users workspace with top L4 toolbar, 2-column auto-width form, and inline `baas_...` API token generator, role-centric Collection × CRUD Roles & Permissions matrix with locked `admin` view and `BrainZone` custom rule editor, `system_settings` + locked per-table WebSocket switches, and disposable `pnpm seed:mvp` / `pnpm seed:wipe` fixtures.
- Plain-English guides in `docs/`, auto-generated API reference (`docs/reference.md`), production Docker image, and Postgres 14/17 CI test suite.
- Admin Studio inline cell editing and shared per-table Studio column locks (`system_tables.ui_config.readonlyColumns`), synced automatically on column rename/delete and carried through Dev → Prod release snapshots.

### Changed

- Rebranded the project, repo (`github.com/freebase-fun/freebase`), packages (`@freebase-fun/server`, `@freebase-fun/filters`, `freebase-mcp`), Docker image (`ghcr.io/freebase-fun/freebase`), API token prefix (`freebase_...`), webhook headers (`X-Freebase-*`), trigger payload (`auth.freebase_url`), env vars (`FREEBASE_PUBLIC_URL`, `FREEBASE_URL`, `FREEBASE_TOKEN`), and docs to **Freebase**.
- Standardized API, MCP, WebSocket, and schema naming across the platform: `select` (reads) & `columns` (policies, schema builder routes/payloads, WebSockets, MCP tools), `UNKNOWN_COLUMN`, `MAX_COLUMNS_PER_REQUEST`, plain-English system columns (`system_files.original_filename`, `system_jobs.attempts`, `system_triggers.token_ttl_seconds`), `snake_case` + plural system routes (`/system/api_tokens`, `/system/emails/send`, `/system/password_reset/request|confirm`, `/system/magic_link/request`), `?include=` (`filter`/`sort`/`limit`) replacing `?deep=`, automatic `meta.next_cursor` with opt-in `?count=true` replacing `?meta=`, `$USER_ID` replacing `$CURRENT_USER`, and nested write `link`/`unlink`/`_unlink` replacing `connect`/`disconnect`/`_disconnect`.
