# File Storage, Policies & S3

Upload images, PDFs, audio, video, and binary files to local disk (default in dev) or any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Tigris, Supabase Storage) with no extra SDKs to install.

Every uploaded file is tracked as a normal row in `system_files` (`/system/files`), using the **exact same** roles, row filters, column masking, and after-save `checkFilter` rollbacks as the rest of your database.

---

## How File Storage Works

```text
POST /system/files/upload → Access Check → Bounded Stream to Disk/S3 → Insert system_files + checkFilter → 201
```

1. **Pre-flight permission check:** Before reading a single byte from the upload stream, the server checks whether the caller has `create` access on `system_files` (`404 NOT_FOUND` if denied).
2. **Streaming byte cap & SHA-256:** Chunks stream to local disk (atomic temp file + rename) or S3 while counting bytes against `STORAGE_MAX_FILE_BYTES` (default `50 MB`) and computing `checksum_sha256` on the fly. Exceeding the limit aborts immediately (`400 LIMIT_EXCEEDED`) without buffering unbounded streams in memory.
3. **Transactional metadata + `checkFilter` rollback:** Inside a Postgres transaction, the server inserts the `system_files` row and evaluates your policy's `checkFilter` (such as per-role `size_bytes` or `mime_type` rules). If anything in the transaction fails, Postgres rolls back the row **and** the server deletes the uploaded object from disk/S3 so orphan files never pile up.
4. **Automatic delete cleanup:** Deleting files directly (`DELETE /system/files/:id` or `DELETE /system/files?filter=...`), inside `POST /system/batch`, or through nested child/join-table deletes removes the file from local disk or S3 automatically after the transaction commits.

### `system_files` Columns

| Column              | Type          | Writable on `PATCH`? | Purpose                                                   |
| ------------------- | ------------- | -------------------- | --------------------------------------------------------- |
| `id`                | `uuid`        | No                   | Primary key (`gen_random_uuid()`)                         |
| `storage`           | `text`        | No                   | Storage driver (`"local"` or `"s3"`)                      |
| `storage_key`       | `text`        | No                   | Internal key (`<id>/<sanitized_filename>`, unique)        |
| `original_filename` | `text`        | Yes                  | Safe display/download filename                            |
| `title`             | `text` (null) | Yes                  | Optional human-friendly label                             |
| `mime_type`         | `text`        | No                   | Normalized MIME type (e.g. `"image/png"`)                 |
| `size_bytes`        | `bigint`      | No                   | Exact byte count serialized as a string (e.g. `"184320"`) |
| `checksum_sha256`   | `text`        | No                   | Hex SHA-256 digest (also served as HTTP `ETag`)           |
| `uploaded_by`       | `uuid` (null) | No                   | `system_users.id` of uploader (`ON DELETE SET NULL`)      |
| `metadata`          | `jsonb`       | Yes                  | Custom JSON object (`{}` by default)                      |
| `created_at`        | `timestamptz` | No                   | Upload timestamp (UTC ISO 8601)                           |
| `updated_at`        | `timestamptz` | Auto-bumped          | Last metadata update timestamp                            |

> **Integrity guardrails:** Direct or nested JSON creates on `system_files` are blocked (`400 BAD_REQUEST` — always use `POST /system/files/upload` so callers can never register fake rows pointing at arbitrary `storage_key` paths). `PATCH /system/files/:id` allows updating `title`, `original_filename`, `metadata`, and any custom columns added via `/system/schema/tables/system_files/columns`, while rejecting edits to server-managed columns (`size_bytes`, `storage_key`, `mime_type`, `checksum_sha256`, `storage`, `uploaded_by`, `created_at`, `updated_at`) with `422 VALIDATION_ERROR`.

---

## Uploading Files: `POST /system/files/upload`

### Option 1: `multipart/form-data` (Browsers, `FormData`, `curl -F`)

Send a `file` part plus optional `title` (string) and `metadata` (JSON object string):

```bash
curl -s -X POST http://localhost:3000/system/files/upload \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@./avatar.png;type=image/png" \
  -F "title=Team Avatar" \
  -F 'metadata={"alt":"Smiling portrait","folder":"avatars"}'
```

```json
{
  "data": {
    "id": "6c84fb90-12c4-41e1-840d-7b25c5ee775a",
    "storage": "local",
    "storage_key": "6c84fb90-12c4-41e1-840d-7b25c5ee775a/avatar.png",
    "original_filename": "avatar.png",
    "title": "Team Avatar",
    "mime_type": "image/png",
    "size_bytes": "48210",
    "checksum_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "uploaded_by": "d290f1ee-6c54-4b01-90e6-d701748f0851",
    "metadata": {
      "alt": "Smiling portrait",
      "folder": "avatars"
    },
    "created_at": "2026-11-30T06:00:00.000Z",
    "updated_at": "2026-11-30T06:00:00.000Z"
  }
}
```

### Option 2: Raw Binary Stream (`X-File-Name` or `?filename=...`)

Stream raw bytes directly from scripts, mobile clients, or backend workers without constructing multipart boundaries:

```bash
curl -s -X POST http://localhost:3000/system/files/upload \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/pdf" \
  -H "X-File-Name: q4-invoice.pdf" \
  -H "X-File-Title: Q4 Invoice" \
  --data-binary @./q4-invoice.pdf
```

---

## Downloading, Streaming & Security Headers: `GET /system/files/:id/content`

Fetch or stream the file bytes at `/system/files/:id/content` (while `/system/files/:id` returns the JSON metadata row):

```bash
# Stream inline (for safe media/PDF/plain-text types)
curl -OJ http://localhost:3000/system/files/6c84fb90-12c4-41e1-840d-7b25c5ee775a/content \
  -H "Authorization: Bearer $TOKEN"

# Force browser Save-As dialog on any file type
curl -OJ "http://localhost:3000/system/files/6c84fb90-12c4-41e1-840d-7b25c5ee775a/content?download=true" \
  -H "Authorization: Bearer $TOKEN"
```

- **Conditional caching (`ETag` / `304 Not Modified`):** Every download includes `ETag: "<checksum_sha256>"`. Sending `If-None-Match: "<checksum_sha256>"` returns `304 Not Modified` immediately without reading disk or S3.
- **Byte-range streaming (`206 Partial Content`):** Pass `Range: bytes=0-1023` for video/audio scrubbing or resumable downloads (`206 Partial Content` with `Content-Range: bytes 0-1023/<total>`, or `416` when out of range).
- **Safe browser headers:** Every response sets `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`. Only safe media types (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif`, `application/pdf`, `text/plain`, `audio/*`, `video/*`) open `inline` — script-capable formats like `image/svg+xml` and `text/html` always download as `Content-Disposition: attachment`.

---

## Private vs Public Files & Size/Type Rules

Because `system_files` is a standard `system_` table, you control who can upload, view, download, or delete files with normal `system_policies` rules (remember that `"table": "*"` only matches user tables — name `"system_files"` explicitly).

### 1. Private Owner-Only Uploads + Per-Role Image & Size Cap

Allow members to upload only `image/*` files up to `5 MB` (`5242880` bytes), and read/update/delete only their own uploads:

```bash
curl -s -X POST http://localhost:3000/system/policies \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "member-own-images",
    "rules": [
      {
        "table": "system_files",
        "action": "create",
        "columns": ["title", "metadata"],
        "checkFilter": {
          "_and": [
            { "mime_type": { "_startsWith": "image/" } },
            { "size_bytes": { "_lessThanOrEquals": 5242880 } }
          ]
        }
      },
      {
        "table": "system_files",
        "action": "read",
        "columns": ["id", "original_filename", "title", "mime_type", "size_bytes", "metadata", "created_at"],
        "rowFilter": { "uploaded_by": { "_equals": "$ACTOR_ID" } }
      },
      {
        "table": "system_files",
        "action": "update",
        "columns": ["title", "original_filename", "metadata"],
        "rowFilter": { "uploaded_by": { "_equals": "$ACTOR_ID" } }
      },
      {
        "table": "system_files",
        "action": "delete",
        "columns": "*",
        "rowFilter": { "uploaded_by": { "_equals": "$ACTOR_ID" } }
      }
    ]
  }'
```

If another user requests `GET /system/files/:id` or `GET /system/files/:id/content` on a private file, both return `404 NOT_FOUND` so private file IDs never leak existence. If a member uploads a `text/csv` or a `10 MB` PNG, the `checkFilter` rolls back with `422 VALIDATION_ERROR` and deletes the staged file right away.

### 2. Publicly Downloadable Assets (`"public"` Role)

Attach a `read` policy on `system_files` to the `"public"` role (either for all files or filtered to rows where `metadata` / linked records mark them public) so `<img>` and `<video>` tags can load `/system/files/:id/content` without an `Authorization` header.

---

## Linking User Tables to `system_files`

User tables can create foreign keys pointing to `system_files.id` (alongside `system_users.id` and `system_roles.id`). Nullable columns default to `onDelete: "set_null"` (non-nullable columns default to `"cascade"`, and `"restrict"` is disallowed so user rows cannot block file deletion):

```bash
curl -s -X POST http://localhost:3000/system/schema/relationships \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "many-to-one",
    "sourceTable": "profiles",
    "sourceColumn": "avatar_id",
    "targetTable": "system_files",
    "nullable": true
  }'
```

Fetch a profile and its nested `avatar` metadata in a single SQL query:

```bash
curl -s "http://localhost:3000/profiles?select=id,display_name,avatar.id,avatar.original_filename,avatar.mime_type" \
  -H "Authorization: Bearer $TOKEN"
```

---

## Switching from Local Disk to S3 / R2 / MinIO

Local development defaults to `STORAGE_DRIVER=local` and stores files under `./storage` (`STORAGE_LOCAL_DIR`). For multi-instance or ephemeral container deployments, switch to `STORAGE_DRIVER=s3`:

```dotenv
STORAGE_DRIVER=s3
STORAGE_MAX_FILE_BYTES=52428800

# AWS S3 (virtual-hosted style)
S3_BUCKET=my-app-uploads
S3_REGION=us-east-1
S3_ACCESS_KEY_ID=AKIA...
S3_SECRET_ACCESS_KEY=...
S3_FORCE_PATH_STYLE=false

# Cloudflare R2 / MinIO / Tigris / Supabase Storage (custom endpoint)
# S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
# S3_REGION=auto
# S3_FORCE_PATH_STYLE=true
```

## Next Steps

- **Create foreign keys from your tables to `system_files`:** [`tables-and-links.md`](tables-and-links.md)
- **Configure roles, `"public"` access, and `checkFilter` policies:** [`permissions.md`](permissions.md)
- **Check all storage environment variables and routes:** [`reference.md`](reference.md)
