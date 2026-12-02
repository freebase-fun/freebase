***WARNING! EXPERIMENTAL PRE-BETA RELEASE**

> This app was vibe coded in a weekend, without even _pretending_ to look at or review any of the actual code produced. We didn't even "kick the tires" with a solid performance test. Or do feature cleanup. So don't use it in Prod yet... That aside, good luck have fun! :)

# Backend-in-a-Box

Point at an existing Postgres 14+ database. Get a working, access-controlled backend right away.

No setup on your database. No code generation. Permissions and settings live as rows in Postgres — edit them live, no redeploy.

## What You Can Do

- **Read and write any table:** Instant REST API for every table.
- **Change tables live:** Add, edit, and link tables over HTTP. Indexes happen automatically, non-empty tables won't drop by accident, no restarts.
- **Pull related rows in one trip:** Parent and linked rows back in one request, one query.
- **Filter, sort, and group:** Plain JSON filters across columns, linked tables, who's signed in, or time. Counts, sums, averages, and group-bys built in.
- **Page small or huge tables:** Simple offsets for small lists, bookmarks when tables get big.
- **Save multi-step work all-or-nothing:** Nested writes and batches in one transaction. One step fails, the whole thing rolls back.
- **Lock down rows and columns:** Closed by default. Rules live as rows in Postgres, checked on every request.
- **Upload and stream files:** Local disk or S3, same access rules. Streams video and audio, deletes the file when the row is deleted.
- **Push live changes over WebSockets:** Row creates, updates, and deletes sent live. Users only get what they're allowed to see. Turn on globally or per table.
- **Triggers and automations:** Catch row changes, sign-ins, cron schedules, or custom endpoints in Postgres, and hand off work to Lambda, Hatchet, or any URL with retries and short-lived user tokens.
- **Send reliable emails:** Queue emails in Postgres (`POST /system/email/send` and MCP `send_email`) through a generic provider registry (`log`, `resend`, `smtp`, `webhook`) with smart retries and privacy-safe envelope logs.
- **Sign in people and scripts:** Email/password, magic links, Google/GitHub sign-in, Clerk & company SSO tokens, password resets, and sessions or API tokens you can cut off anytime.
- **Plug in AI tools safely:** Cursor, Claude Desktop, and CLI agents connect over MCP under the same row and column rules.
- **Docs that update themselves:** Built-in API browser and OpenAPI docs update when tables change, and only show what you have access to.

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
│   ├── admin-ui/              # Grayscale L1–L5 Admin GUI (TanStack Router/Query, React Flow, Zustand)
│   ├── mcp/                   # Standalone stdio MCP bridge for Cursor, Claude Desktop, and CLIs
│   └── filters/               # Shared JSON filter parser and validator
├── testing/
│   └── postgres/              # Disposable real-Postgres container runner for tests
├── docs/
│   ├── quickstart.md          # 5-minute end-to-end build guide
│   ├── architecture.md        # Core rules, tradeoffs, routing, and roadmap
│   ├── tables-and-links.md    # Existing Postgres discovery & HTTP schema builder
│   ├── reading-data.md        # Fields, joins, filters, bookmarks, and summaries
│   ├── writing-data.md        # CRUD, transactional nested writes, and batches
│   ├── auth.md                # Users, sessions, passwordless, social & SSO sign-in, and API tokens
│   ├── permissions.md         # Allow-only roles, policies, row/check filters, and masking
│   ├── websockets.md          # Live WebSocket subscriptions, toggles, and policy filtering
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
└── docker-compose.yml         # Local dev Postgres
```

## Quick Start

### What You Need

- **Node.js** `20+`
- **pnpm** `9+`
- **Postgres** `14+` (or Docker for the local dev database)

### 1. Install

```bash
pnpm install
```

### 2. Start local Postgres

```bash
cp .env.example .env
pnpm db:up
```

Starts Postgres 16 on port `54340` matching `.env.example`.

### 3. Run the server

```bash
pnpm dev
```

Check that server and database are talking:

```bash
curl http://localhost:3000/system/health
```

## Commands

| Command              | What It Does                                   |
| -------------------- | ---------------------------------------------- |
| `pnpm dev`           | Run server locally with live reload            |
| `pnpm dev:ui`        | Run Admin UI locally with Vite hot reload      |
| `pnpm seed:mvp`      | Seed minimal demo tables, rows, roles & files  |
| `pnpm seed:wipe`     | Drop seeded demo tables, roles, users & files  |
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

| Route                                       | What It Does                                                       |
| ------------------------------------------- | ------------------------------------------------------------------ |
| `GET /:table`                               | List, filter, sort, page, or group rows                            |
| `GET /:table/:id`                           | Get one row by ID                                                  |
| `POST /:table`                              | Create a row and get the saved row back                            |
| `PATCH /:table/:id`                         | Update a row by ID and get the saved row back                      |
| `DELETE /:table/:id`                        | Delete a row by ID                                                 |
| `DELETE /:table?filter=...`                 | Delete matching rows (including join-table links)                  |
| `POST /system/batch`                        | Run multiple creates, updates, and deletes all-or-nothing          |
| `POST /system/login`                        | Sign in with password, magic link, or OAuth code; get fresh tokens |
| `POST /system/magic-link/request`           | Queue a single-use magic-link sign-in email                        |
| `GET /system/oauth/:provider`               | Start Google or GitHub sign-in (`/callback` returns a 60s code)    |
| `POST /system/refresh`                      | Trade a refresh token for fresh tokens                             |
| `POST /system/logout`                       | End a session right away                                           |
| `POST /system/password-reset/*`             | Send a reset email (`/request`) or set a new password (`/confirm`) |
| `POST /system/api-tokens`                   | Create an API token for an AI agent or script                      |
| `POST /system/mcp`                          | MCP endpoint for AI tools, limited to what the token can access    |
| `POST /system/files/upload`                 | Upload a file to local disk or S3                                  |
| `GET /system/files/:id/content`             | View, stream, or download a file                                   |
| `GET /system/docs`                          | Interactive API browser                                            |
| `GET /system/openapi.json`                  | Live OpenAPI 3.1 JSON, filtered to what you can access             |
| `GET /system/schema`                        | See tables, columns, indexes, and links (admin only)               |
| `/system/schema/*`                          | Add, edit, or drop tables, columns, and links (admin only)         |
| `POST /system/schema/refresh`               | Reload tables and OpenAPI docs after external DB changes           |
| `GET /system/health`                        | Check that server and database are up                              |
| `GET`, `PATCH /system/settings`             | Read or flip global settings (like WebSockets)                     |
| `GET`, `PATCH /system/tables`               | Turn WebSockets on or off per table                                |
| `ws://<host>/system/websockets`             | Live stream of row creates, updates, and deletes you can see       |
| `/system/triggers`                          | Create, pause, or delete data, auth, cron, and endpoint triggers   |
| `POST /system/automations/:idOrSlug`        | Run a custom sync or async automation endpoint by ID or slug       |
| `/system/jobs`, `/system/jobs/:id/retry`    | Inspect, prune, or replay trigger delivery jobs                    |
| `POST /system/email/send`, `/system/emails` | Queue outbound emails and inspect or prune envelope delivery logs  |
| `/system/:slug`                             | Manage users, roles, rules, assignments, and API tokens            |

## Settings

All config lives in environment variables: database URL, port, CORS origins, secrets, first-boot admin login, limits, file storage, and email. Copy [`.env.example`](.env.example) for the full list and defaults.

## Deploy with Docker

Build and run the production image (includes a built-in `/system/health` container check):

```bash
docker build -t backend-in-a-box .

docker run --rm -p 3000:3000 \
  -e DATABASE_URL="postgres://user:pass@host:5432/dbname" \
  -e JWT_SECRET="replace-with-32-plus-char-secret" \
  -e CURSOR_SECRET="replace-with-32-plus-char-secret" \
  backend-in-a-box
```

## License

[Apache License 2.0](LICENSE)
