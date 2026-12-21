# Spec: Webhooks V1 — Testing, Health Stats & Direct Webhooks

> Context: Core triggers, SSRF protection, and retries work today, but admins can't test a webhook safely, see its health, inspect attempt history, or talk directly to Slack/Discord/partner APIs without middleware.

## Scope

1. **Test + Health Stats** — Safe Ping action, hourly health rollups, attempt-by-attempt retry history, replay completed jobs, global Failed Deliveries view, and visual filter builder.
2. **Harden Workflows** — Direct webhooks (`custom_headers` + `payload_template`), UI starter templates, retry jitter, and auto-pause circuit breaker.

---

## 1. Database Schema Changes

All tables and columns are auto-bootstrapped on server startup with `IF NOT EXISTS` (no manual migrations).

### New Table: `system_trigger_stats_hourly`

Stores rolled-up delivery stats per trigger per hour. Survives `system_jobs` pruning and stays fast at high volume.

```sql
CREATE TABLE IF NOT EXISTS system_trigger_stats_hourly (
  trigger_id        uuid NOT NULL REFERENCES system_triggers(id) ON DELETE CASCADE,
  bucket_hour       timestamptz NOT NULL,
  success_count     integer NOT NULL DEFAULT 0,
  failed_count      integer NOT NULL DEFAULT 0,
  total_duration_ms bigint NOT NULL DEFAULT 0,
  last_fired_at     timestamptz,
  PRIMARY KEY (trigger_id, bucket_hour)
);
```

- **Write strategy:** Each server tallies finished deliveries in memory and flushes once every `TRIGGERS_STATS_FLUSH_INTERVAL_MS` (default `15000` ms) with a single `INSERT ... ON CONFLICT (trigger_id, bucket_hour) DO UPDATE` upsert. Multi-server safe.
- Registered in `system_tables` metadata as non-synced, read-only, and excluded from Dev → Prod snapshots.

### New Table: `system_job_attempts`

One row per delivery attempt so retries and replays never overwrite past errors or response bodies.

```sql
CREATE TABLE IF NOT EXISTS system_job_attempts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id         uuid NOT NULL REFERENCES system_jobs(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL,
  status_code    integer,
  duration_ms    integer NOT NULL,
  error          text,
  response_body  jsonb,
  started_at     timestamptz NOT NULL,
  finished_at    timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_system_job_attempts_job_id
  ON system_job_attempts (job_id, attempt_number ASC);
```

- Read-only via API (`POST`/`PATCH` return `400 BAD_REQUEST`); cascades on `system_jobs` delete; excluded from Dev → Prod snapshots.

### New Table: `system_trigger_presets`

Stores reusable webhook starter presets shown in Studio's create-trigger modal.

```sql
CREATE TABLE IF NOT EXISTS system_trigger_presets (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                   text NOT NULL UNIQUE,
  name                   text NOT NULL,
  description            text NOT NULL DEFAULT '',
  kind                   text NOT NULL DEFAULT 'data' CHECK (kind IN ('data', 'auth', 'schedule', 'endpoint')),
  default_trigger_name   text,
  target_url_placeholder text,
  custom_headers         jsonb,
  payload_template       jsonb,
  helper_note            text,
  sort_order             integer NOT NULL DEFAULT 0,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
```

- **First-boot default seeding:** On boot, if `system_trigger_presets` has zero rows, Freebase seeds 5 starter presets (`slack`, `discord`, `n8n`, `hatchet`, `lambda`). Subsequent boots never overwrite or re-insert rows once the table is non-empty.
- **API & access:** Exposed at `/system/trigger_presets` through standard system table CRUD and `AccessGate` (admin-only by default).
- **Dev → Prod sync:** Exported, diffed, and applied in `ReleaseSnapshotV1.triggerPresets` keyed by `slug`.

### New Columns on `system_triggers`

```sql
ALTER TABLE system_triggers
  -- Direct webhooks
  ADD COLUMN IF NOT EXISTS custom_headers       jsonb,
  ADD COLUMN IF NOT EXISTS payload_template     jsonb,
  -- Circuit breaker (runtime state; kept separate from `enabled`)
  ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paused_at            timestamptz,
  ADD COLUMN IF NOT EXISTS disabled_reason      text;
```

- Keeping `paused_at` separate from `enabled` ensures Dev → Prod releases never accidentally un-pause a dead endpoint in Prod.

### Baseline Core Tables & Guardrails (`system_triggers` & `system_jobs`)

For reference, the full bootstrapped definitions and invariants for the two core tables:

- **`system_triggers`:** Stores `id`, `name`, `slug` (unique), `enabled`, `kind` (`data` | `auth` | `schedule` | `endpoint`), `table_name`, `actions`, `filter`, `watch_columns`, `cron`, `endpoint_auth` (`public` | `authenticated` | `policy` | `secret`), `endpoint_mode` (`async` | `sync`), `webhook_secret_hash`, `run_as` (`actor` | `user` | `none`), `run_as_user_id`, `run_as_user_env`, `token_ttl_seconds` (`10–86400`, default `600`), `target_url`, `signing_secret`, `custom_headers`, `payload_template`, `max_attempts` (`1–20`, default `5`), `timeout_ms` (`500–30000`, default `10000`), `consecutive_failures`, `paused_at`, `disabled_reason`, `last_scheduled_at`, `created_at`, `updated_at`.
  - **Secret handling:** `signing_secret` and `webhook_secret_hash` are write-only (never returned on reads, filterable, or in OpenAPI response schemas). Plaintext `webhook_secret` (`>= 8` bytes) is SHA-256 hashed into `webhook_secret_hash` and stripped from responses.
  - **Validation per `kind`:**
    - `data`: requires writable `table_name` (excluding `system_jobs`, `system_job_attempts`, `system_trigger_stats_hourly`), non-empty `actions` (`create` | `update` | `delete`), optional `@freebase-fun/filters` `filter`, and existing `watch_columns`.
    - `auth`: requires non-empty `actions` (`login` | `logout` | `password_reset`).
    - `schedule`: requires valid 5-field UTC `cron` and `run_as` of `user` (with active `run_as_user_id` or `run_as_user_env`) or `none`.
    - `endpoint`: validates optional `slug` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, `1–64` chars, non-UUID) and requires `webhook_secret` when `endpoint_auth = "secret"`.
- **`system_jobs`:** Stores `id`, `trigger_id` (`ON DELETE CASCADE`), `status` (`pending` | `running` | `completed` | `failed`), `event_type`, `actor_user_id`, `target_user_id`, `trigger_depth`, `trigger_chain`, `payload`, `response_body`, `attempts`, `max_attempts`, `next_run_at`, `locked_at`, `last_status_code`, `last_error`, `completed_at`, `created_at`.
  - **Queue integrity:** Direct `POST` and `PATCH` on `/system/jobs` return `400 BAD_REQUEST`. `DELETE` blocks `running` jobs with `409 CONFLICT`.
  - **Worker claiming:** Background workers claim due jobs (`status = 'pending' AND next_run_at <= now()`) and stale crashed jobs (`status = 'running' AND locked_at <= now() - TRIGGERS_STALE_LOCK_MS`) using `FOR UPDATE SKIP LOCKED` (multi-server safe).
  - **Inactive user cutoff:** If `run_as` targets a suspended or deleted user at delivery time, the job fails immediately without calling `target_url`.
  - **Sync endpoint limits:** `endpoint_mode: "sync"` caps request timeout at `min(timeout_ms, 10000)` ms without holding a Postgres connection open, returning `502 UPSTREAM_ERROR` on non-2xx and `504 QUERY_TIMEOUT` on timeout.

---

## 2. API Contract

All new routes follow existing `AccessGate` rules (admin-only by default) and are added to OpenAPI.

### Send Ping — `POST /system/triggers/:id/ping`

Sends a signed `ping` event (or Dev-only fake sample payload) directly to `target_url` without triggering real workflows. Runs through the same SSRF guard as normal deliveries.

**Request**

```json
{
  "mode": "ping" // "ping" (default) | "sample" (Dev only; 400 in production)
}
```

**Response `200 OK`**

```json
{
  "data": {
    "ok": true,
    "status_code": 200,
    "duration_ms": 142,
    "response_body": { "received": true }
  }
}
```

- `ping` sends `{ "event": "ping", "trigger": { ... }, "occurred_at": "..." }` (or the rendered `payload_template` with sample values when `mode: "sample"` in Dev).

### Health Stats — `GET /system/triggers/stats` & `GET /system/triggers/:id/stats`

Aggregates `system_trigger_stats_hourly` over `?window=24h|7d|30d` (default `24h`).

**Response `200 OK`**

```json
{
  "data": [
    {
      "trigger_id": "a1b2c3d4-...",
      "last_fired_at": "2026-12-16T07:30:00.000Z",
      "success_count": 482,
      "failed_count": 3,
      "success_rate": 0.9938,
      "avg_duration_ms": 118
    }
  ]
}
```

### Retry History & Replay — `GET /system/jobs/:id/attempts` & `POST /system/jobs/:id/retry`

**`GET /system/jobs/:id/attempts` → `200 OK`**

```json
{
  "data": [
    {
      "id": "9f8e7d6c-...",
      "job_id": "6f9d2b14-...",
      "attempt_number": 1,
      "status_code": 503,
      "duration_ms": 2041,
      "error": "Upstream returned 503",
      "response_body": { "error": "overloaded" },
      "started_at": "2026-12-16T07:00:00.000Z",
      "finished_at": "2026-12-16T07:00:02.041Z"
    }
  ]
}
```

**`POST /system/jobs/:id/retry` (updated)**

- Now accepts both `failed` **and** `completed` jobs (still returns `409 CONFLICT` for `pending` or `running`).
- Keeps all prior rows in `system_job_attempts` and continues incrementing `attempt_number`.
- Update MCP `retry_job` description accordingly.

### Direct Webhooks — `POST /system/triggers` & `PATCH /system/triggers/:id`

Two optional fields on `system_triggers`:

- **`custom_headers` (`Record<string, string> | null`):**
  - Extra HTTP headers sent on every delivery.
  - Supports `$ENV.VAR_NAME` values (inline or whole-value, e.g. `"Bearer $ENV.PARTNER_API_KEY"`).
  - Blocks reserved headers (`Content-Type`, `X-Freebase-*`, `Host`, `Content-Length`) with `400 VALIDATION_ERROR`.
- **`payload_template` (`Record<string, unknown> | null`):**
  - Custom JSON object sent instead of the default `OutboundTriggerEnvelope`. When `null`, behavior is unchanged.
  - Placeholders mirror the envelope: `{{data.record.<column>}}`, `{{data.previous_record.<column>}}`, `{{data.table}}`, `{{data.action}}`, `{{event}}`, `{{occurred_at}}`, `{{trigger.name}}`, `{{actor.id}}`, etc. (plus dot-paths into JSONB columns like `{{data.record.metadata.tier}}`).
  - **Type preservation:** Standalone placeholder (`"amount": "{{data.record.total_cents}}"`) preserves native JSON types (number, boolean, array, object, `null`). Embedded in text (`"Order #{{data.record.id}}"`) stringifies cleanly (missing/null → `""`).
  - **Policy safety:** `data.record` and `data.previous_record` are filtered and masked under `run_as` _before_ rendering. Blocked columns resolve as missing.
  - **Signing:** `X-Freebase-Signature` and `X-Freebase-Signature-256` sign the final rendered body.
  - Pure path lookup only — no eval, loops, or arbitrary expressions.

**Example (Slack)**

```json
{
  "name": "Notify Slack on new order",
  "kind": "data",
  "table_name": "orders",
  "actions": ["create"],
  "target_url": "$ENV.SLACK_WEBHOOK_URL",
  "signing_secret": "$ENV.WEBHOOK_SECRET",
  "payload_template": {
    "text": "New order #{{data.record.id}} — ${{data.record.total}}"
  }
}
```

### Retry Jitter & Circuit Breaker

- **Retry jitter:** Apply ±20% random jitter to exponential backoff (`min(300, 2^(attempt - 1) * 2)` seconds) so failing endpoints don't get hit in synchronized spikes.
- **Circuit breaker:**
  - Every final job failure increments `consecutive_failures`; any successful delivery resets it to `0`.
  - When `consecutive_failures >= TRIGGERS_CIRCUIT_BREAKER_THRESHOLD` (default `10`), set `paused_at = now()` and `disabled_reason = "Auto-paused after 10 consecutive failures"`.
  - Paused triggers skip new enqueues/deliveries until resumed.
  - **Resume:** `PATCH /system/triggers/:id` with `{ "paused_at": null }` resets `consecutive_failures = 0` and clears `disabled_reason`.

---

## 3. Environment Variables (Optional)

| Env Var                              | Default | Purpose                                                               |
| ------------------------------------ | ------- | --------------------------------------------------------------------- |
| `TRIGGERS_STATS_FLUSH_INTERVAL_MS`   | `15000` | Interval to flush in-memory stats tallies to Postgres.                |
| `TRIGGERS_CIRCUIT_BREAKER_THRESHOLD` | `10`    | Consecutive failed jobs before auto-pausing a trigger (`0` disables). |

---

## 4. Dev → Prod Releases

- **Included in `SnapshotTrigger`:** `custom_headers`, `payload_template` (validated for `$ENV.*` references and warned on literal secrets in `custom_headers`).
- **Included in `SnapshotTriggerPreset` (`triggerPresets`):** `system_trigger_presets` rows synced by `slug` (creates, updates, and deletes are non-destructive).
- **Excluded from snapshots:** `system_trigger_stats_hourly`, `system_job_attempts`, `consecutive_failures`, `paused_at`, `disabled_reason`.
- Applying a release update to an existing trigger preserves its live `paused_at` / `consecutive_failures` state in Prod.

---

## 5. Admin UI (`WebhooksWorkspaceWidget` & `WebhooksPage`)

- **Send Ping:** Button + confirmation modal with Dev-only sample payload toggle and inline status/latency/response preview.
- **Health Stats:** Summary badges per webhook (last fired, success rate, avg latency, failed count).
- **Attempt History & Replay:** Attempt-by-attempt timeline inside the job detail drawer; enable Replay button on `completed` jobs.
- **Global Failed Deliveries (pure frontend):** Top-level "Failed Deliveries" view across all webhooks using cursor pagination (`GET /system/jobs?filter={"status":{"_equals":"failed"}}`) with bulk retry/delete.
- **Visual Filter Builder (pure frontend):** Replace the raw JSON textarea for `trigger.filter` with `@ds/components/inputs/FilterBuilder` bound to the selected table's columns.
- **Direct Webhooks + Data-Driven Starter Presets:** Key-value editor for `custom_headers`, JSON template editor for `payload_template`, DB-backed preset picker in `CreateTriggerModal` (Custom + `system_trigger_presets` rows), and a "Save as preset" dialog in `WebhooksWorkspaceWidget`.
- **Circuit Breaker:** Auto-paused status badge + reason + one-click Resume button.

---

## 6. Out of Scope (Webhooks 2.0)

Explicitly parked in `TODO.md` → Post-V1 Roadmap:

- Zero-downtime signing secret rotation (dual `v1=` grace window)
- Pluggable bulk delivery adapter (batching events to Hatchet, S3, warehouses)
- Self-serve / end-user webhooks capped at the creator's permissions
- Pulling linked child rows into webhook payloads

---

## Done When

- New tables and columns auto-bootstrap cleanly on fresh and existing Postgres databases.
- Ping, stats rollup, attempt history, replay completed, direct webhooks, retry jitter, and circuit breaker have real-Postgres integration tests passing.
- Dev → Prod snapshot export/plan/apply handles `custom_headers` and `payload_template` while ignoring runtime stats/pause state.
- Admin UI ships all 7 workflow upgrades cleanly.
- `docs/triggers.md`, `docs/reference.md`, `docs/dev-to-prod.md`, and `docs/ai-mcp.md` are updated.
