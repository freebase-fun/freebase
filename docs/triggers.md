# Triggers & Automations

Catch database writes, auth events, cron schedules, and custom automation endpoints in Postgres — and hand off workflow steps to external tools (AWS Lambda, Hatchet, Mastra, Cloudflare Workers, or any HTTP service) with automatic retries and dynamic user or bot permissions.

No built-in workflow DSL, no custom Docker builds, and no Redis. Trigger rules and delivery logs live as plain rows in `system_triggers` and `system_jobs`.

```text
Write / Auth / Cron / POST /system/automations/:idOrSlug
  → Match Trigger & Filter/Mask Data Under Target User's Policy
  → Save Job in Postgres (system_jobs)
  → Deliver Signed Event + Fresh Short-Lived Token → External Workflow
```

---

## How It Works

1. **One pipeline for four trigger sources:**
   - **`data`:** Fires inside the same Postgres transaction when rows are created, updated (with optional changed-column checks), or deleted on a watched table and match an optional `@freebase-fun/filters` JSON filter.
   - **`auth`:** Fires when a user signs in (`login`), ends a session (`logout`), or completes a password reset (`password_reset`).
   - **`schedule`:** Fires on a standard 5-field UTC cron expression (`0 2 * * *`), coordinated in Postgres so restarts never double-fire a minute slot.
   - **`endpoint`:** Exposes `POST /system/automations/:idOrSlug` (callable by UUID or custom `slug`), gated by policies, sign-in, or an incoming webhook secret, running in either `async` (`202` queued) or `sync` (`200` direct reply) mode.
2. **Never-drop delivery in Postgres (`system_jobs`):** Async triggers write a job row in Postgres alongside the event and wake the background delivery worker right away. If the target URL is down or the server restarts mid-flight, Postgres retries with exponential backoff up to `max_attempts`, and admins can inspect or replay failed jobs over HTTP.
3. **Dynamic permissions per run:** Each trigger chooses who the external workflow acts as — the caller who caused the event (`"actor"`), a dedicated bot/service account (`"user"`), or `"none"`.
   - **Outbound masking:** On `data` events, both `record` and `previous_record` run through that user's live `read` rules and column masks before leaving the server. If that user isn't allowed to read the row, the trigger skips it.
   - **Fresh callback token:** At delivery time, the worker mints a short-lived JWT (`token_ttl_seconds`, default `10 minutes`) for that user (never stored at rest in `system_jobs`), so the external workflow can call back into REST, `/system/batch`, `/system/files/upload`, or `/system/mcp` under live permissions.
4. **Three-layer infinite loop protection:**
   - **Self-reentry block:** Callback tokens carry signed ancestor trigger IDs (`trg_ids`). Writes made with a trigger's token never re-fire a trigger already in that chain.
   - **Max chain depth:** Callback tokens track hop depth (`trg_depth`). Once a trigger chain reaches `TRIGGERS_MAX_CHAIN_DEPTH` (default `3`), further downstream triggers are suppressed.
   - **Changed-column check (`watch_columns`):** On `update` triggers, setting `watch_columns` (such as `["status"]`) ignores edits where none of those columns changed between `previous_record` and `record`.

---

## Database Schema (`system_triggers`, `system_jobs`, Stats & Attempts)

When `ENABLE_SYSTEM_TABLES=true` (default), the server bootstraps these tables and their indexes in `DATABASE_SCHEMA`:

### 1. `system_triggers` (`/system/triggers`)

```sql
CREATE TABLE IF NOT EXISTS system_triggers (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 text NOT NULL,
  slug                 text UNIQUE,
  enabled              boolean NOT NULL DEFAULT true,
  kind                 text NOT NULL CHECK (kind IN ('data', 'auth', 'schedule', 'endpoint')),
  table_name           text,
  actions              text[],
  filter               jsonb,
  watch_columns        text[],
  cron                 text,
  endpoint_auth        text NOT NULL DEFAULT 'policy' CHECK (endpoint_auth IN ('public', 'authenticated', 'policy', 'secret')),
  endpoint_mode        text NOT NULL DEFAULT 'async' CHECK (endpoint_mode IN ('async', 'sync')),
  webhook_secret_hash  text,
  run_as               text NOT NULL DEFAULT 'actor' CHECK (run_as IN ('actor', 'user', 'none')),
  run_as_user_id       uuid REFERENCES system_users(id) ON DELETE SET NULL,
  token_ttl_seconds    integer NOT NULL DEFAULT 600 CHECK (token_ttl_seconds >= 10 AND token_ttl_seconds <= 86400),
  target_url           text NOT NULL,
  signing_secret       text NOT NULL,
  custom_headers       jsonb,
  payload_template     jsonb,
  max_attempts         integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1 AND max_attempts <= 20),
  timeout_ms           integer NOT NULL DEFAULT 10000 CHECK (timeout_ms >= 500 AND timeout_ms <= 30000),
  consecutive_failures integer NOT NULL DEFAULT 0,
  paused_at            timestamptz,
  disabled_reason      text,
  last_scheduled_at    timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
```

- **Secret handling:**
  - `signing_secret` and `webhook_secret_hash` are strictly write-only — never returned on reads, filterable, or included in OpenAPI response schemas.
  - For `endpoint_auth: "secret"`, pass plaintext `"webhook_secret"` (`>= 8` bytes) on `POST /system/triggers` or `PATCH /system/triggers/:id`. The server stores only its SHA-256 hash in `webhook_secret_hash` and strips `webhook_secret` from responses.
- **Validation per `kind`:**
  - `kind: "data"` requires `table_name` (any writable user table or exposed `system_*` table except `system_jobs`) and non-empty `actions` from `["create", "update", "delete"]`. Optional `filter` is validated with `@freebase-fun/filters`, and optional `watch_columns` must exist on `table_name`.
  - `kind: "auth"` requires non-empty `actions` from `["login", "logout", "password_reset"]`.
  - `kind: "schedule"` requires a valid 5-field UTC `cron` expression (`minute hour day-of-month month day-of-week`) and `run_as` set to `"user"` (with `run_as_user_id`) or `"none"`.
  - `kind: "endpoint"` validates optional `slug` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, `1–64` chars, non-UUID) and requires `webhook_secret` when `endpoint_auth` is `"secret"`.
  - `run_as: "user"` always requires an active `run_as_user_id`.

### 2. `system_jobs` (`/system/jobs`)

```sql
CREATE TABLE IF NOT EXISTS system_jobs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_id       uuid NOT NULL REFERENCES system_triggers(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  event_type       text NOT NULL,
  actor_user_id    uuid REFERENCES system_users(id) ON DELETE SET NULL,
  target_user_id   uuid REFERENCES system_users(id) ON DELETE SET NULL,
  trigger_depth    integer NOT NULL DEFAULT 1,
  trigger_chain    text[] NOT NULL DEFAULT '{}'::text[],
  payload          jsonb NOT NULL,
  response_body    jsonb,
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 5,
  next_run_at      timestamptz NOT NULL DEFAULT now(),
  locked_at        timestamptz,
  last_status_code integer,
  last_error       text,
  completed_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
```

- **Queue integrity guardrails:**
  - `GET /system/jobs` and `GET /system/jobs/:id` support standard filtering, sorting, and pagination under normal `AccessGate` rules (admin-only by default).
  - Direct `POST /system/jobs` and `PATCH /system/jobs*` return `400 BAD_REQUEST` (jobs are created only by triggers).
  - `POST /system/jobs/:id/retry` resets a `"failed"` or `"completed"` job back to `"pending"` (`attempts = 0`, `next_run_at = now()`, `last_error = null`) and wakes the worker immediately (`409 CONFLICT` if the job is `"pending"` or `"running"`). Prior rows in `system_job_attempts` are preserved and `attempt_number` continues incrementing.
  - `DELETE /system/jobs/:id` and `DELETE /system/jobs?filter=...` clean up finished jobs, returning `409 CONFLICT` if any targeted job currently has `status = 'running'`.

### 3. `system_trigger_stats_hourly`

Stores hourly delivery rollups per trigger so health metrics survive `system_jobs` pruning and stay fast at high volume:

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

- Each server tallies finished deliveries in memory and flushes once every `TRIGGERS_STATS_FLUSH_INTERVAL_MS` (default `15000` ms) using an atomic `INSERT ... ON CONFLICT DO UPDATE` upsert (multi-server safe).
- Read-only via API and excluded from Dev → Prod snapshots.

### 4. `system_job_attempts`

Records one row per delivery attempt so retries and replays never overwrite past errors, status codes, or response bodies:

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

---

## HTTP Routes

### 1. Manage Triggers, Ping & Health Stats: `/system/triggers`

- Standard CRUD at `GET`, `POST`, `DELETE /system/triggers` and `GET`, `PATCH`, `DELETE /system/triggers/:id` (plus `PATCH /system/triggers?filter=...` to enable or pause matching triggers in bulk). Governed by `AccessGate` (`system_triggers` defaults to admin-only).
- **`POST /system/triggers/:id/ping`** — Sends a signed test request directly to `target_url` through the same SSRF guard without triggering real workflows. Pass `{ "mode": "ping" }` (default) for a `{ "event": "ping", "trigger": { ... }, "occurred_at": "..." }` envelope, or `{ "mode": "sample" }` (Dev only; returns `400` in production) to send a sample event or rendered `payload_template`. Returns `{ ok, status_code, duration_ms, response_body }`.
- **`GET /system/triggers/stats` & `GET /system/triggers/:id/stats`** — Aggregates `system_trigger_stats_hourly` over `?window=24h|7d|30d` (default `24h`), returning `trigger_id`, `last_fired_at`, `success_count`, `failed_count`, `success_rate`, and `avg_duration_ms`.

### 2. Invoke Custom Automation Endpoints: `POST /system/automations/:idOrSlug`

Looks up an enabled `kind = 'endpoint'` trigger by UUID `id` or `slug`. Disabled, missing, or unauthorized calls all return `404 NOT_FOUND`.

#### Access Modes (`endpoint_auth`)

- **`"policy"` (default):** Admins are allowed; non-admins must match a `system_policies` rule on `"table": "system_automations"`, `"action": "create"` whose `rowFilter` / `checkFilter` matches `{ id, slug, name }`:
  ```json
  {
    "table": "system_automations",
    "action": "create",
    "columns": "*",
    "rowFilter": { "slug": { "_equals": "refund-order" } }
  }
  ```
- **`"authenticated"`:** Any signed-in active user (`Bearer` JWT or `freebase_...` token).
- **`"public"`:** Anonymous and signed-in callers alike.
- **`"secret"`:** Caller must pass the trigger's secret in `X-Automation-Secret: <secret>` (or `Authorization: Bearer <secret>`), verified in constant time against `webhook_secret_hash`.

#### Execution Modes (`endpoint_mode`)

- **`"async"` (default):** Enqueues a `system_jobs` row (`event_type: "endpoint.invoke"`) containing `{ body, query }` and returns `202 Accepted` immediately:
  ```json
  {
    "data": {
      "job_id": "6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44",
      "status": "pending"
    }
  }
  ```
- **`"sync"`:** Mints the callback token and sends the signed `POST` directly to `target_url` (capped at `min(timeout_ms, 10000)` ms without holding a Postgres connection open), records the finished `"completed"` or `"failed"` row in `system_jobs`, and returns `200 OK`:
  ```json
  {
    "data": {
      "job_id": "6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44",
      "status": "completed",
      "result": { "ok": true }
    }
  }
  ```
  - Non-`2xx` responses from `target_url` return `502 UPSTREAM_ERROR`; timeouts return `504 QUERY_TIMEOUT`.

### 3. Inspect, Retry & Prune Jobs: `/system/jobs`

- `GET /system/jobs` & `GET /system/jobs/:id` — Filter by `status`, `trigger_id`, `event_type`, or `created_at`.
- `GET /system/jobs/:id/attempts` — Returns the full attempt-by-attempt timeline (`attempt_number`, `status_code`, `duration_ms`, `error`, `response_body`, `started_at`, `finished_at`) from `system_job_attempts`.
- `POST /system/jobs/:id/retry` — Replays a `"failed"` or `"completed"` delivery right away (preserves prior attempt rows; returns `409 CONFLICT` for `"pending"` or `"running"` jobs).
- `DELETE /system/jobs/:id` & `DELETE /system/jobs?filter=...` — Delete `"completed"`, `"failed"`, or `"pending"` jobs (blocks `"running"` jobs with `409 CONFLICT`).

---

## Outbound Event Contract

Every outbound `POST` to `target_url` sends a UTF-8 JSON body with these headers:

| Header                     | Value                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type`             | `application/json`                                                                                                                                |
| `X-Freebase-Event-Id`      | `<job_uuid>` (stable across retries for deduplication)                                                                                            |
| `X-Freebase-Event`         | `data.create` \| `data.update` \| `data.delete` \| `auth.login` \| `auth.logout` \| `auth.password_reset` \| `schedule.tick` \| `endpoint.invoke` |
| `X-Freebase-Timestamp`     | Unix timestamp in seconds (`1796070000`)                                                                                                          |
| `X-Freebase-Signature`     | `t=<timestamp>,v1=<hex_hmac_sha256(timestamp + "." + rawBody)>`                                                                                   |
| `X-Freebase-Signature-256` | `<hex_hmac_sha256(rawBody)>` (compatible out of the box with Hatchet Generic HMAC and GitHub-style verifiers)                                     |

### JSON Envelope

```typescript
interface OutboundTriggerEnvelope {
  id: string; // system_jobs.id (stable across retries)
  event:
    | 'data.create'
    | 'data.update'
    | 'data.delete'
    | 'auth.login'
    | 'auth.logout'
    | 'auth.password_reset'
    | 'schedule.tick'
    | 'endpoint.invoke';
  occurred_at: string; // ISO 8601 UTC timestamp
  trigger: {
    id: string;
    name: string;
    slug: string | null;
    kind: 'data' | 'auth' | 'schedule' | 'endpoint';
  };
  actor: {
    id: string | null;
    kind: 'human' | 'ai' | null;
  };
  auth: {
    freebase_url: string;
    user_id: string;
    token: string;
    expires_at: string;
  } | null;
  data: Record<string, unknown>;
}
```

### Event `data` Shapes by Trigger Kind

- **`data.create` / `data.update` / `data.delete`:**
  ```json
  {
    "table": "tasks",
    "action": "update",
    "record": { "id": "42", "title": "Ship triggers", "status": "done" },
    "previous_record": { "id": "42", "title": "Ship triggers", "status": "open" }
  }
  ```
  (`previous_record` is populated on `update` and `null` on `create` and `delete`. On `delete`, `record` holds the deleted row filtered/masked under the target actor's `read` policy.)
- **`auth.login` / `auth.logout` / `auth.password_reset`:**
  ```json
  {
    "action": "login",
    "user_id": "d290f1ee-6c54-4b01-90e6-d701748f0851"
  }
  ```
- **`schedule.tick`:**
  ```json
  {
    "cron": "0 2 * * *",
    "scheduled_for": "2026-12-01T02:00:00.000Z"
  }
  ```
- **`endpoint.invoke`:**
  ```json
  {
    "body": { "order_id": "42" },
    "query": {}
  }
  ```

---

## Direct Webhooks (`custom_headers` & `payload_template`)

Call Slack, Discord, or partner APIs directly without middleware by setting two optional fields on `system_triggers`:

- **`custom_headers` (`Record<string, string> | null`):** Extra HTTP headers sent on every delivery.
  - Supports `$ENV.VAR_NAME` references inline or as whole values (e.g., `"Authorization": "Bearer $ENV.PARTNER_API_KEY"`).
  - Blocks reserved headers (`Content-Type`, `X-Freebase-*`, `Host`, `Content-Length`) with `400 VALIDATION_ERROR`.
- **`payload_template` (`Record<string, unknown> | null`):** Custom JSON body sent instead of the default `OutboundTriggerEnvelope` (when `null`, behavior is unchanged).
  - **Placeholders:** Mirror the envelope with pure path lookup (`{{data.record.<column>}}`, `{{data.previous_record.<column>}}`, `{{data.table}}`, `{{data.action}}`, `{{event}}`, `{{occurred_at}}`, `{{trigger.name}}`, `{{actor.id}}`, plus dot-paths into JSONB columns like `{{data.record.metadata.tier}}`). No eval, loops, or arbitrary expressions.
  - **Native type preservation:** A standalone placeholder (`"amount": "{{data.record.total_cents}}"`) preserves its native JSON type (number, boolean, array, object, `null`). Embedded in a string (`"Order #{{data.record.id}}"`) it stringifies cleanly (missing or `null` becomes `""`).
  - **Policy masking:** `data.record` and `data.previous_record` are filtered and masked under `run_as` _before_ rendering, so blocked columns resolve as missing.
  - **Rendered body signing:** `X-Freebase-Signature` and `X-Freebase-Signature-256` always sign the final rendered JSON body.

**Example (Slack Incoming Webhook):**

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

---

## Retries, Crash Recovery & Environment Variables

- **Claiming jobs safely:** Background workers claim due jobs (`status = 'pending' AND next_run_at <= now()`) or stale crashed jobs (`status = 'running' AND locked_at <= now() - TRIGGERS_STALE_LOCK_MS`) using `FOR UPDATE SKIP LOCKED`, so even multiple server instances never double-deliver the same attempt.
- **Retry backoff & jitter:** Any `2xx` response marks the job `"completed"`. Network errors, timeouts, or non-`2xx` statuses increment `attempts`; if `attempts < max_attempts`, `status` returns to `"pending"` with exponential backoff `min(300, 2^(attempts - 1) * 2)` seconds (`2s`, `4s`, `8s`, `16s`...) plus **±20% random jitter** so failing endpoints aren't hit in synchronized spikes; otherwise `status` becomes `"failed"`.
- **Auto-pause circuit breaker:** Every final job failure increments `consecutive_failures` on the trigger (any successful delivery resets it to `0`). When `consecutive_failures` reaches `TRIGGERS_CIRCUIT_BREAKER_THRESHOLD` (default `10`; set `0` to disable), the server sets `paused_at = now()` and `disabled_reason`, skipping new enqueues and deliveries until resumed. Resume via `PATCH /system/triggers/:id` with `{ "paused_at": null }` (which resets `consecutive_failures = 0` and clears `disabled_reason`).
- **Inactive target user cutoff:** If a trigger is configured to run as a user (`"actor"` or `"user"`) and that user has been suspended or deleted before delivery, the job fails immediately without calling `target_url`.

| Env Var                              | Default                   | Purpose                                                                                                                |
| ------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `FREEBASE_PUBLIC_URL`                | `http://localhost:<PORT>` | Base URL sent in `auth.freebase_url` so external workflows know where to call back.                                    |
| `TRIGGERS_WORKER_ENABLED`            | `true`                    | Starts the background Postgres delivery and cron loop on server boot.                                                  |
| `TRIGGERS_POLL_INTERVAL_MS`          | `1000`                    | Poll interval in milliseconds for due retries, stale locks, and cron ticks.                                            |
| `TRIGGERS_CONCURRENCY`               | `5`                       | Maximum concurrent outbound HTTP deliveries per server process.                                                        |
| `TRIGGERS_STALE_LOCK_MS`             | `60000`                   | Milliseconds before a `"running"` job from a crashed process is reclaimed.                                             |
| `TRIGGERS_MAX_CHAIN_DEPTH`           | `3`                       | Maximum nested trigger-to-trigger callback depth before suppressing downstream triggers.                               |
| `TRIGGERS_STATS_FLUSH_INTERVAL_MS`   | `15000`                   | Interval in milliseconds to flush in-memory webhook stats tallies to Postgres.                                         |
| `TRIGGERS_CIRCUIT_BREAKER_THRESHOLD` | `10`                      | Consecutive failed jobs before auto-pausing a trigger (`0` disables).                                                  |
| `TRIGGERS_ALLOW_PRIVATE_TARGETS`     | `false`                   | Allows outbound webhooks to target localhost, private networks, and link-local addresses (keep `false` in production). |

---

## Hello World Guide 1 (Lightweight): AWS Lambda Function URL

When a new row lands in `tasks`, AWS Lambda catches our signed `POST`, verifies `X-Freebase-Signature` with built-in `node:crypto` (zero npm installs), and writes `"Processed by Lambda"` back to that row's `notes` column using the 10-minute `auth.token` on the event.

### 1. Deploy the Lambda Function URL handler (`index.mjs` / TypeScript)

Create a Node 20+ Lambda with **Function URL** enabled (`Auth type: NONE` — your signing secret handles auth) and set `SIGNING_SECRET` in its environment variables:

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto';

export const handler = async (event: {
  headers: Record<string, string>;
  body?: string;
}) => {
  const rawBody = event.body ?? '';
  const sigHeader = event.headers['x-freebase-signature'] ?? '';
  const [, ts = '', v1 = ''] = sigHeader.match(/^t=(\d+),v1=([0-9a-f]{64})$/i) ?? [];
  const expected = createHmac('sha256', process.env.SIGNING_SECRET!)
    .update(`${ts}.${rawBody}`)
    .digest();

  if (
    !v1 ||
    Math.abs(Date.now() / 1000 - Number(ts)) > 300 ||
    !timingSafeEqual(Buffer.from(v1, 'hex'), expected)
  ) {
    return { statusCode: 401, body: 'Invalid signature' };
  }

  const { auth, data } = JSON.parse(rawBody);
  const res = await fetch(`${auth.freebase_url}/tasks/${data.record.id}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ notes: 'Processed by Lambda' }),
  });
  if (!res.ok) throw new Error(`Callback failed: ${res.status}`);
  return { statusCode: 200, body: JSON.stringify({ ok: true }) };
};
```

### 2. Register the `data` trigger

Point `FREEBASE_PUBLIC_URL` at an address Lambda can reach (your public URL or a local tunnel during dev), then register the trigger:

```bash
curl -s -X POST http://localhost:3000/system/triggers \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Process new tasks in Lambda",
    "kind": "data",
    "table_name": "tasks",
    "actions": ["create"],
    "run_as": "actor",
    "target_url": "https://<your-url-id>.lambda-url.us-east-1.on.aws/",
    "signing_secret": "whsec_replace_with_32_char_secret"
  }'
```

### 3. Test it

Create a task and read it back a moment later — `notes` is filled in automatically, and even if `actions` included `"update"`, loop protection prevents the callback `PATCH` from re-firing this trigger:

```bash
curl -s -X POST http://localhost:3000/tasks -H "Authorization: Bearer $USER_TOKEN" -H "Content-Type: application/json" -d '{"title":"Try Lambda trigger"}'
```

---

## Hello World Guide 2 (Heavyweight): Hatchet

For multi-step or durable jobs that sleep, fan out, or wait on external APIs, Hatchet verifies `X-Freebase-Signature-256` natively — so you don't even have to run your own webhook HTTP server.

### 1. Create a Generic Webhook in Hatchet

In the Hatchet dashboard under **Webhooks → Create Webhook → Generic**:

- **Event Key Expression:** `input.event` (matches `"endpoint.invoke"` on our JSON envelope)
- **Idempotency Key (optional):** `input.id` (stays stable across Freebase retries so retries never double-trigger a workflow)
- **Auth Method:** HMAC · **Signature Header:** `X-Freebase-Signature-256` · **Algorithm:** `SHA256` · **Encoding:** `HEX`
- **Signing Secret:** Same secret you pass as `signing_secret` on `/system/triggers`

Copy the generated Hatchet webhook URL.

### 2. Run the Hatchet worker (`hello-hatchet.ts`)

```typescript
import Hatchet from '@hatchet-dev/typescript-sdk';

const hatchet = Hatchet.init();

type TriggerInput = {
  auth: { freebase_url: string; token: string };
  data: { body?: { title?: string } };
};

export const helloHatchet = hatchet.task({
  name: 'hello-hatchet',
  onEvents: ['endpoint.invoke'],
  fn: async (input: TriggerInput, ctx) => {
    await ctx.sleepFor('10s');
    const res = await fetch(`${input.auth.freebase_url}/tasks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: input.data.body?.title ?? 'Hello from Hatchet',
        notes: 'Created after a 10s durable sleep',
      }),
    });
    if (!res.ok) throw new Error(`Freebase write failed: ${res.status}`);
    return await res.json();
  },
});
```

> **Tip for multi-day sleeps:** `input.auth.token` stays valid for `token_ttl_seconds` (default 10 minutes, max 24 hours). If a Hatchet workflow sleeps for days before writing back, give that workflow worker a revocable `freebase_...` bot token from `POST /system/api_tokens` for the late follow-up step.

### 3. Create & call `POST /system/automations/hello-hatchet`

```bash
# Register the custom automation endpoint
curl -s -X POST http://localhost:3000/system/triggers \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Hello Hatchet",
    "slug": "hello-hatchet",
    "kind": "endpoint",
    "endpoint_auth": "authenticated",
    "endpoint_mode": "async",
    "run_as": "actor",
    "target_url": "https://<your-hatchet-host>/api/v1/stable/tenants/<tenant>/webhooks/<name>",
    "signing_secret": "whsec_replace_with_32_char_secret"
  }'

# Fire it — queues immediately (202), sleeps 10s in Hatchet, then creates the task as the caller
curl -s -X POST http://localhost:3000/system/automations/hello-hatchet \
  -H "Authorization: Bearer $USER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Follow up after 10 seconds"}'
```

> **Using n8n, Zapier, or Make instead?**
> Create an incoming **Webhook** node in n8n, Zapier, or Make and paste its URL into `target_url` on `/system/triggers`.
> Every event arrives as plain JSON with `auth.freebase_url`, `auth.token`, and `data` ready to map in the visual builder.
> Drop in an **HTTP Request** step with header `Authorization: Bearer {{ $json.auth.token }}` to read or write back to Freebase under that user's or bot's live permissions.

---

## Cleaning Up & Archiving Old `system_jobs` Rows

Freebase doesn't hardcode a hidden retention cutoff on `system_jobs` because some teams want 24 hours of delivery history while others keep 90 days of audit logs. Instead, `system_jobs` is a normal policy-governed table you prune (and optionally archive) with a nightly `schedule` trigger.

Set up a `0 3 * * *` (`3:00 AM UTC`) cron trigger running as an ops bot (`run_as: "user"`) with `read` + `delete` on `system_jobs` and `create` on `system_files`:

```typescript
// Inside your nightly 0 3 * * * schedule handler:
const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString();
const filter = encodeURIComponent(
  JSON.stringify({
    _and: [
      { status: { _in: ['completed', 'failed'] } },
      { created_at: { _lessThan: cutoff } },
    ],
  }),
);
const headers = { Authorization: `Bearer ${auth.token}` };

// 1. Fetch finished jobs older than 7 days
const { data: oldJobs } = await fetch(
  `${auth.freebase_url}/system/jobs?filter=${filter}&limit=1000`,
  {
    headers,
  },
).then((r) => r.json());

if (oldJobs.length > 0) {
  // 2. Optional: upload a .jsonl archive straight to S3 or local disk via /system/files/upload
  const jsonl = oldJobs.map((job: unknown) => JSON.stringify(job)).join('\n');
  const form = new FormData();
  form.append(
    'file',
    new Blob([jsonl], { type: 'application/x-ndjson' }),
    `jobs-${cutoff.slice(0, 10)}.jsonl`,
  );
  await fetch(`${auth.freebase_url}/system/files/upload`, {
    method: 'POST',
    headers,
    body: form,
  });

  // 3. Prune those finished rows from Postgres (running jobs are never touched)
  await fetch(`${auth.freebase_url}/system/jobs?filter=${filter}`, {
    method: 'DELETE',
    headers,
  });
}
```
