# Triggers & Webhooks

Connect Postgres events, auth activity, schedules, and custom endpoints to any HTTP service — Slack, Discord, AWS Lambda, Hatchet, n8n, or your own API — with automatic retries and live user permissions.

No workflow DSL, no extra containers, and no Redis required.

---

## What You Can Build

- **React to data changes (`data`):** Fire a webhook whenever rows are created, updated, or deleted — optionally filtered to specific values or changed columns.
- **React to auth events (`auth`):** Run follow-up logic on `login`, `logout`, or `password_reset`.
- **Run on a schedule (`schedule`):** Trigger recurring jobs using a 5-field UTC cron expression (nightly cleanups, digests, syncs).
- **Expose custom endpoints (`endpoint`):** Turn any external workflow into a policy-protected `POST /system/automations/<slug>` route that replies async (`202`) or sync (`200`).

---

## Quickstart: Create & Test Your First Webhook

### Option 1: In Admin Studio

1. Open **Webhooks** in the sidebar and click **`+`** to create a trigger.
2. Pick a starter template (**Slack**, **Discord**, or **Hatchet**) or start from scratch.
3. Choose the trigger kind (for example, **Data** → table `orders` → action `create`), set your **Target URL** (use `$ENV.MY_WEBHOOK_URL` so Dev and Prod stay separate), and add a signing secret.
4. Click **Save**, then click **Send Ping** in the toolbar to verify your URL and signature before any real events fire.

### Option 2: Via the API

Create a trigger with `POST /system/triggers`:

```bash
curl -s -X POST http://localhost:3000/system/triggers \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Notify on new order",
    "kind": "data",
    "table_name": "orders",
    "actions": ["create"],
    "run_as": "actor",
    "target_url": "https://api.example.com/webhooks/freebase",
    "signing_secret": "whsec_replace_with_32_char_secret"
  }'
```

Send a safe test ping to verify connectivity and signature verification without running real workflows:

```bash
curl -s -X POST http://localhost:3000/system/triggers/<trigger_id>/ping \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode": "ping"}'
```

> In non-production environments, you can pass `{"mode": "sample"}` to test with a fake sample event (blocked in production).

---

## How-To Guides

### Send Directly to Slack, Discord, or Any Third-Party API

You don't need middleware to reshape payloads or attach API keys. Set `custom_headers` and `payload_template` directly on the trigger:

- **`custom_headers`:** Extra headers sent on every delivery. Supports `$ENV.VAR_NAME` inline or as the full value (for example, `"Authorization": "Bearer $ENV.PARTNER_API_KEY"`). Reserved headers (`Content-Type`, `X-Freebase-*`, `Host`, `Content-Length`) are rejected.
- **`payload_template`:** Custom JSON body sent instead of the default envelope. Use `{{path.to.field}}` placeholders against the event (like `{{data.record.id}}`, `{{data.record.metadata.tier}}`, `{{event}}`, or `{{trigger.name}}`).
  - A standalone placeholder (`"amount": "{{data.record.total_cents}}"`) keeps its native JSON type (number, boolean, array, object, `null`).
  - Inside a string (`"Order #{{data.record.id}}"`), it formats as text (missing or `null` becomes `""`).
  - Row data is masked under the trigger's `run_as` policy _before_ rendering, so blocked columns never leak.

**Example — Post new orders straight to Slack:**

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

### Run Serverless Code on Row Changes (AWS Lambda)

When a row is created in `tasks`, Freebase sends a signed `POST` with a short-lived `auth.token`. Your Lambda verifies the signature using built-in `node:crypto` and writes back to Freebase under that user's live permissions.

**1. Deploy a Node 20+ Lambda with a Function URL** (`Auth type: NONE`) and set `SIGNING_SECRET` in its env vars:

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

**2. Register the trigger** (make sure `FREEBASE_PUBLIC_URL` points to an address Lambda can reach):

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

**3. Try it:** Create a task via `POST /tasks` — `notes` updates automatically, and loop protection stops the callback write from re-triggering itself.

---

### Run Durable Workflows (Hatchet, n8n, Zapier, Make)

For multi-step jobs that sleep, fan out, or call slow APIs, hand events off to a workflow runner.

**Hatchet setup:**

1. In Hatchet, open **Webhooks → Create Webhook → Generic**:
   - **Event Key Expression:** `input.event`
   - **Idempotency Key:** `input.id` (prevents duplicate runs across retries)
   - **Auth Method:** HMAC · **Header:** `X-Freebase-Signature-256` · **Algorithm:** `SHA256` · **Encoding:** `HEX`
   - **Signing Secret:** Same value as your trigger's `signing_secret`
2. Run a Hatchet task listening on `endpoint.invoke`:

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

3. Register an `endpoint` trigger with `"slug": "hello-hatchet"` pointing at the Hatchet webhook URL, then invoke it:

```bash
curl -s -X POST http://localhost:3000/system/automations/hello-hatchet \
  -H "Authorization: Bearer $USER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title": "Follow up after 10 seconds"}'
```

> **Multi-day sleeps:** `auth.token` defaults to 10 minutes (max 24 hours). For workflows that sleep for days before writing back, give your worker a revocable `freebase_...` API token from `POST /system/api_tokens`.

> **Using n8n, Zapier, or Make?** Create an incoming Webhook node, paste its URL into `target_url`, and use `Authorization: Bearer {{ $json.auth.token }}` on any HTTP Request step that calls back into Freebase.

---

### Expose a Custom Automation Endpoint

Create a trigger with `"kind": "endpoint"` and an optional `"slug"` to expose `POST /system/automations/<slug>`.

- **Who can call it (`endpoint_auth`):**
  - `"policy"` (default) — Admins, or users with a `create` policy on `system_automations` matching `{ id, slug, name }`.
  - `"authenticated"` — Any signed-in user.
  - `"public"` — Anyone, signed in or not.
  - `"secret"` — Callers passing your secret in `X-Automation-Secret` (or `Authorization: Bearer <secret>`).
- **How it responds (`endpoint_mode`):**
  - `"async"` (default) — Queues a job and replies immediately with `202 Accepted` and `{ job_id, status: "pending" }`.
  - `"sync"` — Calls `target_url` immediately (up to 10s) and returns `200 OK` with `{ job_id, status, result }`.

---

### Monitor Health, Replay Deliveries, and Resume Paused Webhooks

- **Health stats:** Open any webhook in Admin Studio (or call `GET /system/triggers/stats?window=24h|7d|30d`) to see last fired time, success rate, average latency, and failed count.
- **Inspect failures & replay:** Open **Failed Deliveries** in Studio to view failures across all webhooks, click any delivery to see its attempt-by-attempt timeline, and click **Retry** (or `POST /system/jobs/:id/retry`) to replay failed _or_ completed deliveries without losing past attempt history.
- **Resume an auto-paused webhook:** If an endpoint fails repeatedly in a row (default 10 consecutive failed jobs), Freebase auto-pauses the trigger so dead URLs don't waste retries. Once the endpoint is back up, click **Resume** in Studio (or `PATCH /system/triggers/:id` with `{"paused_at": null}`).

---

### Prune or Archive Old Delivery Jobs

Freebase leaves job retention up to you so you can keep 24 hours or 90 days of history. Add a nightly `schedule` trigger (`0 3 * * *`) running as a bot user (`run_as: "user"`) with `read` + `delete` on `system_jobs` (and `create` on `system_files` if archiving):

```typescript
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

// Optional: archive to storage before deleting
const { data: oldJobs } = await fetch(
  `${auth.freebase_url}/system/jobs?filter=${filter}&limit=1000`,
  { headers },
).then((r) => r.json());

if (oldJobs.length > 0) {
  const form = new FormData();
  form.append(
    'file',
    new Blob([oldJobs.map((j: unknown) => JSON.stringify(j)).join('\n')], {
      type: 'application/x-ndjson',
    }),
    `jobs-${cutoff.slice(0, 10)}.jsonl`,
  );
  await fetch(`${auth.freebase_url}/system/files/upload`, {
    method: 'POST',
    headers,
    body: form,
  });

  await fetch(`${auth.freebase_url}/system/jobs?filter=${filter}`, {
    method: 'DELETE',
    headers,
  });
}
```

---

## How It Works

- **Dynamic permissions & data masking:** Each trigger runs as the caller (`"actor"`), a dedicated bot (`"user"`), or `"none"`. Outbound row data is filtered and masked under that user's live `read` policy before leaving the server, and callback tokens are minted fresh at delivery time (never stored in the DB).
- **Infinite loop protection:** Callback tokens track ancestor trigger IDs and chain depth (`TRIGGERS_MAX_CHAIN_DEPTH`, default `3`), so a webhook can't trigger itself in a loop. On `update` triggers, set `watch_columns` to ignore edits to unrelated columns.
- **Reliable delivery & safety:** Jobs are stored in Postgres and retried with exponential backoff + random jitter (`±20%`). Outbound requests block private/internal networks by default (SSRF protection).
- **Dev → Prod portability:** Use `$ENV.VAR_NAME` for `target_url`, `signing_secret`, `custom_headers`, and `run_as_user_env` so releases carry trigger config safely across environments without leaking secrets or un-pausing dead Prod endpoints. See [`docs/dev-to-prod.md`](./dev-to-prod.md).

---

## Outbound Webhook Reference

Every outbound `POST` sends a UTF-8 JSON body with these headers (signing the final rendered body):

| Header                     | Value                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type`             | `application/json`                                                                                                                                |
| `X-Freebase-Event-Id`      | Job UUID (stable across retries for deduplication)                                                                                                |
| `X-Freebase-Event`         | `data.create` \| `data.update` \| `data.delete` \| `auth.login` \| `auth.logout` \| `auth.password_reset` \| `schedule.tick` \| `endpoint.invoke` |
| `X-Freebase-Timestamp`     | Unix timestamp in seconds                                                                                                                         |
| `X-Freebase-Signature`     | `t=<timestamp>,v1=<hex_hmac_sha256(timestamp + "." + rawBody)>`                                                                                   |
| `X-Freebase-Signature-256` | `<hex_hmac_sha256(rawBody)>` (compatible with Hatchet and GitHub-style HMAC verifiers)                                                            |

### Default JSON Envelope

When `payload_template` is not set, Freebase sends:

```json
{
  "id": "6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44",
  "event": "data.update",
  "occurred_at": "2026-12-16T12:00:00.000Z",
  "trigger": { "id": "...", "name": "Notify on ship", "slug": null, "kind": "data" },
  "actor": { "id": "...", "kind": "human" },
  "auth": {
    "freebase_url": "https://api.example.com",
    "user_id": "...",
    "token": "<short-lived JWT>",
    "expires_at": "2026-12-16T12:10:00.000Z"
  },
  "data": { ... }
}
```

**`data` shape by trigger kind:**

- **`data.*`:** `{ "table": "tasks", "action": "update", "record": { ... }, "previous_record": { ... } }` (`previous_record` is `null` on `create`/`delete`).
- **`auth.*`:** `{ "action": "login", "user_id": "..." }`.
- **`schedule.tick`:** `{ "cron": "0 2 * * *", "scheduled_for": "..." }`.
- **`endpoint.invoke`:** `{ "body": { ... }, "query": { ... } }`.

### Full API & Configuration Reference

For the complete list of `/system/triggers`, `/system/jobs`, and `/system/automations` endpoints, request/response schemas, and `TRIGGERS_*` environment variables, see [`docs/reference.md`](./reference.md) and your server's live OpenAPI spec at `/system/openapi.json`.
