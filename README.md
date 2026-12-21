***WARNING! EXPERIMENTAL PRE-BETA RELEASE**

> This app was vibe coded over Thanksgiving, without even _pretending_ to look at or review any of the actual code produced. We didn't even "kick the tires" with a solid performance test. Or do feature cleanup. So don't use it in Prod yet... That aside, good luck have fun! :)

# Freebase

Point at an existing Postgres 14+ database. Get a working, access-controlled backend right away.

No setup on your database. No code generation. Permissions and settings live as rows in Postgres — edit them live, no redeploy.

[Try a ride as a rider or driver](examples/lab/README.md) · [Run the examples with an agent](.agents/skills/freebase-examples/SKILL.md)

## What You Can Do

- **Instant REST API for every table.**
- **Manage database schema via API.**
- **Single-request relational queries.**
- **Universal Filtering Engine.**
- **Offset & cursor pagination.**
- **Atomic nested writes & batches.**
- **Row- & column-level permissions.**
- **File storage & media streaming.**
- **Permissioned realtime WebSockets.**
- **Built-in triggers & automations.**
- **Transactional email queue.**
- **Auth, OAuth, SSO & API tokens.**
- **Permissioned MCP server.**
- **Self-updating OpenAPI docs.**

_For more stuff see `TODO.md`._

## How It Works

One Node + TypeScript server in front of one Postgres 14+ database.

```text
Client / Admin / AI → HTTP → Sign-in Check → Access Check → Query or Write → Postgres
```

- **One front door:** Same access check before any query or write.
- **No fishing for IDs:** "Not allowed" and "not found" both return `404`.
- **Pooler-safe:** No session state. Works with PgBouncer and managed poolers out of the box.
- **One moving part:** Postgres only. No Redis.

## Repo Layout

```text
/
├── packages/
│   ├── server/                # HTTP API, auth, access control, query & write engines, MCP, OpenAPI
│   ├── mcp/                   # Standalone stdio MCP bridge for Cursor, Claude Desktop, and CLIs
│   ├── filters/               # Shared JSON filter parser and validator
│   ├── realtime/              # Optional collaborative rooms sidecar (Hocuspocus + Yjs)
│   └── realtime-client/       # Browser & AI agent helper for live collaborative rooms
├── testing/
│   └── postgres/              # Disposable real-Postgres container runner for tests
├── docs/
│   ├── quickstart.md          # 5-minute end-to-end build guide
│   ├── architecture.md        # Core rules, tradeoffs, routing, and roadmap
│   ├── tables-and-links.md    # Existing Postgres discovery & HTTP schema builder
│   ├── reading-data.md        # Columns, joins, filters, bookmarks, and summaries
│   ├── writing-data.md        # CRUD, transactional nested writes, and batches
│   ├── auth.md                # Users, sessions, passwordless, social & SSO sign-in, and API tokens
│   ├── permissions.md         # Allow-only roles, policies, row/check filters, and masking
│   ├── websockets.md          # Live WebSocket subscriptions, toggles, and policy filtering
│   ├── realtime.md            # Collaborative editing rooms (Yjs + Hocuspocus sidecar & client)
│   ├── triggers.md            # Data, auth, cron, and endpoint triggers + Lambda/Hatchet guides
│   ├── email.md               # Outbound email queue, provider registry, MCP tool, and envelope logs
│   ├── ai-mcp.md              # AI users, revocable API tokens, and MCP client setup
│   ├── file-storage.md        # Local & S3 file uploads, streaming, and file policies
│   ├── deploying.md           # Docker, secrets, SSL, poolers, CORS, and email
│   └── reference.md           # Complete API, operator, env var, and error reference
├── CHANGELOG.md               # Notable changes & releases
├── TODO.md                    # Public release checklist & upcoming milestones
├── TODO-DONE.md               # Completed milestones
├── .env.example               # Default environment settings
├── Dockerfile                 # Production container image
├── docker-compose.yml         # 3-mode Docker setup (bundled, external DB, SaaS demo)
├── docker-compose.realtime.yml # Freebase + Realtime Collaborative Rooms side-by-side Compose setup
├── docker-compose.dev.yml     # Local source-dev Postgres (`pnpm db:up`)
└── setup.sh                   # Interactive 60-second Docker setup wizard
```

## Quick Start (60 Seconds with Docker)

No cloning or building from source. All you need is **Docker** (`docker compose` v2).

### Option A: Interactive Setup Wizard (Recommended)

Run this in an empty folder:

```bash
curl -fsSL https://raw.githubusercontent.com/freebase-fun/freebase/main/setup.sh | bash
```

The wizard lets you pick a mode, sets up your admin login, generates strong random secrets, writes `.env`, and boots Freebase:

- **Bundled Postgres** (default) — Freebase + fresh Postgres 16 + persistent volumes
- **Existing Postgres** (`--profile external`) — point Freebase at your own `DATABASE_URL`
- **SaaS Starter Demo** (`--profile demo`) — Freebase + Postgres auto-seeded with `workspaces`, `tasks`, `tags`, `public` & `member` roles, `$USER_ID` row policies, and starter accounts

Check that server and database are talking:

```bash
curl http://localhost:3000/system/health
```

Then open [`http://localhost:3000/system/docs`](http://localhost:3000/system/docs) for live interactive API docs.

### Option B: Manual Docker Compose

Download [`docker-compose.yml`](docker-compose.yml), set `JWT_SECRET`, `CURSOR_SECRET`, and `POSTGRES_PASSWORD` (or `DATABASE_URL`) in `.env`, and boot any mode directly:

```bash
# Bundled Postgres
docker compose --profile bundled up -d

# Existing Postgres (set DATABASE_URL in .env)
docker compose --profile external up -d

# SaaS Starter Demo
docker compose --profile demo up -d
```

## Run from Source (Contributing)

If you want to hack on Freebase itself, use **the latest Node.js 22 LTS release** (selected by [`.node-version`](.node-version)), **pnpm 10.6.0**, and **Docker** (or local Postgres 14+):

Package installation enforces Node.js **22.23.5+ on the 22.x line, or 24.5.0+**. These minimums provide OpenSSL 3.5 support; older Node releases are unsupported. The `22` selector follows newer 22.x releases without a repository edit; CI resolves the latest matching release. The release image keeps its verified base digest for reproducible builds. The minimum is a security floor, not an exact version pin.

```bash
pnpm install
cp .env.example .env
pnpm db:up
pnpm dev
```

`pnpm db:up` uses `docker-compose.dev.yml` to start a local dev Postgres 16 container on port `54340` matching `.env.example`.

## Commands

| Command              | What It Does                                   |
| -------------------- | ---------------------------------------------- |
| `pnpm dev`           | Run server locally with live reload            |
| `pnpm build`         | Type-check and build all packages              |
| `pnpm start`         | Run compiled production server                 |
| `pnpm test`          | Run unit and real-Postgres integration tests   |
| `pnpm test:watch`    | Re-run tests as files change                   |
| `pnpm typecheck`     | Check TypeScript types across source and tests |
| `pnpm lint`          | Check code rules across all packages           |
| `pnpm format`        | Format TypeScript and Markdown files           |
| `pnpm format:check`  | Check formatting without changing files        |
| `pnpm docs:generate` | Regenerate `docs/reference.md` from source     |
| `pnpm docs:check`    | Verify `docs/reference.md` matches live source |
| `pnpm db:up`         | Start local dev Postgres in Docker             |
| `pnpm db:down`       | Stop local dev Postgres                        |

## HTTP Routes

| Route                                        | What It Does                                                       |
| -------------------------------------------- | ------------------------------------------------------------------ |
| `GET /:table`                                | List, filter, sort, page, or group rows                            |
| `GET /:table/:id`                            | Get one row by ID                                                  |
| `POST /:table`                               | Create a row and get the saved row back                            |
| `PATCH /:table/:id`                          | Update a row by ID and get the saved row back                      |
| `DELETE /:table/:id`                         | Delete a row by ID                                                 |
| `DELETE /:table?filter=...`                  | Delete matching rows (including join-table links)                  |
| `POST /system/batch`                         | Run multiple creates, updates, and deletes all-or-nothing          |
| `POST /system/login`                         | Sign in with password, magic link, or OAuth code; get fresh tokens |
| `POST /system/magic_link/request`            | Queue a single-use magic-link sign-in email                        |
| `GET /system/oauth/:provider`                | Start Google or GitHub sign-in (`/callback` returns a 60s code)    |
| `POST /system/refresh`                       | Trade a refresh token for fresh tokens                             |
| `POST /system/logout`                        | End a session right away                                           |
| `POST /system/password_reset/*`              | Send a reset email (`/request`) or set a new password (`/confirm`) |
| `POST /system/api_tokens`                    | Create an API token for an AI agent or script                      |
| `POST /system/mcp`                           | MCP endpoint for AI tools, limited to what the token can access    |
| `POST /system/files/upload`                  | Upload a file to local disk or S3                                  |
| `GET /system/files/:id/content`              | View, stream, or download a file                                   |
| `GET /system/docs`                           | Interactive API browser                                            |
| `GET /system/openapi.json`                   | Live OpenAPI 3.1 JSON, filtered to what you can access             |
| `GET /system/schema`                         | See tables, columns, indexes, and links (admin only)               |
| `/system/schema/*`                           | Add, edit, or drop tables, columns, and links (admin only)         |
| `POST /system/schema/refresh`                | Reload tables and OpenAPI docs after external DB changes           |
| `GET /system/health`                         | Check that server and database are up                              |
| `GET`, `PATCH /system/settings`              | Read or flip global settings (like WebSockets)                     |
| `GET`, `PATCH /system/tables`                | Turn WebSockets on or off per table                                |
| `ws://<host>/system/websockets`              | Live stream of row creates, updates, and deletes you can see       |
| `/system/triggers`                           | Create, pause, or delete data, auth, cron, and endpoint triggers   |
| `POST /system/automations/:idOrSlug`         | Run a custom sync or async automation endpoint by ID or slug       |
| `/system/jobs`, `/system/jobs/:id/retry`     | Inspect, prune, or replay trigger delivery jobs                    |
| `POST /system/emails/send`, `/system/emails` | Queue outbound emails and inspect or prune envelope delivery logs  |
| `/system/:slug`                              | Manage users, roles, rules, assignments, and API tokens            |

## Settings

All config lives in environment variables: database URL, port, CORS origins, secrets, first-boot admin login, limits, file storage, and email. Copy [`.env.example`](.env.example) for the full list and defaults.

## Deploy with Docker

Pull and run the published multi-arch Beta image directly (`linux/amd64` and `linux/arm64`, with a built-in `/system/health` container check):

```bash
docker run --rm -p 3000:3000 \
  -e DATABASE_URL="postgres://user:pass@host:5432/dbname" \
  -e JWT_SECRET="$(openssl rand -base64 36)" \
  -e CURSOR_SECRET="$(openssl rand -base64 36)" \
  ghcr.io/freebase-fun/freebase:beta
```

See [`docs/deploying.md`](docs/deploying.md) for SSL, connection poolers, S3 storage, and email setup.

## License

[Apache License 2.0](LICENSE)
