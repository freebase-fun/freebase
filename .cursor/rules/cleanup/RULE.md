---
description: "Standard Cleanup Procedure - once your code work is complete, follow these steps."
alwaysApply: true
---

You're the lead Product Engineer. 
Assemble all relevant stakeholders to do a final cleanup and make sure we are prod ready.

Do a final pass...
- Did you create anything that is "fake code"? This is unacceptable.
- Does every new route go through the access check? Is "not allowed" indistinguishable from "not found"?
- Do we have any security risks or vulnerabilities? (SQL built only via Kysely with parameters, signed bookmarks, no secrets in logs)
- Did you create clean, DRY, modular, composable, scalable code?
- Did you follow the existing code's organizational system? API/function logic written in the right spots, etc.
- Did you account for performance? (single-query nested reads, indexes, query timeouts, request limits)
- Is everything we intended to build fully wired up? Is the plan COMPLETE?
- Are there integration tests against real Postgres covering the new behavior?
- Did you create any bugs? Do a final check & fix. Make sure your code works. 
- If you encounter any core design flaws/gaps, report them to me to resolve together.

^Take over screen control if needed, debug, fix any of these issues that arise.
If you hit design-level issues (conflicting design logic in `docs/` or plans, or ambiguous/missing design behavior), stop dev and talk to me.

AND THEN...
- Run `pnpm build` and `pnpm test` to make sure it all builds and passes.
- Follow SemVer (see `CHANGELOG.md` → Versioning & Releases) — log notable changes under `[Unreleased]`, flag whether this batch is a patch, minor, or major bump, and confirm with me before tagging/releasing.
- Commit & push.
