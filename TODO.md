---
AI Instructions: Always use the same short, punchy - plain English writing style you see in the doc.
---

# TODO

> Session rules: `.cursor/rules/todo/RULE.md` · Vision & specs: `docs/architecture.md` · Done: `TODO-DONE.md`

# Beta Release

### Brand Rename & Repo Setup

> goal: Move into the `freebase-fun` org and lock every name and prefix before anyone pulls the image.

- [x] Buy `freebase.fun` and create `freebase-fun` GitHub org
- [ ] Transfer repo to `github.com/freebase-fun/freebase` and update local git remote
- [ ] Point `freebase.fun` DNS to AWS Route 53
- [ ] Rename codebase, packages, and docs to Freebase
  - [ ] packages: `@freebase-fun/server`, `@freebase-fun/filters`, `freebase-mcp`
  - [ ] tokens & headers: `freebase_...`, `X-Freebase-Signature`, `freebase_url`
  - [ ] env vars: `FREEBASE_PUBLIC_URL`, `FREEBASE_URL`, `FREEBASE_TOKEN`
  - [ ] Docker image: `ghcr.io/freebase-fun/freebase`
        Definition of Done: Repo lives at `freebase-fun/freebase`, every prefix and doc says Freebase, and CI is green on Postgres 14 + 17.

### Beta Publishing & 60-Second Setup

> goal: Give strangers a one-command way to run Freebase without cloning or building from source.

- [x] Connect GitHub remote and verify CI on Postgres 14 + 17
- [ ] Publish tagged beta Docker image via GitHub Actions (`ghcr.io/freebase-fun/freebase`)
- [ ] Add copy-paste Docker Compose file (Freebase + Postgres together)
- [ ] Publish `freebase-mcp` CLI to npm (run via `npx` in Cursor)
      Definition of Done: Anyone can boot Freebase in 60 seconds via Docker Compose and connect MCP via `npx freebase-mcp`.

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

### Hosted Docs Site (`freebase.fun`)

> goal: Turn our 14 Markdown guides into a live site at `freebase.fun`.

- [ ] Wrap our `docs/` Markdown + landing page in a simple static site
- [ ] Update Quickstart to use the published Docker image, not `git clone`
- [ ] Add clear Experimental Beta banner (single instance, expect breaking changes)
- [ ] Deploy live to `freebase.fun`
      Definition of Done: `freebase.fun` is live with clean docs, Docker quickstart, and zero placeholder names.

### Blank-Machine Dogfood Run

> goal: Test the published Beta like a brand-new user and fix every snag before announcing.

- [ ] Boot the published beta image on a clean setup and click every Admin UI screen
- [ ] Connect Cursor via `npx freebase-mcp` and build a tiny demo app
- [ ] Fix every rough edge that trips you up
      Definition of Done: A stranger can go from zero to a working app in under 5 minutes without reading source code.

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
- [ ] Add thin CLI (`pull`, `plan`, `apply`) + GitHub Actions recipe (plan on PR, apply on merge)
      Definition of Done: Teams can pull Dev's blueprint into Git, preview diffs on PRs, and ship schema + config atomically on merge with zero replica drift.

### V1 Registry Push

> goal: Cut a stable V1 release once Beta feedback and Dev-to-Prod are solid.

- [ ] Publish tagged V1 Docker image (GHCR / Docker Hub)
      Definition of Done: `docker pull` runs stable V1 cleanly with green CI on Postgres 14 + 17.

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
