---
version: "0.1.0"
name: "Freebase Design System"
description: "Portable UI contract and authoring rules for Freebase interfaces (humans and coding agents)."
taxonomy: "L1-L5 (shells -> containers -> widgets -> inputs/displays -> primitives)"
styling: "CSS Modules + CSS custom properties (src/styles/tokens.css)"
icons: "lucide-react"
componentIndex: "COMPONENTS.md"
---

# Freebase UI Contract

> **Operating Rule:** The design system *is* the visual direction. Do not invent custom styling frameworks, utility classes, or one-off widgets when an L1–L5 component already covers the job. Deviating from the design system is a failure mode.

---

## 1. Behavioral UX Contract

Every screen and widget must follow these interaction rules:

- **Avoid hiding controls or fields — render them visible and inert by default.**
  - When an action or field is unavailable or read-only in the current state, render it disabled/inert rather than popping it in and out of the layout; use placeholder values on inert fields when required.
- **One composable component across Create, Read, and Update.**
  - Reuse one component across all entities (just like sidebars and tables) instead of rebuilding per-feature forms.
- **One button per action on screen.**
  - Never render two buttons that trigger the same action (for example, two "+ Create item" buttons in a header and an empty state or sidebar).
- **Default to icon buttons.**
  - Prefer `IconButton` (with a clear `aria-label` and tooltip where helpful) over text buttons wherever possible.
- **Collapse tightly related actions into one streamlined flow.**
  - **Joined toolbar units:** Group related browsing controls into one cohesive bar (like `CollectionControls` combining search + filter + sort).
  - **In-place mode flips:** Swap controls in place for edit flows (like an edit icon flipping into cancel + save right in the card header).
  - **Direct click-to-popover menus:** For quick multi-option choices, let the user click the cell/trigger directly to open a compact `Popover` menu (like clicking a permission cell to pick All Access / No Access / Use Custom…).
- **Reuse before inventing.**
  - Always check `COMPONENTS.md` and existing L1–L5 widgets/hierarchies before creating a new component.

---

## 2. Architecture & Composition (L1–L5)

Strict top-down dependency hierarchy (enforced by ESLint `boundaries/element-types`):

`L1 Shell` → `L2 Container` → `L3 Widget` → `L4 Part (inputs/ | displays/)` → `L5 Primitive`

- Deeper layers must never import from shallower layers.
- L5 `primitives/` must remain domain-agnostic (zero knowledge of tables, policies, users, or routes).
- Every component is a co-located pair: `ComponentName.tsx` + `ComponentName.module.css`.

---

## 3. Styling & Tokens

Source of truth: `src/styles/tokens.css` and `src/styles/themes.ts`.

- **Always reference CSS custom properties** (`var(--fg-default)`, `var(--bg-surface)`, `var(--space-sm)`, `var(--radius-md)`, `var(--border-default)`, etc.).
- **Never hardcode hex, `rgb()`, or `rgba()` values** in component CSS (enforced by Stylelint).
- **Never use Tailwind, Shadcn, Radix, or inline `style={{ ... }}` overrides** for static layout/styling.
- **Combine CSS Module classes** with `[styles.root, active && styles.active].filter(Boolean).join(" ")`.

---

## 4. Agent Authoring Loop

Before writing or editing UI code:

1. **Check the index:** Read `COMPONENTS.md` to see which L1–L5 components already exist.
2. **Match an existing pattern:** Inspect a similar widget or part before creating anything new.
3. **Compose with L5 primitives:** Use `IconButton`, `Button`, `Input`, `Select`, `Textarea`, `Popover`, `DropdownMenu`, `Dialog`, `Card` — not raw `<button>`, `<input>`, `<select>`, or `<textarea>` tags.
4. **Verify before finishing:** Run lint, stylelint, and typecheck, then check your diff against Section 1 (no popping buttons or fields, no duplicate actions, icon-first, collapsed flows, no reinvented components).
