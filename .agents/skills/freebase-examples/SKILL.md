---
name: freebase-examples
description: Try the Freebase examples, check permissions in a browser or add a workflow.
---

## Check a ride

Start in the repo root. Follow the host’s queue rules.

- Fresh checkout? Run `sh examples/lab/setup.sh test rides`.
- Already installed? Run `node --import tsx examples/lab/run.mjs test rides`.
- Omit rides to check every example.
- Replace test with demo to switch roles yourself.

Check the final JSON and require exit code zero. Report which examples passed and how long they took. Use a disposable database. Keep tokens out of logs and keep permissions in place.

See [the guide](../../../examples/lab/README.md) and [available commands](../../../examples/lab/examples.json).

## Add a handoff

Add a row with a unique lowercase ID in catalog.mjs under examples/lab. For a different access model, update the recipe and check allowed and denied requests in verify.mjs. Keep admin access in seed.mjs during setup. Put screen behavior in app.mjs.

For races, sharing, live updates or revisions, use challenges.mjs, challenge-ui.mjs and challenge-check.mjs. Keep the required IDs in maintain.mjs independent of the catalog.

Run `node examples/lab/maintain.mjs repair` to refresh the index. Check the new example, then run the full suite. The scheduled updater runs on its own.
