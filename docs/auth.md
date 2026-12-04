# Auth, Sessions & Sign-In

Every human and AI caller lands on a single `system_users` account before touching permissions, queries, WebSockets, or workflows. Passwords never come back on reads, sessions and API tokens cut off on demand, passwordless or social logins hand back the exact same short-lived JWT and rotating refresh session, and external Clerk or company SSO tokens plug straight into the same access gate.

Looking for roles, policies, `rowFilter` / `checkFilter`, and column masking? See [`permissions.md`](permissions.md).

---

## Current Implementation (✅ Built)

### Auth Tables (`system_*`)

On boot (when `ENABLE_SYSTEM_TABLES=true`, the default), the server ensures these indexed tables exist in `DATABASE_SCHEMA` (`public` by default):

| Table                    | HTTP Route              | Purpose                                                                   |
| ------------------------ | ----------------------- | ------------------------------------------------------------------------- |
| `system_users`           | `/system/users`         | Human and AI accounts (`id`, `email`, `kind`, `is_admin`, `status`)       |
| `system_api_tokens`      | `/system/api_tokens`    | Revocable API token metadata (`id`, `user_id`, `name`, `token_prefix`)    |
| `system_sessions`        | _(internal — no route)_ | Hashed refresh tokens (`refresh_token_hash`, `expires_at`)                |
| `system_password_resets` | _(internal — no route)_ | Single-use hashed reset tokens (`token_hash`, `expires_at`, `used_at`)    |
| `system_identities`      | _(internal — no route)_ | Linked social/external logins (`user_id`, `provider`, `provider_user_id`) |
| `system_auth_codes`      | _(internal — no route)_ | Single-use magic-link & 60s OAuth handoff hashes (`token_hash`)           |

### First-Boot Admin & Managing Users

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in your environment before first boot. If no admin user (or matching email) exists yet, the server creates an active `is_admin: true` account automatically.

Pass a plain `password` (`8–256` UTF-8 bytes) on `POST /system/users` or `PATCH /system/users/:id`. The server hashes it with `scrypt` into `password_hash` and strips both `password` and `password_hash` from every read, write response, post-write hook, and OpenAPI schema:

```bash
curl -s -X POST http://localhost:3000/system/users \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "email": "sam@example.com",
    "password": "strong-password-123",
    "kind": "human"
  }'
```

- **Instant session kill:** Changing a user's `password` or setting `"status": "suspended"` via `PATCH /system/users/:id` deletes all of their `system_sessions` rows in the same transaction, logging browser refresh sessions out right away (`system_api_tokens` stay valid across password changes so scripts and CI pipelines don't break). Suspended users immediately fail both JWT and `freebase_...` API-token checks on the very next call (`401 UNAUTHORIZED`).
- **`human` vs `ai` users:** `"kind": "human"` accounts sign in as people with case-insensitive unique emails. `"kind": "ai"` accounts represent bots, scripts, and MCP agents — they cannot use human sign-in flows, authenticate via revocable `freebase_...` API tokens, and run strictly under whatever roles and policies you grant them.

### Email & Password Sign-In, Refresh & Logout

`POST /system/login` verifies credentials and returns a signed 15-minute access token (`ACCESS_TOKEN_TTL_SECONDS`, default `900`, holding only `{ sub, iat, exp }`) plus a 30-day rotating refresh token (`REFRESH_TOKEN_TTL_SECONDS`, default `2592000`):

```bash
curl -s -X POST http://localhost:3000/system/login \
  -H "Content-Type: application/json" \
  -d '{"email": "sam@example.com", "password": "strong-password-123"}'
```

```json
{
  "data": {
    "access_token": "eyJhbGciOi...",
    "refresh_token": "8fK2...",
    "expires_in": 900,
    "user": {
      "id": "d290f1ee-6c54-4b01-90e6-d701748f0851",
      "email": "sam@example.com",
      "kind": "human",
      "is_admin": false
    }
  }
}
```

Swap a refresh token for a fresh pair (atomically deleting the old session hash and inserting a new one), or end the session immediately:

```bash
curl -s -X POST http://localhost:3000/system/refresh \
  -H "Content-Type: application/json" \
  -d '{"refresh_token": "8fK2..."}'

curl -s -X POST http://localhost:3000/system/logout \
  -H "Content-Type: application/json" \
  -d '{"refresh_token": "8fK2..."}'
```

### Password Reset Flow

1. **Request a reset link:** `POST /system/password_reset/request` queues `${PASSWORD_RESET_URL_BASE}?token=<token>` via `system_emails` (valid for `PASSWORD_RESET_TTL_SECONDS`, default `1 hour`, with a 60-second cooldown per user). Always returns `200 { "data": { "success": true } }` even when the email doesn't exist so callers can't probe valid accounts:

```bash
curl -s -X POST http://localhost:3000/system/password_reset/request \
  -H "Content-Type: application/json" \
  -d '{"email": "sam@example.com"}'
```

2. **Confirm new password:** `POST /system/password_reset/confirm` hashes the new password (`8–256` bytes), burns the single-use reset token, and clears all existing `system_sessions` refresh sessions for that user:

```bash
curl -s -X POST http://localhost:3000/system/password_reset/confirm \
  -H "Content-Type: application/json" \
  -d '{"token": "reset-token-from-email", "new_password": "new-strong-password-456"}'
```

### Revocable API Tokens (`freebase_...`)

Short 15-minute JWTs fit browser sessions that rotate refresh tokens, while AI agents (Cursor, Claude Desktop), CLI tools, and CI jobs need a revocable Bearer token that doesn't expire mid-task.

Mint a `freebase_...` API token with `POST /system/api_tokens`. Admins can mint tokens for any `"ai"` or `"human"` `user_id`; signed-in human users can also mint personal tokens for their own scripts by omitting `user_id` (or passing their own ID):

```bash
curl -s -X POST http://localhost:3000/system/api_tokens \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "user_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "name": "cursor-triage-agent",
    "expires_in_seconds": 7776000
  }'
```

- **Shown once, hashed at rest:** The plaintext `freebase_...` token is returned **only** in the `201` creation response. Postgres stores only `token_prefix` and a write-only SHA-256 `token_hash` in `system_api_tokens`, bumping `last_used_at` as requests arrive.
- **Same Bearer header everywhere:** Pass `Authorization: Bearer freebase_...` to any REST route, `GET /system/openapi.json` (and `/system/docs`), `ws://<host>/system/websockets`, `POST /system/mcp`, or `freebase-mcp`.
- **Instant revocation:** List metadata rows at `GET /system/api_tokens` and revoke any token immediately with `DELETE /system/api_tokens/:id`. Suspending a user blocks all of their API tokens on the very next request.

---

## Passwordless & Social Sign-In (✅ Built)

Let humans sign in with magic links, Google, or GitHub while resolving to one `system_users` account, issuing the exact same JWT + `system_sessions` refresh token, and firing the standard `login` auth trigger.

### Data Model (`system_identities` & `system_auth_codes`)

Both tables are internal (`INTERNAL_SYSTEM_TABLES` — never exposed over HTTP, no speculative profile or provider-token columns):

```typescript
export interface SystemIdentityRow {
  id: string;
  user_id: string;
  provider: string; // 'google' | 'github' | 'oidc:<canonical_issuer_url>'
  provider_user_id: string; // Permanent external account ID (never email)
  created_at: string;
}

export interface SystemAuthCodeRow {
  id: string;
  kind: 'magic_link' | 'oauth_code';
  token_hash: string; // SHA-256 hex; plaintext never stored
  user_id: string | null; // Set on oauth_code and existing-user magic_link
  email: string | null; // Normalized email on magic_link (defers open-signup creation until click)
  expires_at: string;
  used_at: string | null;
  created_at: string;
}
```

```sql
CREATE TABLE IF NOT EXISTS system_identities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES system_users(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  provider_user_id text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_system_identities_user_id ON system_identities (user_id);

CREATE TABLE IF NOT EXISTS system_auth_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('magic_link', 'oauth_code')),
  token_hash text NOT NULL UNIQUE,
  user_id    uuid REFERENCES system_users(id) ON DELETE CASCADE,
  email      text,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_auth_codes_user_id ON system_auth_codes (user_id);
CREATE INDEX IF NOT EXISTS idx_system_auth_codes_email_kind
  ON system_auth_codes (LOWER(email), kind)
  WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_system_auth_codes_expires_at ON system_auth_codes (expires_at);
```

### Account Resolution & Verified-Email Auto-Linking

Every passwordless and social login runs one transactional check so duplicate accounts never happen and unverified emails can never hijack an account:

1. **Existing linked login (OAuth):** Look up `(provider, provider_user_id)` in `system_identities`. If found, require `status = 'active'` and `kind = 'human'` on that `system_users` row and return it (even if the user changed their email later).
2. **Require a verified email:**
   - **Magic link:** Redeeming the emailed token proves inbox ownership.
   - **Google:** Require `email_verified: true` on Google's profile response.
   - **GitHub:** Fetch `/user/emails` and require a `verified: true` primary (or verified fallback) email so private-email GitHub accounts work cleanly. Unverified emails fail with `401 UNAUTHORIZED`.
3. **Match existing user by email:** Look up `LOWER(email)` in `system_users`.
   - Active `'human'` user found → link `(provider, provider_user_id)` in `system_identities` (on OAuth) leaving `password_hash` and existing roles untouched, then sign in as that user.
   - `'suspended'` user or `'ai'` user → reject (`401 UNAUTHORIZED`).
4. **Unknown email (invite-only vs open sign-up):**
   - `AUTH_SIGNUP_MODE=invite_only` _(default)_ → reject (`401 UNAUTHORIZED`; `POST /system/magic_link/request` quietly returns `200 { "data": { "success": true } }` so callers cannot fish for valid emails).
   - `AUTH_SIGNUP_MODE=open` → create an active `'human'` `system_users` row (`password_hash = null`), assign `AUTH_DEFAULT_ROLE` (if configured and present in `system_roles`), link `system_identities` (on OAuth), and issue the session.

### Routes & Flows

- **`GET /system/auth/config`** — Public discovery endpoint returning `{ signup_mode, signup_enabled, oauth_providers }` so frontends and Admin Studio only render sign-up and OAuth buttons that are configured in `.env`.

#### 1. Magic Links

- **`POST /system/magic_link/request`** — Accepts `{ "email": "sam@example.com", "redirect_to"?: "https://app.example.com/login" }`.
  - Validates any `redirect_to` against `AUTH_REDIRECT_URLS` (defaulting to `MAGIC_LINK_URL_BASE`).
  - Applies a 60-second cooldown per email, marks prior unused `magic_link` rows for that email used, inserts a hashed `magic_link` row (`MAGIC_LINK_TTL_SECONDS`, default `900` / 15 min) — without creating a `system_users` row yet when `AUTH_SIGNUP_MODE=open` — and queues `${redirectUrl}?token=<token>` via `system_emails`.
  - Always returns `200 { "data": { "success": true } }`.
- **`POST /system/login`** — Frontend exchanges `{ "provider": "magic_link", "token": "<token>" }`.
  - Scanner-safe: corporate mail scanners pre-fetching the `GET` link only load your frontend; the single-use token is burned strictly on this `POST`, returning `{ access_token, refresh_token, expires_in, user }`.

#### 2. Google & GitHub Redirect Sign-In (60s Handoff Code)

- **`GET /system/oauth/:provider`** (`google` | `github`, optional `?redirect_to=...`)
  - Validates the provider is configured and `redirect_to` matches `AUTH_REDIRECT_URLS` (falling back to the first entry in `AUTH_REDIRECT_URLS`).
  - Mints random `state` + PKCE `code_verifier` inside a 10-minute HMAC-signed (`JWT_SECRET`), `HttpOnly; SameSite=Lax` cookie (`Secure` over HTTPS) scoped to `/system/oauth` — stateless across containers with zero Redis.
  - Redirects (`302`) to Google (`openid email profile`) or GitHub (`read:user user:email`).
- **`GET /system/oauth/:provider/callback`**
  - Verifies and clears the signed cookie, exchanges the provider code with PKCE, runs account resolution + auto-linking, stores a 60-second single-use `oauth_code` hash in `system_auth_codes`, and redirects (`302`) to `${redirectTo}?code=<handoffCode>` (or `${redirectTo}?error=access_denied` if denied or disallowed).
- **`POST /system/login`** — Frontend exchanges `{ "provider": "oauth", "code": "<handoffCode>" }` within 60 seconds and receives the standard `{ access_token, refresh_token, expires_in, user }` payload.

### Environment Variables (`.env`)

- `AUTH_SIGNUP_MODE`: `"invite_only"` _(default)_ | `"open"`
- `AUTH_DEFAULT_ROLE`: optional role name in `system_roles` auto-granted to newly created `open` sign-up users
- `AUTH_REDIRECT_URLS`: comma-separated allowed frontend callback URLs (required for OAuth; allowlists `redirect_to` overrides on magic links)
- `MAGIC_LINK_URL_BASE`: default magic-link landing URL (`http://localhost:3000/login` default)
- `MAGIC_LINK_TTL_SECONDS`: magic-link lifetime in seconds (`900` / 15 min default)
- `FREEBASE_PUBLIC_URL`: base server URL used to build `${FREEBASE_PUBLIC_URL}/system/oauth/:provider/callback`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`: enables `google` when both are set
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`: enables `github` when both are set

---

## External Auth & Enterprise SSO (✅ Built)

Already using **Clerk**, **Auth0**, **WorkOS**, **Okta**, **Microsoft Entra ID**, or **Google Workspace** for passkeys, 2FA, and enterprise login UIs? Keep their login experience on your frontend and pass their Bearer token straight to our REST API and WebSockets — every caller still resolves to `system_users` and runs through the exact same roles, policies, `$USER_ID` row filters, and instant suspension checks.

### How External Token Verification Works

HTTP requests (`Authorization: Bearer <token>`) and WebSocket connections (`ws://<host>/system/websockets`) run through **one shared Bearer token verifier** in strict order:

1. **`freebase_...` API tokens:** Verified by SHA-256 hash in `system_api_tokens` (for AI agents, CLI tools, and scripts).
2. **Built-in `HS256` JWTs:** Verified in memory with `JWT_SECRET`.
3. **External OIDC / JWKS tokens (`AUTH_EXTERNAL_ISSUERS`):**
   - Accepts asymmetric signing algorithms only (`RS256`/`384`/`512`, `PS256`/`384`/`512`, `ES256`/`384`/`512`, `EdDSA` — symmetric `HS*` and `none` are always rejected so algorithm-confusion attacks are impossible).
   - Verifies `iss` matches an issuer in `AUTH_EXTERNAL_ISSUERS`, `sub` is non-empty, `exp` is in the future (and `nbf`, if present, is valid with a 30-second clock-skew allowance), and `aud` matches `AUTH_EXTERNAL_AUDIENCE` when configured.
   - Discovers `{issuer}/.well-known/openid-configuration` → `jwks_uri` and caches parsed public keys in memory (`1 hour` TTL, `256 KB` response cap, `10s` timeout, single-flight dedup, and a `30s` cooldown before refreshing on unknown `kid` rotation).
   - WebSockets schedule their automatic connection expiry timer directly from the external token's `exp` claim — and re-authenticating over `{ "type": "auth", "token": "<fresh_token>" }` extends the live socket seamlessly.

### Mapping External Tokens to `system_users`

External identities reuse `system_identities` with `provider = "oidc:<canonical_issuer_url>"` and `provider_user_id = sub` (zero schema changes):

1. **Returning user (1 indexed read):** Look up `('oidc:<issuer>', sub)` in `system_identities` joined to `system_users`. Requires `status = 'active'` and `kind = 'human'` (`401 UNAUTHORIZED` if suspended).
2. **First-time user with verified email (`email` + `email_verified: true`):** Runs the exact same transactional account resolver as Google/GitHub — auto-linking to an existing active `'human'` user with that email, or creating a new user (+ `AUTH_DEFAULT_ROLE`) when `AUTH_SIGNUP_MODE=open`. (Tokens carrying an `email` claim without `email_verified: true` are rejected with `401 UNAUTHORIZED`.)
3. **First-time user with no email claim (Clerk default token):**
   - `AUTH_SIGNUP_MODE=open` → creates an active `'human'` `system_users` row (`email: null`), assigns `AUTH_DEFAULT_ROLE` if set, and links `('oidc:<issuer>', sub)` in `system_identities`.
   - `AUTH_SIGNUP_MODE=invite_only` → rejects with `401 UNAUTHORIZED` (add the email claim template below so invited emails match automatically).

### Environment Variables (`.env`)

- `AUTH_EXTERNAL_ISSUERS`: comma-separated trusted OIDC issuer URLs (e.g. `https://ample-jay-12.clerk.accounts.dev` or `https://acme.okta.com/oauth2/default`)
- `AUTH_EXTERNAL_AUDIENCE`: optional comma-separated expected `aud` values (recommended for Auth0, Okta, Microsoft Entra, and Google Workspace; leave unset for default Clerk frontend tokens unless using a custom `aud`)

### 2-Minute Clerk Setup

1. **Grab your Clerk Issuer URL** from **Clerk Dashboard → Configure → JWT Templates** (or **API Keys → Frontend API URL**, e.g. `https://ample-jay-12.clerk.accounts.dev`).
2. _(Recommended — required for `invite_only` or email auto-linking)_ In **Clerk Dashboard → Configure → Sessions → Customize session token**, include verified email claims:
   ```json
   {
     "email": "{{user.primary_email_address}}",
     "email_verified": "{{user.email_verified}}"
   }
   ```
3. **Add to `.env` and send Clerk's token as your Bearer header:**
   ```env
   AUTH_EXTERNAL_ISSUERS=https://ample-jay-12.clerk.accounts.dev
   AUTH_SIGNUP_MODE=open
   AUTH_DEFAULT_ROLE=member
   ```
   ```typescript
   const token = await window.Clerk.session.getToken();
   const res = await fetch('http://localhost:3000/posts', {
     headers: { Authorization: `Bearer ${token}` },
   });
   ```

---

## Next Steps

- **Lock down rows, columns, and after-save checks:** [`permissions.md`](permissions.md)
- **Connect AI agents with `"ai"` users and MCP:** [`ai-mcp.md`](ai-mcp.md)
- **Configure production secrets, SSL, CORS, and email:** [`deploying.md`](deploying.md)
- **Check every `system_*` column and auth setting:** [`reference.md`](reference.md) or `GET /system/docs`
