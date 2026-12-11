---
description: "How we plan, build, verify, and ship in Freebase"
alwaysApply: true
---

# Freebase Workflow

## Decision Authority

- **Full autonomy:** Bug fixes, formatting, and refactoring toward cleaner code.
- **Propose first:** New features, architecture changes, `system_` schema changes, new dependencies, deleting code.

## How We Work

- **Plan before coding**
  - Check `TODO.md` and `docs/architecture.md` first.
  - Share a concise plan and wait for approval on non-trivial work.
  - Use `TodoWrite` for multi-step coding tasks; break work into small, testable increments.
  - Delegate bulk edits, refactors, or doc/test sweeps to subagents when helpful.
  - Commit implementation atomically.
- **Branch & GitHub hygiene**
  - Work on a feature branch and open a PR — don't push directly to `main` unless asked.
  - **Never delete anything on GitHub** — only delete local branches; leave remote cleanup to the user.
- **Verify CI after every push**
  - Check `gh run list --branch <branch> --limit 3` and watch/fix any failing run before moving on.

## Before Shipping (Prod-Readiness Sweep)

- **No fake/placeholder code:** everything wired end-to-end.
- **Follow the Backend Patterns:** Every new route goes through the access check and parameterized Kysely queries.
- **Test Everything:** Integration tests against real Postgres cover new backend behavior.
- **Make sure it starts up:** Run `pnpm build`, `pnpm lint`, and `pnpm test`.
- **Document your work:** Update `TODO.md`, `docs/` (and `.env.example` for new env vars), and log notable user-facing changes under `[Unreleased]` in `CHANGELOG.md`.
- **Update SemVer:** (patch / minor / major) and confirm before tagging a release.
