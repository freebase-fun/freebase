# Roles, Policies & Permissions

Which rows and columns each caller can read or write lives as plain data inside `system_*` tables in Postgres. Edit roles and policies live over HTTP — changes take effect on the very next request with zero redeploys, and unauthorized single-row calls look identical to `404 NOT_FOUND`.

Looking for users, password login, magic links, Google/GitHub sign-in, sessions, or `freebase_...` API tokens? See [`auth.md`](auth.md).

---

## Permission Tables (`system_*`)

On boot (when `ENABLE_SYSTEM_TABLES=true`, the default), the server ensures these indexed tables exist in `DATABASE_SCHEMA` (`public` by default):

| Table                  | HTTP Route              | Purpose                                                      |
| ---------------------- | ----------------------- | ------------------------------------------------------------ |
| `system_roles`         | `/system/roles`         | Named permission groups (including optional `"public"` role) |
| `system_policies`      | `/system/policies`      | Reusable JSONB `rules` arrays                                |
| `system_role_policies` | `/system/role_policies` | Links policies to roles                                      |
| `system_user_roles`    | `/system/user_roles`    | Assigns roles to users                                       |
| `system_user_policies` | `/system/user_policies` | Direct policy grants to individual users                     |

_(For `system_users`, `system_api_tokens`, and internal auth tables, see [`auth.md`](auth.md).)_

---

## Allow-Only Roles & Policies

Every policy in `system_policies` holds a JSON array of rule objects:

```typescript
export interface PolicyRuleDefinition {
  table: string; // e.g. "posts" or "*" (user tables only!)
  action: 'read' | 'create' | 'update' | 'delete' | '*';
  columns: '*' | string[];
  rowFilter?: Record<string, unknown> | null;
  checkFilter?: Record<string, unknown> | null;
}
```

### How Rules Combine

- **Additive allow-only:** A signed-in user receives the union of their roles (`system_user_roles` → `system_role_policies`), direct grants (`system_user_policies`), and any `"public"` role policies. Removing a direct grant in `system_user_policies` leaves their roles intact.
- **The `"public"` role:** Create a role in `/system/roles` with `"name": "public"` and attach policies via `/system/role_policies` to grant anonymous (and signed-in) callers read or create access on specific tables and columns. (Keep `BOOTSTRAP_OPEN_ACCESS=false` anywhere outside local no-auth prototyping.)
- **Wildcard `"table": "*"` protects `system_*`:** `"table": "*"` matches **user tables only** — it never opens `system_users`, `system_roles`, `system_policies`, `system_api_tokens`, `system_files`, `system_settings`, `system_tables`, `system_triggers`, `system_jobs`, or `system_emails`. Granting non-admin access to a `system_*` table requires naming that `system_*` table explicitly.

### `rowFilter` vs After-Save `checkFilter`

- **`rowFilter`** decides which existing rows a caller can see, update, or delete.
- **`checkFilter`** runs inside the transaction _after_ an `INSERT` or `UPDATE` and rolls back with `422 VALIDATION_ERROR` if the saved row breaks the rule (for example, stopping a user from assigning `owner_id` to someone else or marking their own post `"featured": true`).
- When a rule uses `"action": "*"` with `rowFilter` and omits `checkFilter`, `create` enforces `rowFilter` as `checkFilter` automatically. On `update`, both the before-save `rowFilter` and after-save `checkFilter` must pass under the **same** policy rule so two narrow rules can't be chained into an unintended edit.

```bash
curl -s -X POST http://localhost:3000/system/policies \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "author-posts",
    "rules": [
      {
        "table": "posts",
        "action": "read",
        "columns": ["id", "title", "slug", "status", "author_id"],
        "rowFilter": {
          "_or": [
            { "status": { "_equals": "published" } },
            { "author_id": { "_equals": "$USER_ID" } }
          ]
        }
      },
      {
        "table": "posts",
        "action": "update",
        "columns": ["title", "slug", "status"],
        "rowFilter": { "author_id": { "_equals": "$USER_ID" } },
        "checkFilter": {
          "_and": [
            { "author_id": { "_equals": "$USER_ID" } },
            { "status": { "_in": ["draft", "published"] } }
          ]
        }
      }
    ]
  }'
```

### Per-Rule Column Masking

Column lists stay scoped to the rows each rule matches. Suppose a user has two `read` rules on `employees`:

1. Own row (`id = $USER_ID`): `columns: ["id", "name", "salary"]`
2. Everyone else (`rowFilter: null`): `columns: ["id", "name"]`

Listing `/employees?select=id,name,salary` returns `salary` on the caller's own row and masks `salary: null` on every other row. The exact same per-rule mask applies inside write responses, `filter`, `sort`, cursor bookmarks, `aggregate` summaries, WebSockets, outbound triggers, and polymorphic joins — so callers can't infer masked values by sorting or filtering on them.

---

## Caller-Scoped Docs & `404` Privacy

- **Caller-scoped `GET /system/openapi.json` (and `/system/docs`):** Generates a live OpenAPI 3.1 spec filtered to the caller's permissions — hiding tables, endpoints, and columns they aren't allowed to touch. Paste a Bearer JWT or `freebase_...` API token into the top bar of `/system/docs` to reload the browser explorer with that caller's allowed routes and Try-It credentials.
- **`404` privacy rail:** Unauthorized `GET`, `PATCH`, or `DELETE /:table/:id` calls return the exact same `404 NOT_FOUND` payload whether the row is forbidden or does not exist.

## Next Steps

- **Sign in users, mint API tokens, and link social accounts:** [`auth.md`](auth.md)
- **Connect AI agents with `"ai"` users and MCP:** [`ai-mcp.md`](ai-mcp.md)
- **See how column masking and row filters apply to reads:** [`reading-data.md`](reading-data.md)
- **Check every filter operator, `system_*` column, and error code:** [`reference.md`](reference.md) or `GET /system/docs`
