---
AI Instructions: Always use the same short, punchy - plain English writing style you see in the doc.
---

# TODO

> Session rules: `.cursor/rules/TODO.md` · Vision & specs: `docs/architecture.md` · Done: `TODO-DONE.md`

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

### Public Release & Registry Push

> goal: Pick a real public name, wire up GitHub CI, and ship the V1 Docker image.

- [ ] Pick final public name and align every prefix
  - [ ] replace `Backend-in-a-Box`, `@baas/*`, `baas_` tokens, `baas-mcp`, and `BAAS_*` env vars
- [x] Connect GitHub remote and verify CI on Postgres 14 + 17
- [ ] Publish tagged V1 Docker image (GHCR / Docker Hub)
      Definition of Done: Public repo is live with green CI on Postgres 14 and 17, and `docker pull` runs V1 cleanly.

--- ## Backlog ## ---

### Email Pro Integrations

> goal: Plug into pro email services (Resend, Postmark, SendGrid, Mailgun, SES, or your own relay) in 2 minutes via `.env` — don't reinvent email.

- [ ] Plug-and-play pro providers
  - [ ] add Postmark, SendGrid, Mailgun, and AWS SES alongside Resend, SMTP, and webhook
  - [ ] save the provider's message ID so you can look up delivery and bounces in their dashboard
- [ ] Sign custom email webhooks
  - [ ] add an optional secret so forwarding to your own relay or worker is safe in production
- [ ] Standard pro email options
  - [ ] reply-to, custom sender, CC/BCC, multiple recipients, and duplicate-send protection
  - [ ] pass through your provider's hosted templates + variables (no built-in template engine)
  - [ ] attach files straight from `system_files`
- [ ] Branded auth emails
  - [ ] point password reset and magic-link emails at your provider's template, or swap in custom text/HTML without breaking the link
        Definition of Done: Plugging in any major email service takes a few env vars, supports hosted templates and standard email options, brands auth emails cleanly, and leaves bounces and template design to the email service.

### Post-V1 Roadmap

> goal: Gut-check the big ideas before building — decide what gets a spec, what gets parked, and what gets cut.

- [ ] **Schema Manager Cleanup** — Split up `schema-manager.ts`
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
- [ ] **Dev-to-prod workflow**
  - smooth schema migrations across environments
  - git-tracked `system_` config export/import (CLI, API, or MCP)
  - safe `system_` table upgrades across releases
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
