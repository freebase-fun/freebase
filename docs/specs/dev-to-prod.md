# Engineering Spec: Dev-to-Prod Workflow (Stage 1)

- **Status:** Draft
- **Owner:** Freebase Core
- **End-user docs:** [`docs/dev-to-prod.md`](../dev-to-prod.md)
- **Target:** V1 Core Release (Stage 1 — single-instance Prod)

---

## 1. Context & Problem

Teams build Freebase backends interactively in Dev — adding tables, links, roles, policies, realtime switches, and triggers via HTTP, Admin UI, or MCP. Today there is no built-in way to promote those changes to Prod without hand-writing SQL migrations or manually clicking through Prod.

We want a zero-migration-file release flow: export Dev as one ID-free JSON blueprint, preview the exact diff against Prod, and apply schema + config together all-or-nothing.

### Goals (Stage 1)

- Export a deterministic, ID-free JSON snapshot (`version: 1`) of structure and configuration.
- Preview exact diffs against a target environment without writing (`Plan`), including destructive-change flags and missing env vars.
- Apply schema and config atomically inside one Postgres transaction (`Apply`), behind a deploy lock, with stale-plan and destructive-change guards.
- Make triggers portable across environments via unique `slug` keys and `$ENV.VAR_NAME` references.
- Expose the same three operations over HTTP (`/system/releases/*`) and MCP (`/system/mcp`), admin-only.

### Non-Goals (Deferred to Stage 2 — Advanced Dev-to-Prod)

- Multi-server replica sync (version counter polling across Prod replicas).
- Standalone `freebase` CLI (`pull`, `plan`, `apply`) and Vercel/Netlify-style branch-to-env GitHub Actions automation.
- Reference/seed row shipping, Prod direct-edit locks, built-in deploy history/rollbacks, and lossless column renames.

---

## 2. Architecture (C4 Model)

### Level 1 — System Context

```text
[Admin / CI / Cursor MCP]
   │
   ├── 1. GET /system/releases/snapshot ──▶ [Freebase Dev]  ──▶ [Dev Postgres]
   │        (returns freebase.snapshot.json)
   │
   ├── 2. POST /system/releases/plan    ──▶ [Freebase Prod] ──▶ [Prod Postgres]
   │        (dry-run diff + planHash)
   │
   └── 3. POST /system/releases/apply   ──▶ [Freebase Prod] ──▶ [Prod Postgres]
            (locked, transactional DDL + config)
```

- The caller (admin curl, Cursor MCP, or future CLI/CI) is the bridge between Dev and Prod.
- Dev and Prod never need network connectivity to each other.

### Level 2 — Containers

- **Freebase Server (`@freebase-fun/server`):** Express HTTP API + MCP server. Runs both the release endpoints and the live schema registry.
- **Postgres 14+ (`pg` / Kysely):** Single source of truth for physical schema (`pg_catalog` / `information_schema`) and platform config (`system_*` tables). Also hosts the transactional advisory lock.
- **Snapshot Artifact (`freebase.snapshot.json`):** Plain, sorted JSON file suitable for Git storage and PR review.

### Level 3 — Components (Inside `@freebase-fun/server`)

```text
HTTP Routes (/system/releases/*)      MCP Tools (export / plan / apply)
              │                                       │
              └───────────────┬───────────────────────┘
                              ▼
                    [ReleaseService]
          ┌───────────┬───────┴────────┬──────────────┐
          ▼           ▼                ▼              ▼
  [SnapshotExporter] [PlanEngine] [ApplyEngine] [TriggerEnvResolver]
          │           │                │              │
          ▼           │                ▼              │
   [Introspector +    │         [Postgres DDL +       │
    System Tables]    │          System Table Sync +  │
                      │          SchemaRegistry       │
                      │          Reload]              │
```

- **SnapshotExporter:** Reads live Postgres metadata (tables, columns, FKs, indexes, enums, custom columns on `system_users`/`system_files`/`system_roles`) plus config rows (`system_relations`, `system_policies`, `system_roles`, `system_role_policies`, `system_settings`, `system_tables`, `system_triggers`). Normalizes and sorts everything deterministically. Never exports row data, users, tokens, views, or plaintext secrets.
- **PlanEngine:** Pure diff function comparing a submitted snapshot against the live target snapshot produced by `SnapshotExporter`. Outputs ordered `changes[]`, `hasDestructiveChanges`, `missingEnvVars`, `warnings`, and a canonical `planHash` (SHA-256 of normalized target state + desired snapshot + plan).
- **ApplyEngine:** Acquires a transactional advisory lock (`pg_try_advisory_xact_lock`), recomputes the plan inside the transaction, verifies `expectedPlanHash`, `allowDestructive`, and `missingEnvVars`, executes ordered DDL + config upserts/deletes, commits, and reloads the live `SchemaRegistry` and WebSocket settings.
- **TriggerEnvResolver:** Validates `$ENV.<VAR_NAME>` syntax (`^\$ENV\.[A-Z_][A-Z0-9_]*$`), resolves env values at trigger delivery/auth time, and reports missing env vars during `Plan` and `Apply`.

---

## 3. Data Model Changes

### Portable Triggers (`system_triggers`)

1. **Auto-generated `slug`:**
   - `slug` remains `text UNIQUE` in `system_triggers`.
   - On `POST /system/triggers`, if `slug` is omitted, generate a URL-safe slug from `name` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, max 64 chars, non-UUID), appending `-2`, `-3`, etc. on collision.
   - On server bootstrap, backfill any existing rows where `slug IS NULL` using the same slugifier.
2. **`$ENV.VAR_NAME` support:**
   - `target_url`: accepts either an HTTP(S) URL or `$ENV.<VAR_NAME>`. Resolved at delivery time (and validated against SSRF / URL rules after resolution).
   - `signing_secret`: accepts either a literal secret or `$ENV.<VAR_NAME>`. Stored as-is; resolved at outbound signing time. Snapshot exports `$ENV.*` references verbatim and omits literal secrets with a `LITERAL_TRIGGER_SECRET` warning.
   - `webhook_secret` (for `endpoint_auth: "secret"`): if passed as `$ENV.<VAR_NAME>`, store the env reference in a dedicated `webhook_secret_env text` column (nullable, write-only on standard reads, exported in snapshots) and keep `webhook_secret_hash` null. At request verification time, resolve `process.env[VAR_NAME]` and compare in constant time (`crypto.timingSafeEqual`).
   - `run_as_user_id`: add nullable `run_as_user_env text` column on `system_triggers`. When set (e.g. `$ENV.BOT_USER_ID`), resolve the UUID from `process.env[VAR_NAME]` at execution time and verify the user exists and is active. Snapshots export `run_as_user_env` instead of raw `run_as_user_id`.

---

## 4. Snapshot Contract (`version: 1`)

### Canonical Keys (ID-Free Matching)

| Resource                            | Match Key                                                               |
| ----------------------------------- | ----------------------------------------------------------------------- |
| Postgres enum                       | `name`                                                                  |
| User table                          | `name`                                                                  |
| Column                              | `(table, name)`                                                         |
| Foreign key                         | `(table, columns, referencedTable, referencedColumns)`                  |
| Index                               | `(table, columns, unique, where)`                                       |
| Core `system_*` extension column/FK | `(systemTable, name)` on `system_users`, `system_files`, `system_roles` |
| Polymorphic relation                | `(sourceTable, name)`                                                   |
| Policy                              | `name`                                                                  |
| Role                                | `name` (with `policies: string[]` by policy name)                       |
| Realtime table switch               | `tableName`                                                             |
| Trigger                             | `slug`                                                                  |

### Sorting & Determinism

- All arrays sorted lexicographically by their match key.
- `generatedAt` is excluded from `planHash` calculation so identical states always hash identically.

---

## 5. API & MCP Contract

All endpoints require an admin token (`is_admin: true`). Non-admins receive `404 NOT_FOUND`.

### `GET /system/releases/snapshot`

- **200 OK:** `{ data: ReleaseSnapshotV1, warnings: ReleaseWarning[] }`

### `POST /system/releases/plan`

- **Body:** `{ snapshot: ReleaseSnapshotV1 }`
- **400 INVALID_SNAPSHOT:** Schema validation failure (unsupported `version`, invalid identifiers, invalid filter/cron, unknown policy name referenced by a role, etc.).
- **200 OK:**
  ```json
  {
    "data": {
      "planHash": "sha256:...",
      "hasChanges": true,
      "hasDestructiveChanges": false,
      "missingEnvVars": [],
      "warnings": [],
      "changes": [
        { "kind": "table", "action": "create", "target": "posts", "destructive": false }
      ]
    }
  }
  ```

### `POST /system/releases/apply`

- **Body:**
  ```json
  {
    "snapshot": { "...": "..." },
    "expectedPlanHash": "sha256:...",
    "allowDestructive": false
  }
  ```
- **200 OK:** `{ data: { applied: true, planHash: "sha256:...", changes: [...], refreshedAt: "..." } }`
- **Error codes:**
  - `400 INVALID_SNAPSHOT` — Snapshot fails validation.
  - `400 DESTRUCTIVE_CONFIRMATION_REQUIRED` — Plan has destructive drops and `allowDestructive !== true`.
  - `400 MISSING_ENV_VARS` — Enabled trigger references unset `$ENV.*` variable(s).
  - `409 DEPLOY_IN_PROGRESS` — Advisory lock already held by another apply.
  - `409 PLAN_STALE` — `expectedPlanHash` does not match freshly computed plan inside the lock (response includes the fresh plan).

### MCP Tools (`/system/mcp`, admin-only)

- `export_release_snapshot`
- `plan_release` (`{ snapshot }`)
- `apply_release` (`{ snapshot, expectedPlanHash?, allowDestructive? }`)

---

## 6. Apply Execution Order & Edge Cases

### Transaction Ordering

Inside one Postgres transaction under `pg_try_advisory_xact_lock(hashtext('freebase_release:' || schema))`:

1. **Enums:** Create new enums; `ALTER TYPE ... ADD VALUE IF NOT EXISTS` for appended values. _(Note: Postgres does not allow using newly added enum values in the same transaction for table defaults unless handled carefully — create enums first and handle enum-value-removal as destructive.)_
2. **Tables & columns:** Create new user tables; add new columns to existing user tables and core `system_*` tables (`system_users`, `system_files`, `system_roles`).
3. **Column updates:** Apply safe nullability, default, and type changes (narrowing type changes flagged destructive).
4. **Constraints & indexes:** Create new foreign keys and indexes.
5. **Config sync:** Upsert `system_relations`, `system_policies`, `system_roles`, sync `system_role_policies`, update `system_settings` + `system_tables`, upsert `system_triggers` by `slug`.
6. **Destructive drops** (only if `allowDestructive: true`):
   - Delete removed triggers, role-policy links, roles, policies, polymorphic relations.
   - Drop removed indexes, foreign keys, columns, tables, and unused enums.
7. **Commit & reload:** Commit transaction, then call live `SchemaRegistry` refresh + WebSocket settings reload.

### Key Edge Cases

- **Unchanged snapshot (no-op):** Returns `200 OK` with `applied: false, changes: []` without running DDL.
- **Built-in `system_*` protection:** Snapshot validation rejects any attempt to modify/drop built-in `system_*` tables or built-in columns on `system_users`/`system_files`/`system_roles`.
- **Views:** Ignored during export and diff so existing Postgres views are never accidentally dropped.
- **Trigger secrets on update:** If a snapshot trigger omits `signing_secret` (because Dev had a literal secret), `Plan` emits a warning and `Apply` rejects creating a brand-new trigger without a secret while preserving an existing Prod trigger's secret if updating other fields.
- **Pooler safety:** Transactional advisory lock (`pg_try_advisory_xact_lock`) releases automatically on commit/rollback, safe with PgBouncer transaction pooling.

---

## 7. Test Plan

All tests run via `pnpm build && pnpm test` against real Postgres 14 and 17:

- **Unit tests:**
  - Trigger slug auto-generation, collision handling, and `$ENV.VAR_NAME` validation.
  - Snapshot deterministic sorting and canonical `planHash` stability.
  - Plan diffing (adds, updates, drops, destructive detection, missing env vars).
- **Real-Postgres integration tests:**
  - Full Dev → Prod round-trip across two separate schemas/databases: create tables, links, enums, indexes, custom `system_users` column, polymorphic relation, roles, policies, realtime switches, and `$ENV` triggers → export → plan → apply → verify identical target state and zero-change second plan.
  - Safety guards: non-admin `404`, stale `expectedPlanHash` (`409`), destructive drop blocked (`400`) then allowed with `allowDestructive: true`, missing `$ENV` var blocked (`400`), mid-transaction SQL failure rolls back cleanly without partial schema changes, concurrent apply returns `409 DEPLOY_IN_PROGRESS`.
  - Runtime verification after apply: new table routes work immediately, policies enforce live access, `$ENV` trigger delivers with resolved URL/secret, and MCP tools (`export_release_snapshot`, `plan_release`, `apply_release`) match HTTP behavior.
