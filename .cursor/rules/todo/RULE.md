---
description: Session rules — work from TODO.md at the repo root
alwaysApply: true
---

## Session Rules

1. **Read this file first, then `TODO.md` (repo root) for the task list.**
2. **No spec → no build.** Design source of truth: `docs/architecture.md`. Document new or changed features in `docs/` first.
3. **Before push:** run `pnpm build` and `pnpm test` against real Postgres locally.
4. **CRITICAL:**
   - `TODO.md` holds short, punchy, plain-English TODOs ONLY.
   - Implementation detail belongs in `docs/` (plus `docs/reference.md`).
   - Check items off (`- [x]`) as you go. Move finished sections to `TODO-DONE.md`.
5. **TODO Format:**
   ```markdown
   ### Thing to do
   > goal: plain english goal
   - [ ] todo task 1
   - [ ] todo task 2
         Definition of Done: ...
   ```
