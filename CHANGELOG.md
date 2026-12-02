# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Instant REST API (`GET`, `POST`, `PATCH`, `DELETE`, `POST /system/batch`) for any Postgres 14+ table or view, with zero database setup.
- Live admin schema builder (`/system/schema/*` and MCP schema tools) to inspect (`GET /system/schema`, `GET /system/schema/tables/:table`), create, rename, edit in place, and drop user tables, fields, and relationships (`many-to-one`, `many-to-many`, `polymorphic`) — plus custom columns and custom links on core `system_*` tables (`system_users`, `system_files`, `system_roles`) with built-in columns/links locked (`403 RESERVED_COLUMN`), `isSystem` column flags, automatic foreign-key indexes, and non-empty delete safety checks.
- Single-query relational reads across parent, child, join-table, and `polymorphic` links, plus all-or-nothing transactional nested writes.
- Plain JSON filter language (`_and`, `_or`, `_not`, `_equals`, `_contains`, `_in`, and dynamic `$CURRENT_USER` / `$NOW` values), sorting, offset and signed cursor paging, and grouped summaries.
- Email/password sign-in, short-lived access tokens, revocable refresh sessions, password reset emails, and revocable `baas_...` API tokens (`POST /system/api-tokens`).
- Default-deny, allow-only roles and policies stored in Postgres — supporting row filters, field allowlists, multi-rule column masking, and strict `404` responses to prevent existence leaks.
- Local disk and S3-compatible file storage (`POST /system/files/upload`, `GET /system/files/:id/content`) governed by `system_files` policies, with `ETag`/`Range` streaming, safe headers, and orphan-free cleanup.
- Built-in Streamable HTTP MCP server (`POST /system/mcp`) and standalone zero-dependency stdio bridge (`@baas/mcp`) so AI agents operate strictly as `"ai"` users under live row/field policies with `confirmDelete` brakes.
- Live WebSockets pub/sub (`ws://<host>/system/websockets`) firing from committed writes with global (`system_settings`) and auto-synced per-table (`system_tables`) toggles, live per-subscriber `read` policies and column masking, and instant revocation.
- Triggers & Automations (`system_triggers`, `system_jobs`, `POST /system/automations/:idOrSlug`) catching data changes, auth events, 5-field UTC cron schedules, and custom sync/async endpoints in Postgres — with signed webhook retries, failed-job replay, outbound policy masking, fresh short-lived user/bot tokens, and three-layer loop protection.
- Outbound Email Service (`POST /system/email/send`, `system_emails`, and MCP `send_email`) queueing app, AI agent, and password-reset emails in Postgres behind a generic provider registry (`log`, `resend`, `smtp`, `webhook`) with smart transient retries, crash recovery, and privacy-safe envelope logs that wipe message bodies on completion.
- Passwordless & Social Sign-In (`POST /system/magic-link/request`, `GET /system/oauth/:provider` and `/callback` for Google and GitHub with 60s PKCE handoff codes, `POST /system/login` token/code exchange) with `system_identities` verified-email auto-linking, configurable `AUTH_SIGNUP_MODE=invite_only|open` + `AUTH_DEFAULT_ROLE`, and split `docs/auth.md` & `docs/permissions.md` guides.
- External Auth & Enterprise SSO unifying HTTP and WebSocket Bearer token verification and trusting external OIDC / JWKS tokens (`AUTH_EXTERNAL_ISSUERS`, `AUTH_EXTERNAL_AUDIENCE`) from Clerk, Auth0, Okta, Microsoft Entra ID, and Google Workspace — enforcing asymmetric signatures, SSRF-safe JWKS caching with rotation cooldown, `system_identities` mapping + verified-email auto-linking, and live WebSocket expiry timers.
- Caller-scoped OpenAPI 3.1 spec (`GET /system/openapi.json`) and self-hosted interactive API docs (`GET /system/docs`).
- Admin UI MVP (`@baas/admin-ui` in `packages/admin-ui`, built on Vite, TanStack Router & Query, Zustand, React Flow, and `@freetalk/design-system` in grayscale under strict L1–L5 boundaries): sign-in/sign-up/password-reset flows, spreadsheet-style Data browser with 3-dot cell actions and FK jumps, interactive React Flow ERD Schema builder, local/S3 Files manager with inline previews, Human & AI Users workspace with top L4 toolbar, Directus-style 2-column auto-width form, and inline `baas_...` API token generator, role-centric Collection × CRUD Roles & Permissions matrix with locked `admin` view and `BrainZone` custom rule editor, `system_settings` + locked per-table WebSocket switches, and disposable `pnpm seed:mvp` / `pnpm seed:wipe` fixtures.
- Plain-English guides in `docs/`, auto-generated API reference (`docs/reference.md`), production Docker image, and Postgres 14/17 CI test suite.
