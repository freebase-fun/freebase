---
AI Instructions: Always use the same short, punchy - plain English writing style you see in the doc.
---

# TODO

> Session rules: `.cursor/rules/todo/RULE.md` · Vision & specs: `docs/architecture.md` · Done: `TODO-DONE.md`

# V1: Public Release Checklist

### Admin UI & Docs Site

> goal: Build the Admin UI. Ship a hosted docs site from `docs/`.

- [ ] Wireframe Admin UI (use AI Canvas)
- [ ] Build core Admin UI screens
  - [ ] Login
  - [ ] Content — table-style data browsing & editing
  - [ ] File management
  - [ ] Users
  - [ ] Roles & policies
  - [ ] System settings
  - [ ] Data Schema / ERD Canvas — visual schema editor + data browsing
- [ ] Build public docs site (our `docs/` Markdown + live OpenAPI explorer)
      Definition of Done: Admins can browse/edit data, manage tables and links visually, manage users/roles/policies in the browser, and read the hosted docs site.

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

### Public Release & Registry Push

> goal: Pick a real public name, wire up GitHub CI, and ship the V1 Docker image.

- [ ] Pick final public name and align every prefix
  - [ ] replace `Backend-in-a-Box`, `@baas/*`, `baas_` tokens, `baas-mcp`, and `BAAS_*` env vars
- [x] Connect GitHub remote and verify CI on Postgres 14 + 17
- [ ] Publish tagged V1 Docker image (GHCR / Docker Hub)
      Definition of Done: Public repo is live with green CI on Postgres 14 and 17, and `docker pull` runs V1 cleanly.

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

Definition of Done: Every idea gets a call (build, park, or cut), and keepers get their own scoped TODO + spec.
