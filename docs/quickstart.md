# 5-Minute Quickstart

Spin up a working Postgres-backed API from scratch in five minutes. You will boot the server, explore live interactive docs, create linked tables over HTTP, save nested records in one transaction, and lock rows down to their owner.

## What You Need

- **Docker** (`docker compose` v2) — no Node.js, pnpm, or `git clone` required
- `curl` (for testing requests)

## 1. Boot Freebase in 60 Seconds

Run the interactive setup wizard in an empty folder:

```bash
mkdir freebase && cd freebase
curl -fsSL https://raw.githubusercontent.com/freebase-fun/freebase/main/setup.sh | bash
```

Pick **1) Bundled Postgres** (or **3) SaaS Starter Demo** if you want pre-seeded workspaces, tasks, roles, and row policies to explore right away). The wizard generates strong random secrets, sets up your admin login, writes `.env`, and starts the containers.

> Want to run from source instead? Clone the repo and run `pnpm install && cp .env.example .env && pnpm db:up && pnpm dev` (set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` first).

Check that the server and Postgres are talking:

```bash
curl -s http://localhost:3000/system/health
```

```json
{
  "data": {
    "status": "ok",
    "database": "connected",
    "timestamp": "2026-11-29T18:00:00.000Z"
  }
}
```

## 2. Sign In and Open Interactive Docs

Sign in with your admin credentials and save both your short-lived access token (`$TOKEN`) and admin user ID (`$ADMIN_ID`):

```bash
LOGIN_JSON=$(curl -s -X POST http://localhost:3000/system/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"admin-password-123"}')

TOKEN=$(printf '%s' "$LOGIN_JSON" | node -pe 'JSON.parse(fs.readFileSync(0,"utf8")).data.access_token')
ADMIN_ID=$(printf '%s' "$LOGIN_JSON" | node -pe 'JSON.parse(fs.readFileSync(0,"utf8")).data.user.id')
```

Now open [`http://localhost:3000/system/docs`](http://localhost:3000/system/docs) in your browser, paste `$TOKEN` into the top Bearer bar, and click **Load Spec**. That loads the live Scalar API explorer with your admin permissions — every table or column you create below shows up there as soon as you reload the spec, and Try-It calls send your token automatically.

## 3. Create `projects` and `tasks` Over HTTP

Create a `projects` table (pointing `owner_id` at `system_users`) and a `tasks` table:

```bash
curl -s -X POST http://localhost:3000/system/schema/tables \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "projects",
    "columns": [
      { "name": "name", "type": "text", "nullable": false },
      {
        "name": "owner_id",
        "type": "uuid",
        "nullable": false,
        "references": { "table": "system_users", "onDelete": "cascade" }
      }
    ]
  }'
```

```bash
curl -s -X POST http://localhost:3000/system/schema/tables \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "tasks",
    "columns": [
      { "name": "title", "type": "text", "nullable": false },
      { "name": "done", "type": "boolean", "nullable": false, "defaultValue": false }
    ]
  }'
```

Now wire `tasks` to `projects`. One call adds `project_id`, creates the foreign key, indexes the link column, and reloads live routes:

```bash
curl -s -X POST http://localhost:3000/system/schema/relationships \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "many-to-one",
    "sourceTable": "tasks",
    "sourceColumn": "project_id",
    "targetTable": "projects",
    "nullable": false,
    "onDelete": "cascade"
  }'
```

`projects` now exposes a `tasks` child list (`one-to-many`), and `tasks` exposes a `project` parent link (`many-to-one`).

## 4. Save a Project and Tasks in One Nested Call

Create an admin project and two child tasks inside a single transaction on `POST /projects`:

```bash
curl -s -X POST http://localhost:3000/projects \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"Internal Roadmap\",
    \"owner_id\": \"$ADMIN_ID\",
    \"tasks\": [
      { \"title\": \"Lock production secrets\" },
      { \"title\": \"Run Postgres 17 checks\", \"done\": true }
    ]
  }"
```

Both the parent row (`id: "1"`) and its child tasks save together. If any nested item failed validation, nothing would be written.

## 5. Create a Regular User and Owner-Only Policy

Regular users start with zero access. Create an account for Ava, define an owner-only policy using `$USER_ID`, and attach it to her:

```bash
AVA_JSON=$(curl -s -X POST http://localhost:3000/system/users \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"ava@example.com","password":"ava-password-123"}')

AVA_ID=$(printf '%s' "$AVA_JSON" | node -pe 'JSON.parse(fs.readFileSync(0,"utf8")).data.id')
```

```bash
POLICY_JSON=$(curl -s -X POST http://localhost:3000/system/policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "project-owners",
    "description": "Users manage only their own projects and tasks",
    "rules": [
      {
        "table": "projects",
        "action": "*",
        "columns": "*",
        "rowFilter": { "owner_id": { "_equals": "$USER_ID" } }
      },
      {
        "table": "tasks",
        "action": "*",
        "columns": "*",
        "rowFilter": { "project": { "owner_id": { "_equals": "$USER_ID" } } }
      }
    ]
  }')

POLICY_ID=$(printf '%s' "$POLICY_JSON" | node -pe 'JSON.parse(fs.readFileSync(0,"utf8")).data.id')

curl -s -X POST http://localhost:3000/system/user_policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"user_id\":\"$AVA_ID\",\"policy_id\":\"$POLICY_ID\"}"
```

## 6. Query Nested Data and Test the `404` Privacy Rail

Sign in as Ava and create her own project with a nested task:

```bash
AVA_LOGIN=$(curl -s -X POST http://localhost:3000/system/login \
  -H "Content-Type: application/json" \
  -d '{"email":"ava@example.com","password":"ava-password-123"}')

AVA_TOKEN=$(printf '%s' "$AVA_LOGIN" | node -pe 'JSON.parse(fs.readFileSync(0,"utf8")).data.access_token')

curl -s -X POST http://localhost:3000/projects \
  -H "Authorization: Bearer $AVA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"Ava Launch Plan\",
    \"owner_id\": \"$AVA_ID\",
    \"tasks\": [
      { \"title\": \"Invite beta users\" }
    ]
  }"
```

Fetch projects with their nested tasks as Ava — she gets back only her own project and its tasks in one SQL query:

```bash
curl -s "http://localhost:3000/projects?select=id,name,tasks.id,tasks.title,tasks.done" \
  -H "Authorization: Bearer $AVA_TOKEN"
```

```json
{
  "data": [
    {
      "id": "2",
      "name": "Ava Launch Plan",
      "tasks": [{ "id": "3", "title": "Invite beta users", "done": false }]
    }
  ]
}
```

Now have Ava probe the admin's private project (`id: "1"`):

```bash
curl -i "http://localhost:3000/projects/1" \
  -H "Authorization: Bearer $AVA_TOKEN"
```

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Resource not found"
  }
}
```

Status `404` — identical to asking for `GET /projects/999999`. Callers can never probe IDs to check whether private rows exist.

## 7. Connect Cursor Over MCP (Optional)

Want Cursor to create tables, wire relationships, and query data for you?

1. Open Admin Studio at [`http://localhost:3000/system/studio`](http://localhost:3000/system/studio) → **Users → New User** → pick **AI Agent** (flip on **Admin Access** for local schema building, or attach a scoped role).
2. Click **Generate** under **Static API Token**, then click **Copy JSON** in the **Cursor / MCP Config** box.
3. Paste into `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (this project — gitignore it and click **Enable**).

See [`ai-mcp.md`](ai-mcp.md) for scoped AI policies, delete brakes, and stdio setup.

## Next Steps

- **See how the pieces fit together:** [`architecture.md`](architecture.md)
- **Model tables, columns, and links:** [`tables-and-links.md`](tables-and-links.md)
- **Filter, page, and summarize data:** [`reading-data.md`](reading-data.md)
- **Run nested and multi-step writes:** [`writing-data.md`](writing-data.md)
- **Sign in users and mint API tokens:** [`auth.md`](auth.md)
- **Lock down roles, rows, and columns:** [`permissions.md`](permissions.md)
- **Connect Cursor & AI agents safely over MCP:** [`ai-mcp.md`](ai-mcp.md)
- **Look up every operator, env var, and error code:** [`reference.md`](reference.md) or live at `GET /system/docs`
