# Spec: Unified Composable Widgets Across Studio (L1–L5)

> Context: `ModuleSidebar` unified the left rail, but every module inside `FocusPoint` invented its own header, search bar, table, and layout. We want a Directus-style composable frontend where every module snaps together from the same L1–L5 building blocks.

## Core Design Principle

Every module follows the exact same strict layering:

- **L1 Shell (`AppShell`)** — page layout and slots.
- **L2 Containers (`TopBar`, `Navigator`, `SideBar`, `FocusPoint`, `BrainZone`)** — screen regions.
- **L3 Widgets (`ModuleSidebar`, `ModuleWorkspace`, module widgets)** — complete user tasks composed from L4 parts.
- **L4 Parts (`inputs/` and `displays/`)** — single-direction building blocks (`CollectionControls`, `DataTable`, `PermissionsGrid`, `Input*`, `Display*`).
- **L5 Primitives (`Button`, `Input`, `Card`, `Dialog`, etc.)** — content-agnostic atoms.

**Hard rule:** Modules never hand-roll custom headers, fake search inputs, or raw `<table>` markup. They wire Freebase data into shared `@ds` L4 Parts and slot them into `ModuleWorkspace`.

---

## 1. Shared Building Blocks (`freetalk-design-system`)

### New L3 Frame: `ModuleWorkspace`

The `FocusPoint` counterpart to `ModuleSidebar`. Every module renders inside it so chrome, spacing, and hierarchy match 1:1 across the app.

- **Header slot** — fixed rhythm across every module:
  - Left: optional icon, title, optional count/meta badge, optional status chips, optional subtitle.
  - Right: secondary actions, primary CTA, optional overflow menu.
- **Toolbar slot** _(optional)_ — single strip under the header for `CollectionControls` (search, filter, sort), view switcher, and inline pagination.
- **Notices slot** _(optional)_ — consistent collapsible error/warning banners (`Reveal` + `AlertBanner`/`Notice`).
- **Body slot** — supports two clean modes:
  - `bleed` — edge-to-edge workspace for dense grids and canvases (Data, Schema).
  - `padded` — full-width structured content with consistent padding (Files, Users, Permissions, Settings). No arbitrary half-screen floating cards.
- **Footer slot** _(optional)_ — pinned bottom bar for pagination or bulk actions.

### Shared L4 Parts to Reuse & Upgrade

- **`CollectionControls` (`inputs/`)** — the one search + filter + sort bar everywhere. Replaces `DataFilterBar`, raw `<Input>` search boxes in Files & Permissions, and standalone `SearchBar` in Settings.
- **`DataTable` (`displays/`)** — upgrade to support custom column header content (PK/FK tags, column lock toggles), sticky headers, and custom cell renderers/inline editors. Used by Data, Files (list mode), and Settings.
- **`PermissionsGrid` (`inputs/`)** — upgrade to support CRUD action icons, cell popovers/custom rules, row quick-actions, and collapsible groups (user vs system tables). Replaces the hand-rolled matrix table in Permissions.
- **`ViewModeToggle` (`inputs/`)** — reusable grid/list segmented toggle for Files and future collection views.

---

## 2. Module-by-Module Slot Map

| Module          | Header (Left / Right)                                                           | Toolbar                                                   | Body (L4 Parts)                                                       | BrainZone (Inspector)  |
| --------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------- |
| **Data**        | Table name + row count + badges / `+ Column`, `+ Row`, `…`                      | `CollectionControls` (filter, sort) + pagination          | `DataTable` (`bleed`) with `DataCellValue` + `InlineCellEditor`       | `DataRowFormDrawer`    |
| **Schema**      | `Schema` + table count / `Auto-layout`, `Refresh`, `Link Tables`, `+ New Table` | _(none)_                                                  | React Flow canvas (`bleed`) with `ErdTableWidget` nodes               | `SchemaInspectorPane`  |
| **Files**       | Category name + file count / `+ Upload`                                         | `CollectionControls` (search, sort) + `ViewModeToggle`    | `DataTable` (list) or `LayoutCards` (grid) + `DropZone`               | `FileMetadataForm`     |
| **Users**       | User icon + email + kind/status chips / Edit/Lock toggle, Delete, Save          | _(none)_                                                  | Structured form sections using L4 `Input*` + token/MCP display card   | _(none)_               |
| **Permissions** | Role icon + role name + pill + subtitle / `+ New Role`, Delete                  | `CollectionControls` (search collections)                 | `PermissionsGrid` (full-width, collapsible System section)            | `TableRuleEditorModal` |
| **Settings**    | Section title + subtitle / status badge or bulk actions                         | `CollectionControls` (search + scope filter, on Realtime) | `Card` sections + `InputBoolean` + `DataTable` / `SettingsHealthCard` | _(none)_               |

---

## 3. Rollout Plan

1. **Design System (`freetalk-design-system`)**
   - Build `ModuleWorkspace` (L3) + CSS module + exports.
   - Add `ViewModeToggle` (L4 input) and upgrade `DataTable` & `PermissionsGrid` (L4) for the slots above.
   - Verify build, typecheck, and `eslint-plugin-boundaries`.
2. **Migrate Studio Modules (`freebase/packages/admin-ui`) — one by one**
   - **Files** — cleanest first proof of `ModuleWorkspace` + `CollectionControls` + `ViewModeToggle` + `DataTable`.
   - **Permissions** — `ModuleWorkspace` + `CollectionControls` + upgraded `PermissionsGrid`.
   - **Settings** — `ModuleWorkspace` + `CollectionControls` + `DataTable`.
   - **Schema** — `ModuleWorkspace` (`bleed`) with unified header bar.
   - **Users** — `ModuleWorkspace` header replacing custom `UserDetailToolbar` + clean L4 form inputs.
   - **Data** — `ModuleWorkspace` (`bleed`) + `CollectionControls` + upgraded `DataTable` (preserving inline editing, column locks, and FK jump links).
3. **Delete dead code** — remove replaced hand-rolled toolbars, fake search bars, and duplicate table CSS.

---

## Done When

- Every module in Freebase Studio renders inside `@ds` `ModuleWorkspace` with identical header, toolbar, notice, and spacing rhythm.
- Zero hand-rolled search inputs or raw `<table>` elements remain in `packages/admin-ui/src/components/widgets/`.
- Both `freetalk-design-system` and `freebase/packages/admin-ui` pass typecheck, lint, and build cleanly.
