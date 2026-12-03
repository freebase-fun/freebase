# Reading, Filtering, Paging & Summarizing Data

Read one row or a whole tree of related rows in a single HTTP call and a single SQL query. Parent links, child lists, join-table tags, and multi-table polymorphic links all compile into correlated JSON subqueries — so you never hit N+1 query storms, large 64-bit IDs come back safely as strings, and row/column permissions apply at every level.

User tables live at `GET /:table` and `GET /:table/:id` (exposed platform tables work the exact same way at `GET /system/:slug`).

---

## Picking Columns and Related Records (`select`)

Omit `select` (or pass `select=*`) to get every readable scalar column on the table. Pass comma-separated column names and dot paths to pick exact columns and pull in related records:

```bash
curl -s "http://localhost:3000/posts?select=id,title,author.name,comments.id,comments.body,tags.name" \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "data": [
    {
      "id": "1",
      "title": "Launch Notes",
      "author": { "name": "Ada Lovelace" },
      "comments": [{ "id": "10", "body": "Ship it!" }],
      "tags": [{ "name": "release" }, { "name": "postgres" }]
    }
  ]
}
```

- **Shorthand relation names:** `select=id,title,author,tags` selects all readable scalar columns on `author` and `tags`.
- **Mix `*` with links:** `select=*,author.name,tags.*` grabs every allowed column on `posts` plus nested columns.
- **Read a single row by ID:** `GET /posts/1?select=id,title,author.name,comments.body` returns `{ "data": { ... } }` (or `404 NOT_FOUND` if missing, malformed, or hidden by policy).

### Reading Polymorphic (`polymorphic`) Links

When a table has a `polymorphic` link (like `activity_logs.subject` pointing to `posts` or `projects`), every resolved object automatically includes `"_table"` naming which table it came from:

- **All readable columns on whichever table matches:** `select=id,action,subject`
- **Shared column names across targets:** `select=id,subject.title,subject.name` (picks matching columns on targets that have them)
- **Target-specific paths (`<relation>:<targetTable>.<column>`):** `select=id,subject:posts.title,subject:projects.name`

```bash
curl -s "http://localhost:3000/activity_logs?select=id,subject:posts.id,subject:posts.title,subject:projects.id,subject:projects.name" \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "data": [
    {
      "id": "1",
      "subject": { "_table": "posts", "id": "42", "title": "Launch Notes" }
    },
    {
      "id": "2",
      "subject": { "_table": "projects", "id": "7", "name": "Core API" }
    }
  ]
}
```

**Built-in safety on polymorphic reads:**

- If the caller cannot read the source `typeColumn`/`keyColumn` or the target row fails that target table's read policy, `subject` resolves cleanly to `null` — never leaking private rows.
- If legacy or dirty rows hold a `subject_id` that doesn't match the target primary key's type or range (for example `"not-a-uuid"` against a `uuid` table), the query safely returns `subject: null` instead of crashing Postgres with a cast error, while still using fast primary-key index scans on valid IDs.

---

## Filtering (`filter`)

Pass a JSON object to `filter` using full-word camelCase operators (`--get --data-urlencode` in `curl` handles URL encoding cleanly):

- **Logical combinators:** `_and` (array), `_or` (array), `_not` (object). Multiple keys inside the same object combine with `_and` automatically.
- **Comparisons:** `_equals`, `_notEquals`, `_lessThan`, `_lessThanOrEquals`, `_greaterThan`, `_greaterThanOrEquals`, `_in`, `_notIn`, `_isNull`, `_isNotNull`, `_contains`, `_notContains`, `_containsInsensitive`, `_startsWith`, `_endsWith`.
- **Live server values:** `"$ACTOR_ID"` (current user's UUID; fails closed for anonymous callers) and `"$NOW"` (current UTC timestamp), always bound as SQL parameters.

### Filter Across Columns and Linked Tables

Find published posts created before now where the author's name contains `"ada"` (case-insensitive):

```bash
curl -s -G "http://localhost:3000/posts" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'select=id,title,author.name' \
  --data-urlencode 'filter={"_and":[{"status":{"_equals":"published"}},{"created_at":{"_lessThanOrEquals":"$NOW"}},{"author":{"name":{"_containsInsensitive":"ada"}}}]}'
```

### Filter Polymorphic Links

Filter across every allowed target table that exposes a column, or narrow to one target table with `_table`:

```bash
curl -s -G "http://localhost:3000/activity_logs" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'select=id,subject' \
  --data-urlencode 'filter={"subject":{"_table":{"_equals":"posts"},"title":{"_containsInsensitive":"launch"}}}'
```

---

## Sorting (`sort`) and Nested List Controls (`include`)

Sort root rows with comma-separated column names. Prefix `-` for descending order:

```bash
curl -s "http://localhost:3000/posts?sort=-created_at,id&limit=20" \
  -H "Authorization: Bearer $TOKEN"
```

Control nested child or join-table arrays independently with `include` (`sort`, `limit`, `filter`) — works on both `GET /:table` and `GET /:table/:id`:

```bash
curl -s -G "http://localhost:3000/posts" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'select=id,title,comments.id,comments.body' \
  --data-urlencode 'include={"comments":{"sort":"-created_at","limit":3,"filter":{"approved":{"_equals":true}}}}'
```

Every post comes back with at most its 3 newest approved comments, still inside the same single SQL query.

---

## Paging: Offset vs Signed `after` Bookmarks

### Offset Paging (Small Lists & Page Numbers)

Use `limit` (default `DEFAULT_PAGE_LIMIT=100`, max `MAX_PAGE_LIMIT=1000`) and `offset`, plus `count=true` when you need `meta.total_count`:

```bash
curl -s "http://localhost:3000/posts?sort=-created_at&limit=25&offset=50&count=true" \
  -H "Authorization: Bearer $TOKEN"
```

### Signed Cursor Bookmarks (Fast Deep Paging)

`OFFSET` gets slower the deeper you page because Postgres still scans skipped rows. For infinite scroll, feeds, or large sync jobs, `meta.next_cursor` is returned automatically on eligible list queries whenever `offset` isn't used (add `count=true` if you also want `meta.total_count`):

```bash
curl -s "http://localhost:3000/posts?sort=-created_at&limit=25" \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "data": [{ "id": "250", "title": "..." }],
  "meta": {
    "next_cursor": "eyJ2IjoxLCJ0IjoicG9zdHMi..."
  }
}
```

Pass `after=<next_cursor>` with the **same `sort`** to fetch the next page (`next_cursor` becomes `null` on the final page):

```bash
curl -s "http://localhost:3000/posts?sort=-created_at&limit=25&after=eyJ2IjoxLCJ0IjoicG9zdHMi..." \
  -H "Authorization: Bearer $TOKEN"
```

- Cannot combine `after` and `offset` in the same call (`400 BAD_REQUEST`).
- Requires a table with a primary key (views without primary keys use `offset`).
- Bookmarks are HMAC-signed with `CURSOR_SECRET`: changing `sort`, swapping tables, or tampering with a cursor returns `400 INVALID_CURSOR`.

---

## Math Summaries (`aggregate` & `groupBy`)

Compute `count` (`"*"` or column names), `sum`, `avg`, `min`, and `max` directly in Postgres — optionally grouped by scalar columns or `many-to-one` parent paths like `author.country`:

```bash
curl -s -G "http://localhost:3000/posts" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'aggregate={"count":["*"],"sum":["view_count"],"avg":["view_count"],"max":["created_at"]}' \
  --data-urlencode 'groupBy=status,author.country' \
  --data-urlencode 'filter={"status":{"_notEquals":"archived"}}'
```

```json
{
  "data": [
    {
      "status": "published",
      "author.country": "UK",
      "count": { "*": 14 },
      "sum": { "view_count": "128400" },
      "avg": { "view_count": 9171.42857142857 },
      "max": { "created_at": "2026-11-29T17:45:00.000Z" }
    }
  ]
}
```

`bigint` sums and min/max values come back as strings so large totals never lose precision.

## Next Steps

- **Create, update, and nest writes in one transaction:** [`writing-data.md`](writing-data.md)
- **See how column masking and row filters apply to reads:** [`permissions.md`](permissions.md)
- **Look up every filter operator, limit cap, and error code:** [`reference.md`](reference.md) or `GET /system/docs`
