---
version: "0.1.0"
name: "Freebase Design System"
description: "UI contract and authoring rules for Freebase interfaces."
taxonomy: "L1-L5 (shells -> containers -> widgets -> inputs/displays -> primitives)"
styling: "CSS Modules + CSS custom properties (src/styles/tokens.css)"
icons: "lucide-react"
componentIndex: "COMPONENTS.md"
---

# Freebase UI Contract

> The design system is the visual direction. Don't invent custom styles or one-off widgets when an L1–L5 component already does the job.

---

## 1. UX Rules

Every screen and widget follows these rules:

- **Keep controls and fields visible**
  - Don't pop buttons or fields in and out.
  - Render unavailable or read-only ones as disabled/inert.
  - Use placeholder values on inert fields when needed.
- **One component across Create, Read, and Update**
  - Reuse one composable component across every entity.
  - Same idea as sidebars and tables — no per-feature rebuilds.
- **One button per action**
  - Never show two triggers for the same action.
  - Example: no "+ Create" in both the header and empty state.
- **Icon buttons by default**
  - Prefer icon buttons over text buttons.
  - Always include an accessible label and tooltip.
- **Keep related actions tight**
  - Group browsing controls into one bar (search, filter, sort).
  - Flip controls in place for edit flows (edit swaps to cancel + save).
  - Open compact popovers directly on click for quick choices.
- **Reuse before building**
  - Check COMPONENTS.md before creating anything new.

---

## 2. Layering (L1–L5)

Strict top-down imports (enforced by ESLint):

L1 Shell → L2 Container → L3 Widget → L4 Part (inputs / displays) → L5 Primitive

- Deeper layers never import from shallower ones.
- Primitives stay generic — zero knowledge of tables, users, or routes.
- Every component ships as a pair: ComponentName.tsx + ComponentName.module.css.

---

## 3. Styling & Tokens

Source of truth: `src/styles/tokens.css` and `src/styles/themes.ts`.

- Always use design tokens (`var(--fg-default)`, `var(--space-sm)`, etc.).
- Never hardcode hex, rgb, or rgba colors (enforced by Stylelint).
- No Tailwind, Shadcn, Radix, or inline style overrides for static layout.
- Join CSS module classes cleanly with `.filter(Boolean).join(" ")`.

---

## 4. Before You Ship UI

- Check COMPONENTS.md to see what already exists.
- Match an existing widget or part before inventing a pattern.
- Compose with L5 primitives — never raw HTML button, input, select, or textarea tags.
- Run lint, stylelint, and typecheck.
- Sanity-check your diff against Section 1.
