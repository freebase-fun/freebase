# Local development pain points in backend-as-a-service tools

2026-12-01

> Sam Carlton directed and reviewed this research, done with AI (OpenAI Codex agent, Sol). Verify it before relying on it.
>
> We wrote this on 2026-12-01 against commit `0d8a798`. The project was still called BaaS / Backend-in-a-Box, now Freebase. Since then, the repo has gained `seed:mvp`, `seed:wipe` and a dev-to-prod spec. Read “BaaS” as Freebase and check the starting point below against today's code.

Developers need to start the backend, load familiar data, sign in as the right person and reproduce a bug on another machine. The biggest obstacles are getting everything running, figuring out what state the tools saved and catching differences between local and production behavior.

**Try PGlite for everyday development without Docker. Keep real Postgres in GitHub CI.** Run the same sample data and auth checks on both. Let developers remove demo rows safely and sign in as test users through the app's normal login flow.

| Daily job                  | Where developers get stuck                                                                                             | What BaaS should do                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Start, edit and inspect    | Native binaries need downloads and available ports. Docker adds image pulls and service health checks. [C01][] [S01][] | Start with one command. Show where data and logs live.          |
| Test a change              | Emulators and embedded databases can miss production behavior. [F02][] [E06][]                                         | Use PGlite while editing. Check releases against real Postgres. |
| Recreate data and identity | A reset can erase scratch data. A simulated identity can skip login logic. [S17][] [IU27841][]                         | Load known data, remove only its rows and sign in normally.     |

## Starting point in BaaS

At the commit reviewed, BaaS ran one Node server against Postgres 14+. The quickstart used Postgres 16 in Compose. The dev script watched server code for changes.

On startup, the server loaded environment settings and initialized its own `system_*` tables. The database client used `pg.Pool` and Kysely, with statement timeouts scoped to each transaction. [README](../../README.md) · [Quickstart](../quickstart.md) · [CLI](../../packages/server/src/cli.ts) · [Database client](../../packages/server/src/db/database-client.ts)

GitHub Actions already ran Postgres 14 and 17 in service containers. The Postgres 17 job also built the BaaS image. Build Docker mode on that setup.

**Give the integration runner a disposable database.** It accepts `TEST_DATABASE_URL` and resets the entire `public` schema at that URL. [CI workflow](../../.github/workflows/ci.yml) · [Test runner](../../testing/postgres/src/index.ts)

The server checked live roles and policies for REST, MCP and WebSockets. BaaS already had an API explorer and schema reload. The browser admin UI, version-controlled config exports and upgrades to managed system tables were still on the roadmap. [Architecture](../architecture.md) · [Auth](../auth.md) · [TODO](../../TODO.md)

## Convex

### Getting started and working offline

`npx convex dev` can start an anonymous local deployment without signing in. On a fresh install, the CLI downloads the native backend and runs it as a child process. It watches files, checks types, regenerates bindings and pushes changes.

Closing the parent process stops the backend and clears its logs. Since CLI 1.32, new deployments keep state in the project's `.convex` directory. Existing deployments keep their old location. The earlier single-command guide describes the old home-directory setup. [C01][] [C02][] [C03][] [C04][] [C05][] [C21][]

**The first run can still need internet access.** The changelog records fixes for GitHub download rate limits and inconsistent code-generation order on Windows.

Developers also reported problems with several setups.

- An older CLI had undocumented Node requirements.
- Windows ARM64 builds caused trouble.
- A pinned backend still tried fetching the latest release.

A maintainer fixed an offline failure by reusing the cached binary the CLI had already selected. They called out fresh installs and new projects separately. Reports of telemetry and activity pings are another reason to test cached startup with networking disabled. [IC153][] [IC638][] [IC672][] [IC635][] [IJ73][] [C24][] [IJ131][] [C05][]

### Running multiple projects

Predictable local ports drew the most reactions in the backend issue title search. Other reports covered automatic `.env.local` edits, one-shot commands that kept running after startup and the address the backend listened on.

CLI 1.40 removed the confusing `--local` and `--cloud` flags. Developers now select a deployment explicitly. In 1.41, anonymous deployments got separate dashboard servers so the dashboard wouldn't connect to the wrong backend. [IC288][] [IJ93][] [IJ195][] [IC200][] [C05][]

### Startup time and resource use

One Linux developer used CLI 1.43 and a September 2026 backend binary. Their first schema push included many indexes and a search index. It usually took 3–10 seconds but sometimes took 30–90 seconds.

Another developer found abandoned executor directories of roughly 75–100 MB each. A commenter saw orphaned processes on macOS. Separate reports described timeouts during schema evaluation and execution.

The versions and triggers varied. These reports don't establish typical startup time or memory use. [IC586][] [IC580][] [IC578][] [IC611][] [IC608][]

### Testing permissions and login

The local binary runs more of the real backend than `convex-test`, including backend limits. The mock lets tests control time and supply an identity through `withIdentity`.

That works well for permission checks. Testing token verification, redirects and session state still takes a real login.

Local Node actions use the installed Node version and can access the host filesystem. Provider callbacks need a reachable endpoint because the local backend lacks the cloud service's inbound routing.

CI can run the project's test script or provision a deployment. The local runner has tradeoffs around scheduling and how consistently tests reproduce the same results. [C01][] [C06][] [C07][] [C12][] [C22][] [C23][]

### Data, logs and upgrades

Convex imports CSV, JSONL and ZIP files. Replacing a table with empty JSONL clears it. A ZIP fixture can preserve IDs and relationships when the formats inside support them.

Developers declare schema changes in TypeScript. They still write application migrations to transform existing data.

You can follow function logs and match them by request ID. The dashboard keeps a short history, and browsers differ in how they handle access to the local dashboard.

Before CLI 1.45, upgrades exported and reimported a snapshot. Larger local datasets meant more waiting and prompts. Version 1.45 added in-place upgrades. [C04][] [C05][] [C08][] [C09][] [C16][] [C17][] [C01][]

### Hosting costs and moving away

Cloud plans limit previews and usage. The local guide warns that calls to a linked cloud AI Gateway are billable even when the function runs locally.

Self-hosters keep the Convex programming model and take responsibility for several things.

- Storage and backups
- Admin keys
- Coordinated backend and dashboard upgrades

A dashboard HTTP 500 report and separate SQLite runtime reports illustrate the different parts operators may need to troubleshoot. [C01][] [C14][] [C15][] [C18][] [C19][] [IC553][] [IC495][]

Convex's own migration demo shows what moving to Postgres can involve. It rewrites queries, mutations, actions, subscriptions and transaction boundaries. That's a vendor walkthrough. One developer on Hacker News (HN) said the size of the app rewrite kept them from adopting Convex in the first place. [M04][] [HN41260776][]

## Supabase

### Getting the stack ready

Installing the CLI through npm requires Node 20+. The default `supabase start` workflow also needs a Docker-compatible runtime. The first run pulls service images and tooling.

The CLI reference recommends at least **7 GB of RAM** for all services. Developers can leave out services they don't use.

The stack includes local Studio and email capture. Edge Functions support hot reload and a V8 inspector. A container calling back to the host may need a different hostname.

Cached services can work offline. Check each operation separately, especially type generation, image pulls, OAuth and optional services. [S01][] [S08][] [S24][] [IS265][] [IS3546][] [S32][]

### Running without Docker

The experimental `stack` workflow arrived in CLI 2.119.0 and remains opt-in in v3. On supported Linux systems and Apple silicon Macs, native mode downloads verified archives and runs each service as a host process. Windows and Intel Macs still need a container runtime.

Postgres starts first. Other services can start on demand. Native mode still needs an initial download, and its processes share the host's file locks and process table. It keeps its data separate from the standard Docker setup.

The docs recommend containers for developers running several local projects. Early reports describe a failed Functions restart and gateway keep-alive problems in local development and CI. [S33][] [S34][] [S35][] [S36][] [IS7009][] [IS6975][]

| Reported failure                                                  | What happened and what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Storage migration blocked startup** (41 reactions, 21 comments) | Linking a project could leave Storage migration state the local image couldn't read. A reporter confirmed the fix in CLI 2.62.10. A maintainer said image versions 15.8.1.095 and 17.4.1.038 fixed a separate, related Postgres image regression. [IS4466][] [RLS01][] [IS3632][]                                                                                                                                                                                                     |
| **Docker or service health errors hid the cause**                 | The Podman support request took two years to close. A dedicated PR addressed health checks. Other reports covered Vector health failures and missing CI packages during an upgrade. One connection bug behaved differently with `--debug`. [IS265][] [PRS2359][] [IS2588][] [IS5257][] [IS4142][]                                                                                                                                                                                     |
| **CI depended on platform schemas and CLI versions**              | An upgrade exposed assumptions about `pgsodium`. In 2.106.0, type generation demanded a cloud token even for local databases or explicit URLs. A maintainer linked a patch and suggested pinning 2.105.0 until it shipped. Current docs cover local and GitHub Actions type generation. [IS3358][] [IS5551][] [PRS5553][] [S07][] [S09][]                                                                                                                                             |
| **Studio behaved differently across environments**                | Local log views returned 500/502 in reported versions. A documented solution for local and self-hosted SQL snippets took from October 2023 to January 2026 (49 reactions, 74 comments). An auth-hook impersonation report showed why inspecting user metadata in Studio misses claims issued at login. A reporter confirmed a user-deletion fix in CLI 2.15.8. Someone later reported the same symptom. [IU18891][] [IU33549][] [IU17941][] [S29][] [IU27841][] [IU32901][] [RLS03][] |

### Testing login

Mailpit catches local login and password reset emails. Test phone numbers can use fixed codes. Email confirmation defaults differ between local and hosted environments.

The workflow guide distinguishes seeded records from users who can sign in. It recommends creating those users through the Auth admin API or Studio.

Run at least one real login with the expected claims, callback URL and role. [S30][] [S31][] [S08][] [IU27841][]

### Keeping schema changes reproducible

Teams can capture edits made in Studio or generate migrations from declared schema files. The two workflows start from different inputs. Direct edits in the remote dashboard can bypass migration history entirely.

A `db diff` thread ran from January 2023 to January 2026 and drew 28 reactions. The old engine omitted a view's `security_invoker` option. One commenter said the problem drove them away.

A maintainer suggested pg-delta, and a user verified it handled that case. Current guides use pg-delta by default and document a separate command for syncing declared schemas. Older CLI reports also covered missing grants and repeated diffs for views with joins.

Review the generated SQL. Replay it against a clean database and check that permissions and queries still behave as expected. [S02][] [S04][] [S19][] [IS792][] [IS4027][] [IS4068][] [RLS02][] [S25][]

### Resetting data

Supabase rebuilds the database, applies migrations and runs seed files in the configured order. A local reset can wipe out scratch rows. Recreating a preview can also erase changes made while testing.

Older reports covered several problems with seeds.

- Triggers fired and generated duplicate keys.
- CLI SQL seeding ran into trouble with `COPY`.
- The branch executor added an extra `supabase/` prefix.

The request for a schema-specific reset points to a useful BaaS feature. Developers should be able to remove demo rows and keep their working database. [S03][] [S17][] [S06][] [IS184][] [IS2636][] [IS1420][] [IS4793][] [IS2626][]

### Choosing a target and managing branches

Older reports describe unclear project links, a destructive prompt that defaulted to yes and accidental production write risks.

CLI v3 defaults database commands to the local stack when they support local use. Those commands require an explicit remote target. Hosted write confirmations default to No. Hosted-only commands can still select the linked project. [IS4637][] [IS3910][] [IS1875][] [S18][] [S35][]

Hosted branches start without data unless someone explicitly populates them. They can fall behind after another branch merges. Permissions can also differ on a new branch if nobody recorded the grants in a migration.

Closing a PR can tear down its preview. Persistent environments have a different lifetime. [S05][] [S06][] [S26][] [IS3551][]

Dedicated project compute accrues charges while running. Branch compute appears separately on the bill. The pricing page says free projects pause after a week of inactivity.

A solo developer on HN reported HTTP 402 errors across their app after exceeding the free egress allowance. A GitHub request for a cheaper paid tier drew considerable interest. [S21][] [S22][] [S23][] [S14][] [IU4792][] [HN47846253][]

### Self-hosting and moving away

Self-hosted Studio manages one project. Many settings live in environment variables. Operators handle upgrades, secrets, backups and restores. The published Compose setup needs extra configuration for logs and analytics.

Users reported gaps in the self-hosting docs and trouble setting up storage. Supabase's restore guides cover customizations to managed schemas and handling encryption keys. [S11][] [S12][] [S16][] [S20][] [IU12963][] [IU16857][]

Several developers described what took work beyond moving the rows.

- fuyu.gg found Postgres easier to move than Auth.
  - They also had to rewrite app calls. [M01][]
- Tabhive started with a direct SQL connection.
  - They later moved to PlanetScale and Better Auth. [M02][]
- Jesse Peplinski moved to Convex in stages.
  - Browser smoke tests caught OAuth and waitlist regressions. [M03][]
- Yves moved Supabase hosting while leaving Firebase Auth.
  - That required SMTP setup and new email templates. [M05][]

## Directus

### Startup, persistence and watch mode

The Docker quickstart starts Studio and the API together. Pin the image and mount the database, uploads and extensions so they survive restarts. Environment variables can provision the first admin for automated setups.

Developers reported several startup failures.

- A container started before Postgres was ready.
- SQLite bindings went missing after 11.5.0.
- PM2 kept restarting Directus in 11.10.1.
  - The 11.10.2 release addresses that loop.

Editing extensions involves both a bundle watcher and Directus's reload mechanism. Windows bind mounts may need polling. The docs also flag an incompatibility between auto-reload and external extension storage. [D01][] [D07][] [D16][] [D17][] [ID20542][] [ID24727][] [ID25673][] [D12][] [ID18721][] [ID20169][] [ID20380][]

### Moving schema, config and content

The schema API snapshots collections, fields and relations. It checks version and database compatibility and uses a hash of the target to detect stale diffs. Custom migrations that populate data depend on the order of schema changes.

The newer Environment Sync workflow saves schema and config in Git, previews the changes and tracks how IDs map across instances. App content still moves separately.

A snapshot bug made existing tables look new to Directus. More than a year later, users combining their own SQL migrations with Directus reported being stuck on 11.9.3. Another thread traced a permission error to stale metadata after applying a snapshot. [D04][] [D13][] [D14][] [D15][] [ID25760][] [ID17117][] [ID20428][] [ID6359][]

### Upgrades and licensing

Directus 12 began enforcing licenses immediately on new instances. Upgrades got a 30-day grace period. The release notes list SSO and custom access rules among the affected features.

One developer on 12.1.1 hit a collection cap in the CLI even though Studio showed an active license. That affected CI.

An HN commenter who'd run Directus in healthcare said an earlier license change drove them away. Another practitioner switched to Django after struggling with auth integration. Both gave firsthand reasons for leaving, with little detail on the work involved. [D11][] [ID27833][] [HN43150116][] [HN32067627][]

## Other tools

### Firebase Emulator Suite

Some emulators use Java. CLI v15 requires Java 21 even though the general setup guide still lists 11+. Developers need to cache downloaded emulators and can run into port and shutdown failures.

Firestore's emulator skips compound index enforcement and some production limits. With a real project ID, calls to services you forgot to emulate can reach the hosted project.

The auth emulator can seed users and simulate login flows. It issues unsigned tokens and skips production rate limits. [F01][] [F02][] [F03][] [F06][] [F07][] [IF2027][] [IF2379][] [IF3578][]

**For BaaS, default to a disposable target.** Document exactly what local tests cover. Follow Firebase's `emulators:exec` pattern so CI starts the services, runs tests and shuts everything down.

#### What shipped and what's still missing

Firebase shipped an auth emulator after a request drew 193 reactions. It also added export on exit.

Several requests remained open at the time of this review.

- Firestore indexes, over six years old (146 reactions)
- Scheduled functions (141 reactions)
- Signed URLs in the Storage emulator

The auth emulator offers a UI, programmatic user creation and local provider flows. Developers can import and export data snapshots between runs. The Functions emulator has local logs and a shell. The rules test SDK can supply identities and clear data.

The author of a competing emulator reported hitting the JVM memory limit on large local datasets. That's firsthand experience. The author's reported speedups haven't been compared on BaaS workloads. [IF1677][] [IF2224][] [IF2027][] [IF2034][] [IF3400][] [F01][] [F03][] [F04][] [F05][] [F07][] [F08][] [HN50378643][]

#### Leaving Firebase

Traba says increasingly relational queries and per-operation costs prompted a gradual move from Firestore to Postgres.

Another developer rewrote the parts using Firestore and Functions but kept Firebase Auth so existing users could keep signing in. Both accounts describe firsthand migrations. Effort and cost depend on the data model and deployment. [M08][] [M09][]

### PocketBase

Extract the native binary and run `serve`. SQLite data lives in `pb_data`. Migrations and hooks live separately. The server includes an admin dashboard.

A CSV/JSON import request drew 91 reactions over two years and closed as out of scope. A backup request highlighted what copying `pb_data` leaves out. Developers still need a way to reconstruct the app code.

Before 1.0, upgrades can require changes to application and auth code. The 0.23 migration illustrates both. One HN user said nullable-column behavior prompted a switch to TrailBase. [P01][] [P02][] [P03][] [P04][] [P05][] [P06][] [IP48][] [IP7460][] [HN46075320][]

**For BaaS, keep startup to one command.** Show the data directory, make imports repeatable and spell out upgrade steps.

### Appwrite

Full self-hosting requires Docker Compose. The installer recommends at least two CPU cores, 4 GB of RAM and 2 GB of swap. It offers a browser setup wizard.

Developers wanted to test edits without redeploying each time. In 2024, the CLI added local function watching and execution. That workflow still needs Docker, setup and login.

The guide says local function runs skip permissions, events, cron and timeouts. On that path, `--user-id` generates headers for an existing user.

A request for reproducible projects led to config pull and push support. The required upgrade steps and migrations depend on the starting version. [A01][] [A02][] [A04][] [A06][] [A10][] [A11][] [A12][] [A14][] [IA5425][] [IA3449][] [IA547][]

**For BaaS, make startup easy to automate.** Run a signed-in smoke test against the real server from start to finish.

### Neon

Neon Local runs a Docker proxy to a cloud database. A branch can inherit real data. For previews, use a schema-only branch or choose a parent with safe data.

Creating a branch for every PR can exhaust concurrent compute capacity. Scale-to-zero adds a wake-up step. Logical replication can keep compute running.

Branch and restore-history limits affect cost. The free plan docs say some exhausted quotas also block connections needed to export data. [N01][] [N02][] [N03][] [N04][] [N05][] [N08][]

**For BaaS, offer cloud branches as an extra check.** Everyday development and basic exports should work without cloud credentials or available quota.

### Nhost

`nhost up` starts Postgres, Hasura, Auth, storage, functions and mail capture in Docker. The CLI can give each Git branch its own volumes. When seeds run depends on whether it's the first startup and whether you pass `--apply-seeds`.

An older report described inconsistent metadata after a fresh local setup. Separate reports in late 2026 covered three more problems.

- Failed migrations or seeds returned successful exit codes.
- Generated seeds included psql directives the loader couldn't read.
- Metadata export hung.

The cloud workflow docs warn that direct remote console edits escape local tracking. [H01][] [H06][] [H07][] [H08][] [H09][] [IH5182][] [IH5336][] [IH5382][]

**For BaaS, verify that failed setup returns an error.** Load generated seeds through the actual loader and show which config took effect.

### Hasura GraphQL Engine v2

Schema SQL, Hasura metadata and seed files live separately. A container entrypoint can apply migrations and metadata automatically.

A long-running request for automatic seeding raised a restart problem. Seeds don't track whether they've already run, so a retry can apply them again.

The v3 CLI-migrations image has a setting to reject inconsistent metadata. One Console bug made those inconsistencies hard to diagnose. [G01][] [G05][] [G06][] [G07][] [G08][] [IG2431][] [IG7914][] [IG7328][]

**For BaaS, show which step failed.** Replay schema, policies and config from a fresh checkout before claiming local and production behavior match.

### Xata

Copy-on-write branches reduce the wait for a useful dataset. Anonymization helps keep private data out of development. Xata's open-source deployment needs more infrastructure than a local Postgres process.

Developers reported contention when creating branches in the same project and problems with fixed locale defaults.

In the launch discussion on HN, a former user said Lite pricing was hard to estimate and described moving their app to Prisma's Postgres hosting. Xata announced it joined ClickHouse. Check current hosting terms separately from legacy product terms. [X01][] [X02][] [X04][] [IX17][] [IX8][] [HN44016289][]

**For BaaS, keep the starter data self-contained.** Plan exports around Postgres and the behavior the app needs, even when a provider offers fast branching.

### Prisma

`prisma dev` embeds PGlite and provides a TCP URL. The docs describe how a stale lock can block startup after a crash.

Migrate dev replays migration history in a shadow database to detect drift. That requires extra privileges or a separate database URL.

Prisma 7 requires explicit seeding and generation steps that older workflows ran automatically. Build caches can leave developers with a stale generated client.

The Prisma repo also documents missing PGlite assets in bundles and a hang specific to the Cloudflare Worker socket path. [R01][] [R02][] [R03][] [R04][] [R05][] [R06][] [R08][] [R09][]

**For BaaS, show what the dev command starts and where it stores data.** Have CI check that generated files match the migrated schema.

## PGlite and the Postgres boundary

### What PGlite supports

PGlite runs Postgres compiled to WebAssembly in Node. It can keep data in memory or on disk. Its socket package speaks the Postgres wire protocol, so existing tools can connect.

The socket package shares one underlying connection across clients. The docs list a default limit of one client and no SSL support.

One `pg-pool` report described overlapping query batches and a stalled queue. Another raised concerns about copying buffers for large messages. The changelog records fixes for forwarding port zero, freeing broken connection slots and handling some JDBC startup behavior.

Available extensions depend on the WebAssembly build. PostGIS drew sustained interest, and other extension requests remain open. An older major-upgrade report shows why a snapshot of a PGlite data directory needs a compatible engine version. [E01][] [E02][] [E03][] [E05][] [E06][] [E07][] [E08][] [E10][] [IE1046][] [IE1192][] [IE1181][] [IE708][] [IE11][] [IE381][] [IE289][]

### What to try in BaaS

Start with a pinned version of the socket package. BaaS already uses `pg.Pool` and Kysely, so we can test the existing database client first.

Check the behavior BaaS depends on.

- Map driver errors correctly.
- Parse large integers and timestamps.
- Enforce statement timeouts and roll back failed transactions.
- Read the schema and refresh it after DDL.
- Run background jobs alongside incoming requests.
- Check application writes and the events they trigger.
- Check SQL imports that bypass application hooks.

BaaS queues use `FOR UPDATE SKIP LOCKED`. WebSockets send updates after commits. An embedded setup that runs queries one at a time can pass application tests while missing bugs that need two database sessions.

If the socket protocol fails under the real BaaS workload, try a small in-process adapter against the same tests. Keep external Postgres available for unsupported extensions, connection behavior and load testing. [Database client](../../packages/server/src/db/database-client.ts) · [Architecture](../architecture.md) · [E06][] [IE1046][] [HN41224689][] [HN46146133][]

### What to measure

Supabase and Appwrite publish capacity guidance for their documented installs. Convex and Firebase reports describe specific regressions or workloads.

PocketBase's single binary and PGlite's embedded engine remove setup steps. The available evidence doesn't tell us which starts fastest, responds quickest to edits or uses the least memory. [S24][] [A02][] [IC586][] [IC580][] [HN50378643][] [P01][] [E01][]

Use identical data and publish the hardware and software versions. Measure each step separately.

- Clean install
- Cold startup
- Cached startup with networking disabled
- Warm restart
- Time to first authenticated query
- Time from an edit to a ready server
- Idle and peak resident memory (RSS)
- Disk use after repeated stops
- Two worktrees running side by side

## Evidence and access

### How to read the findings

**Confirmed** means the behavior appears in documentation, versioned code or release notes. **Reported** means a maintainer or practitioner observed it. A closed issue may reflect a workaround or an automated stale-issue closure.

The ranking and recommendations are judgments about this repo.

### How we searched

We ranked GitHub issues by reactions within each repository and topic search. We then used `gh` to check issue descriptions, comments, dates and linked fixes.

We opened HN threads and comments through Algolia search and item endpoints. We fetched official docs and firsthand developer write-ups directly.

Reaction counts are snapshots of selected issues. They can't tell us how common a problem is across projects. We read the local repo and public reports. We didn't run a comparative runtime benchmark.

### What still needs checking

- Run a pinned PGlite build on each supported OS.
- Test login in the future local Admin UI.
- Test real Google and GitHub callbacks separately.
- Check a pinned Pagila revision for compatibility and load time.

The strongest concrete example we found of leaving the Convex runtime was the vendor's walkthrough.

### Sources Sam can check separately

This machine's access constraints excluded Reddit, Stack Exchange and Wayback.

The [Directus HN licensing discussion][HN43150116] links to a historical [Directus pricing snapshot](https://web.archive.org/web/20220619075129/https://directus.io/pricing/self-hosted). We couldn't read the snapshot, so the historical price claim remains unverified.

The old [Directus CLI route](https://directus.io/docs/guides/cli) returned 404. The current migration and sync guides provided replacement evidence.

The [new PocketBase repository homepage](https://ganigeorgiev.com/pocketbase) returned no readable text in the headless browser. We could still read the PocketBase docs and the maintainer's GitHub notice. [IP7872][]

### Research record

Run `mq2-q0799-a1` · Technical product and developer workflow comparison · 2026-12-01

Sam's Research skill SHA-256 `be17dc0f4ed5b18a0ccefa91e31eee76b866b496e2ffe4740aeac0a22ffa3eb9`

## Fixture and rollout choices

### Choosing sample data

Start with a small, pinned Pagila dataset. If getting its schema to work on both engines takes too many changes, try a PostgreSQL port of Northwind. It offers a smaller workflow with orders, products and customers.

Check the source and license terms for the exact revision. AdventureWorks ships as a SQL Server sample and would need a port. TPC-H models an analytical workload. Save it for optional performance tests.

Before choosing, load each candidate into clean databases on both engines. Use BaaS's actual schema reader, a representative nested query and two seeded users. [T02][] [T03][] [T04][] [T05][]

### When to change course

**If PGlite can't preserve transaction behavior**, ship the Postgres development and CI setup first. Keep embedded mode experimental until the adapter passes tests with ordinary requests and background jobs running together.

**If Pagila needs too many engine-specific changes**, use the smaller fixture.

**If the frontend can't finish a normal login callback**, ship headless user creation and standard sign-in first. Add `--open` once the app can handle the callback.

## Ranked pitfalls for BaaS

Preventing data loss and catching misleading test results matter more than saving a few minutes. Within those priorities, fix problems developers hit on routine edits and fresh CI runs first.

The checks below are proposed acceptance criteria.

### 1. Deleting the wrong data

**The wipe-seed-data command should remove only rows the fixture owns.**

Allow cleanup only in a local database owned by the workspace or a disposable CI database marked by the runner. Verify ownership before doing anything else.

Preview what will change.

- Show the database name and fixture revision.
- Show how many rows would be deleted.
- Offer a dry run.

Track the rows and relationships each fixture creates. Delete them in dependency order within one transaction. Running cleanup again should report zero changes.

Preserve the schema, unrelated rows, users and developer edits. If someone edited a fixture row or added a dependent row that blocks cleanup, explain the conflict and stop before deleting anything.

Keep a full database rebuild as a separate operation. [IS1875][] [IS2626][] [S17][] [C08][]

### 2. Passing locally and failing on real Postgres

**Run the same application tests in PGlite and Docker-based GitHub CI.** Keep the existing Postgres 14 and 17 matrix.

Use the Actions service already in the workflow or the integration runner's existing database setup. Wait for migrations, seeding and health checks to finish before testing.

Cover the differences most likely to matter.

- Concurrent requests and database locks
- Transaction rollback and cancellation
- Extension and major-version differences
- REST, MCP and WebSocket permissions under concurrent requests

Base CI should need neither browser prompts nor cloud credentials. A failed SQL file should produce a nonzero exit and a log that identifies the failure. [IE1046][] [F02][] [IH5182][] [R02][]

### 3. Simulating an identity and missing the login bug

**The create-test-user command should let developers sign in normally.**

Create or reuse a named local human account through the existing user and role workflow. Default to a non-admin role. Include examples for a customer and a support user.

Make `--open` optional. Reuse BaaS's magic-link flow or a similar short-lived, single-use local callback. Let the app's normal login code issue the session.

- Restrict the callback to the selected loopback app.
- Consume it with a POST request.
- Keep access and refresh tokens out of URLs.
- Keep both tokens out of logs and terminal output.
- Support normal sign-in without opening a browser.

Verify the full flow.

- Two users see different rows according to their permissions.
- The callback works only once.
- The same login exercises token refresh and session revocation.
- WebSockets enforce the signed-in user's policies.

Test external OAuth/OIDC, SMTP delivery and callback reachability separately in explicit integration tests. [BaaS auth](../auth.md) · [IU27841][] [F03][] [A10][] [M03][]

### 4. Seeding a demo that proves very little

**The seed command should load a small, repeatable relational dataset.**

Start with a curated **Pagila** fixture. Pin its revision, keep the schema readable and use predictable keys.

- Include customers, inventory, rentals and payments.
- Create two users with different BaaS roles.
- Restrict access to at least one row.
- Include a query that crosses tables.

Keep schema setup separate from demo rows. Check the upstream license, required extensions, partition behavior and loader directives.

Run the same import in PGlite and the oldest supported Postgres. Verify sequences, foreign keys, restarts, repeat loads and rollback after a failure halfway through.

Spell out which events fire and whether seeding sends email or calls external webhooks. [T02][] [S03][] [IS2636][] [IS1420][] [IH5336][]

### 5. Replacing Docker setup with hidden downloads and stuck processes

**One command should start PGlite from an installed checkout without a cloud account.**

Show the local URL, explorer link, active database and data directory.

- Pin the WebAssembly and socket package versions.
- Give each worktree separate data and ports.
- Listen only on loopback.
- Explain port and file conflicts clearly.
- Close owned child processes and sockets on exit.

Measure a fresh install with network access. Then disable networking and verify cached startup.

Reloading source code should preserve rows and reconnect the client. After external schema edits, refresh the schema automatically or point developers to `POST /system/schema/refresh`. [C05][] [IC288][] [IC580][] [IC635][] [IJ73][] [D17][] [E08][] [R01][]

### 6. Leaving developers guessing what failed

**Show the target and progress in both dev modes and all three data and auth commands.**

Identify each step as the server starts, runs migrations, loads seeds and becomes ready.

- Keep request IDs across restarts.
- Retain a limited local log with secrets removed.
- Save CI logs when a run fails.
- Reuse the existing API explorer and job inspection tools.
- Open the future Admin UI in the verified workspace.

Document exact version requirements, cache contents, file watcher behavior and local limits on extensions and external integrations. [C17][] [IU18891][] [IU17941][] [F07][] [IH5382][]

### 7. Losing the ability to rebuild after an upgrade or dashboard edit

**Developers should be able to rebuild and upgrade both local setups.**

Pin runtime, image, fixture and config revisions in the repo. Test a fresh setup and an upgrade from the previous supported local state.

- Test recovery after a failed migration.
- Keep a logical SQL export available.
- Flag incompatible data directories before writing anything.

Keep application DDL, replayable BaaS config, demo data and credentials separate.

Where relevant, have CI compare generated OpenAPI or client files with the migrated schema. BaaS already reads the live schema and provides OpenAPI. Type generation can stay optional. [S19][] [IS792][] [D14][] [G08][] [R05][] [IE289][] [T06][]

### 8. Making everyday tests depend on paid or shared infrastructure

**Keep local development and basic GitHub CI independent of cloud previews.**

Make previews opt-in. Use synthetic seed data for PRs. Show the target and lifetime of a cloud preview before creating it.

Document what an export includes and what needs separate handling.

- Application rows
- BaaS configuration
- Identity mappings
- Files

Self-hosters should be able to restore their app and switch Postgres providers. Test the restore and sign-in together. [S05][] [N02][] [N05][] [X01][] [M01][] [M05][]

## Sources

231 distinct sources opened and cited. Dates on GitHub issues are opening dates.

### Convex

- [Local deployment lifecycle and limitations][C01]
- [Historical anonymous development announcement][C02]
- [Development workflow and generated types][C03]
- [convex dev command reference][C04]
- [Convex CLI and client changelog][C05]
- [Mock backend tests and identities][C06]
- [Testing with the local Convex backend][C07]
- [Data import, seeding and selective replacement][C08]
- [Data export formats][C09]
- [CI and production deployment reference][C12]
- [Self-hosted setup and limitations][C14]
- [Plans and pricing][C15]
- [Online data migrations using mutations][C16]
- [Deployment logs and short history][C17]
- [Self-hosted Convex changelog][C18]
- [Backend build and development guide][C19]
- [Local binary download and worktree setup for agents][C21]
- [Continuous integration example][C22]
- [Auth provider and identity overview][C23]
- [Convex fix for reusing the installed binary while offline][C24]
- [HN developer on Convex adoption and portability][HN41260776]
- [Local deployment fails due to undocumented Node.js v18.20.6 requirement (#153, 2025-07-18)][IC153]
- [Local deployments bind the backend to 0.0.0.0: `convex dev` passes no --interface (#200, 2026-10-13)][IC200]
- [Respect port settings for local deployments (#288, 2025-12-23)][IC288]
- [Self-hosted SQLite backend: index_scan materializes the entire index range (ignores size_hint / no LIMIT), causing "too many system operations" + OOM on large tables (#495, 2026-06-25)][IC495]
- [Self-hosted dashboard returns HTTP 500: missing `@radix-ui/react-icons-311a50637b01fce4` (#553, 2026-09-09)][IC553]
- [Anonymous local schema push can time out evaluating schema (#578, 2026-09-28)][IC578]
- [Local backend leaks node-executor temp dirs in /tmp (~85 MB each, never removed) (#580, 2026-09-29)][IC580]
- [First deploy to a fresh backend can stall 30–90 s: one search-flusher OCC conflict is counted as up to 8 consecutive IndexWorker failures (#586, 2026-10-05)][IC586]
- [Self-hosted: temp dirs on the data volume (searcher cache, node executor) leak on every restart (#608, 2026-10-14)][IC608]
- [Local backend: intermittent 1s isolate mutation timeout on a small heartbeat, next call succeeds (#611, 2026-10-18)][IC611]
- [CLI: best-effort local deployment activity ping exits convex dev on HTTP 522 (#635, 2026-11-06)][IC635]
- [Prebuilt local backend for Windows on ARM64 (aarch64-pc-windows-msvc) (#638, 2026-11-09)][IC638]
- [CLI: --local-backend-version still downloads the newest backend release to make a new local deployment's admin key (#672, 2026-11-25)][IC672]
- [Convex dev local offline error (#73, 2025-08-12)][IJ73]
- [Add ability to disable .env.local file writes (#93, 2025-09-30)][IJ93]
- [Unhandled promise rejection from Sentry SDK when running `convex dev` offline (#131, 2026-02-16)][IJ131]
- [Anonymous local dev --once sometimes remains alive after functions ready (#195, 2026-10-06)][IJ195]

### Supabase

- [HN report on the Supabase Free-to-Pro step][HN47846253]
- [Persist data during local development (#184, 2022-03-01)][IS184]
- [Podman support (#265, 2022-05-07)][IS265]
- [supabase db diff migration files does not include view with (security_invoker=on) clause (#792, 2023-01-14)][IS792]
- [custom triggers get run when resetting local db with seeds, causing duplicate key issues (#1420, 2023-08-24)][IS1420]
- [The default answer for `supabase db reset --linked` should not be `Y` (#1875, 2024-01-24)][IS1875]
- [supabase_vector_project container is not ready: unhealthy (#2588, 2024-08-05)][IS2588]
- [Schema-specific DB reset (#2626, 2024-08-22)][IS2626]
- [Enable `COPY` for seed and migrations (#2636, 2024-08-27)][IS2636]
- [GitHub Workflow Failing: Supabase pgsodium Schema Missing on >= 2.20.4 (#3358, 2025-03-26)][IS3358]
- [Support starting the database fully offline (#3546, 2025-05-08)][IS3546]
- [ERROR: Resetting databases failing on all new databases & feature branches (ERROR 42501) (#3551, 2025-05-09)][IS3551]
- [supabase docker image 15.8.1.094 does not start on local development with CLI (#3632, 2025-05-29)][IS3632]
- [Hard to tell which remote supabase is linked (#3910, 2025-07-23)][IS3910]
- [Declarative schema migration generation broken for JOIN views after CLI update (#4027, 2025-08-12)][IS4027]
- [Missing grants in generated migration generated with version 2.33.0 and above (db pull --linked) (#4068, 2025-08-21)][IS4068]
- [failed to connect to postgres since 2.40.4, works on --debug (#4142, 2025-09-09)][IS4142]
- [Supabase v2.58.5 local fails to start due to storage container error `Error: Migration iceberg-catalog-ids not found` (#4466, 2025-11-18)][IS4466]
- [Add safeguards to avoid accidental db push or functions deploy to production (#4637, 2025-12-17)][IS4637]
- [Branching executor doubles seed.sql path (looks for supabase/supabase/seed.sql) (#4793, 2026-02-03)][IS4793]
- [v2.99.0 - Supabase CLI action started failing because package is missing (#5257, 2026-05-18)][IS5257]
- [v2.106.0 needs access token for local type gen (#5551, 2026-06-11)][IS5551]
- [stack: the HTTP gateway closes idle keep-alive connections after 5 s, so a client whose event loop is blocked gets ECONNRESET (`fetch failed`) on its next request (#6975, 2026-10-03)][IS6975]
- [stack: functions serve fails with "Dependent … blocks restart of …" after a plain supabase start (#7009, 2026-10-06)][IS7009]
- [Please add new pricing tiers between FREE to 25$ (#4792, 2022-01-04)][IU4792]
- [Better documentation on self hosted setup (#12963, 2023-03-12)][IU12963]
- [Trouble with File Upload in Self-Hosted Supabase Using Docker (#16857, 2023-08-26)][IU16857]
- [Local Studio - Feature Request for Saving Snippets Locally (#17941, 2023-10-04)][IU17941]
- [Local Supabase Studio development shows 500 errors when trying to view logs (#18891, 2023-11-12)][IU18891]
- [Impersonation (Auth Hook JWT) does not reflect production behaviour (#27841, 2024-07-06)][IU27841]
- [Can't Delete User on Locally Deployed Supabase: 'Method Not Allowed' Error (#32901, 2025-01-18)][IU32901]
- [Studio: 502 error for cron or edge functions logs on localhost (#33549, 2025-01-30)][IU33549]
- [fix: escape health check cmd for podman (#2359, 2024-06-03)][PRS2359]
- [fix(cli): avoid auth for local typegen and services (#5553, 2026-06-11)][PRS5553]
- [Supabase CLI 2.62.10 release][RLS01]
- [Supabase CLI 2.41.4 managed-schema pull fix][RLS02]
- [Supabase CLI 2.15.8 release][RLS03]
- [CLI install and first-run guide][S01]
- [Local database migration workflow][S02]
- [Seed order and SQL file configuration][S03]
- [Database migration deployment guide][S04]
- [Branch deployment lifecycle and data defaults][S05]
- [Branch troubleshooting and drift][S06]
- [Local and CI TypeScript generation][S07]
- [CLI configuration, auth and Edge Runtime][S08]
- [CLI testing and linting][S09]
- [Self-hosted Docker and logging setup][S11]
- [Self-hosted scope and maintenance][S12]
- [Supabase pricing page][S14]
- [CLI backup and restore, schema customizations and keys][S16]
- [Database reset reference][S17]
- [CLI target selection and configuration precedence][S18]
- [Declarative schemas and pg-delta behavior][S19]
- [Hosted dashboard backup restore to self-hosted][S20]
- [Compute billing][S21]
- [Billing FAQ and additional projects][S22]
- [Organization billing and free project limits][S23]
- [Local stack start reference and memory guidance][S24]
- [Maintainer notice on managed-schema restrictions][S25]
- [Working with preview and persistent branches][S26]
- [Maintainer announcement on local Studio SQL snippets][S29]
- [Testing local email, confirmation and phone auth][S30]
- [Local workflow source and login-capable test users][S31]
- [Local Edge Function breakpoint debugging][S32]
- [Worktree-local stacks and runtime selection][S33]
- [Docker and native stack requirements][S34]
- [CLI v3 migration and safer defaults][S35]
- [Supabase engineering announcement for the native runtime][S36]

### Directus

- [Directus project quickstart][D01]
- [Schema API snapshot, diff and apply][D04]
- [Local extension development][D07]
- [Directus 12.0.0 release and license enforcement][D11]
- [Directus 11.10.2 start-command fix][D12]
- [Custom migrations and schema order][D13]
- [Environment Sync scope and compatibility][D14]
- [Environment Sync quickstart and ID maps][D15]
- [Self-hosted deployment, pinning and initial admin][D16]
- [Extension configuration and watch limits][D17]
- [HN practitioner on switching from Directus to Django][HN32067627]
- [HN Directus licensing and migration discussion][HN43150116]
- [Add warning when API is started up with migrations missing (#6359, 2021-06-17)][ID6359]
- ["\[FORBIDDEN\] You don't have permission to access this" after snapshot apply (#17117, 2023-01-12)][ID17117]
- [Reloading extensions while running the docker container on windows does not work (#18721, 2023-05-25)][ID18721]
- [Extensions do not auto reload when EXTENSIONS_AUTO_RELOAD=true (#20169, 2023-10-24)][ID20169]
- [Extension auto-reload not work for new way of creating extensions (#20380, 2023-11-10)][ID20380]
- [Schema apply with char 36 becomes varchar 36 (#20428, 2023-11-15)][ID20428]
- [Directus container not waiting for database startup (#20542, 2023-11-27)][ID20542]
- [Startup sqlite3 error after upgrade to v11.5.0 (#24727, 2025-02-27)][ID24727]
- [v11.10.1 Critical Bug - Continuous crash-restart loop with the error: too many arguments for 'start'. Expected 0 arguments but got 2. (#25673, 2025-08-12)][ID25673]
- [v11.10.0 snapshot changes makes schema apply try to add an existing table/existing columns (#25760, 2025-08-27)][ID25760]
- [schema apply CLI command ignores active license (#27833, 2026-07-02)][ID27833]

### Firebase

- [Emulator installation, ports, imports and CI][F01]
- [Firestore emulator and production differences][F02]
- [Auth emulator and local provider flows][F03]
- [Functions emulator, shell and logs][F04]
- [Security rules test SDK][F05]
- [Cloud Storage emulator and scope][F06]
- [Firebase CLI release notes, including v15 Java requirement][F07]
- [Emulator Suite overview and UI][F08]
- [HN alternative emulator author's Firebase resource report][HN50378643]
- [Add firebase authentication emulator to emulator suite (#1677, 2019-09-26)][IF1677]
- [Add Firestore indexes to local emulator (#2027, 2020-03-14)][IF2027]
- [\[FR\] Support for scheduled functions in emulator (#2034, 2020-03-18)][IF2034]
- [Allow emulators to export on exit (#2224, 2020-05-08)][IF2224]
- [Error: TIMEOUT: Port 8080 on localhost was not active within 30000ms (#2379, 2020-06-17)][IF2379]
- [Add file.getSignedUrl() support in Storage Emulator (#3400, 2021-05-24)][IF3400]
- [Revisit shutdown behavior of the emulators (#3578, 2021-07-16)][IF3578]

### PocketBase

- [HN PocketBase operational and schema experiences][HN46075320]
- [Import/Export CSV/JSON (#48, 2022-07-10)][IP48]
- [Include pb_migrations and pb_hooks in backup (#7460, 2026-01-18)][IP7460]
- [New home - https://ganigeorgiev.com/pocketbase (#7872, 2026-10-26)][IP7872]
- [PocketBase installation and pre-1.0 compatibility][P01]
- [Production, backups and operating the binary][P02]
- [JavaScript migrations and initial superuser][P03]
- [Embedded JavaScript runtime and hooks][P04]
- [PocketBase authentication][P05]
- [PocketBase 0.23 migration guide][P06]

### Appwrite

- [Appwrite self-hosting overview][A01]
- [Docker installation and system requirements][A02]
- [Self-hosted updates and migrations][A04]
- [CLI installation and project configuration][A06]
- [Local functions, hot reload and test identity][A10]
- [CLI commands and project config files][A11]
- [Appwrite engineering on the local runner and non-destructive migrations][A12]
- [Appwrite 2 self-hosting and upgrade announcement][A14]
- [Appwrite \[Lite / Slim / Mini / Zero\] (#547, 2020-09-21)][IA547]
- [🚀 Feature: Reproducible Projects (#3449, 2022-06-28)][IA3449]
- [🚀 Feature: Local functions server (#5425, 2023-04-24)][IA5425]

### Neon and Xata

- [HN Xata discussion with former Lite user][HN44016289]
- [branch-operator hardcodes initdb locale C/C — make it configurable (or default builtin C.UTF-8) (#8, 2026-06-27)][IX8]
- [Concurrent `branch create` in one project can still fail with "project is busy"; the client's retry is short (#17, 2026-10-30)][IX17]
- [Neon branching semantics][N01]
- [GitHub Actions preview branches and concurrency limits][N02]
- [Neon Local cloud proxy][N03]
- [Compute suspension and wake-up][N04]
- [Neon quota, storage and export billing FAQ][N05]
- [Logical replication and active compute][N08]
- [Xata engineering on branches and data anonymization][X01]
- [Xata OSS architecture and operational scope][X02]
- [Xata's ClickHouse acquisition announcement][X04]

### Nhost and Hasura

- [Hasura v2 migration, metadata and seed overview][G01]
- [Manage Hasura CLI migrations][G05]
- [Auto-apply migrations and metadata][G06]
- [CLI-migrations v3 container entrypoint][G07]
- [Hasura Cloud CI troubleshooting][G08]
- [Nhost local-development workflow][H01]
- [Fresh local initialization and inconsistent Hasura metadata][H06]
- [Nhost Compose example][H07]
- [Nhost CLI flags, per-branch volumes and seeds][H08]
- [Nhost local interfaces with remote cloud data][H09]
- [managing seed or data-only migrations (#2431, 2019-06-26)][IG2431]
- [Console error: \[Minified React error\] when metadata is in an inconsistent state (#7328, 2021-08-01)][IG7328]
- [Apply seeds in cli-migrations v3 (#7914, 2021-12-12)][IG7914]
- [cli: nhost up reports success when migrations or seeds fail (#5182, 2026-10-15)][IH5182]
- [Seeds create with the nhost cli generate sql which can't be applied with apply-seeds. (#5336, 2026-11-05)][IH5336]
- [CLI: `nhost up` can hang for ever on the metadata export, and `nhost down` exits 0 when stopping fails (#5382, 2026-11-15)][IH5382]

### Prisma and PGlite

- [PGlite runtime overview][E01]
- [PGlite API and data-directory dumps][E02]
- [In-memory and persistent filesystems][E03]
- [Worker and single connection][E05]
- [PGlite socket docs and limits][E06]
- [Socket server README and protocol notes][E07]
- [Socket changelog][E08]
- [Building Postgres extensions for PGlite][E10]
- [HN PGlite launch and Docker-free dev discussion][HN41224689]
- [HN PGlite discussion with local test experiences][HN46146133]
- [\[HELP WANTED\] Extension: PostGIS (#11, 2024-02-23)][IE11]
- [Major upgrade process (#289, 2024-09-03)][IE289]
- [Support pg_search extension (#381, 2024-10-12)][IE381]
- [Cannot connect to @electric-sql/pglite-socket with Jetbrain's Datagrip (#708, 2025-06-20)][IE708]
- [\[BUG\]: pglite-socket: concurrent extended-protocol batches interleave across connections; one internal throw permanently deadlocks the query queue (#1046, 2026-07-04)][IE1046]
- [pglite-socket: handleData copies the whole buffer for every chunk (quadratic time for large messages) (#1181, 2026-11-01)][IE1181]
- [pglite-socket: keep an extended-query batch on one connection until Sync (#1192, 2026-11-03)][IE1192]
- [Prisma dev, TCP URLs and stale locks][R01]
- [Prisma Migrate shadow database and privileges][R02]
- [Development and production migration workflows][R03]
- [Prisma 7 seeding workflow][R04]
- [Stale generated clients and Vercel build caches][R05]
- [Prisma 7 changes to config, seeding and code generation][R06]
- [Prisma's real-Postgres workaround for its Worker example][R08]
- [Prisma repository's test guide and missing WASM data][R09]

### Migration write-ups and datasets

- [fuyu.gg's Supabase exit to Postgres and Keycloak][M01]
- [Tabhive's move to PlanetScale and Better Auth][M02]
- [Jesse Peplinski's staged migration from Supabase to Convex][M03]
- [Convex's walkthrough of rewriting an app on Postgres][M04]
- [Yves's cloud-to-self-hosted move and Firebase Auth exit][M05]
- [Traba's Firestore-to-Postgres migration][M08]
- [Manok's account of rewriting a Firebase backend][M09]
- [Pagila upstream schema and sample records][T02]
- [Northwind PostgreSQL port][T03]
- [Microsoft AdventureWorks sample downloads][T04]
- [TPC-H decision-support benchmark][T05]
- [PostgreSQL logical dump reference][T06]

[A01]: https://appwrite.io/docs/advanced/self-hosting
[A02]: https://appwrite.io/docs/advanced/self-hosting/installation
[A04]: https://appwrite.io/docs/advanced/self-hosting/production/updates
[A06]: https://appwrite.io/docs/tooling/command-line/installation
[A10]: https://appwrite.io/docs/products/functions/develop-locally
[A11]: https://appwrite.io/docs/tooling/command-line/commands
[A12]: https://appwrite.io/blog/post/introducing-new-appwrite-cli
[A14]: https://appwrite.io/blog/post/appwrite-2-self-hosted
[C01]: https://docs.convex.dev/cli/local-deployments
[C02]: https://stack.convex.dev/anonymous-development
[C03]: https://docs.convex.dev/understanding/workflow
[C04]: https://docs.convex.dev/cli/reference/dev
[C05]: https://raw.githubusercontent.com/get-convex/convex-backend/main/npm-packages/convex/CHANGELOG.md
[C06]: https://docs.convex.dev/testing/convex-test
[C07]: https://docs.convex.dev/testing/convex-backend
[C08]: https://docs.convex.dev/database/import-export/import
[C09]: https://docs.convex.dev/database/import-export/export
[C12]: https://docs.convex.dev/cli/reference/deploy
[C14]: https://raw.githubusercontent.com/get-convex/convex-backend/main/self-hosted/README.md
[C15]: https://www.convex.dev/pricing
[C16]: https://stack.convex.dev/migrating-data-with-mutations
[C17]: https://docs.convex.dev/dashboard/deployments/logs
[C18]: https://raw.githubusercontent.com/convex/convex-backend/main/self-hosted/CHANGELOG.md
[C19]: https://raw.githubusercontent.com/convex/convex-backend/main/BUILD.md
[C21]: https://docs.convex.dev/cli/agent-mode
[C22]: https://docs.convex.dev/testing/ci
[C23]: https://docs.convex.dev/auth/overview
[C24]: https://github.com/convex/convex-backend/commit/2b786674f7b25139eb7d87c6b6099e67f0c55d27
[D01]: https://directus.com/docs/getting-started/create-a-project
[D04]: https://directus.com/docs/api/schema
[D07]: https://directus.com/docs/guides/extensions/quickstart
[D11]: https://github.com/directus/directus/releases/tag/v12.0.0
[D12]: https://github.com/directus/directus/releases/tag/v11.10.2
[D13]: https://directus.com/docs/configuration/migrations
[D14]: https://directus.com/docs/guides/environment-sync
[D15]: https://directus.com/docs/guides/environment-sync/quickstart
[D16]: https://directus.com/docs/self-hosting/deploying
[D17]: https://directus.com/docs/configuration/extensions
[E01]: https://pglite.dev/docs/about
[E02]: https://pglite.dev/docs/api
[E03]: https://pglite.dev/docs/filesystems
[E05]: https://pglite.dev/docs/multi-tab-worker
[E06]: https://pglite.dev/docs/pglite-socket
[E07]: https://raw.githubusercontent.com/electric-sql/pglite/main/packages/pglite-socket/README.md
[E08]: https://raw.githubusercontent.com/electric-sql/pglite/main/packages/pglite-socket/CHANGELOG.md
[E10]: https://raw.githubusercontent.com/electric-sql/pglite/main/docs/extensions/development.md
[F01]: https://firebase.google.com/docs/emulator-suite/install_and_configure
[F02]: https://firebase.google.com/docs/emulator-suite/connect_firestore
[F03]: https://firebase.google.com/docs/emulator-suite/connect_auth
[F04]: https://firebase.google.com/docs/emulator-suite/connect_functions
[F05]: https://firebase.google.com/docs/rules/unit-tests
[F06]: https://firebase.google.com/docs/emulator-suite/connect_storage
[F07]: https://firebase.google.com/support/release-notes/cli
[F08]: https://firebase.google.com/docs/emulator-suite
[G01]: https://hasura.io/docs/2.0/migrations-metadata-seeds/overview/
[G05]: https://hasura.io/docs/2.0/migrations-metadata-seeds/manage-migrations/
[G06]: https://hasura.io/docs/2.0/migrations-metadata-seeds/auto-apply-migrations/
[G07]: https://raw.githubusercontent.com/hasura/graphql-engine/master/packaging/cli-migrations/v3/docker-entrypoint.sh
[G08]: https://raw.githubusercontent.com/hasura/graphql-engine/master/docs/docs/cloud-ci-cd/github-integration.mdx
[H01]: https://docs.nhost.io/platform/cli/local-development
[H06]: https://github.com/nhost/nhost/discussions/1967
[H07]: https://raw.githubusercontent.com/nhost/nhost/main/examples/docker-compose/docker-compose.yaml
[H08]: https://docs.nhost.io/reference/cli/commands
[H09]: https://docs.nhost.io/platform/cli/cloud-development
[HN32067627]: https://news.ycombinator.com/item?id=32067627
[HN41224689]: https://news.ycombinator.com/item?id=41224689
[HN41260776]: https://news.ycombinator.com/item?id=41260776
[HN43150116]: https://news.ycombinator.com/item?id=43150116
[HN44016289]: https://news.ycombinator.com/item?id=44016289
[HN46075320]: https://news.ycombinator.com/item?id=46075320
[HN46146133]: https://news.ycombinator.com/item?id=46146133
[HN47846253]: https://news.ycombinator.com/item?id=47846253
[HN50378643]: https://news.ycombinator.com/item?id=50378643
[IA3449]: https://github.com/appwrite/appwrite/issues/3449
[IA5425]: https://github.com/appwrite/appwrite/issues/5425
[IA547]: https://github.com/appwrite/appwrite/issues/547
[IC153]: https://github.com/convex/convex-backend/issues/153
[IC200]: https://github.com/convex/convex-js/issues/200
[IC288]: https://github.com/convex/convex-backend/issues/288
[IC495]: https://github.com/convex/convex-backend/issues/495
[IC553]: https://github.com/convex/convex-backend/issues/553
[IC578]: https://github.com/convex/convex-backend/issues/578
[IC580]: https://github.com/convex/convex-backend/issues/580
[IC586]: https://github.com/convex/convex-backend/issues/586
[IC608]: https://github.com/convex/convex-backend/issues/608
[IC611]: https://github.com/convex/convex-backend/issues/611
[IC635]: https://github.com/convex/convex-backend/issues/635
[IC638]: https://github.com/convex/convex-backend/issues/638
[IC672]: https://github.com/convex/convex-backend/issues/672
[ID17117]: https://github.com/directus/directus/issues/17117
[ID18721]: https://github.com/directus/directus/issues/18721
[ID20169]: https://github.com/directus/directus/issues/20169
[ID20380]: https://github.com/directus/directus/issues/20380
[ID20428]: https://github.com/directus/directus/issues/20428
[ID20542]: https://github.com/directus/directus/issues/20542
[ID24727]: https://github.com/directus/directus/issues/24727
[ID25673]: https://github.com/directus/directus/issues/25673
[ID25760]: https://github.com/directus/directus/issues/25760
[ID27833]: https://github.com/directus/directus/issues/27833
[ID6359]: https://github.com/directus/directus/issues/6359
[IE1046]: https://github.com/electric-sql/pglite/issues/1046
[IE11]: https://github.com/electric-sql/pglite/issues/11
[IE1181]: https://github.com/electric-sql/pglite/issues/1181
[IE1192]: https://github.com/electric-sql/pglite/issues/1192
[IE289]: https://github.com/electric-sql/pglite/issues/289
[IE381]: https://github.com/electric-sql/pglite/issues/381
[IE708]: https://github.com/electric-sql/pglite/issues/708
[IF1677]: https://github.com/firebase/firebase-tools/issues/1677
[IF2027]: https://github.com/firebase/firebase-tools/issues/2027
[IF2034]: https://github.com/firebase/firebase-tools/issues/2034
[IF2224]: https://github.com/firebase/firebase-tools/issues/2224
[IF2379]: https://github.com/firebase/firebase-tools/issues/2379
[IF3400]: https://github.com/firebase/firebase-tools/issues/3400
[IF3578]: https://github.com/firebase/firebase-tools/issues/3578
[IG2431]: https://github.com/hasura/graphql-engine/issues/2431
[IG7328]: https://github.com/hasura/graphql-engine/issues/7328
[IG7914]: https://github.com/hasura/graphql-engine/issues/7914
[IH5182]: https://github.com/nhost/nhost/issues/5182
[IH5336]: https://github.com/nhost/nhost/issues/5336
[IH5382]: https://github.com/nhost/nhost/issues/5382
[IJ131]: https://github.com/convex/convex-js/issues/131
[IJ195]: https://github.com/convex/convex-js/issues/195
[IJ73]: https://github.com/convex/convex-js/issues/73
[IJ93]: https://github.com/convex/convex-js/issues/93
[IP48]: https://github.com/pocketbase/pocketbase/issues/48
[IP7460]: https://github.com/pocketbase/pocketbase/issues/7460
[IP7872]: https://github.com/pocketbase/pocketbase/issues/7872
[IS1420]: https://github.com/supabase/cli/issues/1420
[IS184]: https://github.com/supabase/cli/issues/184
[IS1875]: https://github.com/supabase/cli/issues/1875
[IS2588]: https://github.com/supabase/cli/issues/2588
[IS2626]: https://github.com/supabase/cli/issues/2626
[IS2636]: https://github.com/supabase/cli/issues/2636
[IS265]: https://github.com/supabase/cli/issues/265
[IS3358]: https://github.com/supabase/cli/issues/3358
[IS3546]: https://github.com/supabase/cli/issues/3546
[IS3551]: https://github.com/supabase/cli/issues/3551
[IS3632]: https://github.com/supabase/cli/issues/3632
[IS3910]: https://github.com/supabase/cli/issues/3910
[IS4027]: https://github.com/supabase/cli/issues/4027
[IS4068]: https://github.com/supabase/cli/issues/4068
[IS4142]: https://github.com/supabase/cli/issues/4142
[IS4466]: https://github.com/supabase/cli/issues/4466
[IS4637]: https://github.com/supabase/cli/issues/4637
[IS4793]: https://github.com/supabase/cli/issues/4793
[IS5257]: https://github.com/supabase/cli/issues/5257
[IS5551]: https://github.com/supabase/cli/issues/5551
[IS6975]: https://github.com/supabase/cli/issues/6975
[IS7009]: https://github.com/supabase/cli/issues/7009
[IS792]: https://github.com/supabase/cli/issues/792
[IU12963]: https://github.com/supabase/supabase/issues/12963
[IU16857]: https://github.com/supabase/supabase/issues/16857
[IU17941]: https://github.com/supabase/supabase/issues/17941
[IU18891]: https://github.com/supabase/supabase/issues/18891
[IU27841]: https://github.com/supabase/supabase/issues/27841
[IU32901]: https://github.com/supabase/supabase/issues/32901
[IU33549]: https://github.com/supabase/supabase/issues/33549
[IU4792]: https://github.com/supabase/supabase/issues/4792
[IX17]: https://github.com/xataio/xata/issues/17
[IX8]: https://github.com/xataio/xata/issues/8
[M01]: https://fuyu.gg/blog/migrating-production-saas-off-supabase
[M02]: https://www.dineshs91.com/articles/how-I-migrated-tabhive-from-supabase-to-planetscale-and-better-auth
[M03]: https://jessepeplinski.com/blog/lessons-learned-migrating-from-supabase-to-convex/
[M04]: https://stack.convex.dev/how-hard-is-it-to-migrate-away-from-convex
[M05]: https://yves.vg/blog/leaving-us-big-tech-in-one-week.html
[M08]: https://traba.work/company/engineering/firestore-postgres-migration
[M09]: https://manok.dev/posts/firebase-no-more
[N01]: https://neon.com/docs/introduction/branching
[N02]: https://neon.com/docs/guides/branching-github-actions
[N03]: https://neon.com/docs/local/neon-local
[N04]: https://neon.com/docs/introduction/scale-to-zero
[N05]: https://neon.com/docs/introduction/plans
[N08]: https://neon.com/docs/guides/logical-replication-guide
[P01]: https://pocketbase.io/docs/
[P02]: https://pocketbase.io/docs/going-to-production/
[P03]: https://pocketbase.io/docs/js-migrations/
[P04]: https://pocketbase.io/docs/js-overview/
[P05]: https://pocketbase.io/docs/authentication/
[P06]: https://pocketbase.io/v023upgrade/go/
[PRS2359]: https://github.com/supabase/cli/pull/2359
[PRS5553]: https://github.com/supabase/cli/pull/5553
[R01]: https://www.prisma.io/docs/local-development/postgres
[R02]: https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database
[R03]: https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production
[R04]: https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/seeding
[R05]: https://www.prisma.io/docs/orm/v7/prisma-client/deployment/serverless/deploy-to-vercel
[R06]: https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7
[R08]: https://raw.githubusercontent.com/prisma/orm/main/examples/prisma-8-cloudflare-worker/README.md
[R09]: https://raw.githubusercontent.com/prisma/orm/main/docs/Testing%20Guide.md
[RLS01]: https://github.com/supabase/cli/releases/tag/v2.62.10
[RLS02]: https://github.com/supabase/cli/releases/tag/v2.41.4
[RLS03]: https://github.com/supabase/cli/releases/tag/v2.15.8
[S01]: https://supabase.com/docs/guides/local-development/cli/getting-started
[S02]: https://supabase.com/docs/guides/local-development/database-migrations
[S03]: https://supabase.com/docs/guides/local-development/seeding-your-database
[S04]: https://supabase.com/docs/guides/deployment/database-migrations
[S05]: https://supabase.com/docs/guides/deployment/branching
[S06]: https://supabase.com/docs/guides/deployment/branching/troubleshooting
[S07]: https://supabase.com/docs/guides/api/rest/generating-types
[S08]: https://supabase.com/docs/guides/local-development/cli/config
[S09]: https://supabase.com/docs/guides/local-development/cli/testing-and-linting
[S11]: https://supabase.com/docs/guides/self-hosting/docker
[S12]: https://supabase.com/docs/guides/self-hosting
[S14]: https://supabase.com/pricing
[S16]: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
[S17]: https://supabase.com/docs/reference/cli/supabase-db-reset
[S18]: https://supabase.com/docs/guides/local-development/local-and-hosted-projects
[S19]: https://supabase.com/docs/guides/local-development/declarative-database-schemas
[S20]: https://supabase.com/docs/guides/platform/migrating-within-supabase/dashboard-restore
[S21]: https://supabase.com/docs/guides/platform/manage-your-usage/compute
[S22]: https://supabase.com/docs/guides/platform/billing-faq
[S23]: https://supabase.com/docs/guides/platform/billing-on-supabase
[S24]: https://supabase.com/docs/reference/cli/supabase-start
[S25]: https://github.com/orgs/supabase/discussions/34270
[S26]: https://supabase.com/docs/guides/deployment/branching/working-with-branches
[S29]: https://github.com/orgs/supabase/discussions/42031
[S30]: https://supabase.com/docs/guides/auth/testing-auth-flows
[S31]: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/local-development/cli-workflows.mdx
[S32]: https://supabase.com/docs/guides/functions/debugging-tools
[S33]: https://supabase.com/docs/guides/local-development/running-multiple-local-projects
[S34]: https://supabase.com/docs/guides/local-development/docker-and-native-runtimes
[S35]: https://supabase.com/docs/guides/local-development/cli/migrating-to-v3
[S36]: https://raw.githubusercontent.com/supabase/supabase/master/apps/www/_blog/2026-10-14-local-supabase-project-per-agent-with-or-without-docker.mdx
[T02]: https://github.com/devrimgunduz/pagila
[T03]: https://github.com/pthom/northwind_psql
[T04]: https://learn.microsoft.com/en-us/sql/samples/adventureworks-install-configure
[T05]: https://www.tpc.org/tpch/
[T06]: https://www.postgresql.org/docs/current/app-pgdump.html
[X01]: https://xata.io/blog/xata-postgres-with-data-branching-and-pii-anonymization
[X02]: https://xata.io/blog/open-source-postgres-branching-copy-on-write
[X04]: https://xata.io/blog/xata-is-joining-clickhouse
