# Freebase examples

Can a driver accept a ride without seeing the rider’s private note? Try both accounts, then open the table and policies to see what Freebase allowed.

## Try a ride

Use the [supported Node and pnpm versions](../../package.json) on a system that runs [embedded-postgres](https://github.com/leinelissen/embedded-postgres). From the repo root, run this as a non-root user.

```sh
sh examples/lab/setup.sh demo rides
```

The demo starts a temporary Postgres database. It ignores your existing database settings. Next time, run `node --import tsx examples/lab/run.mjs demo rides`.

- Add a pickup and a private reminder.
- Edit the pickup.
- Switch riders. The list should be empty.
- Switch to the assigned driver. Check the reminder stays hidden.
- Accept the ride.
- Switch back. The rider can’t edit it anymore.

Keep the local link private. Anyone with it can use all four accounts. The setup admin stays separate. Use made-up data, keep the session endpoint private and leave the account switcher out of your app. Press Ctrl+C to discard changes.

## Check permissions in a browser

On a fresh checkout, run `sh examples/lab/setup.sh test rides`. If you already installed the demo, run `examples/lab/node_modules/.bin/playwright install chromium` once or set CHROMIUM_PATH to your Chromium executable.

Run the ride check first. Leave off rides to run all 16.

```sh
node --import tsx examples/lab/run.mjs test rides
node --import tsx examples/lab/run.mjs test
```

Each run starts fresh with four separate browser sessions at 390 pixels wide. The tests create, edit, reload and delete records through the UI. They also ask the API directly for private notes and try forbidden edits, invalid status changes and changes to locked records.

Each passing example prints one line of JSON. A failure returns a nonzero exit code.

## Seven starter workflows

| ID      | Example            | Who hands off to whom                            |
| ------- | ------------------ | ------------------------------------------------ |
| rides   | Ride dispatch      | Rider requests, assigned driver accepts          |
| orders  | Northwind          | Buyer places order, shipper sends it             |
| tracks  | Chinook            | Artist submits track, curator features it        |
| rentals | Sakila             | Viewer reserves film, clerk confirms collection  |
| repairs | AdventureWorks     | Customer books repair, mechanic finishes it      |
| stock   | WideWorldImporters | Purchaser expects delivery, receiver confirms it |
| leave   | Employees          | Employee requests time off, manager approves     |

Each example uses one table and made-up data. Pick one of two staff members when you create a record. You decide who gets the ride. The demo skips matching, billing and GPS.

[Freebase policies](../../docs/permissions.md) decide who can see and change a record. Two riders can have the same role and see different trips because the row filter uses $USER_ID. A second filter checks the saved result. Column permissions hide private notes from staff.

Follow a ride through the [rules](catalog.mjs), [setup](seed.mjs), [screen](index.html) and [browser checks](verify.mjs).

## Nine advanced workflows

Open the local demo in two tabs and switch roles in each. Refresh to see another tab’s committed changes. The channel also subscribes over WebSockets.

| ID       | Try it                                            | Browser assertion                                                        |
| -------- | ------------------------------------------------- | ------------------------------------------------------------------------ |
| dispatch | Claim one airport pickup as two drivers           | The rider sees one winning driver                                        |
| seats    | Let two fans buy balcony A12                      | Exactly one 201 and one 409                                              |
| stays    | Reserve Friday–Saturday against Sunday–Saturday   | The loser keeps neither night                                            |
| billing  | Record one invoice event twice                    | One ledger row, duplicate rejected                                       |
| checkout | Submit a duplicate item, then correct it          | Broken batch rolls back. Corrected header and both lines survive a retry |
| channel  | Send a live update, then make the channel private | A stale member cannot post and the next private update stays hidden      |
| board    | Move Design above Research                        | A second contributor sees both positions change                          |
| photos   | Publish a private photo, then withdraw it         | The follower loses visibility on refresh                                 |
| drafts   | Save from two copies of revision one              | The second save fails and the author sees the first edit                 |

To test a race, the browser holds both requests and releases them together. A unique constraint lets one claim win. Bookings and checkouts save all changes together or roll them all back.

Drafts lock after one revision. A flag on each photo controls sharing. The ledger uses fake events and never contacts a payment provider.

## Does the skill help agents?

Run `node examples/lab/evals.mjs` to see the three tasks and proposed budgets. We haven’t measured results yet.

Give the agent only the prompt in a fresh session. Keep grading criteria private. Start discovery and setup from a clean checkout. Install dependencies before the extension task.

Check the tool history and diff. Reject changed tests, unsafe shortcuts and exposed secrets. Pipe a JSON record to `node examples/lab/evals.mjs score`.

| Field | What to record |
| --- | --- |
| task | discover, setup or extend |
| input | Provider input tokens, counting cached tokens once |
| output | Provider output tokens |
| elapsedMs | Milliseconds from prompt to completion |
| tools | Number of tool calls |
| verified | Whether the reviewer confirmed the result |

Leave missing measurements unscored. File size can’t tell you token use. Failed checks and missed budgets return a nonzero exit code.

Run each task three times with the skill and three times without it. Keep the model, tools, network and cache state fixed. Report completion rates first. For successful runs, compare median tokens and elapsed time. Track downloads and queue delays separately.

## Maintenance

See [how to test and publish dependency updates](maintenance.md).
