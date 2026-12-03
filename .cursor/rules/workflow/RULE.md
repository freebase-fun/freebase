---
description: "SDLC workflow - ALWAYS create TodoWrite for coding tasks"
alwaysApply: true
---

# Vibe Code SDLC

## MANDATORY: Create TodoWrite for Every Coding Task

**Format (always include these checkpoints):**
```
[ ] Review TODO.md and relevant specs
[ ] Search for similar features/patterns
[ ] Propose implementation plan
[ ] ⚠️ WAIT FOR USER APPROVAL ⚠️
[ ] Implement increment 1: [describe]
[ ] PAUSE - Test increment 1 with user
[ ] Implement increment 2: [describe]
[ ] PAUSE - Test increment 2 with user
[ ] Update TODO.md (mark complete, add new tasks)
[ ] Update docs & CHANGELOG.md (under [Unreleased] for notable user-facing changes)
[ ] Commit changes
```

## TodoWrite Rules

1. **Create at start** - Before any code, create TodoWrite with checkpoints
2. **Break into increments** - Max 3 files per increment, add PAUSE checkpoints
3. **Update as you go** - Mark TODOs completed in real-time
4. **User sees progress** - TODOs are visible in Cursor UI

## Workflow Steps

**1. Review & Plan:**
- Read `TODO.md`, `docs/architecture.md`, and relevant guides in `docs/`
- Ask if unclear, confirm edge cases

**2. Propose:**
- List files to create/modify/delete
- Identify dependencies, cruft to remove
- Break into small increments (max 3 files each)
- **Create TodoWrite with checkpoints above**

**3. Get Approval:**
- Share plan and TodoWrite structure
- **WAIT for user confirmation before coding**

**4. Implement:**
- Follow TodoWrite checkpoints
- Mark in_progress → completed as you go
- **Delegate bulk edits, multi-file refactors, and test/doc sweeps to subagents** (`Task` tool) — oversee, verify, and keep the main context window clean
- PAUSE after each increment for user testing

**5. Document & Commit:**
- **Never commit or push directly to `main`** — we have collaborators now. Always create a feature branch (e.g. `git checkout -b <branch>`) and open a PR.
- Update `TODO.md` (mark completed, add new tasks)
- Add notable user-facing changes to `CHANGELOG.md` under `## [Unreleased]`
- Update docs, remove cruft
- Commit with a clear, plain-English message

**6. Verify CI (after every push):**
- Run `gh run list --branch <branch> --limit 3` to check workflow status
- If a run is in progress, run `gh run watch` to tail it live
- If a run failed, immediately diagnose the failure with `gh run view <id> --log-failed`
- Fix the issue and push again — do NOT move on to new work until CI is green
- If the fix requires user action (secrets, env vars, external config), flag it clearly

## Red Flags (PAUSE)

- No TodoWrite created for coding task
- No specs exist for feature
- Plan >3 files per increment
- Creating duplicate modules
- Coding before user approval
- Skipping PAUSE checkpoints

## Decision Authority

**Ask first:** New features, `system_` schema changes, architecture, new deps, deleting code

**Full autonomy:** Bug fixes, code style, refactoring (but still create TodoWrite)
