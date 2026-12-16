---
description: "Item & record form fields — consistent read/write/inert behavior across create, view, and edit"
globs: "**/*.tsx"
alwaysApply: false
---

# Item Form Fields (Create / View / Edit)

Every item inspector or record form (`RecordFormWidget` / `ItemDetailsWidget`) must show the same columns and behave consistently across **Create**, **View**, and **Edit** modes.

## Visibility Rule

- **Never hide columns** just because a form is in Create mode or a field is auto-generated or read-only.
- The **only** reason a column is omitted from a form is when `$current_user` does not have read permission on it (or it is a write-only secret hash the API never returns, like `password_hash`).

## Auto-Generated & Inert Fields

- Server-managed fields (UUID primary keys, `created_at`, `updated_at`, serials, immutable system columns) stay visible in **every** mode with `readOnly: true` (renders inert with the lock badge in Edit/Create mode).
- On **Create**, show a symbolic sentinel value so the user sees what the server will fill:
  - Auto-generated UUID (`uuid` with default) → `$UUID`
  - Auto-generated timestamp (`timestamptz` / `timestamp` / `date` with default) → `$NOW`
  - Other auto-generated defaults (serials, computed) → `$AUTO`
- On **View / Edit**, show the real persisted value (with `copyable: true` for PKs / UUIDs; never `copyable` on `$UUID` sentinels in Create mode).
- **Never submit** `readOnly` / inert fields in `POST` or `PATCH` payloads.

## Consistent Read / Write Behavior

- Build all item forms through `RecordFormWidget` (and `ItemDetailsWidget` in inspectors) so View, Edit, and Create share identical field order, labels, badges, meta tags, and inert styling.
- Writable fields render as display-only in View mode and editable inputs in Edit/Create mode.
- Permanently locked fields (`field.readOnly = true`) render as inert with a lock badge whenever the form is editable, never silently disappearing.
