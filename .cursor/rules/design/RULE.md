---
description: "Admin UI design — follow the Freebase Design System UI contract"
globs: "**/*.tsx,**/*.css"
alwaysApply: false
---

# Design (Admin UI)

The Freebase Design System *is* the visual direction. Before creating or editing any UI:

- Read `packages/admin-ui/vendor/freebase-design-system/DESIGN.md` (UI contract, tokens, WCAG AA, and L1–L5 composition rules).
- Check `packages/admin-ui/vendor/freebase-design-system/COMPONENTS.md` to reuse existing L1–L5 components before building anything new.
- Run `pnpm lint` and `pnpm --filter @freebase-fun/admin-ui typecheck` before finishing — zero new UI contract warnings.

## Data Item Inspector (Freebase)

- Every table (app and `system_`) renders Create, View, and Edit through the single schema-driven Data Item inspector, using small per-table extension slots for extras (field overrides, hero/header actions, extra cards, custom submit hooks) rather than rebuilding per-table forms.
- Render every column the API returns for the caller — never hide columns on the frontend (only write-only secret hashes that the API never returns are omitted).
- Auto-generated / server-managed fields stay visible and inert on Create using real Freebase tokens when they match (`$UUID` for UUID defaults, `$NOW` for timestamp/date defaults, `$USER_ID` for server-filled caller IDs like `uploaded_by`) and `Auto-generated` for everything else — never sent in `POST`/`PATCH` payloads.
