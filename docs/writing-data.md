# Writing Data, Nested Saves & Batches

Single-row saves, nested parent/child/tag payloads, filtered deletes, and multi-step batches all run through one transactional write engine. Unknown columns fail fast (`400 UNKNOWN_COLUMN`), views stay read-only (`403 READ_ONLY_VIEW`), and if any nested record or after-save permission rule fails, Postgres rolls back the entire request so half-saved data never hits disk.

---

## Single-Row Create, Update & Delete

### Create: `POST /:table`

Pass column values as JSON. Returns `201` with the saved row formatted to the caller's readable columns (`bigint` IDs come back as strings):

```bash
curl -s -X POST http://localhost:3000/posts \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Shipping Fast",
    "slug": "shipping-fast",
    "status": "published"
  }'
```

### Update: `PATCH /:table/:id`

Send only the columns you want to change. Returns `200` with the updated row (or `404 NOT_FOUND` if the row doesn't exist or isn't writable by the caller):

```bash
curl -s -X PATCH http://localhost:3000/posts/1 \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status": "archived"}'
```

### Delete One Row: `DELETE /:table/:id`

Deletes the row in a transaction and returns `200` `{ "data": deletedRow }` (or `404 NOT_FOUND`):

```bash
curl -s -X DELETE http://localhost:3000/posts/1 \
  -H "Authorization: Bearer $TOKEN"
```

### Writing Polymorphic (`polymorphic`) Columns

Set `typeColumn` and `keyColumn` together (or both `null`). The server checks that `typeColumn` is in `allowedTables` and `keyColumn` matches that target table's primary key format (`422 VALIDATION_ERROR` otherwise):

```bash
curl -s -X POST http://localhost:3000/activity_logs \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "action": "pinned",
    "subject_table": "posts",
    "subject_id": "42"
  }'
```

---

## Transactional Nested Writes

Include related records right inside `POST /:table`, `PATCH /:table/:id`, or any `create`/`update` step in `POST /system/batch` (up to `MAX_NESTING_DEPTH`, default `5`). Everything commits or rolls back together.

### 1. Parent Links (`many-to-one`, e.g. `posts.author`)

Runs **before** the row saves so its foreign key (`author_id`) is ready:

- **Create new & link:** `{ "author": { "name": "Ada" } }` or `{ "author": { "create": { "name": "Ada" } } }`
- **Link existing:** `{ "author": { "id": "10" } }` or `{ "author": { "link": "10" } }`
- **Update existing & link:** `{ "author": { "id": "10", "name": "Ada Lovelace" } }` or `{ "author": { "update": { "id": "10", "name": "Ada Lovelace" } } }`
- **Unlink:** `{ "author": null }` or `{ "author": { "unlink": true } }`

### 2. Child Lists (`one-to-many`, e.g. `posts.comments`)

Runs **after** the parent row saves and fills the child foreign key (`post_id`) automatically. Updating or deleting a child checks that the child row actually belongs to that parent (`404 NOT_FOUND` otherwise, blocking cross-parent tampering).

Use **array shorthand** or an **explicit actions object**:

```json
{
  "title": "Launch Notes",
  "comments": [
    { "body": "Brand new comment" },
    { "id": "5", "body": "Edited existing comment" },
    { "id": "6", "_delete": true }
  ]
}
```

```json
{
  "title": "Launch Notes",
  "comments": {
    "create": [{ "body": "Brand new comment" }],
    "update": [{ "id": "5", "body": "Edited existing comment" }],
    "delete": ["6"]
  }
}
```

### 3. Join-Table Lists (`many-to-many`, e.g. `posts.tags`)

Runs **after** the parent row saves, enforcing permissions on both the target table (`tags`) and the join table (`post_tags`).

- **Array shorthand:**
  - `{ "name": "TypeScript" }` — create new tag and link in join table
  - `{ "id": "10" }` — link existing tag `10` in join table
  - `{ "id": "10", "name": "TS 5" }` — update tag `10` and ensure linked
  - `{ "id": "10", "_unlink": true }` — remove join-table link only (keep tag `10`)
  - `{ "id": "10", "_delete": true }` — remove link and delete tag `10`
- **Explicit actions object:**

```json
{
  "tags": {
    "create": [{ "name": "TypeScript" }],
    "link": ["10"],
    "update": [{ "id": "12", "name": "Postgres 17" }],
    "unlink": ["14"],
    "delete": ["15"]
  }
}
```

### Put All 3 Shapes Together in One Call

```bash
curl -s -X POST http://localhost:3000/posts \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "One-Trip Save",
    "slug": "one-trip-save",
    "author": { "name": "Grace Hopper" },
    "comments": [{ "body": "First!" }],
    "tags": [{ "name": "architecture" }, { "id": "10" }]
  }'
```

### Exact Nested Error Paths on Rollback

When any nested step fails (`400`, `404`, `409`, `422`), the entire transaction rolls back and `error.details.path` pinpoints the exact item rooted at the request table:

- Parent failure: `"posts.author"`
- Second child in shorthand array: `"posts.comments[1]"` (or `"posts.comments.create[0]"`)
- Deep multi-hop failure: `"organizations.authors[0].posts[1]"`

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Unique constraint violation",
    "details": {
      "path": "posts.tags[0]",
      "table": "tags"
    }
  }
}
```

---

## Multi-Step Batch Writes: `POST /system/batch`

Run up to `100` creates, updates, and deletes across unrelated tables in one transaction. Later steps can grab values returned by earlier steps with `{ "$ref": "steps[<index>].<column>" }` — inside `id`, `data`, nested relations, or `delete` `filter` objects:

```bash
curl -s -X POST http://localhost:3000/system/batch \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "operations": [
      {
        "action": "create",
        "table": "authors",
        "data": { "name": "Barbara Liskov" }
      },
      {
        "action": "create",
        "table": "posts",
        "data": {
          "title": "Data Abstraction",
          "slug": "data-abstraction",
          "author_id": { "$ref": "steps[0].id" }
        }
      },
      {
        "action": "delete",
        "table": "post_tags",
        "filter": {
          "post_id": { "_equals": { "$ref": "steps[1].id" } }
        }
      }
    ]
  }'
```

If step `2` fails, steps `0` and `1` roll back too, and the error includes `details.stepIndex`, `details.table`, and `details.action`.

---

## Safe Bulk & Join-Table Deletes: `DELETE /:table?filter=...`

Delete every matching row the caller is allowed to remove — ideal for clearing old records or unlinking rows in two-key join tables like `post_tags` that don't have a single `:id` primary key.

Requires a non-empty `filter` (`400 BAD_REQUEST` if `filter` is missing or `{}`) so an accidental call can never wipe an entire table:

```bash
curl -s -X DELETE -G "http://localhost:3000/post_tags" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'filter={"_and":[{"post_id":{"_equals":"42"}},{"tag_id":{"_equals":"10"}}]}'
```

```json
{
  "data": [{ "post_id": "42", "tag_id": "10" }],
  "meta": { "deleted_count": 1 }
}
```

## Next Steps

- **Write row filters and after-save `checkFilter` rules:** [`permissions.md`](permissions.md)
- **Filter and query the data you just saved:** [`reading-data.md`](reading-data.md)
- **Look up constraint error codes (`409`, `422`, `504`):** [`reference.md`](reference.md) or `GET /system/docs`
