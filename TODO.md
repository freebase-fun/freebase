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
- [ ] File management
- [ ] Users
- [ ] Roles and Policies
- [ ] Webhooks
  - **Fix security + broken UI**
    - [ ] Block webhooks from hitting private or internal network addresses (SSRF)
    - [ ] Fix Admin UI save bugs (env-var bot users, raw JSON editor, jobs table picker, upper-bound checks)
    - [ ] Fix Hatchet doc snippet (`input.event`)
  - **Test + basic health stats**
    - [ ] Add a safe "Send Ping" test action with confirmation modal
      - sends a harmless `ping` event to verify URL + signature without running real workflows
      - optional fake sample payloads in Dev only
    - [ ] Show health stats per webhook (last fired, success rate, avg response time, failed count)
      - [ ]Buffer in memory, flush every 10–30 seconds (Best fit for Freebase)
      - [ ] Each server counts finishes in memory (basically a tiny tally sheet).
      - [ ] Every 15 seconds, it adds its tally to the hourly summary table in one quick write.
            Why it works: 300 writes/sec drops to 1 write every 15 seconds. 
                          Works cleanly with multiple servers too.
                          Fast at 100 runs or 50 million runs.
    - [ ] Keep full attempt-by-attempt retry history and allow replaying completed jobs
    - [ ] Add a global "Failed Deliveries" view across all webhooks + pagination
    - [ ] Swap the raw filter box for the visual filter builder
  - **Parked for later**
    - [ ] Direct webhooks — custom headers and fill-in-the-blank JSON payloads (no middleware for Slack, Discord, partner APIs)
    - [ ] Lightweight UI starter templates (Slack, Discord, Hatchet)
    - [ ] Zero-downtime signing secret rotation and retry jitter
    - [ ] Auto-pause dead endpoints (circuit breaker)
    - [ ] Pluggable bulk delivery adapter — batch events and push to any destination (Hatchet, S3, warehouse, etc.)
- [ ] Settings
- [ ] Docs
      **Definition of Done:** Admins can manage tables, rows, files, users, roles, policies, and settings in the browser.

### Post-V1 Roadmap

> goal: Gut-check the big ideas before building — decide what gets a spec, what gets parked, and what gets cut.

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
        **Definition of Done:** Teams can run multi-replica Prod with PR previews, automated merge deploys, seeded data, and built-in rollbacks.
- [ ] **Post-quantum encryption**
