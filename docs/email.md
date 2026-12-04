# Email Service

Plug into pro email services (Resend, Postmark, SendGrid, Mailgun, AWS SES, SMTP, or your own webhook relay) in 2 minutes via `.env` — without reinventing an email service provider.

No Redis, no extra worker containers, and zero lock-in. Emails queue in Postgres, go out through a generic provider registry, save the provider's message ID for bounce/delivery lookup, and **log the envelope, not the letter**.

---

## Step-by-Step Workflow

```text
App / Bot / Auth Flow → Permission Check → Queue in Postgres (202) → Provider Registry → Save Provider ID & Wipe Body
```

1. **Door check** — Caller hits `POST /system/emails/send` (or `send_email` on MCP). No `create` permission on `system_emails` → `404`. If `attachments` are provided, the caller must also have `read` access to every referenced `system_files` row (`404` otherwise). Built-in auth emails (password resets and magic links) drop straight into this exact same queue internally.
2. **Queue in ~5ms (`202`)** — Validates addresses, single-line `subject`, body or `templateId`, attachment IDs, and optional `idempotencyKey` (re-sending the same `idempotencyKey` returns the existing queued email instead of sending a duplicate). Saves a `"pending"` row in `system_emails`, wakes the background worker, and replies immediately.
3. **Send via Provider Registry** — Worker claims due rows in Postgres (safe across multiple server instances and restarts), streams any referenced `system_files` attachments straight from storage at send time (never duplicating bytes in Postgres), and hands the email to whichever provider you picked in `EMAIL_TRANSPORT`.
4. **Smart retries** — Temporary hiccup (timeout, network drop, `429`, `5xx`)? Backs off (`2s`, `4s`, `8s`, `16s` across up to 5 attempts — attempt 5 fails immediately), keeping the body strictly for the next try. Permanent rejection (bad address, bad API key, other `4xx`)? Fails immediately without wasting retries.
5. **Log the envelope, wipe the letter** — As soon as an email hits `"sent"` or `"failed"`, `text_body`, `html_body`, and `template_data` are wiped to `NULL` (and they're hidden from the API even while `"pending"`). When the provider returns a message ID, we save `provider` and `provider_message_id` so you can trace delivery and bounces straight in your provider's dashboard.

---

## Schema Reference (`system_emails`)

```sql
CREATE TABLE IF NOT EXISTS system_emails (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  to_address          text NOT NULL,                                       -- First recipient (for simple filters/display)
  to_addresses        text[] NOT NULL DEFAULT '{}'::text[],                -- All To recipients
  from_address        text,                                                -- Optional override (NULL = EMAIL_FROM)
  reply_to            text,
  cc_addresses        text[],
  bcc_addresses       text[],
  subject             text NOT NULL,
  text_body           text,                                                -- HIDDEN from API; wiped (NULL) on sent/failed
  html_body           text,                                                -- HIDDEN from API; wiped (NULL) on sent/failed
  template_id         text,                                                -- Hosted provider template ID or alias
  template_data       jsonb,                                               -- HIDDEN from API; wiped (NULL) on sent/failed
  attachment_file_ids uuid[],                                              -- References system_files IDs (read at send time)
  idempotency_key     text,                                                -- Per-sender dedup key
  provider            text,                                                -- Provider name used for delivery
  provider_message_id text,                                                -- Provider's message ID for dashboard lookup
  sent_by_user_id     uuid REFERENCES system_users(id) ON DELETE SET NULL, -- NULL for built-in auth emails
  attempts            integer NOT NULL DEFAULT 0,
  next_run_at         timestamptz NOT NULL DEFAULT now(),
  locked_at           timestamptz,
  last_error          text,
  sent_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
```

---

## API Reference

### `POST /system/emails/send`

Queue an email for background delivery (defaults to sending from `EMAIL_FROM`).

- **Auth:** Bearer JWT or `freebase_...` API token with `create` permission on `system_emails` (plus `read` permission on `system_files` when using `attachments`).

```yaml
# Request Body (application/json)
type: object
required: [to] # plus (subject + text/html) OR templateId
properties:
  to:
    description: 'Single email address or array of up to 50 email addresses'
    example: 'alex@example.com'
  from:
    type: string
    description: 'Optional sender override (email or "Display Name <email>")'
    example: 'Billing <billing@example.com>'
  replyTo:
    type: string
    description: 'Optional Reply-To address (email or "Display Name <email>")'
    example: 'support@example.com'
  cc:
    description: 'Optional single email or array of up to 50 CC recipients'
  bcc:
    description: 'Optional single email or array of up to 50 BCC recipients'
  subject:
    type: string
    description: 'Single-line subject (required unless templateId is set; newlines rejected)'
    example: 'Your receipt is ready'
  text:
    type: string
    description: 'Plain-text body (required with or without html unless templateId is set)'
    example: 'Thanks for your order!'
  html:
    type: string
    description: 'HTML body (required with or without text unless templateId is set)'
    example: '<p>Thanks for your order!</p>'
  templateId:
    type: string
    description: 'Hosted template ID or alias owned by your email provider'
    example: 'order-receipt-v2'
  templateData:
    type: object
    description: 'JSON variables passed straight to your provider template (concealed & wiped after send)'
    example: { orderNumber: '1042', total: '$49.00' }
  attachments:
    type: array
    items: { type: string, format: uuid }
    description: 'Up to 10 system_files UUIDs (25 MiB total cap; caller must have read access)'
  idempotencyKey:
    type: string
    description: 'Optional per-sender dedup key (1–255 printable ASCII chars; requires an authenticated user); retries with the same payload return the existing queued email'
    example: 'receipt-order-1042'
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

When extra options are used (`to` array with multiple recipients, `templateId`, or `idempotencyKey`), the response also includes `to_addresses`, `template_id`, and/or `idempotency_key`.

- `400` / `422` — Invalid address, newline in `subject`, missing body/`templateId`, `templateData` without `templateId`, or attachment count/size limit exceeded
- `403` — Blocked by policy `checkFilter`
- `404` — Caller lacks `create` access on `system_emails`, or lacks `read` access to a requested attachment file
- `409` — `idempotencyKey` was already used with a different email payload

---

### `GET /system/emails` · `GET /system/emails/{id}`

Read envelope delivery logs (`filter`, `sort`, `select`, `limit`, `after`).

- **Auth:** `read` permission on `system_emails` (admin-only by default).
- **Concealed columns:** `text_body`, `html_body`, and `template_data` are never returned or filterable.

```json
// 200 OK
{
  "data": {
    "id": "8f14e45f-ceea-467f-a8f8-17b5b43c90e1",
    "status": "sent",
    "to_address": "alex@example.com",
    "to_addresses": ["alex@example.com"],
    "from_address": null,
    "reply_to": "support@example.com",
    "cc_addresses": null,
    "bcc_addresses": null,
    "subject": "Your receipt is ready",
    "template_id": null,
    "attachment_file_ids": null,
    "idempotency_key": "receipt-order-1042",
    "provider": "resend",
    "provider_message_id": "re_8f14e45f",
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

Listed on `POST /system/mcp` only when the `"ai"` user has `create` access on `system_emails`. Accepts the exact same fields as `POST /system/emails/send` (`to`, `from`, `replyTo`, `cc`, `bcc`, `subject`, `text`, `html`, `templateId`, `templateData`, `attachments`, `idempotencyKey`).

---

## Provider Registry & `.env` Setup

The email service itself is 100% generic. Pick a provider with `EMAIL_TRANSPORT` — all HTTPS providers use native `fetch` with zero extra SDKs:

```typescript
interface EmailSendResult {
  providerMessageId?: string;
}

interface EmailProvider {
  readonly name: string;
  send(email: OutboundEmail): Promise<EmailSendResult> | Promise<void>;
}
```

Built-in providers:

| `EMAIL_TRANSPORT` | Required Env Vars                                                            | Optional Env Vars                                    | Hosted Templates                                                             | Message ID Saved                       |
| ----------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------- |
| `log` _(default)_ | None                                                                         | —                                                    | Pass-through logged                                                          | No                                     |
| `resend`          | `EMAIL_API_KEY`                                                              | —                                                    | Yes (`template.id` + `variables`)                                            | Yes (`id`)                             |
| `postmark`        | `EMAIL_API_KEY`                                                              | `POSTMARK_MESSAGE_STREAM`                            | Yes (numeric ID or alias + `TemplateModel`)                                  | Yes (`MessageID`)                      |
| `sendgrid`        | `EMAIL_API_KEY`                                                              | —                                                    | Yes (`template_id` + `dynamic_template_data`)                                | Yes (`X-Message-Id`)                   |
| `mailgun`         | `EMAIL_API_KEY`, `MAILGUN_DOMAIN`                                            | `MAILGUN_REGION` (`us` \| `eu`)                      | Yes (`template` + `t:variables`)                                             | Yes (`id`)                             |
| `ses`             | `SES_REGION` (or `AWS_REGION`), `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | `SES_ENDPOINT`, `SES_CONFIGURATION_SET`              | Yes (`TemplateName` + `TemplateData`; cannot be combined with `attachments`) | Yes (`MessageId`)                      |
| `smtp`            | `SMTP_HOST`                                                                  | `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | No (use `text`/`html`)                                                       | Yes (`messageId`)                      |
| `webhook`         | `EMAIL_WEBHOOK_URL`                                                          | `EMAIL_WEBHOOK_SECRET`                               | Yes (forwarded in JSON)                                                      | Optional (`id` or `messageId` in JSON) |

### Signed Custom Webhooks (`EMAIL_TRANSPORT=webhook`)

When `EMAIL_WEBHOOK_SECRET` is set, outbound webhook POSTs include the same HMAC-SHA256 signing headers used by `system_triggers`:

- `X-Freebase-Event-Id`: email UUID
- `X-Freebase-Event`: `email.send`
- `X-Freebase-Timestamp`: Unix epoch seconds
- `X-Freebase-Signature`: `t=<ts>,v1=<hex-hmac-of-ts-dot-raw-body>`
- `X-Freebase-Signature-256`: `<hex-hmac-of-raw-body>`

Your relay, Cloudflare Worker, or Lambda can verify signatures with the same logic as trigger webhooks and optionally return `{ "id": "..." }` so the server saves `provider_message_id`.

---

## Branded Auth Emails

By default, password reset and magic-link emails send plain text. You can brand them two ways via `.env` without building a template engine:

### Option A: Point at your provider's hosted template

```env
EMAIL_PASSWORD_RESET_TEMPLATE_ID=password-reset-v1
EMAIL_MAGIC_LINK_TEMPLATE_ID=magic-link-v1
```

Freebase sends your `templateId` with:

```json
{
  "url": "https://app.example.com/reset-password?token=...",
  "expiresInMinutes": 60,
  "email": "alex@example.com"
}
```

`template_data` is concealed from the API and wiped immediately after send — reset tokens never stay in Postgres.

### Option B: Simple subject / text / HTML overrides

```env
EMAIL_PASSWORD_RESET_SUBJECT=Reset your Acme password
EMAIL_PASSWORD_RESET_TEXT=Click here to reset your password: {{url}} (expires in {{expires_in_minutes}} min)
EMAIL_PASSWORD_RESET_HTML=<p>Reset your password: <a href="{{url}}">Reset password</a></p>

EMAIL_MAGIC_LINK_SUBJECT=Sign in to Acme
EMAIL_MAGIC_LINK_TEXT=Sign in here: {{url}} (expires in {{expires_in_minutes}} min)
EMAIL_MAGIC_LINK_HTML=<p><a href="{{url}}">Sign in to Acme</a> (expires in {{expires_in_minutes}} minutes)</p>
```

- Supported placeholders: `{{url}}`, `{{expires_in_minutes}}`, `{{email}}` (automatically HTML-escaped inside HTML bodies).
- **Safety guard:** The server refuses to boot if any custom auth text/HTML template omits `{{url}}` — admins can't accidentally ship broken reset or sign-in emails.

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
       "subject": "Hello from Freebase!",
       "text": "Queued in Postgres and delivered via Resend.",
       "idempotencyKey": "smoke-test-1"
     }'

   # Check the receipt log (status: "sent", provider_message_id saved, body wiped!)
   curl -s http://localhost:3000/system/emails \
     -H "Authorization: Bearer $ADMIN_TOKEN"
   ```
