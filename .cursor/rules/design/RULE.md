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
