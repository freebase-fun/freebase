# Triggers & Webhooks

When something happens in Freebase, send it to any HTTP endpoint.

Slack, Discord, AWS Lambda, Hatchet, n8n, or your own API — with retries and real user permissions built in.

No workflow DSL, no extra containers, no Redis required.

---

## What You Can Build

- **React to data changes**
  - Fire when rows are created, updated, or deleted.
  - Filter to specific row values or changed columns.
- **React to auth events**
  - Hook into logins, logouts, and password resets.
- **Run on a schedule**
  - Fire recurring jobs on a UTC cron schedule.
  - Great for nightly cleanups, digests, and syncs.
- **Expose custom endpoints**
  - Turn any external workflow into a protected API route.
  - Reply immediately (queued) or wait for the result.

---

## Quickstart: Create & Test a Webhook

### In Admin Studio

- Open **Webhooks** in the sidebar and click **+**.
- Pick a starter preset (Slack, Discord, n8n, Hatchet, Lambda) or start blank.
  - Presets live in `system_trigger_presets` (5 defaults seeded on first boot).
  - Save any configured webhook as a reusable preset, or edit presets directly in **Tables**.
  - Sync custom presets via [Dev → Prod release snapshots](./dev-to-prod.md).
- Pick what fires it, paste your target URL, and add a signing secret.
  - Use `$ENV.MY_WEBHOOK_URL` so Dev and Prod stay separate.
- Click **Save**, then hit **Send Ping** to verify it works.

### Via API

Create a webhook:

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

Send a safe test ping (checks URL and signature without running real workflows):

```bash
curl -s -X POST http://localhost:3000/system/triggers/<trigger_id>/ping \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode": "ping"}'
```

In Dev, pass `{"mode": "sample"}` to test with a fake event. Blocked in Prod.

---

## How-To Guides

### Send Straight to Slack, Discord, or Any API

Skip middleware. Shape the request right on the trigger.

- **Custom headers**
  - Add API keys or auth headers on every delivery.
  - Supports `$ENV.VAR_NAME` inline (like `"Bearer $ENV.PARTNER_API_KEY"`).
  - Blocks reserved Freebase and HTTP headers.
- **JSON payload templates**
  - Send any JSON shape instead of the default envelope.
  - Drop in row values with `{{data.record.column}}`.
  - Standalone placeholders keep native types (numbers, booleans, arrays, objects).
  - Inside text, they turn into strings cleanly.
  - Row data is masked under the trigger's permissions first — blocked columns never leak.

Example — post new orders straight to Slack:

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

Freebase sends a signed POST with a short-lived token. Your function verifies the signature and calls back under that user's live permissions.

**Deploy a Node 20+ Lambda with a Function URL** (Auth type: NONE, set `SIGNING_SECRET` in env):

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

**Register the trigger** (point `FREEBASE_PUBLIC_URL` somewhere Lambda can reach):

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

Create a task via `POST /tasks`. Lambda fills in `notes`, and loop protection stops it from re-triggering itself.

---

### Run Durable Workflows (Hatchet, n8n, Zapier, Make)

Use a workflow runner when jobs need to sleep, fan out, or wait on slow APIs.

**Hatchet setup:**

- In Hatchet, create a **Generic Webhook**:
  - Event Key Expression: `input.event`
  - Idempotency Key: `input.id` (stops duplicate runs on retry)
  - Auth: HMAC · Header `X-Freebase-Signature-256` · SHA256 · HEX
  - Signing Secret: same secret as your trigger
- Listen for `endpoint.invoke` in your worker:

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

- Register an endpoint trigger with slug `hello-hatchet`, then call it:

```bash
curl -s -X POST http://localhost:3000/system/automations/hello-hatchet \
  -H "Authorization: Bearer $USER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title": "Follow up after 10 seconds"}'
```

- **Multi-day sleeps:** Callback tokens default to 10 minutes (max 24 hours). Use a revocable bot API token for workflows that sleep for days.
- **n8n, Zapier, Make:** Paste their incoming webhook URL as your target URL. Use `Authorization: Bearer {{ $json.auth.token }}` to call back into Freebase.

---

### Expose a Custom Automation Endpoint

Create an endpoint trigger with a slug to get `POST /system/automations/<slug>`.

- **Access control:**
  - Policy (default) — admins, or users with a create policy on `system_automations`.
  - Authenticated — any signed-in user.
  - Public — anyone.
  - Secret — callers sending `X-Automation-Secret` (or Bearer secret).
- **Response mode:**
  - Async (default) — queues the job and replies `202` right away.
  - Sync — calls your endpoint (up to 10s) and returns its response directly.

---

### Monitor Health, Replay Jobs, and Resume Paused Webhooks

- **Health stats**
  - View success rate, avg latency, failed count, and last fired time in Studio (24h, 7d, or 30d).
- **Debug and replay**
  - Open **Failed Deliveries** in Studio to see failures across all webhooks.
  - Click any job for its attempt-by-attempt timeline.
  - Replay failed or completed jobs without wiping past attempts.
- **Auto-paused webhooks**
  - Endpoints that fail repeatedly (default 10 times in a row) pause automatically.
  - Fix the endpoint, then click **Resume** in Studio.

---

### Clean Up Old Delivery Jobs

You control retention — keep 24 hours or 90 days. Add a nightly schedule trigger (`0 3 * * *`) running as an ops bot to archive and delete old jobs:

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

- **Live permissions**
  - Run as the caller, a dedicated bot user, or nobody.
  - Row data is masked under that user's read rules before leaving Freebase.
  - Callback tokens are minted fresh at delivery time — never saved in the DB.
- **Loop protection**
  - Callback tokens track which triggers already ran and stop self-loops.
  - Chains stop at max depth (default 3 hops).
  - Watch specific columns on updates so unrelated edits stay quiet.
- **Safe, reliable delivery**
  - Jobs queue in Postgres and retry with backoff + random jitter.
  - Private and internal network URLs are blocked by default (SSRF protection).
- **Dev → Prod ready**
  - Point URLs, secrets, and headers at `$ENV.*` vars so releases stay portable.
  - Auto-pause state stays local so deploys never un-pause a dead Prod endpoint.
  - See [Dev-to-Prod Releases](./dev-to-prod.md).

---

## Outbound Webhook Contract

Every outbound POST sends UTF-8 JSON and signs the final rendered body:

| Header                     | Value                                                            |
| -------------------------- | ---------------------------------------------------------------- |
| `Content-Type`             | `application/json`                                               |
| `X-Freebase-Event-Id`      | Job UUID (same across retries — use for dedup)                   |
| `X-Freebase-Event`         | `data.*`, `auth.*`, `schedule.tick`, or `endpoint.invoke`        |
| `X-Freebase-Timestamp`     | Unix timestamp in seconds                                        |
| `X-Freebase-Signature`     | `t=<timestamp>,v1=<hex_hmac_sha256(timestamp + "." + rawBody)>`  |
| `X-Freebase-Signature-256` | `<hex_hmac_sha256(rawBody)>` (works out of the box with Hatchet) |

### Default JSON Envelope

Sent whenever no payload template is set:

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

**`data` by trigger kind:**

- **Data:** `{ "table", "action", "record", "previous_record" }` (`previous_record` is `null` on create/delete).
- **Auth:** `{ "action", "user_id" }`.
- **Schedule:** `{ "cron", "scheduled_for" }`.
- **Endpoint:** `{ "body", "query" }`.

### Full API & Config Reference

All endpoints, schemas, and `TRIGGERS_*` env vars live in [API Reference](./reference.md) and `/system/openapi.json`.
