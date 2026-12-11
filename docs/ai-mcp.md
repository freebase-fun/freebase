# Connecting AI Agents Safely Over MCP

Give Cursor, Claude Desktop, or your own agent live access to your backend without handing over a database password or admin keys.

Every AI agent signs in as an `"ai"` user in `system_users` with its own revocable `freebase_...` API token. It runs through the **exact same** roles, row filters, column masks, and after-save `checkFilter` rollbacks as any human user — plus extra safety brakes so a confused prompt can't wipe tables by mistake.

```text
Cursor / Claude / Agent → HTTP (/system/mcp) or Stdio (freebase-mcp) → Token Check ("ai" user) → Access Gate → Query / Write / Schema → Postgres
```

- **Same rules, one place:** No separate "AI config file" to keep in sync. Edit a policy row in Postgres and the agent's allowed tables, columns, and tools update on the very next call.
- **No personal admin tokens in agent configs:** `/system/mcp` rejects `"human"` tokens with `403 FORBIDDEN`. You never risk pasting your personal admin login into a local IDE config.
- **Kill switch in one click:** Delete the token row or suspend the AI user to cut off access immediately.

---

## Quickest Way: Connect Cursor via Admin Studio (60 Seconds)

If you have Admin Studio running (`http://localhost:3000/system/studio`):

1. **Create an AI user** — Open **Users → New User**, choose **AI Agent**, and save.
2. **Set its access** — Assign a role/policy for scoped data access, or turn on **Admin Access** if you want Cursor to create tables and relationships for you.
3. **Copy the MCP config** — Click **Generate** under **Static API Token**, then click **Copy JSON** in the **Cursor / MCP Config** box (your live URL and one-time token are filled in automatically).
4. **Paste into Cursor:**
   - **Global (auto-connects in every project):** `~/.cursor/mcp.json`
   - **Single project:** `.cursor/mcp.json` (add `.cursor/mcp.json` to `.gitignore` so you never commit your token, then click **Enable** when Cursor prompts you)
5. **Start prompting** — Cursor connects to `/system/mcp` and only sees the tools and tables this AI user is allowed to use.

---

## Scripted / API Setup (5 Steps)

### Step 1: Create an `"ai"` User (`POST /system/users`)

Create a dedicated account for each agent or workflow with `"kind": "ai"`. AI users don't have passwords and can't use `/system/login` — they exist so every read, write, and `$USER_ID` filter knows which bot is acting:

```bash
curl -s -X POST http://localhost:3000/system/users \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "email": "triage-bot@example.com",
    "kind": "ai",
    "is_admin": false
  }'
```

```json
{
  "data": {
    "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "email": "triage-bot@example.com",
    "kind": "ai",
    "is_admin": false,
    "status": "active",
    "created_at": "2026-11-30T10:00:00.000Z",
    "updated_at": "2026-11-30T10:00:00.000Z"
  }
}
```

> **Tip:** Keep `"is_admin": false` for day-to-day data agents. Only set `"is_admin": true` when you specifically want an AI builder (like Cursor during local prototyping) to create or alter tables and relationships.

---

### Step 2: Create a Policy & Assign It to Your AI User

A fresh `"ai"` user starts with zero access (outside any `"public"` role you've configured). Open up only the tables, rows, and columns this agent needs to do its job.

Suppose your support triage bot needs to read open tickets (without seeing internal billing notes) and draft replies tagged with its own user ID:

1. **Create a policy (`POST /system/policies`):**

```bash
curl -s -X POST http://localhost:3000/system/policies \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "support-triage-ai",
    "description": "Read open tickets and create draft replies owned by this AI user",
    "rules": [
      {
        "table": "tickets",
        "action": "read",
        "columns": ["id", "subject", "body", "status", "priority", "created_at"],
        "rowFilter": { "status": { "_in": ["open", "pending"] } }
      },
      {
        "table": "ticket_replies",
        "action": "create",
        "columns": ["ticket_id", "body", "author_id", "is_draft"],
        "checkFilter": {
          "_and": [
            { "author_id": { "_equals": "$USER_ID" } },
            { "is_draft": { "_equals": true } }
          ]
        }
      }
    ]
  }'
```

2. **Attach it via a role or direct grant:**

Use a **role** (`/system/roles` → `/system/role_policies` → `/system/user_roles`) when several bots share the same job, or attach a **direct policy** (`/system/user_policies`) for a one-off grant:

```bash
# Option A: Assign a reusable role
curl -s -X POST http://localhost:3000/system/roles \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "triage-bots", "description": "Support triage AI agents"}'

curl -s -X POST http://localhost:3000/system/role_policies \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"role_id": "<ROLE_ID>", "policy_id": "<POLICY_ID>"}'

curl -s -X POST http://localhost:3000/system/user_roles \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", "role_id": "<ROLE_ID>"}'

# Option B: Or grant a policy directly to this AI user
curl -s -X POST http://localhost:3000/system/user_policies \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", "policy_id": "<POLICY_ID>"}'
```

Because permissions combine additively, you can give a role baseline read access and layer a temporary write policy onto one bot via `system_user_policies` — then delete that grant when the task finishes without touching the role.

---

### Step 3: Mint a Revocable `freebase_...` API Token (`POST /system/api_tokens`)

Mint a long-lived Bearer token for your AI user (with an optional TTL via `expires_in_seconds` or an exact `expires_at` timestamp):

```bash
curl -s -X POST http://localhost:3000/system/api_tokens \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "user_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "name": "cursor-triage-agent",
    "expires_in_seconds": 7776000
  }'
```

```json
{
  "data": {
    "token": "freebase_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c",
    "api_token": {
      "id": "5c1d7e2a-8b4f-4e9a-9c3d-1a2b3c4d5e6f",
      "user_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      "name": "cursor-triage-agent",
      "token_prefix": "freebase_9f8e7d6",
      "expires_at": "2027-02-28T10:00:00.000Z",
      "last_used_at": null,
      "created_at": "2026-11-30T10:00:00.000Z"
    }
  }
}
```

- **Copy `data.token` now:** Plaintext tokens are returned **once** at creation. Postgres stores only `token_prefix` and a SHA-256 `token_hash` (strictly write-only — never returned on reads or filterable).
- **Audit & revoke at `/system/api_tokens`:** Using a token updates `last_used_at` (throttled to once per minute under heavy concurrency). List active tokens at `GET /system/api_tokens` and revoke one right away with `DELETE /system/api_tokens/:id` (or suspend the user at `PATCH /system/users/:id` with `{"status": "suspended"}`).
- **Human scripts & CI too:** `"human"` users can also use `freebase_...` tokens on normal REST endpoints (`/posts`, `/system/batch`, `/system/files/upload`) for CLI scripts and CI jobs (omitting `user_id` mints a token for the signed-in caller if their policy allows `create` on `system_api_tokens`). Only `/system/mcp` requires `"kind": "ai"`.

---

### Step 4: Connect Your MCP Client (HTTP or Local Stdio)

You have two ways to connect depending on what your MCP host supports. Both hit the exact same `/system/mcp` engine under the hood.

#### Option A: Direct Streamable HTTP (`POST /system/mcp`)

For clients that speak MCP over HTTP (Cursor, custom TypeScript/Python agents, remote cloud runners), point directly at `/system/mcp` with `Authorization: Bearer freebase_...`.

In **Cursor**, paste this into `~/.cursor/mcp.json` (global, connects automatically) or `.cursor/mcp.json` in your repo root (add it to `.gitignore`, then click **Enable** when Cursor prompts you):

```json
{
  "mcpServers": {
    "freebase": {
      "url": "http://localhost:3000/system/mcp",
      "headers": {
        "Authorization": "Bearer freebase_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c"
      }
    }
  }
}
```

#### Option B: Local Stdio Bridge (`freebase-mcp`)

For desktop apps that launch local stdio subprocesses (Claude Desktop, CLI agents, or Cursor stdio mode), run the zero-dependency `freebase-mcp` bridge with the latest Node.js 22 LTS release (at least 22.23.5), `FREEBASE_URL`, and `FREEBASE_TOKEN`. Use an `https://` URL for a remote Freebase server:

```json
{
  "mcpServers": {
    "my-backend": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp/dist/cli.js"],
      "env": {
        "FREEBASE_URL": "http://localhost:3000",
        "FREEBASE_TOKEN": "freebase_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c"
      }
    }
  }
}
```

_(Once published to npm, `"command": "npx", "args": ["-y", "freebase-mcp"]` works the exact same way.)_

---

### Step 5: Understand Dynamic Tool Scoping & Delete Brakes

#### Tools Shrink to Fit What This AI User Can Actually Do

When an MCP client calls `tools/list`, the server checks the AI user's live policies and **only advertises tools that user can use**:

| Tool                                                                                                                                                                                                   | Shown When                           | Safety Hint              | What It Does                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_tables`                                                                                                                                                                                          | Always (for `"ai"` users)            | `readOnlyHint: true`     | Lists **only** tables/views where this AI user has >= 1 allowed action, plus allowed actions, readable/writable columns (never write-only secrets like `password_hash` or `token_hash`), primary keys, and permitted relations. |
| `query_records`                                                                                                                                                                                        | Can `read` >= 1 table                | `readOnlyHint: true`     | Lists, filters (`@freebase-fun/filters` camelCase JSON), sorts, pages (`limit`/`offset`/`after`/`count`), joins (`select`/`include`), or summarizes (`aggregate`/`groupBy`) permitted rows.                                     |
| `get_record`                                                                                                                                                                                           | Can `read` >= 1 table                | `readOnlyHint: true`     | Fetches one permitted record by `id` (with optional `select` and `include`).                                                                                                                                                    |
| `create_record`                                                                                                                                                                                        | Can `create` >= 1 writable table     | `destructiveHint: false` | Inserts a record (including transactional nested writes) and enforces `checkFilter`.                                                                                                                                            |
| `update_record`                                                                                                                                                                                        | Can `update` >= 1 table              | `destructiveHint: false` | Updates a permitted record by `id` (including nested writes) and enforces `checkFilter`.                                                                                                                                        |
| `delete_record`                                                                                                                                                                                        | Can `delete` >= 1 table              | `destructiveHint: true`  | Deletes one permitted record by `id` — **requires `confirmDelete: true`**.                                                                                                                                                      |
| `delete_records_by_filter`                                                                                                                                                                             | Can `delete` >= 1 table              | `destructiveHint: true`  | Bulk-deletes permitted rows matching a required filter — **requires `confirmDelete: true`**.                                                                                                                                    |
| `run_batch`                                                                                                                                                                                            | `batch` action allowed               | `destructiveHint: false` | Runs multi-step `$ref` writes in one transaction — **requires `confirmDelete: true`** if any step or nested payload deletes rows.                                                                                               |
| `invoke_automation`                                                                                                                                                                                    | Can `create` on `system_automations` | `destructiveHint: false` | Calls an enabled `endpoint` trigger (`POST /system/automations/:idOrSlug`) by UUID or slug with an optional JSON `payload` (also shown to admin AI users).                                                                      |
| `retry_job`                                                                                                                                                                                            | Can `update` `system_jobs`           | `destructiveHint: false` | Replays a `"failed"` trigger delivery job in `system_jobs` right away.                                                                                                                                                          |
| `send_email`                                                                                                                                                                                           | Can `create` on `system_emails`      | `destructiveHint: false` | Queues an outbound email (`POST /system/emails/send` parity) enforced by `system_emails` `create` policy and `checkFilter` rules.                                                                                               |
| `inspect_schema`, `inspect_table`, `create_table`, `rename_table`, `delete_table`, `add_column`, `update_column`, `delete_column`, `create_relationship`, `update_relationship`, `delete_relationship` | Admin AI only (`schema:manage`)      | Scoped per tool          | Inspects and alters user tables, columns, and relationships (plus custom columns and links on `system_users`, `system_files`, and `system_roles`) live over MCP.                                                                |

- **Real-world impact:** A read-only research bot never even sees `create_record`, `update_record`, or `delete_record` in its context window, saving tokens and preventing wasted write attempts. Even if a prompt tricks an agent into calling an unlisted tool directly, `tools/call` runs the exact same `AccessGate` check and rejects it (`NOT_FOUND`).

#### Two-Step `confirmDelete: true` Brakes

Granting `delete` (or admin schema access) still keeps guardrails in front of irreversible actions:

1. **Row deletes (`delete_record`, `delete_records_by_filter`, and destructive `run_batch` / nested deletes):** Calling any delete tool without `"confirmDelete": true` fails safely before touching Postgres, prompting the MCP host or human operator to confirm intent explicitly.
2. **Schema drops (`delete_table`, `delete_column`, `delete_relationship` with `dropColumn: true`):** Even for an `is_admin: true` AI builder, dropping a table or column that already contains rows returns `409 CONFLICT` with the exact row count unless `"confirmDelete": true` is passed.

---

## Next Steps

- **Fine-tune roles, column masking, and `checkFilter` rules:** [`permissions.md`](permissions.md)
- **See every filter operator and nested `select` / `include` option:** [`reading-data.md`](reading-data.md)
- **Learn nested relation writes and `$ref` batches:** [`writing-data.md`](writing-data.md)
- **Look up full route, env var, and error specs:** [`reference.md`](reference.md)
