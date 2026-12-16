---
description: "Admin UI design — follow the Freebase Design System UI contract"
globs: "**/*.tsx,**/*.css"
alwaysApply: false
---

# Design (Admin UI)

The Freebase Design System *is* the visual direction. Before creating or editing any UI:

- Read `packages/admin-ui/vendor/freebase-design-system/DESIGN.md` (UI contract, tokens, WCAG AA, and L1–L5 composition rules).
- Check `packages/admin-ui/vendor/freebase-design-system/COMPONENTS.md` to reuse existing L1–L5 components before building anything new.
- Follow the standard 3-zone **Item Page layout** when building or editing item detail views:
  1. **Top:** Controls (primary actions, status toggles, destructive actions).
  2. **Middle:** Item form fields (configuration / editable properties).
  3. **Bottom:** Additional tooling (stats, delivery logs, history, diagnostics).
- Run `pnpm lint` and `pnpm --filter @freebase-fun/admin-ui typecheck` before finishing — zero new UI contract warnings.
