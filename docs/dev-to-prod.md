# Dev-to-Prod Workflow

> Build freely in Dev. Ship your whole backend to Prod in three steps. No migration files, no manual Prod edits.

Only admins can run these endpoints. Everyone else gets a 404.

---

## How to Ship from Dev to Prod

Build your tables, links, roles, policies, realtime switches, and triggers in Dev like normal. When you're ready to ship to Prod, run these three steps:

### Step 1: Export your Dev setup (Snapshot)

Grab one clean JSON file describing your Dev backend:

```bash
curl -s http://localhost:3000/system/releases/snapshot \
  -H "Authorization: Bearer $DEV_ADMIN_TOKEN" \
  | jq '.data' > freebase.snapshot.json
```

- Safe to commit to Git — no real user data, no tokens, no hardcoded secrets.
- If a trigger still uses a hardcoded secret, the response warns you and leaves it out.

### Step 2: Preview the changes on Prod (Plan)

Send that file to Prod in dry-run mode to see what will happen. Nothing gets written.

```bash
curl -s -X POST https://api.myapp.com/system/releases/plan \
  -H "Authorization: Bearer $PROD_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{ \"snapshot\": $(cat freebase.snapshot.json) }"
```

Check the response:

- **changes** — Every table, column, link, role, policy, or trigger that will be added, updated, or dropped.
- **hasDestructiveChanges** — `true` if anything will be dropped.
- **missingEnvVars** — Any `.env` vars you need to add to Prod before applying.
- **planHash** — A fingerprint of this exact preview. Copy it for Step 3.

If Prod is missing any env vars, add them to Prod's `.env`, restart Prod, and run Step 2 again.

### Step 3: Ship it to Prod (Apply)

Send the same file plus the `planHash` from Step 2:

```bash
curl -s -X POST https://api.myapp.com/system/releases/apply \
  -H "Authorization: Bearer $PROD_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"snapshot\": $(cat freebase.snapshot.json),
    \"expectedPlanHash\": \"sha256:9f3a...\",
    \"allowDestructive\": false
  }"
```

- **All-or-nothing** — If anything fails halfway through, Prod rolls back untouched.
- **Drops need confirmation** — If the plan deletes a table, column, enum, role, or policy, pass `allowDestructive: true`.
- **Safe to re-run** — If Prod already matches your snapshot, nothing runs and it succeeds.

---

## Safety Guards Built Into Apply

- **One deploy at a time** — Concurrent applies fail fast instead of colliding.
- **No stale deploys** — If Prod changed since Step 2, Apply stops and asks you to re-plan.
- **Confirm before dropping** — Destructive changes are blocked unless `allowDestructive: true`.
- **No missing env vars** — Blocked if an enabled trigger points to an unset `$ENV` variable.

---

## What Travels (and What Doesn't)

Everything is keyed by names and slugs, never by database UUIDs, so the same file works in any environment.

### Included in a Snapshot

- **Tables and structure**
  - User tables, columns, types, defaults, primary keys, unique rules, links, and indexes.
  - Custom columns and links you added to core system tables (users, files, roles).
  - Custom Postgres enums and polymorphic links.
- **Access and realtime**
  - Roles, policies, and which policies belong to which roles.
  - Global and per-table WebSocket switches.
- **Triggers**
  - Trigger rules matched by slug, including `custom_headers` and `payload_template`.
  - Starter webhook presets (`system_trigger_presets`) matched by slug.
  - URLs, secrets, custom headers, and bot user IDs stored as `$ENV` references (validated on plan/apply, with warnings on literal secrets in `custom_headers`).

### Never Included

- Real row data in your tables.
- Users, bots, sessions, logins, password resets, and API tokens.
- Uploaded files, email logs, job history, runtime webhook stats (`system_trigger_stats_hourly`), and attempt history (`system_job_attempts`).
- Live trigger circuit-breaker state (`consecutive_failures`, `paused_at`, `disabled_reason`) — preserved in Prod when applying updates.
- Read-only Postgres views.
- Plaintext secrets.

---

## Keeping Triggers Safe Across Environments

Triggers talk to external URLs and carry secrets, so two simple rules keep them portable:

- **Every trigger gets a unique slug**
  - If you omit `slug` when creating a trigger, the server generates one from the name.
  - Existing triggers without a slug get one automatically on boot.
  - Snapshots match triggers across Dev and Prod by slug.
- **Point sensitive fields at `.env` variables**
  - Use `$ENV.VAR_NAME` for trigger URLs, signing secrets, webhook secrets, `custom_headers`, and bot user IDs.
  - Plain values still work locally in Dev so you can move fast.
  - Snapshots never export plaintext secrets — they warn you to swap in `$ENV` first.

---

## Using It Over API or MCP

You don't have to run curl by hand. Admins get the same three steps via API / MCP:

- `export_release_snapshot` — Export Dev's snapshot JSON.
- `plan_release` — Preview the diff against Prod.
- `apply_release` — Apply the snapshot with all safety guards.

---

## Snapshot JSON Shape (`version: 1`)

Snapshots are sorted deterministically so Git diffs stay clean.

```json
{
  "version": 1,
  "generatedAt": "2026-12-03T22:00:00.000Z",
  "enums": [{ "name": "post_status", "values": ["draft", "published", "archived"] }],
  "tables": [
    {
      "name": "posts",
      "columns": [
        {
          "name": "id",
          "type": "bigint",
          "nullable": false,
          "primaryKey": true,
          "identity": true
        },
        { "name": "title", "type": "text", "nullable": false },
        {
          "name": "status",
          "type": "enum:post_status",
          "nullable": false,
          "default": "'draft'::post_status"
        },
        { "name": "author_id", "type": "uuid", "nullable": false }
      ],
      "foreignKeys": [
        {
          "columns": ["author_id"],
          "referencedTable": "system_users",
          "referencedColumns": ["id"],
          "onDelete": "cascade",
          "onUpdate": "no_action"
        }
      ],
      "indexes": [{ "columns": ["author_id"], "unique": false }]
    }
  ],
  "systemTableExtensions": {
    "system_users": {
      "columns": [{ "name": "display_name", "type": "text", "nullable": true }],
      "foreignKeys": []
    }
  },
  "polymorphicRelations": [
    {
      "name": "subject",
      "sourceTable": "comments",
      "typeColumn": "subject_type",
      "keyColumn": "subject_id",
      "allowedTables": ["posts"]
    }
  ],
  "policies": [
    {
      "name": "member-posts",
      "description": "Members can read published posts",
      "rules": [
        {
          "table": "posts",
          "action": "read",
          "columns": "*",
          "rowFilter": { "status": { "_equals": "published" } }
        }
      ]
    }
  ],
  "roles": [
    {
      "name": "member",
      "description": "Standard signed-in user",
      "policies": ["member-posts"]
    }
  ],
  "realtime": {
    "enabled": true,
    "tables": { "posts": true }
  },
  "triggers": [
    {
      "slug": "on-post-published",
      "name": "Notify on publish",
      "enabled": true,
      "kind": "data",
      "table_name": "posts",
      "actions": ["update"],
      "watch_columns": ["status"],
      "filter": { "status": { "_equals": "published" } },
      "run_as": "actor",
      "token_ttl_seconds": 600,
      "target_url": "$ENV.NOTIFY_URL",
      "signing_secret": "$ENV.NOTIFY_SECRET",
      "max_attempts": 5,
      "timeout_ms": 10000
    }
  ]
}
```
