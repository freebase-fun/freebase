# Tables, Columns & Relationships

Bring an existing Postgres database or build your schema over HTTP — both create standard Postgres tables, columns, constraints, and indexes. There is no shadow metadata file to drift out of sync: edit tables through `/system/schema/*` or straight in `psql`, and the server keeps REST routes and OpenAPI docs aligned without restarting.

Every `/system/schema/*` endpoint requires an admin token (`is_admin: true`). Non-admins receive `404 NOT_FOUND` and views stay read-only (`403 READ_ONLY_VIEW`).

- **User tables:** Full create, read, edit, and delete schema control.
- **Core `system_*` tables (`system_users`, `system_files`, `system_roles`):** Built-in columns and built-in links stay locked (`403 RESERVED_COLUMN`), while admins can add, edit, and remove custom columns and custom links (as long as custom columns allow `null` or have a `defaultValue`, so sign-ups and file uploads never break).
- **All other `system_*` tables:** Schema stays locked (`403 RESERVED_TABLE`). Creating, renaming, or dropping any `system_*` table also returns `403 RESERVED_TABLE`.

---

## Option A: Point at an Existing Postgres Database

Connect `DATABASE_URL` to any Postgres 14+ database. On startup, the server inspects your target schema (`DATABASE_SCHEMA`, default `public`) and wires routes right away:

- **Tables** get full read/write routes (`/:table` and `/:table/:id`).
- **Views** get read, filter, sort, and summary routes (`GET /:view`), while writes return `403 READ_ONLY_VIEW`.
- **Foreign keys and join tables** become queryable and writable relation columns automatically.
- **Unindexed foreign keys** emit a `[schema-warning]` log (`MISSING_FK_INDEX`) so slow joins never sneak into production unnoticed.

If you run migrations or `psql` changes while the server is running, reload the live schema with zero dropped requests:

```bash
curl -s -X POST http://localhost:3000/system/schema/refresh \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "data": {
    "refreshed_at": "2026-11-29T18:10:00.000Z",
    "table_count": 12,
    "warnings": [
      {
        "code": "MISSING_FK_INDEX",
        "table": "legacy_orders",
        "columns": ["customer_id"],
        "referencedTable": "customers",
        "message": "Foreign key \"legacy_orders_customer_id_fkey\" on table \"legacy_orders\" (customer_id) referencing \"customers\" lacks a covering index"
      }
    ]
  }
}
```

---

## Option B: Build and Edit Schema Over HTTP

### Inspect the Live Schema: `GET /system/schema` & `GET /system/schema/tables/:table`

Returns every exposed table and view, column types, `isSystem` (`true` for locked built-in columns on `system_*` tables, `false` for editable columns), defaults, nullability, primary keys, unique constraints, indexes, enum values, foreign keys, discovered relations, and missing-index warnings:

```bash
# Full schema snapshot
curl -s http://localhost:3000/system/schema \
  -H "Authorization: Bearer $TOKEN"

# Single table or view
curl -s http://localhost:3000/system/schema/tables/posts \
  -H "Authorization: Bearer $TOKEN"
```

### Create, Rename, and Drop Tables

Create a table with `POST /system/schema/tables`:

- `primaryKey`: `"bigint"` (default, 64-bit auto-incrementing identity returned as a string) or `"uuid"` (`gen_random_uuid()`).
- `timestamps`: `true` by default — adds `created_at` and `updated_at` (`timestamptz NOT NULL DEFAULT now()`). Set `false` to skip them.
- `columns`: optional initial columns and inline foreign keys (`references`). Tables can reference user tables or `system_users`, `system_files`, and `system_roles` (using `onDelete: "cascade"` or `"set_null"`).

```bash
curl -s -X POST http://localhost:3000/system/schema/tables \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "posts",
    "primaryKey": "bigint",
    "timestamps": true,
    "columns": [
      { "name": "title", "type": "text", "nullable": false },
      { "name": "slug", "type": "text", "nullable": false, "unique": true },
      {
        "name": "status",
        "type": "enum",
        "nullable": false,
        "enumValues": ["draft", "published", "archived"],
        "defaultValue": "draft"
      },
      { "name": "views", "type": "integer", "nullable": false, "defaultValue": 0 }
    ]
  }'
```

Rename a table (`PATCH /system/schema/tables/:table`) — moves its live route and updates matching entries in `system_policies`, `system_triggers`, `system_relations`, and `system_tables` (preserving `id` and `websockets_enabled`) automatically:

```bash
curl -s -X PATCH http://localhost:3000/system/schema/tables/posts \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"newName": "articles"}'
```

Drop a table (`DELETE /system/schema/tables/:table`). If the table has rows, the server stops with `409 CONFLICT` and `{ "rowCount": ... }` unless you pass `confirmDelete: true` (in query or JSON body; pass `cascade: true` to drop dependent foreign keys):

```bash
curl -s -X DELETE "http://localhost:3000/system/schema/tables/articles?confirmDelete=true" \
  -H "Authorization: Bearer $TOKEN"
```

---

## Managing Columns

Supported column types across `POST` and `PATCH`:

- **Text & IDs:** `text`, `uuid`
- **Numbers:** `integer` (32-bit), `bigint` (64-bit, serialized as string), `numeric` (exact decimal)
- **Logic & JSON:** `boolean`, `jsonb`
- **Dates & times:** `timestamptz`, `date`
- **Fixed choices:** `enum` (requires non-empty `enumValues` array)

Dynamic default helpers: pass `"$NOW"` on `timestamptz` (`now()`) or `date` (`CURRENT_DATE`) columns, or `"$UUID"` on `uuid` columns (`gen_random_uuid()`).

### Add a Column: `POST /system/schema/tables/:table/columns`

Works on any user table, plus custom columns on `system_users`, `system_files`, and `system_roles` (custom columns on `system_*` tables must allow `null` or include a `defaultValue`; built-in and virtual names like `email` or `password` return `403 RESERVED_COLUMN`, and custom columns appear right away across REST, MCP, and OpenAPI):

```bash
curl -s -X POST http://localhost:3000/system/schema/tables/posts/columns \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "published_at",
    "type": "timestamptz",
    "nullable": true,
    "indexed": true
  }'
```

### Edit a Column: `PATCH /system/schema/tables/:table/columns/:column`

Rename a column, change its type or `enumValues`, toggle `nullable`, `unique`, or `indexed`, or change `defaultValue` (pass `null` to drop an existing default). Built-in columns on `system_*` tables return `403 RESERVED_COLUMN`:

```bash
curl -s -X PATCH http://localhost:3000/system/schema/tables/posts/columns/views \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "newName": "view_count",
    "type": "bigint",
    "indexed": true
  }'
```

### Drop a Column: `DELETE /system/schema/tables/:table/columns/:column`

Primary keys cannot be dropped (`400 BAD_REQUEST`), and built-in `system_*` columns return `403 RESERVED_COLUMN`. Dropping a column on a table that already holds rows stops with `409 CONFLICT` (`{ rowCount }`) unless `confirmDelete: true`:

```bash
curl -s -X DELETE "http://localhost:3000/system/schema/tables/posts/columns/published_at?confirmDelete=true" \
  -H "Authorization: Bearer $TOKEN"
```

---

## Wiring the 3 Relationship Kinds

`POST /system/schema/relationships` wires links and creates covering indexes in the same transaction so joins stay fast from day one.

### 1. Parent / Child (`many-to-one` & `one-to-many`)

Links `sourceTable.sourceColumn` → `targetTable.targetColumn` (defaults to `id`). If `sourceColumn` does not exist yet, the server creates it with the matching primary key type and adds a B-tree index automatically:

```bash
curl -s -X POST http://localhost:3000/system/schema/relationships \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "many-to-one",
    "sourceTable": "posts",
    "sourceColumn": "author_id",
    "targetTable": "authors",
    "nullable": false,
    "onDelete": "restrict"
  }'
```

### 2. Join Table (`many-to-many`)

Creates the join table (defaults to `<sourceTable>_<targetTable>`, e.g. `posts_tags`, with `<singular>_id` columns), composite primary key, `ON DELETE CASCADE` foreign keys, and indexes on both columns in one call:

```bash
curl -s -X POST http://localhost:3000/system/schema/relationships \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "many-to-many",
    "sourceTable": "posts",
    "targetTable": "tags",
    "junctionTable": "post_tags"
  }'
```

### 3. Polymorphic Link (`polymorphic`)

Lets one table point to records across multiple target tables (for example, `activity_logs` or `messages` pointing to `posts`, `projects`, or `system_files`). Creates two text columns (`typeColumn` default `<name>_table` and `keyColumn` default `<name>_id`), a check constraint restricting `typeColumn` to `allowedTables` (and requiring both columns to be set together or both `null`), a composite `(typeColumn, keyColumn)` B-tree index, and registers the link in `system_relations`:

```bash
curl -s -X POST http://localhost:3000/system/schema/relationships \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "polymorphic",
    "name": "subject",
    "sourceTable": "activity_logs",
    "allowedTables": ["posts", "projects"],
    "nullable": false
  }'
```

### Editing Relationships in Place

Update an existing link without dropping and recreating it via `PATCH /system/schema/relationships/:table/:constraintName` (built-in `system_*` links stay locked with `403 RESERVED_COLUMN`):

- **Foreign key delete rule (`onDelete`):** Pass `{ "onDelete": "restrict" | "cascade" | "set_null" }` using the FK constraint name from `GET /system/schema`.
- **Polymorphic targets (`allowedTables`):** Pass `{ "allowedTables": ["posts", "projects", "invoices"] }` using the polymorphic relation name (like `subject`).

```bash
curl -s -X PATCH http://localhost:3000/system/schema/relationships/activity_logs/subject \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"allowedTables": ["posts", "projects", "system_files"]}'
```

### Removing Relationships

- **Foreign key or polymorphic link:** `DELETE /system/schema/relationships/:table/:constraintName` (pass the FK constraint name from `GET /system/schema`, or the `polymorphic` relation name like `subject`; built-in `system_*` links return `403 RESERVED_COLUMN`). Pass `dropColumn=true` (plus `confirmDelete=true` if rows exist) to drop the underlying link column(s) at the same time:

```bash
curl -s -X DELETE "http://localhost:3000/system/schema/relationships/activity_logs/subject?dropColumn=true&confirmDelete=true" \
  -H "Authorization: Bearer $TOKEN"
```

- **Many-to-many join table:** Drop the join table directly with `DELETE /system/schema/tables/post_tags?confirmDelete=true`.

---

## How Link Names Are Chosen

When you read or write nested relations, the server picks clean, predictable relation names from your schema:

- **Parent (`many-to-one`):** Strips `_id` from `posts.author_id` → exposes `author` on `posts` alongside raw `author_id`. If `author` clashes with a column or a second FK prefers the same name, falls back to `<targetTable>_<sourceColumn>` (e.g. `users_author_id`).
- **Children (`one-to-many`):** Exposes the child table name `posts` on `authors`. If `posts` has multiple foreign keys pointing to `authors` (such as `author_id` and `editor_id`), disambiguates them as `posts_by_author_id` and `posts_by_editor_id`.
- **Join table (`many-to-many`):** Any table with exactly two single-column foreign keys (like `post_tags`) exposes `tags` on `posts` and `posts` on `tags` (falling back to `tags_via_post_tags` if multiple join tables link the same two tables).
- **Polymorphic (`polymorphic`):** Uses the exact `name` you gave it (such as `subject`), alongside raw `subject_table` and `subject_id`.

## Next Steps

- **Fetch nested and polymorphic links in one query:** [`reading-data.md`](reading-data.md)
- **Create and link related rows in one save:** [`writing-data.md`](writing-data.md)
- **Check exact schema payload types and error codes:** [`reference.md`](reference.md) or `GET /system/docs`
