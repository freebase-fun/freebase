# Deploying to Production

Deployment is one stateless Node.js 22 LTS container on Alpine 3.24 in front of one Postgres 14+ connection URL. There is no Redis cluster, worker fleet, or config file to bake into the image — every operator setting comes from environment variables, and multiple container replicas can scale horizontally behind any load balancer or connection pooler.

---

## Production Checklist

Before exposing the server to real traffic, verify these four settings:

1. **`NODE_ENV=production`:** Turns on strict startup checks. The server refuses to boot if `JWT_SECRET` or `CURSOR_SECRET` is missing, shorter than 32 characters, or left at a dev/example placeholder, or if `ADMIN_PASSWORD` is left as `change-me-admin-password`.
2. **Unique 32+ character `JWT_SECRET` and `CURSOR_SECRET`:** Generate two separate random secrets (for example `openssl rand -base64 36`). `JWT_SECRET` signs access tokens; `CURSOR_SECRET` signs `after` pagination bookmarks.
3. **`BOOTSTRAP_OPEN_ACCESS=false`:** Keep disabled in production (the default) so access is governed strictly by `system_*` roles and policies.
4. **Explicit `CORS_ORIGINS` and `EMAIL_TRANSPORT`:** Lock `CORS_ORIGINS` to your real frontend origins instead of `*`, and switch `EMAIL_TRANSPORT` from `log` to one of the built-in delivery transports (`resend`, `postmark`, `sendgrid`, `mailgun`, `ses`, `smtp`, or `webhook`) so password-reset, magic-link, and app emails actually deliver.

---

## Pull and Run with Docker

Pre-built multi-arch images (`linux/amd64` and `linux/arm64`) are published to GitHub Container Registry at `ghcr.io/freebase-fun/freebase:beta`. The root [`Dockerfile`](../Dockerfile) strips dev dependencies, runs as the non-root `node` user on port `3000`, and includes a built-in `HEALTHCHECK` against `GET /system/health`.

### Option 1: Docker Compose (Fastest)

Run the interactive setup wizard to generate `.env` with strong secrets and pick **Bundled Postgres**, **Existing Postgres**, or **SaaS Starter Demo**:

```bash
curl -fsSL https://raw.githubusercontent.com/freebase-fun/freebase/main/setup.sh | bash
```

Or run `docker-compose.yml` directly with `--profile bundled`, `--profile external`, or `--profile demo`.

### Option 2: Standalone Container (`docker run`)

Generate strong secrets and run the published container against your Postgres 14+ database:

```bash
JWT_SECRET=$(openssl rand -base64 36)
CURSOR_SECRET=$(openssl rand -base64 36)

docker run -d --name freebase \
  -p 3000:3000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgres://app_user:strong_db_pass@db.example.com:5432/app_db" \
  -e DATABASE_SSL=true \
  -e JWT_SECRET="$JWT_SECRET" \
  -e CURSOR_SECRET="$CURSOR_SECRET" \
  -e BOOTSTRAP_OPEN_ACCESS=false \
  -e CORS_ORIGINS="https://app.example.com,https://admin.example.com" \
  -e ADMIN_EMAIL="admin@example.com" \
  -e ADMIN_PASSWORD="replace-with-strong-initial-password" \
  ghcr.io/freebase-fun/freebase:beta
```

Verify container and database health (wire your load balancer or orchestrator readiness probe here too):

```bash
curl -f http://localhost:3000/system/health
```

```json
{
  "data": {
    "status": "ok",
    "database": "connected",
    "timestamp": "2026-11-29T18:30:00.000Z"
  }
}
```

If Postgres is unreachable, `GET /system/health` returns `503 DATABASE_UNAVAILABLE`. On startup, the server retries Postgres up to `STARTUP_MAX_RETRIES` times (`5` by default, backing off from `STARTUP_RETRY_DELAY_MS=500`), and drains active connections cleanly on `SIGTERM` / `SIGINT`.

---

The release image uses a verified Node 22.23.5 base pinned by digest for reproducible builds. Source development and CI select newer Node 22 releases automatically; that selector does not constrain installations to one patch version. Updating the image base remains an explicit reviewed change.

## TLS for API, WebSockets, and MCP

Freebase listens for HTTP and WebSocket upgrades. In production, serve HTTPS and WSS through a TLS-terminating proxy or load balancer. The proxy and the connecting client determine what TLS group is negotiated on that hop. Check any separate connection from the proxy to the origin as well.

The bundled Node runtime supports the hybrid TLS 1.3 key exchange group `X25519MLKEM768` for connections that use Node TLS. Run `node scripts/check-tls-capability.ts` from the source checkout to check local availability. Verify negotiation with each TLS peer, including database servers or poolers and outbound integrations. These connections can still use classical TLS, and certificate authentication is separate.

## Postgres SSL & Connection Poolers

### TLS and Custom CA Certificates

- Set `DATABASE_SSL=true` to encrypt connections to managed Postgres (AWS RDS, Supabase, Neon, Cloud SQL, Render, Fly).
- Set `DATABASE_SSL_CA` when your provider uses a private or custom root CA — accepts either a mounted certificate path (`/etc/ssl/certs/rds-ca.pem`) or the raw PEM certificate text directly in the env var.

### PgBouncer & Supabase Pooler Compatibility

The server never relies on connection-scoped `SET` variables, temporary tables, or session-level advisory locks. Per-request SQL timeouts (`QUERY_TIMEOUT_MS`, default `10000` ms) run strictly inside scoped transactions — so **transaction-mode connection poolers** like PgBouncer, Supabase Pooler, Neon Pooler, and RDS Proxy work out of the box.

Tune pool sizing per container replica with:

- `DATABASE_POOL_MAX` (default `20`) — divide your database or pooler connection limit across your container count.
- `DATABASE_IDLE_TIMEOUT_MS` (default `30000`) — closes idle client connections cleanly.

---

## Browser Origins (CORS)

Set `CORS_ORIGINS` to control which browser apps can call the API directly:

- Local development default: `*`
- Production: comma-separated origins with scheme and host (`https://app.example.com,https://admin.example.com`)

---

## File Storage in Production

- **Cloud / multi-container deploys (`STORAGE_DRIVER=s3`):** Point `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (and optional `S3_ENDPOINT` / `S3_FORCE_PATH_STYLE` for R2, MinIO, Tigris, or Backblaze B2) at object storage so every replica shares the same files and container restarts never lose uploads.
- **Single-server deploys (`STORAGE_DRIVER=local`):** Mount a persistent volume at `/app/storage` (for example `-v freebase-storage:/app/storage`) so local uploads survive container upgrades. The image pre-creates `/app/storage` owned by the non-root `node` user.
- **Upload size cap:** Tune `STORAGE_MAX_FILE_BYTES` (`52428800` / `50 MB` default; `0` for unlimited). Full setup details live in [`file-storage.md`](file-storage.md).

---

## Outbound Email

All app, AI agent, and built-in auth emails (`POST /system/emails/send`, MCP `send_email`, `POST /system/password_reset/request` using `PASSWORD_RESET_URL_BASE`, and `POST /system/magic_link/request` using `MAGIC_LINK_URL_BASE`) queue in `system_emails` and send from `EMAIL_FROM` via `EMAIL_TRANSPORT`:

- **Cloud HTTPS providers (`resend`, `postmark`, `sendgrid`, `mailgun`, `ses`):** Built-in zero-SDK HTTPS delivery that works on every cloud host with no SMTP port restrictions (`EMAIL_API_KEY` for `resend`, `postmark`, `sendgrid`; `EMAIL_API_KEY` + `MAILGUN_DOMAIN` for `mailgun`; `SES_REGION`/`AWS_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` for `ses`).
- **`EMAIL_TRANSPORT=smtp`:** Standard SMTP delivery using `SMTP_HOST`, `SMTP_PORT` (default `587`), `SMTP_SECURE` (`true` for implicit TLS on `465`, `false` for STARTTLS), `SMTP_USER`, and `SMTP_PASS`.
- **`EMAIL_TRANSPORT=webhook`:** Forwards email JSON payloads via `POST` (with a 10-second timeout) to `EMAIL_WEBHOOK_URL` for a custom relay, Cloudflare Worker, Lambda, or internal mail worker. Set optional `EMAIL_WEBHOOK_SECRET` to sign every request with HMAC-SHA256 headers (`X-Freebase-Signature` and `X-Freebase-Signature-256`).
- **`EMAIL_TRANSPORT=log`:** Local dev default. Logs `{ event: "email.logged", from, to, subject }` metadata without printing secret reset or magic-link tokens to stdout.

Full email queue and provider details live in [`email.md`](email.md), and password-reset / magic-link settings live in [`auth.md`](auth.md).

## Next Steps

- **Copy and customize every environment variable:** [`.env.example`](../.env.example)
- **Look up full environment defaults, limits, and HTTP error codes:** [`reference.md`](reference.md) or `GET /system/docs`
