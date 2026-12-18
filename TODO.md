---
AI Instructions:
  - Always use the same short, punchy - plain English. Match the writing style you see in the doc.
  - New features and changes go on new branches.
  - Follow SemVer. Track changes as we go, flag whether each batch is a patch, minor, or major bump, and confirm the version bump with me before tagging/releasing.
---

# TODO

> Session rules: `.cursor/rules/todo/RULE.md`
> Vision & specs: `docs/architecture.md`
> Move finished projects over to: `TODO-DONE.md`

# Beta Release (Experimental Open-Source Launch)

### V1 Registry Push & Site Launch

> goal: Cut a stable V1 release once Beta feedback and Dev-to-Prod are solid.

- [ ] Publish the V1 Docker image
      Definition of Done: `docker pull` runs stable V1 cleanly with green CI on Postgres 14 + 17.
- [ ] Add basic brute-force protection on auth routes (login, password reset, magic-link, signup)
- [ ] Publish `freebase-mcp` to npm (`npx freebase-mcp`)
- [ ] Add `SECURITY.md` for private vulnerability reporting
- [ ] Remove the pre-beta warning from `README.md`
- [ ] Launch Mktg / Docs Site
  - [ ] Setup DNS to AWS Route 53
  - [ ] Point freebase.fun to GitHub Pages

--- ## Backlog ## ---

### Realtime Collaborative Rooms

> goal: Let multiple humans and AI agents edit the same Freebase row or file live, as an optional sidecar.
> spec: `docs/specs/realtime-rooms.md`

- [x] Set up the realtime sidecar package (Hocuspocus + Yjs)
  - room routing for database columns and files
  - required config for Freebase URL and allowed targets
- [x] Hook up Freebase auth and permissions
  - verify human and AI tokens over Freebase's HTTP API
  - enforce read-only vs. edit access automatically
  - kick out suspended or revoked users live
- [x] Build persistence and auto-save
  - support text, JSON, and rich text formats
  - save live merge history to local disk (default) or S3/MinIO
  - auto-save readable content back to Freebase (user token first, optional service token fallback)
  - flush all open rooms cleanly on shutdown
- [x] Add dynamic room config and optional scaling
  - toggle allowed rooms live via a Freebase table
  - optional Redis support for running multiple containers
- [x] Add production guardrails
  - caps for users per room, total connections, and doc size
  - origin checks, health endpoints, and clean logs
- [x] Build the separate client helper package
  - auto-refresh expiring tokens and reconnect silently
  - simple helpers for human and AI cursors
- [x] Dockerize and test end-to-end
  - standalone Dockerfile plus side-by-side Docker Compose example
  - integration tests for live merging, permissions, AI edits, and crash recovery
- [x] Draft end-user docs (`docs/realtime.md`)
  - setup, env vars, room setup, scaling, AI agents, and client examples
  - link from README and architecture docs
    **Definition of Done:** Two browsers and an AI agent can edit the same row or file live with cursors, governed by Freebase permissions, saved cleanly across restarts, and documented in `docs/realtime.md`.

### Local Dev Tooling (owner: Sam)

> goal: Run the whole backend on your laptop with one command. No Docker. Same tooling runs the real Docker stack in CI.

- [ ] Research PGlite as the local Postgres (Sam)
  - one binary you point at, like Convex's local backend, not a whole Docker stack
  - data persists to disk just like a real database
- [ ] Build the Docker-free local dev command on PGlite (Sam)
- [ ] Add a Docker mode to the same tooling for GitHub CI (Sam)
  - spins up the full Docker stack and runs the same checks, so local and CI behave the same
- [ ] Research a standard sample database for big seeds (Sam)
  - realistic-looking data, scales to millions of rows (Microsoft's AdventureWorks, Northwind, Pagila, TPC-H, etc.)
- [ ] Add a size option to seeding, on top of `seed:mvp` (Sam)
  - sensible default, go as big as you want
- [ ] Make `seed:wipe` clear the big seed data too (Sam)
- [ ] Test-user command: create a test user, optionally open a browser signed in as them (Sam)
- [ ] Separate command to open the app as an existing test user, e.g. in a Chromium app window (Sam)
- [ ] Research migrations: Convex vs Drizzle vs Directus, pick the trade-offs we want (Sam)
      **Definition of Done:** A new dev can clone, run one command, get a seeded local backend without Docker, sign in as a test user, and CI runs the same checks on the full Docker stack.

### Admin UI Polish

> goal: Check over every part of the UI and improve.

- [ ] Login
  - [ ] Optional Clerk `<SignIn />` swap for Admin Studio when configured
  - [ ] "Request access" flow on invite-only login (emails an admin)
  - [ ] Full login card redesign polish
- [ ] Content — table-style data browsing & editing
  - [x] Collapse Files and Users modules into Data
    - [x] Bring Files thumbnails, upload modal, drag-and-drop, bulk download, rich inspector, and full-screen preview into Data
    - [x] Bring Users avatars, create user/AI agent modal, self-lockout guards, and rich inspector into Data
    - [x] Remove standalone Files and Users modules, routes, and nav items
    - [x] Verify build, lint, and push branch upstream
  - [x] Unify all item forms onto one schema-driven Data Item component
    - [x] Consolidate design rules into `freebase-design-system/DESIGN.md` and `freebase/.cursor/rules/design/RULE.md` (remove `form-fields/RULE.md`)
    - [x] Add extension slots to the generic row inspector (field overrides, hero/header actions, extra cards, custom create/save/delete hooks)
    - [x] Move `system_files` onto the unified inspector and drop `FileMetadataForm` / `CreateFileModal`
    - [x] Move `system_users` onto the unified inspector and drop `UsersWorkspaceWidget` / `CreateUserModal`
    - [x] Move `system_triggers` (Webhooks) onto the unified inspector and drop duplicate trigger forms
    - [x] Verify build, lint, commit atomically, and push upstream
- [ ] Roles and Policies
- [ ] Webhooks
- [ ] Settings
- [ ] Docs
      **Definition of Done:** Admins can manage tables, rows, files, users, roles, policies, and settings in the browser.

### Post-V1 Roadmap

> goal: Gut-check the big ideas before building — decide what gets a spec, what gets parked, and what gets cut.

- [ ] **Non-admin Studio access** — let non-admin users sign into Studio and only see the tables, rows, and columns their roles allow
- [ ] **Schema Manager Cleanup** — Split up `schema-manager.ts`
- [ ] **Column validation & cell rules**
  - rules for what a column can hold (formats, ranges, choices)
  - conditional rules based on other columns or row state
- [ ] **Temporary access & approval flows**
  - expiring role and policy grants (`expires_at`) with automatic live WebSocket cutoff
  - lightweight access sign-offs vs Trigger + Email recipes
  - policy lookup dedup and optional caching vs keeping live revocation instant
- [ ] **Self-serve AI agents**
  - let any user create an AI agent capped at their own access
- [ ] **Payments**
  - Stripe out of the box, easy to plug in other providers later
- [ ] **Direct webhooks**
  - fire triggers straight to Slack, Discord, or partner APIs with no middleware
  - secret-safe custom headers (`Authorization`, `X-Api-Key`)
  - simple fill-in-the-blank JSON payloads (placeholders only, no code)
- [ ] **Activity log**
  - one audit trail for reads, writes, deletes, and workflow runs
  - store in Postgres or stream to an external tool
- [ ] **Whitelabeling**
  - swap `system_` for your own app prefix via `.env` (like `acme_users`)
  - figure out what else in the API needs rebranding
- [ ] **Platform extensibility**
  - keep adding new services, system tables, and UIs dead simple
- [ ] **Rate Limiting**
- [ ] **Redis/Valkey caching** (weighed against keeping deploys simple)
- [ ] **Existing Postgres polish**
  - expose materialized views as read-only (just like normal views)
  - hide child partition sub-tables so only the main parent table shows up
- [ ] **Multi-data-source support**
  - plug non-Postgres backends behind the same permission gate
  - MySQL, Dolt/Doltgres (Git-style DB branching), or any JSON-speaking source
  - weigh against keeping our single-query engine fast and simple
- **Analytics Support**
  - Read replicas
- **Advanced Dev-to-Prod Workflow**
  > goal: Scale Dev → Prod to multi-server teams, CI/CD, and zero-downtime live upgrades.
  - [ ] Keep multi-server Prod in sync (no Redis)
    - [ ] safe, once-only `system_` table upgrades on boot
    - [ ] poll one version counter across replicas to reload schema and settings (pooler-safe)
  - [ ] Add unified `freebase` CLI + GitHub Actions CI/CD
    - [ ] `pull`, `plan`, `apply`, api or mcp managed
    - [ ] Vercel/Netlify-style. The main branch is prod. And PR branches are dev.
  - [ ] Seed any pre-planned data from Dev into Prod (plans, starter posts, internal bots, anything)
  - [ ] Block direct schema and config edits in Prod so changes only ship through releases
  - [ ] View deploy history and roll back straight from the backend (not just Git revert)
  - [ ] Rename columns and add required fields on live Prod tables without losing data
    - [ ] Warn on column renames in Studio and fail fast on table locks (`lock_timeout`)
    - [ ] Detect/confirm renames in releases so deploys never silently drop + recreate data
          **Definition of Done:** Teams can run multi-replica Prod with PR previews, automated merge deploys, seeded data, and built-in rollbacks.
- [ ] **Post-quantum encryption**
