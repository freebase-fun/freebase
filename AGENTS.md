# Working on Freebase

Before you plan or edit, read every RULE.md under .cursor/rules, including nested folders. Check for new rules each time. Follow alwaysApply rules throughout the task and match scoped rules to the files you touch.

- [Communication](.cursor/rules/communication/RULE.md) covers everything people read, including PRs.
- [Steering](.cursor/rules/steering/RULE.md) explains which decisions to preserve.
- [Workflow](.cursor/rules/workflow/RULE.md) covers planning, approvals, checks and shipping.
- [Design](.cursor/rules/design/RULE.md) covers UI work and required design references.

Read AGENTS.local.md at the repo root next if present. If only agents.local.md exists, read that file instead. Use it for local setup and checks. Keep it private. Flag conflicts with shared rules before proceeding.

## Check the work together

The lead agent starts reviewers. Give each reviewer the task, the changed files and a separate question. Ask each to read these instructions and the same rules. Reviewers report to the lead without starting more agents.

- Have one reviewer check the writing and user experience.
- Have another check architecture, workflow and applicable design rules.

Ask for missed rules, file locations and evidence from checks. If delegation is unavailable, run both reviews yourself and say so.

Resolve findings, run the required checks and review the final diff. Report what changed, why it matters and any checks still pending.
