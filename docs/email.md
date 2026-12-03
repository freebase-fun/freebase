# Email Service

Send reliable emails from your app, AI agents, workflows, and built-in auth flows — without slowing down requests, losing messages when a mail company hiccups, or leaving secret password-reset links sitting in your database.

No Redis, no extra worker containers, and zero lock-in to any one mail company. Emails queue in Postgres, go out through a generic provider registry, and **log the envelope, not the letter**.

---

## Step-by-Step Workflow

```text
App / Bot / Auth Flow → Permission Check → Queue in Postgres (202) → Provider Registry → Wipe Body & Keep Envelope Log
```

1. **Door check** — Caller hits `POST /system/emails/send` (or `send_email` on MCP). No `create` permission on `system_emails` → `404`. Built-in auth emails (password resets and magic links) drop straight into this exact same queue internally.
2. **Queue in ~5ms (`202`)** — Validates `to`, single-line `subject`, and `text`/`html`. Saves a `"pending"` row in `system_emails`, wakes the background worker, and replies immediately so callers never wait on a mail company.
3. **Send via Provider Registry** — Worker claims due rows in Postgres (safe across multiple server instances and restarts) and hands the email to whichever provider you picked in `EMAIL_TRANSPORT` (`log`, `resend`, `smtp`, or `webhook`).
4. **Smart retries** — Temporary hiccup (timeout, network drop, `429`, `5xx`)? Backs off (`2s`, `4s`, `8s`, `16s`, `32s` — up to 5 attempts), keeping the body strictly for the next try. Permanent rejection (bad address, bad API key, other `4xx`)? Fails immediately without wasting retries.
5. **Log the envelope, wipe the letter** — As soon as an email hits `"sent"` or `"failed"`, `text_body` and `html_body` are wiped to `NULL` (and they're hidden from the API even while `"pending"`). Full receipt book, zero leaked reset links or private emails.

---

## Schema Reference (`system_emails`)

```sql
CREATE TABLE IF NOT EXISTS system_emails (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  to_address      text NOT NULL,
  subject         text NOT NULL,
  text_body       text,                                                -- HIDDEN from API; wiped (NULL) on sent/failed
  html_body       text,                                                -- HIDDEN from API; wiped (NULL) on sent/failed
  sent_by_user_id uuid REFERENCES system_users(id) ON DELETE SET NULL, -- NULL for built-in auth emails
  attempts        integer NOT NULL DEFAULT 0,
  next_run_at     timestamptz NOT NULL DEFAULT now(),
  locked_at       timestamptz,
  last_error      text,
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
```

---

## API Reference

### `POST /system/emails/send`

Queue an email for background delivery (sent from `EMAIL_FROM`).

- **Auth:** Bearer JWT or `baas_...` API token with `create` permission on `system_emails`.

```yaml
# Request Body (application/json)
type: object
required: [to, subject] # plus at least one of text or html
properties:
  to: { type: string, format: email, example: 'alex@example.com' }
  subject:
    {
      type: string,
      description: 'Single-line (newlines rejected)',
      example: 'Your receipt is ready',
    }
  text: { type: string, example: 'Thanks for your order!' }
  html: { type: string, example: '<p>Thanks for your order!</p>' }
```

```json
// 202 Accepted
{
  "data": {
    "id": "8f14e45f-ceea-467f-a8f8-17b5b43c90e1",
    "status": "pending",
    "to_address": "alex@example.com",
    "subject": "Your receipt is ready",
    "created_at": "2026-11-30T22:15:00.000Z"
  }
}
```

- `400` / `422` — Missing `text`/`html`, invalid email, or newline in `subject`
- `403` — Blocked by policy `checkFilter`
- `404` — Caller lacks `create` access on `system_emails`

---

### `GET /system/emails` · `GET /system/emails/{id}`

Read envelope delivery logs (`filter`, `sort`, `select`, `limit`, `after`).

- **Auth:** `read` permission on `system_emails` (admin-only by default).
- **Concealed columns:** `text_body` and `html_body` are never returned or filterable.

```json
// 200 OK
{
  "data": {
    "id": "8f14e45f-ceea-467f-a8f8-17b5b43c90e1",
    "status": "sent",
    "to_address": "alex@example.com",
    "subject": "Your receipt is ready",
    "sent_by_user_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "attempts": 1,
    "next_run_at": "2026-11-30T22:15:00.000Z",
    "locked_at": null,
    "last_error": null,
    "sent_at": "2026-11-30T22:15:01.120Z",
    "created_at": "2026-11-30T22:15:00.000Z"
  }
}
```

---

### `DELETE /system/emails/{id}` · `DELETE /system/emails?filter=...`

Prune finished email logs.

- **Auth:** `delete` permission on `system_emails`.
- `200 OK` — Deleted envelope row(s)
- `409 CONFLICT` — Row is currently `"sending"`
- _(Direct `POST /system/emails` and `PATCH /system/emails*` return `400 BAD_REQUEST`)_

---

### MCP Tool: `send_email`

Listed on `POST /system/mcp` only when the `"ai"` user has `create` access on `system_emails`.

```yaml
name: send_email
inputSchema:
  type: object
  required: [to, subject]
  properties:
    to: { type: string }
    subject: { type: string }
    text: { type: string }
    html: { type: string }
```

---

## Generic Provider Registry & Env

The email service itself is 100% generic. Providers are interchangeable adapters registered by name (`EMAIL_TRANSPORT`):

```typescript
interface EmailProvider {
  readonly name: string;
  send(email: {
    from: string;
    to: string;
    subject: string;
    text?: string;
    html?: string;
  }): Promise<void>;
}
```

Built-in registry entries for **Email Basic**:

- **`log`** _(default)_ — Local dev mode; logs envelope metadata to console with zero setup.
- **`resend`** — Modern cloud HTTPS provider (`EMAIL_API_KEY`); works on every cloud host out of the box.
- **`smtp`** — Universal fallback (`SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS`) for self-hosted mail servers, corporate relays, or local tools like Mailpit.
- **`webhook`** — Forwards `{ from, to, subject, text, html }` to `EMAIL_WEBHOOK_URL`.

Environment variables:

- `EMAIL_TRANSPORT`: `"log"` (default) | `"resend"` | `"smtp"` | `"webhook"`
- `EMAIL_FROM`: default `"noreply@localhost"`
- `EMAIL_API_KEY`: required when `EMAIL_TRANSPORT=resend`
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS`: existing SMTP vars
- `EMAIL_WEBHOOK_URL`: existing webhook URL var

---

## 2-Minute Resend Smoke Test

Want to verify a real email landing in your inbox?

1. **Grab a free Resend API key** at [resend.com](https://resend.com) (`re_...`).
   - _No custom domain verified yet?_ Set `EMAIL_FROM=onboarding@resend.dev` and send `to` the **same email address you signed up to Resend with** (Resend's free sandbox rule).
   - _Verified your own domain in Resend?_ Set `EMAIL_FROM=noreply@yourdomain.com` and send to anyone.
2. **Set 3 lines in `.env` and start the server (`pnpm dev`):**
   ```env
   EMAIL_TRANSPORT=resend
   EMAIL_API_KEY=re_your_api_key_here
   EMAIL_FROM=onboarding@resend.dev
   ```
3. **Send a test email & check the receipt log:**
   ```bash
   # Queue the email (returns 202 right away)
   curl -s -X POST http://localhost:3000/system/emails/send \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "to": "you@example.com",
       "subject": "Hello from BaaS!",
       "text": "Queued in Postgres and delivered via Resend."
     }'

   # Check the receipt log (status: "sent", body wiped!)
   curl -s http://localhost:3000/system/emails \
     -H "Authorization: Bearer $ADMIN_TOKEN"
   ```
