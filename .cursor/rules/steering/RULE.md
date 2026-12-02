---
description: "Steering file: ambient architectural context every agent loads. Trust this and ADRs; don't re-derive decisions."
alwaysApply: true
---

# Backend-in-a-Box steering context

Durable ground truth loaded into every agent's context. Full detail lives in `docs/architecture.md`. When an architectural decision changes, update this file (or add an ADR under `docs/architecture/adr/`) — do NOT let truth drift across docs.

## What it is

Fully open-source backend in a box: point it at an existing Postgres, get an instant backend. AI-first (everything manageable through API/CLI), config stored as data, spreadsheet-style admin UI. Modular & extensible.

## Stack

- **Server:** TypeScript on Node; SQL built on the fly by Kysely from the introspected table structure
- **Database:** Postgres 14+ only; `pg` driver; one `DATABASE_URL`
- **Admin UI:** `packages/admin-ui` (`@baas/admin-ui`) — React 19, Vite, TanStack Router & Query, Zustand, React Flow (`@xyflow/react`), and `@freetalk/design-system` (L1–L5 CSS Modules)
- **Deploy:** Docker image, env-var config

## Foundational decisions (locked unless an ADR overrides)

1. **One access check for every request** before the query or write engine. Realtime and workflows plug into the same server later.
2. **Nothing to set up on the user's database.** We read the live schema. The DB user needs create rights only for `system_` tables.
3. **Platform tables are `system_*` in the same schema.** Users can't create, rename, or drop `system_` tables; admins can add custom columns and links to `system_users`, `system_files`, and `system_roles` while built-in columns and links stay locked.
4. **Config is data, not code.** Policies, flows, settings, polymorphic links (`system_relations`), and synced table switches (`system_tables`) live in `system_` tables while Postgres stays the physical source of truth for schema structure.
5. **Permissions allow-only.** Policy = rules per table + action; role = group of policies; users get several roles plus direct policies. Rules = allowed fields + row filter + after-save check. Enforced by the server at every nesting level. No database roles, no RLS.
6. **"Not allowed" and "not found" look the same** to the caller.
7. **One filter format everywhere** — full-word camelCase JSON filters (like `_equals` and `_lessThanOrEquals`) for API queries, permissions, AI tools, and the grid. Placeholders like `$CURRENT_USER` are filled on the server and bound as SQL parameters — never pasted into SQL.
8. **Nested reads are a single query** of nested subqueries, with per-link sort/limit and guaranteed order.
9. **One core write function**; batches and nested writes reuse it. Batches are all-or-nothing.
10. **Pluggable sign-in, uniform after.** Every method returns the same verified user. Short JWT (15 min default, user ID only) + DB-stored rotating refresh token (30 days default). Policies looked up per request.
11. **AI is a user** with kind "AI", on the same roles and policies. The MCP server only acts as its AI user.
12. **Pooler-safe.** No reliance on session settings (PgBouncer, Supabase pooler).
13. **No Redis required.** Trigger delivery queue (`system_jobs`) lives in Postgres while multi-step workflow execution offloads to external tools via signed events and short-lived user/bot tokens; Valkey cache is optional and late.

## Naming canon

- User tables at the root: `posts` → `/posts`
- Platform tables and actions under `/system`, `system_` prefix stripped, underscores kept: `system_user_roles` → `/system/user_roles`
- Platform actions built in V1: `/system/health`, `/system/docs`, `/system/openapi.json`, `/system/schema`, `/system/schema/*`, `/system/schema/refresh`, `/system/settings`, `/system/tables`, `/system/websockets`, `/system/triggers`, `/system/jobs`, `/system/jobs/:id/retry`, `/system/automations/:idOrSlug`, `/system/email/send`, `/system/emails`, `/system/batch`, `/system/files/upload`, `/system/files/:id/content`, `/system/api-tokens`, `/system/mcp`, `/system/login`, `/system/magic-link/request`, `/system/oauth/:provider`, `/system/oauth/:provider/callback`, `/system/refresh`, `/system/logout`, `/system/password-reset/request`, `/system/password-reset/confirm`
- Internal tables with no route: `system_sessions`, `system_password_resets`, `system_identities`, `system_auth_codes`, `system_relations`
- Exact system tables per future feature are picked when that feature is built

## Landmines

- **Large IDs** must be serialized as strings or they get rounded in JS clients.
- **Bookmark pagination** must append the ID as the last sort tiebreaker, handle mixed directions and nulls, and be signed; tampered or mismatched bookmarks are rejected.
- **Deep pages** need the first-sort-column hint (~2.5 ms vs ~149 ms on 200k rows).
- **Polymorphic IDs** must guard format and range before casting so dirty rows return `null` instead of crashing queries while keeping primary-key index scans.
- **Verified baseline:** 305+ unit and real-Postgres integration tests across Postgres 14, 16, and 17 (including Schema Management, External OIDC/SSO, Passwordless & OAuth, Email, Triggers & Automations, WebSockets, AI/MCP, file storage, concurrent nested writes, and polymorphic edge cases).

## Open decisions

- Final public project name (currently `Backend-in-a-Box` / `@baas/*`; licensed Apache-2.0)
- Frontend framework choice (React vs Svelte) for Admin UI and public docs site
