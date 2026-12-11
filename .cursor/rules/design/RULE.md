---
description: "Admin UI design — L1-L5 taxonomy, CSS Modules, tokens, composition"
globs: "**/*.tsx,**/*.css"
alwaysApply: false
---

# Design (Admin UI)

> **Operating Rule:** The Freebase Design System *is* the visual direction. Read `packages/admin-ui/vendor/freebase-design-system/DESIGN.md` and check `packages/admin-ui/vendor/freebase-design-system/COMPONENTS.md` **before** building or modifying any UI. Deviating from the design system is a failure mode.

## UI Contract (Non-Negotiable)

- **Keep control buttons onscreen & inert** — never show/hide control buttons; render them disabled/inert when unavailable.
- **One button per action on screen** — never show duplicate buttons that do the same thing (e.g. two "+ Create item" buttons).
- **Icon buttons by default** — prefer L5 `IconButton` (with `aria-label` / tooltip) over text buttons wherever possible.
- **Collapse tightly related actions into one streamlined flow:**
  - Joined toolbar units (e.g. `CollectionControls`: search + filter + sort as one unit).
  - In-place mode flips (e.g. edit icon in a card header flipping to cancel + save in place).
  - Direct click-to-popover menus (e.g. permission cell opening a compact `Popover` menu for All / None / Custom).
- **Reuse before inventing** — always check `COMPONENTS.md`, existing widgets, and L1–L5 hierarchies before creating new components.

## Stack
- React
- CSS Modules + CSS custom properties (design tokens)
- Icons via `lucide-react`
- React Flow for schema management
- L1-L5 component taxonomy

## Component Taxonomy (L1–L5)

Every element is a discrete thing with its own boundary and reason for existing.

| Level | Role | What it does | Directory |
|-------|------|-------------|-----------|
| **L1** | Shell | Page wrapper, defines slots for Containers | `shells/` |
| **L2** | Container | Dedicated screen region (TopBar, Navigator, SideBar, main pane) | `containers/` |
| **L3** | Widget | Complete end-to-end task; combines organs and primitives into input + output (DataGrid, SchemaEditor, PolicyEditor) | `widgets/` |
| **L4** | Organ | Single-direction — Display (output), Interface (input), or Panel (metric) | `displays/`, `interfaces/`, `panels/` |
| **L5** | Primitive | Content-agnostic mechanism (Button, Icon, Card, Dialog, Input…) | `primitives/` |

CRITICAL: Go review relevant component examples to learn the pattern before building.

### Determining Level

- Orchestrates the whole page with slots? → **L1 Shell**
- Dedicated screen region where a type of activity happens? → **L2 Container**
- Complete task combining input + output? → **L3 Widget**
- Single-direction (renders ONE record OR captures ONE value)? → **L4 Organ**
- Generic mechanism, zero domain knowledge? → **L5 Primitive**

## Composition Rules

- Shell → Container → Widget → Organ → Primitive (strict hierarchy); deeper layers MUST NOT import from shallower ones
- Widgets combine organs into a complete task (input + output together)
- Organs are single-direction: Display (output), Interface (input), or Panel (aggregate metric)
- Primitives know nothing about domain data — if it references tables, policies, or flows, it's an Organ
- The grid's filter panel uses the same JSON filter format as the API
- CRITICAL: No random inline HTML or CSS. Use (or propose to build) an L1-L5 component.

## Before Creating ANY UI Component

1. Read `packages/admin-ui/vendor/freebase-design-system/COMPONENTS.md` — reuse an existing L1–L5 component or widget if one fits.
2. Determine its **level** using the taxonomy above.
3. Check if a similar component already exists in `packages/admin-ui/src/components/` or `vendor/freebase-design-system/src/components/`.
4. Place it in the correct directory based on level with a co-located `ComponentName.module.css`.
5. Use L5 primitives (`IconButton`, `Button`, `Input`, `Select`, `Textarea`, `Popover`, `DropdownMenu`, `Dialog`) — not raw `<button>`, `<input>`, `<select>`, `<textarea>`, or inline `style={{ ... }}`.

## Before Finishing Any UI Change

Run `pnpm lint` and `pnpm --filter @freebase-fun/admin-ui typecheck`, and verify:
- No popping/hidden control buttons (inert when unavailable).
- No duplicate buttons for the same action on screen.
- Icon buttons used wherever appropriate.
- Tightly related actions collapsed into a single streamlined flow.
- Zero new UI contract ESLint warnings introduced.

## Styling

- **CSS Modules** — every component is a pair: `ComponentName.tsx` + `ComponentName.module.css`
- **Token references** — styles use `var(--token-name)`, never raw hex/px values
- **Class composition** — combine module classes via arrays + `.filter(Boolean).join(" ")`
- **No utility classes** — no Tailwind, no global CSS class overrides

```tsx
import styles from "./MyComponent.module.css"

const cls = [
  styles.root,
  active && styles.active,
  size === "small" && styles.small,
].filter(Boolean).join(" ")

return <div className={cls}>…</div>
```

## What NOT to do

- Do not use Tailwind, Shadcn, Radix, or any utility-class framework
- Do not put domain-aware components in `primitives/`
- Do not create a Widget that only does input OR only output — that's an Organ (L4)

## General

- Semantic HTML
- Keyboard navigation (the grid must be fully keyboard-drivable)
- WCAG 2.1 AA contrast
- Touch targets min 44×44px
- Clear loading/error states
