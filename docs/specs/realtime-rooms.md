# Realtime Collaborative Rooms

> Context: Freebase WebSockets push whole-row updates after a save. We want live, Google Docs-style editing where multiple humans and AI agents edit the same database field or file at the same time — without bloating Freebase core.

- Status: Built & Verified
- Packages: `packages/realtime` (server sidecar) and `packages/realtime-client` (browser & AI client)
- Docs: [`docs/realtime.md`](../realtime.md)

---

### Core Architecture

- Runs as a standalone sidecar container beside Freebase.
- Zero changes to Freebase core — talks purely over Freebase's normal HTTP API.
- Uses Yjs for conflict-free merging and live cursors, wrapped in Hocuspocus for rooms and auto-save.
- Easy to split into its own repo later if needed.

---

### Folder Structure

```text
freebase/
├── docker-compose.realtime.yml      # Freebase + Realtime side-by-side example
├── docs/
│   ├── realtime.md                  # End-user setup, scaling & client docs
│   └── specs/
│       └── realtime-rooms.md        # This spec
└── packages/
    ├── realtime/                    # Standalone sidecar server
    │   ├── Dockerfile               # Independent container image
    │   ├── .env.example
    │   ├── package.json
    │   ├── tsconfig.json
    │   └── src/
    │       ├── index.ts             # Programmatic entrypoint
    │       ├── cli.ts               # Server boot + graceful shutdown
    │       ├── config.ts            # Typed env vars & allowed target rules
    │       ├── server.ts            # Hocuspocus server, limits & /health
    │       ├── freebase-client.ts   # HTTP auth, OpenAPI checks & row/file IO
    │       ├── dynamic-config.ts    # Optional Freebase config table polling
    │       ├── codecs/              # Document formats (text, json, richtext)
    │       ├── storage/             # Yjs merge state (local disk & S3/MinIO)
    │       └── __tests__/           # Unit + live Freebase integration tests
    └── realtime-client/             # Lightweight browser & AI agent helper
        ├── package.json
        ├── tsconfig.json
        └── src/
            ├── index.ts             # Room connector + auto token refresh
            ├── awareness.ts         # Human & AI cursor/presence helpers
            └── index.test.ts
```

---

### Rooms & Allowed Targets

- V1 supports **one column on one row** and **one stored file** per room.
  - Cleanest security model — maps straight to Freebase's column permissions with zero risk of leaking private columns.
  - Room naming stays extensible so we can add explicit multi-column row rooms later (like title + body together) without breaking V1.
- Deny-by-default: you explicitly list which tables, columns, or files can open live rooms.
- Optional dynamic config: point at a Freebase table to toggle allowed rooms live without restarting.

```text
WebSocket:  ws://<realtime-host>/realtime/<room>

Room formats:
  table:<table_name>:<row_id>:<column_name>   # e.g. table:posts:42:body
  file:<file_id>                              # e.g. file:a1b2c3d4-...

HTTP Endpoints:
  GET /health   -> 200 { status: "ok", rooms: 4, connections: 12 }
  GET /ready    -> 200 { status: "ready", freebase: "ok", storage: "ok", redis: "disabled" }
```

Optional dynamic config table (`realtime_targets` in Freebase):

```text
Column         Type      Purpose
-------------  --------  ------------------------------------------------
target         text      "posts:body" or "files:*" (unique)
format         text      "text" | "json" | "richtext"
enabled        boolean   Toggle live rooms on/off without restarting
max_users      integer   Optional per-target room cap override
```

---

### Auth, Permissions & AI Agents

- Every person or AI agent joins with their normal Freebase token.
- The sidecar checks Freebase directly to see if they can read or edit that target.
  - Read-only users see live edits and cursors, but cannot type.
  - AI agents join the exact same room with their API token and show their own live cursor.
- Keep 15-minute access tokens as-is.
  - The client helper refreshes tokens before expiry and reconnects silently.
  - Active connections re-check permissions periodically so suspended or revoked users get kicked out live.

---

### Document Formats & Auto-Save

- Three built-in formats behind a tiny pluggable/extensible interface:
  - Text (plain text, Markdown, YAML, HTML, code)
  - JSON (structured data, configs, whiteboards)
  - Rich text (block editors like Tiptap or ProseMirror)
- Two-layer saving so edits are never lost:
  - Save live merge history to local disk by default, or S3/MinIO when configured.
  - Auto-save readable content back to the Freebase row or file on a short timer and when the last person leaves.
- Hybrid save auth:
  - Save using the last active editor's token so changes stay attributed to them.
  - Fall back to an optional service token if their token expired mid-debounce.
- Graceful shutdown flushes all unsaved rooms before the container exits.

---

### Configuration (`packages/realtime/.env.example`)

```bash
# Required
FREEBASE_URL=http://localhost:3000
REALTIME_ALLOWED_TARGETS=posts:body:text,docs:content:richtext,files:*:text

# Server & Limits
PORT=3001
HOST=0.0.0.0
CORS_ORIGINS=*
REALTIME_MAX_CONNECTIONS=1000
REALTIME_MAX_USERS_PER_ROOM=50
REALTIME_MAX_DOCUMENT_BYTES=5242880   # 5 MB

# Auto-Save & Auth Checks
REALTIME_SAVE_DEBOUNCE_MS=2000
REALTIME_SAVE_MAX_WAIT_MS=10000
REALTIME_AUTH_RECHECK_MS=60000

# Optional: Dynamic Config Table & Stale-Token Fallback
FREEBASE_CONFIG_TABLE=realtime_targets
FREEBASE_SERVICE_TOKEN=freebase_...
REALTIME_CONFIG_POLL_MS=30000

# Optional: Merge History Storage (defaults to local disk)
REALTIME_STORAGE_DRIVER=local         # local | s3
REALTIME_STORAGE_DIR=./.realtime-data
S3_ENDPOINT=
S3_REGION=us-east-1
S3_BUCKET=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_PREFIX=realtime/

# Optional: Multi-Container Scaling (leave blank for single container)
REDIS_URL=
```

---

### Production Hardening & Scaling

- Configurable guardrails for max users per room, total connections, doc size, and browser origins.
- Optional Redis support only when running multiple realtime containers.
- Health and readiness endpoints plus structured logs (never logging tokens or document content).

---

### Thin Client Helper (`packages/realtime-client`)

- Lives in its own lightweight package so frontend apps never pull server code.
- Handles automatic token refresh, silent reconnects, read-only state, and human/AI cursors.

```ts
import { connectRealtimeRoom } from '@freebase-fun/realtime-client';

const room = connectRealtimeRoom({
  url: 'ws://localhost:3001/realtime',
  target: { type: 'table', table: 'posts', id: '42', column: 'body' },
  getToken: () => auth.getFreshAccessToken(),
  user: { name: 'Eron', color: '#4f46e5', kind: 'human' }, // or kind: 'ai'
  onStatus: (status) => {},
  onReadOnly: (isReadOnly) => {},
});

// room.doc       -> Y.Doc
// room.awareness -> Live human + AI cursors & presence
// room.destroy() -> Clean disconnect
```

---

### Done When

- Two browsers and an AI agent edit the same Freebase row or file live with cursors.
- Freebase permissions enforce read-only vs. edit access and live revocation.
- Edits survive restarts and flush cleanly back to Freebase.
- Setup, scaling, and client usage are documented in `docs/realtime.md`.
