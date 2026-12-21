# How the examples stay runnable

19 December 2026 · CI design and source review

The repo pins versions so you can repeat a run. The [examples workflow](../../.github/workflows/examples.yml) can publish tested updates to examples/verified without changing main. It runs on GitHub Actions with no agent or long-lived token.

## What gets tested?

Pull requests and pushes to main or example development branches run the pinned examples on Node 22 and 24. [Freebase CI](../../.github/workflows/ci.yml) checks the server on Postgres 14 and 17.

On pushes, scheduled runs and manual runs, [the updater](maintain.mjs) also tries newer versions on Node 24. It waits seven days after npm publication and stays within stable Playwright 1.x and the existing embedded-postgres 17 beta line. That waiting period covers only those two direct dependencies.

The updater rebuilds the [example index](examples.json) and npm lockfile in a temporary directory. Duplicate IDs or missing examples stop the update. The proposed versions must install cleanly and pass every browser check. A broken pin can still get a fix because the two test runs report separately.

## When does the branch change?

Every Tuesday at 08:27 UTC, or when you run the workflow manually from the default branch, a separate job checks the exact versions again. It rebuilds the lockfile with install scripts disabled. The whole Git tree must match what passed on Node 24.

Before pushing, the job rechecks the default branch and checks its previous commit subject on the destination branch. It only pushes forward. If a check fails, the last working copy stays available. Open the failed Actions job to see why.

Keep other work off examples/verified. Maintainers still decide when to update main, move to another major version, change an incompatible API or release to production.

## Check the first update

GitHub [runs schedules from the default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). The repo must allow Actions and grant the publishing job write access. Setup leaves repository settings alone.

- After merge, run Freebase examples from the default branch.
- Check that the promote job passed.
- Compare examples/verified with the tested Git tree.
- Check the first Tuesday run.
- Repeat after changing the workflow on the default branch.

Both pinned jobs simulate publication locally, including refusing workflow edits. Only a real push tests GitHub permissions. If GitHub refuses it, check the Actions error and branch rules.

## Run checks from the repo root

| Command | Purpose |
| --- | --- |
| `node examples/lab/maintain.mjs check` | Detect stale generated entries or manifest mismatch |
| `node examples/lab/maintain.mjs repair` | Regenerate the catalog and reconcile the lock with current pins |
| `node examples/lab/maintain.mjs update` | Select eligible versions and regenerate files |
| `node --test examples/lab/maintenance.test.mjs` | Inject drift and prove the guard rejects lost coverage |
| `sh examples/lab/check-promotion.sh` | Simulate first publish, unchanged rerun and advancement in a temporary local Git mirror |
| `sh examples/lab/setup.sh test` | Install from lockfiles and run the full suite |

## How other projects test updates

| Project and primary source | What I took from it |
| --- | --- |
| Next.js [React poller](https://github.com/vercel/next.js/blob/canary/.github/workflows/update_react_poller.yml) and [React update](https://github.com/vercel/next.js/blob/canary/.github/workflows/update_react.yml) | Version detection dispatches a separate workflow that calls a repository-owned sync command. A small lab can check weekly instead of polling every five minutes. |
| Next.js [build and test](https://github.com/vercel/next.js/blob/canary/.github/workflows/build_and_test.yml) | Supersede stale runs and keep testing distinct from version selection. |
| Vite [CI](https://github.com/vitejs/vite/blob/main/.github/workflows/ci.yml) and [ecosystem trigger](https://github.com/vitejs/vite/blob/main/.github/workflows/ecosystem-ci-trigger.yml) | Check multiple Node versions, install the browser explicitly and distinguish downstream compatibility checks from core tests. |
| Playwright [dependency roll](https://github.com/microsoft/playwright/blob/main/.github/workflows/daily-roll-deps.yml) and [Chromium roll](https://github.com/microsoft/playwright/blob/main/.github/workflows/daily-roll-chromium.yml) | Reuse one update destination and keep the browser paired with the tested package. Playwright uses PRs. This implementation avoids a dependency on permission to create PRs. |
| [Renovate automerge](https://docs.renovatebot.com/key-concepts/automerge/) | A reasonable alternative when a repository already has the app and required checks. The lab uses built-in Actions so installing a third-party integration is optional. |

These examples show how teams handle updates. We didn’t compare failure rates. A separate branch keeps updates away from the [image publication workflow](../../.github/workflows/docker-publish.yml). A first move to a new PostgreSQL major or a breaking Freebase API change still needs explicit review.

Research receipt · b2ce48d7 · CI maintenance · 2026-12-19. Sam’s Research SHA-256 be17dc0f4ed5b18a0ccefa91e31eee76b866b496e2ffe4740aeac0a22ffa3eb9. GitHub raw file access filled gaps in indexed web results. Repository links refer to moving branches. The production schedule and write policy require verification after adoption.
