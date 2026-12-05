---
AI Instructions:
  - Always use the same short, punchy - plain English. Match the writing style you see in the doc.
  - New features and changes go on new branches.
---

# TODO

> Session rules: `.cursor/rules/todo/RULE.md`
> Vision & specs: `docs/architecture.md`
> Move finished projects over to: `TODO-DONE.md`

# Beta Release (Experimental Open-Source Launch)

### Blank-Machine Dogfood Run & Public Launch

> goal: Before open sourcing, test the published Beta like a brand-new user. Fix critical snags, backlog the rest.

- [x] Bundle and serve the Admin UI in the Docker image (`/system/studio`)
- [x] Move vendored design system into the repo and rename off Freetalk
- [x] Connect Cursor over HTTP MCP (`/system/mcp`) and build a tiny demo app
- [x] Fix every rough edge that trips you up
- [x] Update MCP & quickstart docs to match Admin Studio + Cursor setup
- [ ] Flip `freebase-fun/freebase` to Public
      **Definition of Done:** A stranger can go from zero to a working app in under 5 minutes using cursor.

### V1 Registry Push & Site Launch

> goal: Cut a stable V1 release once Beta feedback and Dev-to-Prod are solid.

- [ ] Publish the V1 Docker image
      Definition of Done: `docker pull` runs stable V1 cleanly with green CI on Postgres 14 + 17.
- [ ] Add basic brute-force protection on auth routes (login, password reset, magic-link, signup)
- [ ] Publish `freebase-mcp` to npm (`npx freebase-mcp`)
- [ ] Add `SECURITY.md` for private vulnerability reporting
- [ ] Remove the pre-beta warning from `README.md`
- [ ] Launch Mktg + Docs Site
  - [ ] Point `freebase.fun` DNS to AWS Route 53
  - [ ] Point `freebase.fun` to GitHub Pages

--- ## Backlog ## ---

### Admin UI Polish

> goal: Check over every part of the UI and improve.

- [ ] Boot up dev on a clean setup and click every Admin UI screen
  - [ ] Build core Beta screens
    - [ ] Login
      - [ ] Optional Clerk `<SignIn />` swap for Admin Studio when configured
      - [ ] "Request access" flow on invite-only login (emails an admin)
      - [ ] Full login card redesign polish
    - [ ] Tables, columns, and links (skip ERD polish for beta)
    - [ ] Content — table-style data browsing & editing
    - [ ] Users, roles, and policies
    - [ ] File management
    - [ ] System settings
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
        **Definition of Done:** Teams can run multi-replica Prod with PR previews, automated merge deploys, seeded data, and built-in rollbacks.
- [ ] **Post-quantum encryption**
