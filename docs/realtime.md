# Realtime Collaborative Rooms

Live, Google Docs-style editing where multiple humans and AI agents edit the same Freebase database column or stored file at the same time — complete with conflict-free merging, live cursors, and Freebase's existing row and column permissions.

Realtime Collaborative Rooms runs as a standalone sidecar (`@freebase-fun/realtime`) alongside Freebase. It requires zero changes to Freebase core and talks strictly over Freebase's normal HTTP API.

---

## Built-in WebSockets vs. Realtime Collaborative Rooms

Freebase ships two different realtime tools. Pick the one that fits what you're building:

| Need                     | Built-in WebSockets (`docs/websockets.md`)                   | Realtime Collaborative Rooms (`@freebase-fun/realtime`)                             |
| ------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| **What it does**         | Pushes committed row `create`, `update`, and `delete` events | Merges live keystrokes, rich text, and JSON edits with cursors                      |
| **Best for**             | Dashboards, activity feeds, kanban boards, notifications     | Collaborative docs, notes, code editors, whiteboards, AI co-editing                 |
| **Conflict handling**    | Last write wins on HTTP save                                 | Conflict-free CRDT merging (Yjs)                                                    |
| **Presence & cursors**   | No                                                           | Yes — live human and AI cursors via Yjs Awareness                                   |
| **Extra infrastructure** | None (built into Freebase)                                   | One sidecar container (`packages/realtime`); optional Redis for multi-replica scale |

---

## How It Works

```text
  Browsers (Humans)         AI Agents (API Token)
         \                         /
          \    WebSocket + Yjs    /
           v                     v
     +---------------------------------+
     |  Realtime Sidecar (:3001)       |
     |  Hocuspocus + Yjs + Codecs      |
     +-------+-----------------+-------+
             |                 |
   HTTP API  |                 |  Yjs Merge History
   (Auth,    |                 |  (Local disk or S3/MinIO)
   Read,     v                 v
   Auto-Save)+----------+   +----------------+
             | Freebase |   | /app/data or   |
             | (:3000)  |   | S3 Bucket      |
             +----+-----+   +----------------+
                  |
                  v
             +----------+
             | Postgres |
             +----------+
```

1. **Client connects** to `ws://<realtime-host>/realtime/<room>` with a normal Freebase Bearer token (JWT or `freebase_...` API token).
2. **Sidecar checks Freebase** directly over HTTP to confirm the caller can read the target row or file, and whether they can also edit it.
3. **Live edits merge in memory** via Yjs while presence and cursors broadcast to everyone in the room.
4. **Two-layer persistence** writes Yjs merge state to local disk (or S3/MinIO) and debounces readable auto-saves back to the Freebase row or file.

---

## Quickstart

### Option A: Docker Compose (Recommended)

Use [`docker-compose.realtime.yml`](../docker-compose.realtime.yml) to run Postgres, Freebase (`:3000`), and the Realtime sidecar (`:3001`) side by side.

1. Make sure `.env` sets `JWT_SECRET` and `CURSOR_SECRET` (32+ characters each — run `./setup.sh` if you don't have a `.env` yet).
2. List the columns or files you want to expose in `REALTIME_ALLOWED_TARGETS`, then start the stack:

```bash
REALTIME_ALLOWED_TARGETS="posts:body:text,docs:content:richtext,files:*:text" \
  docker compose -f docker-compose.realtime.yml up -d --build
```

3. Verify both servers are healthy:

```bash
curl http://localhost:3000/system/health
curl http://localhost:3001/health
curl http://localhost:3001/ready
```

### Option B: Local Source Dev

With Freebase already running on `http://localhost:3000`:

```bash
cp packages/realtime/.env.example packages/realtime/.env
# Edit packages/realtime/.env to set REALTIME_ALLOWED_TARGETS
pnpm --filter @freebase-fun/realtime dev
```

The sidecar listens on `http://localhost:3001` (`ws://localhost:3001/realtime/<room>`).

---

## Room Naming & Allowed Targets

Rooms are **deny-by-default**. A client can only open a room if its target is explicitly allowed in `REALTIME_ALLOWED_TARGETS` (or enabled in the optional `realtime_targets` config table).

### Room Name Formats

Each room maps to either **one column on one row** or **one stored file**:

```text
WebSocket URL:  ws://<realtime-host>/realtime/<room>

Table column:   table:<table_name>:<row_id>:<column_name>
                e.g. table:posts:42:body

Stored file:    file:<file_id>
                e.g. file:a1b2c3d4-e5f6-7890-abcd-ef1234567890
```

Scoping rooms to a single column maps cleanly to Freebase's column permissions, so private columns on the same row can never leak into a shared document.

### Configuring `REALTIME_ALLOWED_TARGETS`

Pass a comma-separated list of `<target>:<format>` rules:

```bash
REALTIME_ALLOWED_TARGETS=posts:body:text,docs:content:richtext,boards:state:json,files:*:text
```

- **Table target:** `<table>:<column>:<format>` — e.g. `posts:body:text`
- **File target:** `files:*:<format>` (any file the user can access) or `files:<file_id>:<format>`

---

## Document Formats & Pluggable Codecs

Every allowed target specifies one of three built-in formats:

| Format     | Yjs Shared Type           | Good For                                      | Stored in Freebase As         |
| ---------- | ------------------------- | --------------------------------------------- | ----------------------------- |
| `text`     | `Y.Text`                  | Plain text, Markdown, YAML, HTML, source code | Plain UTF-8 string            |
| `json`     | `Y.Map` / structured JSON | Configs, whiteboards, canvas state, forms     | JSON object / value           |
| `richtext` | `Y.XmlFragment`           | Block editors like Tiptap or ProseMirror      | Serialized JSON/HTML document |

Codecs sit behind a small pluggable interface in `packages/realtime/src/codecs/`, so you can register custom document serializers if you embed `@freebase-fun/realtime` programmatically.

---

## Auth, Permissions & Live AI Agents

The sidecar never bypasses Freebase's access control:

- **Same tokens everywhere:** Humans connect with their normal Freebase access token (JWT). AI agents connect with their revocable `freebase_...` API token.
- **Read vs. Edit enforcement:** On connect, the sidecar queries Freebase using the caller's token.
  - If the caller cannot read the row or file, the connection is rejected.
  - If the caller can read the target but cannot update it, the sidecar marks the connection **read-only** — they see live edits and cursors, but their edits are blocked.
- **Live AI co-editing:** An AI agent joins the exact same room as humans, applies edits to the shared `Y.Doc`, and broadcasts its own live cursor (`kind: 'ai'`) so people can watch the agent work in real time.
- **15-minute tokens & live revocation:** Short-lived access tokens stay as-is. `@freebase-fun/realtime-client` refreshes tokens before expiry and reconnects silently, while the sidecar re-checks permissions every `REALTIME_AUTH_RECHECK_MS` (default `60s`) so suspended users, revoked API tokens, or tightened policies get disconnected live.

---

## Auto-Save & Persistence

Realtime uses a **two-layer save model** so live edits are neither lost on crash nor spamming Postgres on every keystroke:

1. **Merge history storage (local disk or S3/MinIO):**
   - Stores the binary Yjs document state (`REALTIME_STORAGE_DRIVER=local` in `REALTIME_STORAGE_DIR`, or `REALTIME_STORAGE_DRIVER=s3` for S3/R2/MinIO).
   - Preserves full CRDT merge history across container restarts so concurrent offline edits still merge cleanly.
2. **Debounced auto-save back to Freebase:**
   - Serializes the readable document via its codec and writes it back to the Freebase row (`PATCH /<table>/<id>`) or file.
   - Runs after `REALTIME_SAVE_DEBOUNCE_MS` of quiet time (default `2000ms`), at least once every `REALTIME_SAVE_MAX_WAIT_MS` during continuous typing (default `10000ms`), and immediately when the last user leaves the room.
3. **Hybrid save attribution:**
   - Saves use the **last active editor's token** so Freebase audit trails and permissions attribute the write to the person or AI agent who edited it.
   - If that user's short-lived token expired mid-debounce, the sidecar can optionally fall back to `FREEBASE_SERVICE_TOKEN` so unsaved work is never dropped.
4. **Graceful shutdown:**
   - On `SIGINT` or `SIGTERM`, the sidecar flushes all dirty rooms to both merge storage and Freebase before exiting.

---

## Optional: Dynamic Config Table (`realtime_targets`)

If you want to turn collaborative rooms on or off without restarting the sidecar, create a table in Freebase (for example `realtime_targets`) and point the sidecar at it:

```bash
FREEBASE_CONFIG_TABLE=realtime_targets
FREEBASE_SERVICE_TOKEN=freebase_...
REALTIME_CONFIG_POLL_MS=30000
```

Expected columns:

| Column      | Type                 | Purpose                                        |
| ----------- | -------------------- | ---------------------------------------------- |
| `target`    | `text` (unique)      | `"posts:body"` or `"files:*"`                  |
| `format`    | `text`               | `"text"`, `"json"`, or `"richtext"`            |
| `enabled`   | `boolean`            | Toggle live rooms on or off without restarting |
| `max_users` | `integer` (nullable) | Optional per-target room cap override          |

The sidecar polls `FREEBASE_CONFIG_TABLE` every `REALTIME_CONFIG_POLL_MS` (default `30s`) and merges enabled rows with any static `REALTIME_ALLOWED_TARGETS`.

---

## Optional: Horizontal Scaling with Redis

A single Realtime container comfortably handles hundreds of concurrent users with zero external dependencies.

When you need multiple Realtime containers behind a load balancer:

1. Point every Realtime container at the same `REDIS_URL` (for cross-instance Yjs sync and awareness) and shared `REALTIME_STORAGE_DRIVER=s3` (so any container can load/save merge history).
2. With `docker-compose.realtime.yml`, enable the built-in `redis` service using the `scale` profile:

```bash
REDIS_URL=redis://redis:6379 \
  docker compose -f docker-compose.realtime.yml --profile scale up -d --build
```

---

## Client Helper (`@freebase-fun/realtime-client`)

`@freebase-fun/realtime-client` is a lightweight client package for browsers and Node.js AI agents. It wraps `@hocuspocus/provider` and `yjs` with automatic token refresh, silent reconnects, read-only status callbacks, and human/AI presence helpers.

### Browser Example (Human Editor)

```ts
import { connectRealtimeRoom } from '@freebase-fun/realtime-client';

const room = connectRealtimeRoom({
  url: 'ws://localhost:3001/realtime',
  target: { type: 'table', table: 'posts', id: '42', column: 'body' },
  getToken: () => auth.getFreshAccessToken(),
  user: {
    name: 'Eron',
    color: '#4f46e5',
    kind: 'human',
  },
  onStatus: (status) => {
    console.log('Room status:', status);
  },
  onReadOnly: (isReadOnly) => {
    editor.setEditable(!isReadOnly);
  },
});

// Bind room.doc (Y.Doc) and room.awareness to your editor (Tiptap, CodeMirror, Monaco, etc.)
const yText = room.doc.getText('content');

// Clean disconnect when unmounting
room.destroy();
```

### AI Agent Example (Node.js with API Token)

```ts
import { connectRealtimeRoom } from '@freebase-fun/realtime-client';

const room = connectRealtimeRoom({
  url: 'ws://localhost:3001/realtime',
  target: { type: 'table', table: 'posts', id: '42', column: 'body' },
  getToken: () => process.env.FREEBASE_AI_TOKEN!, // freebase_...
  user: {
    name: 'Copy Editor Bot',
    color: '#10b981',
    kind: 'ai',
  },
});

// Stream edits directly into the shared document — humans see changes & cursor live
const yText = room.doc.getText('content');
yText.insert(yText.length, '\n\n## Summary\nDrafted live by AI.');

// Disconnect once finished (triggers debounced auto-save to Freebase)
room.destroy();
```

---

## Health & Readiness Endpoints

The sidecar exposes two unauthenticated HTTP endpoints for container orchestrators and load balancers:

- `GET /health` — Liveness probe. Returns `200 OK` with live room and connection counts:
  ```json
  { "status": "ok", "rooms": 4, "connections": 12 }
  ```
- `GET /ready` — Readiness probe. Verifies connectivity to Freebase, merge storage, and Redis (when enabled):
  ```json
  { "status": "ready", "freebase": "ok", "storage": "ok", "redis": "disabled" }
  ```

---

## Environment Variables

All configuration lives in environment variables (see [`packages/realtime/.env.example`](../packages/realtime/.env.example)):

| Variable                      | Default                 | Description                                                                        |
| ----------------------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| `FREEBASE_URL`                | `http://localhost:3000` | Base URL of your Freebase server (required)                                        |
| `REALTIME_ALLOWED_TARGETS`    | `""`                    | Comma-separated `<target>:<format>` allowlist, e.g. `posts:body:text,files:*:text` |
| `PORT`                        | `3001`                  | HTTP & WebSocket listen port                                                       |
| `HOST`                        | `0.0.0.0`               | Network interface to bind                                                          |
| `CORS_ORIGINS`                | `*`                     | Allowed browser origins (comma-separated or `*`)                                   |
| `REALTIME_MAX_CONNECTIONS`    | `1000`                  | Maximum concurrent WebSocket connections per container                             |
| `REALTIME_MAX_USERS_PER_ROOM` | `50`                    | Maximum concurrent users in a single room                                          |
| `REALTIME_MAX_DOCUMENT_BYTES` | `5242880`               | Maximum Yjs document size in bytes (`5 MB`)                                        |
| `REALTIME_SAVE_DEBOUNCE_MS`   | `2000`                  | Quiet period before auto-saving back to Freebase                                   |
| `REALTIME_SAVE_MAX_WAIT_MS`   | `10000`                 | Maximum wait between auto-saves during continuous editing                          |
| `REALTIME_AUTH_RECHECK_MS`    | `60000`                 | Interval to re-verify active connections against Freebase permissions              |
| `FREEBASE_CONFIG_TABLE`       | `""`                    | Optional Freebase table name for dynamic target config (e.g. `realtime_targets`)   |
| `FREEBASE_SERVICE_TOKEN`      | `""`                    | Optional `freebase_...` token for config polling and expired-token save fallback   |
| `REALTIME_CONFIG_POLL_MS`     | `30000`                 | Polling interval for `FREEBASE_CONFIG_TABLE`                                       |
| `REALTIME_STORAGE_DRIVER`     | `local`                 | Merge history backend: `local` or `s3`                                             |
| `REALTIME_STORAGE_DIR`        | `./.realtime-data`      | Directory for local Yjs state (`/app/data` in Docker)                              |
| `S3_ENDPOINT`                 | `""`                    | Custom S3-compatible endpoint (MinIO, Cloudflare R2, etc.)                         |
| `S3_REGION`                   | `us-east-1`             | S3 bucket region                                                                   |
| `S3_BUCKET`                   | `""`                    | S3 bucket name when `REALTIME_STORAGE_DRIVER=s3`                                   |
| `S3_ACCESS_KEY_ID`            | `""`                    | S3 access key                                                                      |
| `S3_SECRET_ACCESS_KEY`        | `""`                    | S3 secret key                                                                      |
| `S3_PREFIX`                   | `realtime/`             | Object key prefix inside the S3 bucket                                             |
| `REDIS_URL`                   | `""`                    | Optional Redis URL (e.g. `redis://redis:6379`) for multi-container scaling         |
