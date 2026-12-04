---
AI Instructions: Always use the same short, punchy - plain English. Match the writing style you see in the doc.
---

# TODO

> Session rules: `.cursor/rules/todo/RULE.md` · Vision & specs: `docs/architecture.md` · Done: `TODO-DONE.md`

# Beta Release (Experimental Open-Source Launch)

### 60-Second Docker Setup

> goal: Give strangers a one-command way to run Freebase without cloning or building from source.

- [x] Connect GitHub remote and verify CI on Postgres 14 + 17
- [ ] Publish multi-arch beta Docker image via GitHub Actions (`ghcr.io/freebase-fun/freebase`)
  - [x] Add multi-arch GitHub Actions workflow (`amd64` + `arm64`)
  - [ ] Merge to `main` and verify first image publish on GHCR
- [x] Ship 3-mode `docker-compose.yml` (move dev-only Postgres to `docker-compose.dev.yml`)
  - [x] bundled database (default): Freebase + fresh Postgres + persistent volumes
  - [x] existing database (`--profile external`): Freebase pointed at user's `DATABASE_URL`
  - [x] SaaS starter demo (`--profile demo`): Freebase + Postgres auto-seeded via `FREEBASE_DEMO_SEED=true` (workspaces, tasks, tags, roles, and `$USER_ID` policies)
- [x] Add lightweight interactive setup wizard (picks mode, prompts for DB/admin, auto-generates strong secrets, writes `.env`)
- [x] Update README and Quickstart to lead with the published Docker image, not `git clone`
      Definition of Done: Anyone can boot Freebase in 60 seconds — bundled, existing Postgres, or SaaS starter demo — with zero manual secret editing.

### Admin UI (Beta)

> goal: Ship a tight Admin UI served straight from the server (still one container, zero raw curl).

- [ ] Wireframe Admin UI (use AI Canvas)
- [ ] Build core Beta screens
  - [ ] Login
  - [ ] Tables, columns, and links (skip ERD polish for beta)
  - [ ] Content — table-style data browsing & editing
  - [ ] Users, roles, and policies
  - [ ] File management
  - [ ] System settings
        Definition of Done: Admins can manage tables, rows, files, users, roles, policies, and settings in the browser.

### Blank-Machine Dogfood Run & Public Launch

> goal: Test the published Beta like a brand-new user and fix every snag before going public.

- [ ] Boot the published beta image on a clean setup and click every Admin UI screen
- [ ] Connect Cursor over HTTP MCP (`/system/mcp`) and build a tiny demo app
- [ ] Fix every rough edge that trips you up
- [ ] Flip `freebase-fun/freebase` to Public
      Definition of Done: A stranger can go from zero to a working app in under 5 minutes without reading source code.

### Hosted Docs Site (`freebase.fun`) — Optional Fast Follow

> goal: Host our `docs/` Markdown on GitHub Pages at `freebase.fun` (free, zero infra).

- [ ] Turn `docs/` + landing page into a simple GitHub Pages site
- [ ] Add clear Experimental Beta banner (single instance, expect breaking changes)
- [ ] Point `freebase.fun` to GitHub Pages
      Definition of Done: `freebase.fun` is live with clean docs and Docker quickstart.

# V1: Production Release

### Admin UI Polish

> goal: Upgrade the Beta schema editor into a visual ERD workspace.

- [ ] Data Schema / ERD Canvas — visual schema editor + data browsing
      Definition of Done: Admins can design tables and links visually on an interactive ERD canvas.

### Dev-to-Prod Workflow

> goal: GitHub-style Dev → Prod (`Snapshot → Plan → Apply`) over HTTP, MCP, or CLI. Zero migration files.

- [ ] Write Dev-to-Prod spec (`docs/dev-to-prod.md`)
- [ ] Make triggers portable across environments
  - [ ] auto-generate unique `slug` on every trigger
  - [ ] support `$ENV.VAR_NAME` for trigger URLs, secrets, and bot user IDs (plain values still work locally)
- [ ] Keep multi-server Prod in sync (no Redis)
  - [ ] safe, once-only `system_` table upgrades on boot
  - [ ] poll one version counter across replicas to reload schema and settings (pooler-safe)
- [ ] Build release engine (HTTP + MCP)
  - [ ] **Snapshot:** export ID-free JSON of tables, links, indexes, enums, custom columns/links on core `system_` tables, roles, policies, realtime switches, and triggers (no users, bots, tokens, row data, or views)
  - [ ] **Plan:** diff snapshot against live Prod without writing — list adds, updates, drops, and missing `$ENV` vars
  - [ ] **Apply:** ship diff all-or-nothing behind a deploy lock, requiring confirm before dropping tables, columns, or roles
- [ ] Add unified `freebase` CLI (`pull`, `plan`, `apply`, plus `mcp` stdio bridge) + GitHub Actions recipe (plan on PR, apply on merge)
      Definition of Done: Teams can pull Dev's blueprint into Git, preview diffs on PRs, and ship schema + config atomically on merge with zero replica drift.

### V1 Registry Push & Site Launch

> goal: Cut a stable V1 release once Beta feedback and Dev-to-Prod are solid.

- [ ] Publish tagged V1 Docker image (GHCR / Docker Hub)
      Definition of Done: `docker pull` runs stable V1 cleanly with green CI on Postgres 14 + 17.
- [ ] Point `freebase.fun` DNS to AWS Route 53
- [ ] Launch Mktg + Docs Site

--- ## Backlog ## ---

### Post-V1 Roadmap

> goal: Gut-check the big ideas before building — decide what gets a spec, what gets parked, and what gets cut.

- [ ] **Schema Manager Cleanup** — Split up `schema-manager.ts`
- [ ] **Dev-to-Prod upgrades**
  - seed any pre-planned data from Dev into Prod (plans, starter posts, internal bots, anything)
  - block direct schema and config edits in Prod so changes only ship through releases
  - view deploy history and roll back straight from the backend (not just Git revert)
  - rename columns and add required fields on live Prod tables without losing data
- [ ] **Column validation & cell rules**
  - rules for what a column can hold (formats, ranges, choices)
  - conditional rules based on other columns or row state
- [ ] **Rate Limiting**
- [ ] **Temporary access & approval flows**
  - expiring role and policy grants (`expires_at`) with automatic live WebSocket cutoff
  - lightweight access sign-offs vs Trigger + Email recipes
  - policy lookup dedup and optional caching vs keeping live revocation instant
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
- [ ] **Speed & safety guardrails**
  - per-user and per-IP rate limits
  - optional Redis/Valkey caching (weighed against keeping deploys simple)
- [ ] **Existing Postgres polish**
  - expose materialized views as read-only (just like normal views)
  - hide child partition sub-tables so only the main parent table shows up
- [ ] **Multi-data-source support**
  - plug non-Postgres backends behind the same permission gate
  - MySQL, Dolt/Doltgres (Git-style DB branching), or any JSON-speaking source
  - weigh against keeping our single-query engine fast and simple
- [ ] **Analytics & read replicas**
  - point heavy analytics or read traffic at a read-only Postgres replica without slowing down writes
- [ ] **Post-quantum encryption spike** — audit what it takes to stay safe against future quantum decryption
  - lock down every network hop with post-quantum TLS (browser, Postgres, S3, email, and webhooks)
  - harden tokens, cursors, webhooks, and secrets for full post-quantum safety margins
  - weigh server-managed encryption for sensitive columns and uploaded files (plus key rotation)
  - weigh an opt-in zero-knowledge client SDK for true end-to-end encryption vs keeping queries, triggers, and AI working
  - track post-quantum SSO signature support once external login providers start issuing them

Definition of Done: Every idea gets a call (build, park, or cut), and keepers get their own scoped TODO + spec.
