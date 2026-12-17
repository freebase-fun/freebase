# What developers love and hate in backend dev tooling

> Research done with AI (OpenAI Codex agent, Sol), directed and reviewed by Sam Carlton. Verify before relying on it.
>
> Written 2026-12-01 against commit `0d8a798`, when this project was still called BaaS / Backend-in-a-Box (now Freebase). Since then the repo gained `seed:mvp`, `seed:wipe` and a dev-to-prod spec, so read "BaaS" as Freebase and check the "current state" notes against today's code.

December 1, 2026 · Backend-in-a-Box · Local development and CI

**Recommendation.** Make one command start BaaS and a private local Postgres workspace. Keep the existing real Postgres checks in GitHub Actions. Give developers realistic sample data, a way to remove just that data, and a normal sign-in as a low-privilege test user.

**Why this matters.** A developer testing an order screen should be able to start BaaS, load a small store, and open it as a customer. That lets them check whether a customer sees their own orders. CI can then check the same behavior against supported Postgres versions. PGlite is the candidate for the first step. Its fit with BaaS's pooled SQL client still needs testing.

## The local development options at a glance

| Option                        | What starts on your machine                                                                   | What it gives you                                                            | Where to check again                                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Convex**                    | A backend binary and, in anonymous mode, a local dashboard                                    | A one-command edit, typecheck, run, and inspect loop                         | Cold downloads, third-party auth, and cloud runtime behavior. [C01][C01] [C18][C18] [C24][C24]                       |
| **Supabase**                  | Postgres plus service containers, or a newer experimental managed stack with a native runtime | Studio, Auth, Storage, local email, and migration replay                     | Service versions, resource limits, and hosted configuration. [S01][S01] [S02][S02] [S23][S23] [S24][S24]             |
| **Directus**                  | Directus with a local or existing SQL database                                                | A working Studio for browsing data, editing schema, and managing permissions | Exact Directus version, database vendor, and what a snapshot contains. [D01][D01] [D05][D05] [D17][D17]              |
| **Firebase / PocketBase**     | Service emulators / one executable with SQLite                                                | Inspectable test flows / a working API and admin UI with minimal setup       | Emulator behavior in managed services / changes across pre-1.0 releases. [F01][F01] [F04][F04] [P01][P01] [P07][P07] |
| **Appwrite / Nhost / Hasura** | A local stack or function runner, with scope varying by product                               | Function reload and impersonation / versioned SQL and service configuration  | Managed triggers, multi-service startup, and matching the major version. [A10][A10] [N07][N07] [N11][N11] [N34][N34] |
| **Neon / Xata**               | A client or proxy for a hosted branch, with a separate Xata self-hosting option               | A private real Postgres database per pull request or experiment              | Network, credentials, parent data, and branch cleanup. [N01][N01] [N04][N04] [N30][N30] [N32][N32]                   |
| **Prisma / PGlite**           | Postgres compiled to WebAssembly in a Node process, optionally behind a socket                | Disposable databases, local SQL, and no Docker daemon                        | Multiple sessions, extensions, and stored data across upgrades. [R01][R01] [R10][R10] [R12][R12] [R26][R26]          |

## Where BaaS starts

- The current quickstart installs Node dependencies, copies environment settings, starts Postgres 16 through Docker, starts the watcher, checks health, and signs in to get the token for the local API explorer.
- The GitHub Actions workflow runs the app's suite against Postgres 14 and 17 services via `TEST_DATABASE_URL`. The test harness drops and recreates the `public` schema on that URL. The workflow builds the production Docker image on the 17 lane. Local Compose uses a fixed container name and host port, which two checkouts would contend for. [Compose file](../../docker-compose.yml)
- The app uses Kysely over `pg.Pool`, transaction-scoped timeouts, catalog introspection, advisory locks, and row locking for job claims. Schema and caller-scoped OpenAPI update via `POST /system/schema/refresh` after outside SQL changes. The Admin UI and a tracked development-to-production workflow are roadmap work.

[README](../../README.md) · [Quickstart](../quickstart.md) · [Architecture](../architecture.md) · [TODO](../../TODO.md) · [CI workflow](../../.github/workflows/ci.yml) · [Test harness](../../testing/postgres/src/index.ts) · [Database client](../../packages/server/src/db/database-client.ts)

## What the sources say

**Documented** means the behavior appears in primary docs, source, or release notes. **Reported** describes a particular developer's experience, benchmark, or issue. **Inference** is our judgment for BaaS. This is a qualitative scan. Issues favor failures, launch threads favor early adopters, and vendor benchmarks describe their own setups. Relative popularity and performance across products remain unknown.

### Convex gives developers a complete edit loop

- **Documented.** `npx convex dev` configures a target, generates types, pushes code and watches for edits. It can start the frontend alongside it or run an initialization function. The backend binary runs as a child process and stops with the CLI. Anonymous mode can start without a cloud account and has a local dashboard. [C01][C01] [C02][C02] [C04][C04] [C16][C16] [C24][C24]
- **Workspace and upgrades.** Current docs say project state is under `.convex`. The older engineering walkthrough used a home-directory path and the changelog explains the move. The binary downloader caches versioned downloads. A first install and artifact download need network access. The 1.45.0 changelog moved local backend upgrades to an in-place process. [C01][C01] [C03][C03] [C05][C05] [C17][C17] [C18][C18] [C30][C30]
- **Data and types.** Schema definitions drive validation and generated types. Existing data can be backfilled with the migrations component. Seed functions and file import are separate options. Import can replace the included tables. The dashboard can inspect or clear table records. [C06][C06] [C07][C07] [C08][C08] [C11][C11] [C13][C13] [C29][C29]
- **Debugging and tests.** The dashboard can inspect request logs and run functions as a user. `convex-test` can inject an identity. Real-backend tests exercise limits, client integration and larger fixtures. The CI example runs the normal test script. Hosted previews have their own deployment command and target. [C09][C09] [C10][C10] [C12][C12] [C14][C14] [C15][C15] [C19][C19] [C28][C28]
- **Reported benefits.** A developer on HN described choosing Convex for end-to-end types and integrated services after using it on two projects. The older Convex/Firebase discussion predates the local beta. These accounts help explain interest in the workflow. [C23][C23] [C31][C31]
- **Limits and reported friction.** Local Node actions use the host runtime and filesystem, and local logs disappear on restart. A November 25 report says a fresh pinned deployment still fetched the latest binary for key generation on Convex 1.49.0. The author saw roughly 200 MB per extra download. Separate reports cover Windows ARM64 availability and a Linux ARM64 startup failure. These give concrete reasons to test warm and clean installs independently. How often these failures occur is unknown. [C01][C01] [C22][C22] [C25][C25] [C26][C26]
- **Inference for BaaS.** Copy the lifecycle and the diagnosis surface. An edit should restart the app while the workspace and its rows persist. The CLI should print the selected backend, readiness and a link to the existing API explorer. Use the same BaaS code for local auth and requests.

### Supabase makes the database rebuildable and exposes the cost of a full stack

- **Documented.** Install the CLI, run `supabase init`, then `supabase start`. The established path first pulls service images and starts Postgres, Auth, Storage, Realtime, Studio, email capture and other services. [S01][S01] [S02][S02] [S03][S03] [S07][S07] [S18][S18]
- **Docker-free option.** The newer experimental managed stack supports Docker, Podman and, on documented Linux and Apple Silicon targets, native service processes. Native first run still downloads artifacts. The managed runtime is chosen when the workspace is created, and switching runtimes does not move the data. A lockfile and prefetch command can pin and stage service artifacts. Supabase documents offline development with artifacts in place. External providers still need their own connectivity. [S01][S01] [S15][S15] [S23][S23] [S24][S24]
- **Schema and fixtures.** Studio and SQL edits can feed `db diff`. Migrations run in order, and then seed files run on initial database creation or `db reset`. A seed can be skipped on reset. The declarative workflow derives migrations from source schema files and expects changes there. Local types can be generated from the running schema. [S02][S02] [S04][S04] [S05][S05] [S06][S06] [S08][S08] [S20][S20] [S36][S36]
- **Debugging and CI.** Edge Functions have their own watch loop. Local Studio and captured auth email help diagnose sign-up. For login-capable test users the workflow points to Studio or the Auth admin API, which can also generate a sign-in link. The CLI supports pgTAP and a GitHub install action. [S02][S02] [S12][S12] [S13][S13] [S14][S14] [S15][S15] [S16][S16] [S17][S17]
- **Documented.** Supabase preview branches provision separate environments from migrations and configuration. By default they do not copy production rows. Branch seeds run at creation. Recreating the branch reruns the seed and discards branch-local changes. A changing seed has a different lifecycle from an unapplied migration. [S09][S09] [S10][S10] [S11][S11]
- **Reported.** The setup action reports roughly **20 vs. 85 seconds** from start to API response for its experimental and default stacks on `ubuntu-latest`. Supabase measured its own GitHub runner setup. Desktop cold starts and BaaS still need their own measurements. The Supapool author describes a MacBook freezing with several stacks in parallel. [S15][S15] [S27][S27] [S33][S33]
- **Reported upgrade and reset pain.** Reports show a Docker Desktop update breaking Studio and Postgres Meta startup, a slow CLI seed parser for large SQL blocks, and demand for separate dev and test stacks. A PostgREST fix had to wait for API readiness after reset. The v3 migration thread also documents config renames and hosted-target changes, and a Podman report documents a local type generation regression. The managed stack has service logs. A native stack change improved the shared-memory error message. An older HN report describes losing time to a migration after a toolchain change. These are individual accounts. [S19][S19] [S21][S21] [S22][S22] [S24][S24] [S25][S25] [S26][S26] [S28][S28] [S29][S29] [S30][S30] [S31][S31] [S32][S32] [S34][S34]
- **Inference for BaaS.** Copy ordered schema and fixture inputs, safe local defaults, useful readiness output and CI commands. With one app server and one database, BaaS can make the default start much smaller in scope. Give fixture cleanup and full database reset independent names and behavior.

### Directus makes the local database visible

- **Documented.** The Docker quickstart configures the first admin and serves Studio. The starter uses SQLite and mounted state, with Postgres configurations available. Studio provides a visual data model and user and permissions management. Extension code can reload with `EXTENSIONS_AUTO_RELOAD`, subject to file-watch and synchronization constraints. The SDK accepts a TypeScript schema supplied by the application. Directus provides user creation and normal sign-in via its API. [D01][D01] [D02][D02] [D06][D06] [D07][D07] [D09][D09] [D11][D11] [D12][D12] [D20][D20]
- **Documented.** Bootstrap installs or migrates system tables. Snapshot, diff, and apply handle the data model. Custom migrations can hydrate data after the relevant schema exists. The newer Environment Sync covers configuration such as roles, policies, flows and dashboards and offers a diff. Its docs require matching exact versions and database vendors for the standard workflow. Earlier snapshot tools and newer sync tools have different scope. [D05][D05] [D10][D10] [D16][D16] [D17][D17] [D18][D18] [D19][D19] [D21][D21]
- **Reported.** HN includes users describing the value of a data UI over an existing SQL backend. GitHub users reported a snapshot round trip that failed to preserve expected field characteristics and a v11.10.0 change that tried to recreate existing schema. Those are reported versions and cases. [D13][D13] [D14][D14] [D15][D15]
- **Inference for BaaS.** Put the existing API explorer in the startup output and make a first useful Admin UI screen show seeded related records and their access context. Before exporting `system_*` configuration, make the diff, schema compatibility, and scope visible.

### Firebase makes auth and permissions testable before deploy

- **Documented.** Initialize the emulators you need. The CLI downloads artifacts as needed, and several emulators require Java. Demo project IDs support offline flows and make accidental calls to unconfigured hosted services fail. Use the UI for auth users, captured links, logs and Firestore rule traces. Use `emulators:exec` to launch, run a test command and stop. Export and import a baseline fixture, or clear supported databases between tests. Rules tests can inject identities or write fixtures with rules disabled, then assert access as a specific user. [F01][F01] [F02][F02] [F03][F03] [F04][F04] [F06][F06] [F07][F07] [F08][F08] [F10][F10] [F15][F15]
- **Documented and reported limits.** Auth issues unsigned emulator tokens. Firestore has gaps for compound indexes, transactions and production limits. Functions logs are visible, while the host environment and production dispatch differ. Pub/Sub memory reports and a long-running scheduled-functions request identify specific gaps. Firenook's author describes workload-specific emulator resource pain on HN. Its headline speed claims compare its own implementation and workload. Check CLI and Java changes together when upgrading. [F03][F03] [F04][F04] [F05][F05] [F09][F09] [F12][F12] [F13][F13] [F14][F14]
- **Another useful precedent.** Firebase SQL Connect, previously Data Connect, uses PGlite for the local SQL emulator and generates SDKs during interactive startup. Its docs call out differences in PGlite and production Postgres configuration. It provides a precedent for a quick SQL loop plus real-engine verification. [F11][F11]

### PocketBase makes first run and state easy to find

- **Documented.** Download the executable and run `pocketbase serve`. It bundles SQLite, REST, realtime, auth and a browser admin UI, with an installer link for the first superuser. State and local uploads live in `pb_data`. The admin UI can back up or restore the local state. Collection edits can generate JavaScript migration files automatically. Developers can also write migrations and run them on startup or through the CLI. Superusers can request a time-limited, nonrenewable impersonation token. [P01][P01] [P02][P02] [P03][P03] [P04][P04] [P05][P05] [P06][P06] [P09][P09]
- **Reported.** HN users described using it for a backend or web interface with little infrastructure. One liked it for personal projects and reported difficulty moving large datasets in and out. The documented v0.23 transition changed the data model, required backup planning, and could require application or extension changes. The pre-1.0 stability notice and release notes matter even with single-file distribution. [P01][P01] [P07][P07] [P08][P08] [P10][P10] [P11][P11]
- **Inference for BaaS.** Copy the obvious workspace directory and the first-run link. Keep Postgres SQL semantics and the existing auth model.

### Appwrite, Nhost and Hasura show what a full stack buys

- **Appwrite startup.** The CLI comes as npm or a standalone executable. The self-hosted stack uses a Docker installer with a web wizard and Console. The installer lists a **4 GB RAM minimum** and says startup after installation can take minutes on non-Linux hosts. Upgrades use a versioned installer and may require migrations and backups. [A01][A01] [A02][A02] [A03][A03] [A05][A05] [A06][A06]
- **Appwrite application work.** The Docker function runner restarts on edits and can supply a user's identity. Managed permissions, events, cron and timeouts are outside its local function scope. CLI pull/push tracks project resources and can generate types or an SDK. The Users API supports user creation and login tokens. [A07][A07] [A08][A08] [A10][A10] [A11][A11]
- **Nhost.** `nhost up` starts Postgres, Auth, Hasura, storage, functions and MailHog through Docker. It provides a dashboard, console, service logs, branch-scoped volumes and a remote development alternative. Console edits can generate migrations. Seed files can be captured and replayed. Git carries SQL, metadata and configuration for the team. The full local stack supports offline work after setup. [N07][N07] [N08][N08] [N09][N09] [N21][N21] [N22][N22] [N23][N23]
- **Hasura v2.** The Docker quickstart and CLI console let developers work with SQL migrations, GraphQL metadata and seeds. Permissions and other API behavior are part of metadata. The migration image can apply SQL and metadata during startup. [N10][N10] [N11][N11] [N15][N15] [N26][N26] [N27][N27] [N28][N28] [N29][N29]
- **Hasura DDN v3.** The local workflow builds a supergraph and runs through Docker. Use the documentation for its major version when designing CI or upgrades. [N34][N34] [N35][N35] [N36][N36]

**Inference for BaaS.** A bundled stack appealed to developers in Appwrite's launch discussion, which also surfaced questions about resources. Copy the scoped debug tools and editable config. BaaS's default local loop can start the app and database, with local substitutes as needed. [A09][A09] [A10][A10] [N07][N07] [N28][N28]

### Neon and Xata make private copies practical

- **Neon.** A branch can carry its parent's rows and schema, or use schema-only branching. A reset can replace a child with the parent's latest state. The CLI and GitHub Actions can create and delete branches for tests. Neon Local provides a stable local URL through a Docker proxy to Neon. The workflow depends on credentials and network access. The docs also describe a macOS file-sharing caveat for Git branch detection. In a vendor-hosted account, Shepherd engineers describe using branches and tracked SQL scripts to avoid keeping a test database manually in sync. [N01][N01] [N02][N02] [N03][N03] [N04][N04] [N05][N05] [N06][N06] [N25][N25]
- **Xata.** The current Postgres service uses copy-on-write branches. Its GitHub App can create and remove PR branches. Xata supports a sanitized staging source and applies migrations independently to each environment. Xata Core adds a Kubernetes-based self-hosted path. The former Xata Lite TypeScript SDK is marked deprecated. Its code generation belongs to that legacy product. [N17][N17] [N18][N18] [N19][N19] [N24][N24] [N30][N30] [N31][N31] [N32][N32] [N33][N33]
- **Inference for BaaS.** Give each checkout or test run a private workspace first. Cloud branching is valuable for migrations against realistic volume, representative extensions and data shape. Synthetic seed data is the more appropriate default for offline work and permissions demonstrations. Hosted branches introduce service lifecycle and data-access decisions.

### Prisma and PGlite are the closest technical precursors

- **Documented.** PGlite packages Postgres as WebAssembly. Node can use an in-memory database or a database directory. Extensions come from a supported set. The socket wrapper can expose a local TCP or Unix socket, inject `DATABASE_URL` into a child process, and multiplex clients over one underlying connection. Its docs flag limits on concurrent connections and require SSL to be disabled. Direct embedding offers a simpler single-owner lifecycle when the application can use its API. The socket is the starting point for BaaS because the existing server uses `pg.Pool`. [R10][R10] [R11][R11] [R12][R12] [R13][R13] [R15][R15] [R16][R16] [R17][R17] [R26][R26]
- **Documented.** Prisma ORM 7's local Postgres command, `npx prisma@7 dev`, uses PGlite, supports named and detached instances, and prints separate app and migration-shadow connection strings. The current guide says the ORM 8 release candidate assigns `prisma dev` to Prisma Composer. Prisma's workflow is still a useful design reference. It separates drift detection and iterative migration, production `migrate deploy`, destructive `migrate reset`, explicit v7 `db seed`, client generation, and Studio inspection. Prisma also documents a Docker path for integration tests. [R01][R01] [R03][R03] [R04][R04] [R05][R05] [R06][R06] [R07][R07] [R08][R08] [R09][R09] [R19][R19] [R28][R28] [R30][R30]
- **Reported.** Numeric uses in-memory PGlite for certain Postgres writes with a fresh instance between tests. HN includes similar experiences for API or Bun tests and a browser case where a developer chose lighter SQLite. A Prisma issue reports fresh migration failures against local PGlite. Socket issues report problems with pooled extended-query batches and disconnects during transactions. A related change addresses queue recovery, and a later tracker describes batch and disconnect handling. These reports describe specific versions and paths. BaaS needs its own version-pinned compatibility checks before a default rollout. [R20][R20] [R21][R21] [R22][R22] [R23][R23] [R24][R24] [R25][R25] [R27][R27] [R29][R29]

## What matters in the daily loop

| Step                              | What developers get value from                                                                                                                 | Where the loop breaks                                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Install, start, work offline**  | A single entry point, no account for local work, a stable workspace location, reusable downloads, and a clear readiness signal.                | Cold pulls, architecture gaps, hidden network lookups, port conflicts, and services that report healthy before the API responds. [C01][C01] [C26][C26] [S23][S23] [S24][S24] [S28][S28] [P01][P01]           |
| **Edit, migrate, generate types** | A watcher preserves data, schema edits become reviewable files, and client types can be regenerated from the same schema in CI.                | A reset erases untracked work, Studio-only edits drift, and the CLI and service version change separately. [C24][C24] [S05][S05] [S08][S08] [S20][S20] [D15][D15] [R04][R04] [R06][R06]                      |
| **Seed, inspect, reset**          | A fixture with joins and several roles, stable identifiers, a clean replay, and tools that distinguish fixture cleanup from a workspace reset. | Realistic data copied from production carries access obligations. A whole-database reset makes small fixture changes expensive. [S04][S04] [S06][S06] [S21][S21] [S31][S31] [N06][N06] [N30][N30] [R29][R29] |
| **Sign in and debug**             | Create an identity, inspect what it can see, view a captured link or open the browser, and follow failures through request logs.               | Admin-only examples hide permission bugs. Emulator or function impersonation can bypass parts of sign-in or managed enforcement. [C12][C12] [C28][C28] [F03][F03] [F07][F07] [P06][P06] [A10][A10]           |
| **Run CI and upgrade**            | Start, wait, run, report and stop unattended. Run fresh and preserved-state cases on pinned versions.                                          | Shared mutable state, branch or process leaks, engine drift, and migrations that only work from an empty database. [F02][F02] [N03][N03] [S25][S25] [P07][P07] [R22][R22] [B05][B05] [B07][B07]              |

The repeatable pattern is **a cheap local feedback loop plus a credible deployment check**. PocketBase packages its own SQLite stack. Convex downloads and supervises a backend binary. Firebase emulates several services. Supabase runs multiple services and offers different runtimes. Neon connects to a real database elsewhere. Each removes a different kind of friction. For BaaS, the key uncertainty is the behavior of its existing Postgres code over a single underlying PGlite session. [P01][P01] [C01][C01] [F01][F01] [S23][S23] [N04][N04] [R12][R12]

## Evidence limits and follow-through

- **Performance.** Cold means an empty artifact cache. Warm means dependencies installed and database state present. Measure both from command invocation to a successful API request. Also record time to seed, restart after edit, idle and peak process-tree RSS, disk cache size, and concurrent workspace behavior. Use the same app revision and fixture, record OS, hardware and engine versions, and distinguish fresh from retained data. BaaS-specific measurements remain open. Supabase's CI timing and Appwrite's installer minimum describe different workloads. [S15][S15] [A01][A01]
- **Parity.** BaaS already has a separate Postgres execution path in CI. PGlite proof should exercise startup and introspection, bigint and timestamp serialization, transaction timeouts and error mapping, auth and schema advisory locks, `SKIP LOCKED` job contention, concurrent HTTP plus WebSocket work, and a database client disconnect during a transaction. Use a single application database connection for the first trial and explicitly test competing requests. Decide from the results whether a private Unix socket, a loopback listener, or an in-process adapter is appropriate. If the socket queues indefinitely or loses transaction isolation, keep PGlite opt-in while fixing the transport or narrowing the supported loop. [Database client](../../packages/server/src/db/database-client.ts) · [Schema manager](../../packages/server/src/schema-manager/schema-manager.ts) · [Trigger service](../../packages/server/src/triggers/trigger-service.ts) · [R12][R12] [R22][R22] [R23][R23] [R25][R25]
- **Durability.** Run the same tests after a watcher restart, a stop/start, a crash, and a pinned upgrade of an existing workspace. Pin the package and WASM versions and keep a tested backup/export and restore path before changing workspace formats. Check logical exports on the supported target engine. PGlite data-directory exports and portable SQL dumps are different artifacts. [C05][C05] [P07][P07] [R11][R11] [R13][R13] [R16][R16] [B06][B06]
- **Access.** Reddit, Stack Exchange and Wayback were excluded per this machine's access limits. HN threads were read via Algolia's item API after search. GitHub issues and docs were read as text without launching a browser. Several candidate URLs returned 404. The inventory below uses working canonical sources. This was a documentation and issue review.

### For Sam to open

The following candidate routes returned 404. Working equivalents, where available, are in Sources.

- **Convex** · [Old ARM64 issue route](https://github.com/get-convex/convex-backend/issues/638), [old pinned-download issue route](https://github.com/get-convex/convex-backend/issues/672), [Replicate write-up slug](https://robelest.com/journal/replicate-local-first-layer-for-convex).
- **Supabase** · [CLI v3 blog slug](https://supabase.com/blog/supabase-cli-v3).
- **Directus** · [Old CLI guide](https://directus.com/docs/guides/cli), [old promotion tutorial](https://directus.com/docs/tutorials/migrations/promoting-your-data-model-between-environments), [old SDK TypeScript tutorial](https://directus.com/docs/tutorials/getting-started/using-typescript).
- **Hasura and Xata** · [Old seeds path](https://hasura.io/docs/2.0/migrations-metadata-seeds/seeds/), [old creating-migrations path](https://hasura.io/docs/2.0/migrations-metadata-seeds/migrations/creating-migrations/), [permission testing path](https://hasura.io/docs/2.0/auth/authorization/permission-testing/), [old DDN build path](https://hasura.io/docs/3.0/getting-started/overview/create-local-build/), [Xata blog slug](https://xata.io/blog/postgres-branches).
- **Prisma and PGlite** · [Prisma dev repository path](https://github.com/prisma/dev), [tunnel repository path](https://github.com/prisma/ppg-tunnel), [Prisma dev source path](https://github.com/prisma/orm/tree/main/packages/dev), [old extensions path](https://pglite.dev/docs/extensions).

### Research receipt

| Item                         | Value                                                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run                          | `d5f87ed1-48f4-46bf-aff1-f2ff54f815c5`                                                                                                                                                   |
| Research date and category   | 2026-12-01 · Developer tooling and architecture decision                                                                                                                                 |
| Sam's Research skill SHA-256 | `be17dc0f4ed5b18a0ccefa91e31eee76b866b496e2ffe4740aeac0a22ffa3eb9`                                                                                                                       |
| BaaS source revision         | `0d8a798`                                                                                                                                                                                |
| Open checks                  | BaaS/PGlite parity, offline start with installed dependencies and no workspace, real startup and resource measurements, fixture import and license verification, browser sign-in handoff |

## Ranked BaaS decisions

The command names below are proposals. Priority reflects how often a developer would use each workflow and what it protects.

### 1. Docker-free local dev with PGlite

**Copy.** Convex's supervised startup and PocketBase's durable workspace. Make `baas dev` start PGlite, wait for it, then start the existing BaaS watcher. Keep the workspace under an ignored, checkout-owned directory and preserve it across edits. Offer ephemeral mode for clean runs. Print the mode, workspace path, health URL and caller-scoped `/system/docs` URL. Keep human-readable logs on stderr when a command emits JSON. A warm run should work offline with pinned dependencies in place. Reuse the locally served Scalar bundle. [C01][C01] [C24][C24] [P01][P01] [R01][R01] [R12][R12] · [Scalar implementation](../../packages/server/src/openapi/scalar-docs.ts)

**Avoid.** Hidden latest-version downloads, cloud credentials on first run, binding the development database beyond its intended clients, and implying multi-session equivalence. Preserve BaaS's auth and policy checks even in a local workspace. Keep an explicit route to a developer-supplied real Postgres URL for unsupported workloads. [C26][C26] [F03][F03] [R12][R12] [R22][R22] [R23][R23]

**Decision check.** From a clean checkout with dependencies installed, run the same scoped CRUD, auth, migration and async job scenarios twice, then rerun them with outbound networking disabled. Check persistence and record readiness time and RSS. A missed supported workload or failure under ordinary concurrent app requests delays a default rollout.

### 2. Docker mode for GitHub CI

**Copy.** Keep the current real Postgres 14/17 service matrix and build-image job. Use the same fixture SQL and test-user creation path in both modes. Put BaaS readiness after database readiness. Scope data to one job or isolated worker and surface server plus DB logs on failure. Use a fresh database for migration replay and a separate case to exercise an upgrade from existing state. Keep exit status and cleanup reliable when a suite fails. [S14][S14] [S15][S15] [F02][F02] [R09][R09] [B05][B05] [B07][B07]

**Avoid.** Pointing the reset-capable harness at a shared database or letting a green PGlite smoke test stand in for production Postgres behavior. Add a separate offline smoke test where useful. Keep service provisioning in GitHub Actions unless a concrete integration need calls for more orchestration. [Test harness](../../testing/postgres/src/index.ts) · [CI workflow](../../.github/workflows/ci.yml) · [R12][R12] [B05][B05]

**Decision check.** The same feature smoke cases run in both lanes. The real-engine lanes additionally cover concurrent transactions, multiple workers and any required extensions. A failed CI suite leaves enough output to see whether the database, the server or application behavior failed.

### 3. A `seed` command with a realistic sample

**Copy.** Start with a small **Northwind-style store** with customers, products, orders, line items and two ordinary customer identities. The fixture should exercise one-to-many joins, totals, optional values, pagination and an owned-row filter. An example order can show a customer their own items and an operator all items. Put DDL in a tracked sample migration and rows in a separate versioned fixture with stable IDs. Verify an upstream license and record provenance before redistribution. An original dataset of the same shape is sufficient if copying a port adds uncertainty. Apply a fixture transactionally, report counts and IDs, and refresh the backend's schema view after external DDL. Reusing an existing fixture version should be safe. [S04][S04] [S05][S05] [N26][N26] [B01][B01] [B08][B08] · [Schema refresh](../tables-and-links.md)

| Data candidate      | Fit for BaaS                                                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Northwind-style** | Best first demo. Orders, products, employees and customers are easy to understand. Choose a small fixed subset with an explicit user-to-customer mapping. [B01][B01] [B08][B08]                                                                                |
| **Pagila**          | Strong second fixture for Postgres-native features. Films, rentals and payments exercise relationships. The upstream dataset includes partitions, and its data comes in COPY and INSERT variants. Start with the compatible input for both engines. [B02][B02] |
| **AdventureWorks**  | Useful richer business scenario. Microsoft's published artifacts target SQL Server, so importing them requires a maintained conversion or a verified port. [B03][B03]                                                                                          |
| **TPC-H**           | Useful for an optional scale workload with known query shapes. The benchmark's analytical focus and scale model make it a poor first auth and CRUD demo. [B04][B04]                                                                                            |

**Avoid.** Mandatory large imports, real credentials or customer rows, hidden schema edits, and inserts that send real notifications. Preserve trigger semantics for explicitly tested flows by routing delivery to local substitutes. Types can be a later, explicit output generated from a known caller's OpenAPI contract. Keep live introspection as the server's default. [S08][S08] [S20][S20] [N06][N06] [R06][R06] · [BaaS architecture](../architecture.md) · [BaaS email](../email.md)

**Decision check.** A new developer can query related orders and reproduce the same IDs and permissions in CI. A second seed succeeds without duplication or overwriting an unrelated row. Failed imports leave a consistent workspace.

### 4. A `wipe-seed-data` command with a precise scope

**Copy.** Take the repeatability of Supabase reset and Convex replace. Give this command a smaller scope. Use a fixture ownership record with dataset version and inserted keys. Show a dry-run count by entity, delete through a transaction in dependency order, and refresh only relevant application metadata as needed. Refuse non-owned targets and detect downstream references or edited seed records that would make deletion ambiguous. Keep schema, ordinary developer rows, and unrelated test users in place. Provide a separate full reset for an explicitly selected disposable workspace. [C07][C07] [C11][C11] [S04][S04] [S06][S06] [N05][N05] [R03][R03] [R04][R04]

**Avoid.** Schema drops, broad truncation or unmanaged cascading deletes under a fixture-cleanup command. Check file and job side effects where the fixture creates them. A safe first implementation may only own database rows. [Test harness](../../testing/postgres/src/index.ts) · [Trigger docs](../triggers.md) · [File storage docs](../file-storage.md)

**Decision check.** Seed twice, wipe twice, then seed again. Verify dependent fixture rows are handled, non-fixture records survive, and a mixed-reference case refuses safely. A dry run ought to match what the actual operation removes.

### 5. A `create-test-user` command with optional browser sign-in

**Copy.** Combine Firebase's inspectable users, Supabase's generated links, PocketBase's short impersonation lifetime and Appwrite's identity-aware testing. Create a regular BaaS `human` with an explicit fixture role through the normal user and role paths. Support headless creation with machine-readable user metadata. With `--open`, send a short-lived, single-use exchange code to a configured loopback app landing page and establish the normal BaaS session there. Reuse the existing magic-link exchange and redirect validation where possible. The documented frontend exchange requires an app landing page. BaaS’s default email log provider exposes envelope metadata only. A dev-only local capture provider or handoff should preserve that boundary. [S16][S16] [S17][S17] [F03][F03] [P06][P06] [A07][A07] [A10][A10] · [BaaS auth](../auth.md) · [BaaS email](../email.md)

**Avoid.** Admin impersonation as the default, bearer or refresh tokens in browser URLs or logs, real outbound auth email during a default local run, and implicit access to a shared environment. Guard the handoff with both an owned local workspace and an allowlisted callback. Remove the exchange code from the URL after use and keep headless mode independent of browser availability. [F03][F03] [F07][F07] [P06][P06] · [BaaS auth](../auth.md)

**Decision check.** In the future implementation, sign in as the first customer and verify their order is visible and the second customer's order is denied across REST and applicable WebSocket behavior. Check that replay and expiry fail, CI can create the same role without opening a browser, and an explicit remote target cannot use the dev handoff.

## Sources

183 distinct external sources with readable material. Primary documents establish features and limits. Issue reports and firsthand accounts describe the experience of particular users. The links above point to these sources.

### BaaS workspace

- [README](../../README.md), [quickstart](../quickstart.md), [architecture](../architecture.md), [roadmap](../../TODO.md), [local Compose](../../docker-compose.yml), [GitHub Actions](../../.github/workflows/ci.yml), [Postgres test harness](../../testing/postgres/src/index.ts).
- [Database client](../../packages/server/src/db/database-client.ts), [schema manager](../../packages/server/src/schema-manager/schema-manager.ts), [schema refresh](../tables-and-links.md), [trigger service](../../packages/server/src/triggers/trigger-service.ts), [trigger docs](../triggers.md), [Scalar bundle](../../packages/server/src/openapi/scalar-docs.ts).
- [Auth](../auth.md), [email](../email.md), [file storage](../file-storage.md).

### Convex

- [C01 · Local deployments and anonymous setup][C01]
- [C02 · CLI workflow and deployment commands][C02]
- [C03 · Anonymous development engineering walkthrough][C03]
- [C04 · Deployment selection][C04]
- [C05 · CLI changelog][C05]
- [C06 · Schema definitions and validation][C06]
- [C07 · Data import and replace modes][C07]
- [C08 · Data export][C08]
- [C09 · convex-test mock backend and identities][C09]
- [C10 · End-to-end tests][C10]
- [C11 · Dashboard deployment data tools][C11]
- [C12 · Dashboard logs and invocation tools][C12]
- [C13 · CLI code generation][C13]
- [C14 · CLI function runner and identity flag][C14]
- [C15 · Testing against a local backend][C15]
- [C16 · Deploy keys including anonymous mode][C16]
- [C17 · Backend source and self-hosting context][C17]
- [C18 · Local backend binary download source][C18]
- [C19 · CLI deployment and preview options][C19]
- [C22 · Linux ARM64 backend startup failure report][C22]
- [C23 · Convex and Firebase HN discussion][C23]
- [C24 · Exact dev command and hot reload lifecycle][C24]
- [C25 · Request for native Windows ARM64 backend][C25]
- [C26 · Pinning still checks latest for a new deployment][C26]
- [C28 · Running functions as a user in the dashboard][C28]
- [C29 · Official migrations component][C29]
- [C30 · Available local backend release artifacts][C30]
- [C31 · Developer account of end-to-end types and integrated services on HN][C31]

### Supabase

- [S01 · Local development overview and requirements][S01]
- [S02 · Local-to-team workflow and troubleshooting][S02]
- [S03 · CLI installation and update workflow][S03]
- [S04 · Seed files and execution order][S04]
- [S05 · Database migration workflow][S05]
- [S06 · Local reset behavior and flags][S06]
- [S07 · Local configuration and service settings][S07]
- [S08 · Types from local schema][S08]
- [S09 · Branch lifecycle and preview data][S09]
- [S10 · Branch environments and seed workflow][S10]
- [S11 · GitHub integration for branching][S11]
- [S12 · Local pgTAP database tests][S12]
- [S13 · Local Edge Functions and reload][S13]
- [S14 · Deploy from GitHub Actions][S14]
- [S15 · GitHub Action and experimental stack documentation][S15]
- [S16 · Auth admin create user][S16]
- [S17 · Auth admin generate link][S17]
- [S18 · Local CLI source and usage][S18]
- [S19 · Release history][S19]
- [S20 · Declarative schema diff workflow][S20]
- [S21 · Slow reset seeding report][S21]
- [S22 · Local startup health-check report][S22]
- [S23 · Docker, Podman and native runtimes][S23]
- [S24 · Experimental managed stack command details][S24]
- [S25 · v3 target and configuration breaking changes][S25]
- [S26 · Docker PostgreSQL shared memory reporting fix][S26]
- [S27 · Per-service CPU and memory limits][S27]
- [S28 · Wait for PostgREST after reset fix][S28]
- [S29 · CLI local type generation and Podman issue][S29]
- [S30 · Local stack reset locks change][S30]
- [S31 · Snapshot and restore feature request][S31]
- [S32 · Community request for separate local dev and test targets][S32]
- [S33 · Author discussion of short-lived stack instances][S33]
- [S34 · Discussion of local migrations and Postgres tooling][S34]
- [S36 · CLI v2 config-as-code and seed workflow][S36]

### Directus

- [D01 · Self-hosted quickstart with Studio][D01]
- [D02 · Docker installation and updates][D02]
- [D05 · Schema snapshot, diff and apply API][D05]
- [D06 · Config for extensions and reload][D06]
- [D07 · Studio user management and impersonation][D07]
- [D09 · Authentication API][D09]
- [D10 · Directus upgrade and breaking changes][D10]
- [D11 · Self-hosted configuration][D11]
- [D12 · User creation API][D12]
- [D13 · Practitioners discussing Directus on HN][D13]
- [D14 · Snapshot and schema apply round-trip issue][D14]
- [D15 · Upgrade and existing schema diff regression][D15]
- [D16 · Canonical bootstrap and custom migrations documentation][D16]
- [D17 · Environment Sync and version compatibility][D17]
- [D18 · Maintainer Environment Sync RFC and rollback discussion][D18]
- [D19 · CLI schema apply implementation and preview][D19]
- [D20 · SDK typing and configuration examples][D20]
- [D21 · Data model migration tutorial source][D21]

### Firebase

- [F01 · Emulator Suite overview and coverage][F01]
- [F02 · Install, Java, export, import and emulators:exec][F02]
- [F03 · Authentication emulator and production differences][F03]
- [F04 · Firestore emulator and production differences][F04]
- [F05 · Functions emulator, reload and runtime caveats][F05]
- [F06 · Storage emulator and cloud differences][F06]
- [F07 · Security Rules tests and fake identities][F07]
- [F08 · Rules tests and requests tracing codelab][F08]
- [F09 · Firebase CLI releases][F09]
- [F10 · Emulator example and fixture scripts][F10]
- [F11 · Data Connect emulator, embedded Postgres and SDK generation][F11]
- [F12 · Pub/Sub emulator memory report][F12]
- [F13 · Support request for scheduled functions][F13]
- [F14 · Firenook author report about emulator performance][F14]
- [F15 · Practitioner React and emulator walkthrough][F15]

### PocketBase

- [P01 · Download and single executable quickstart][P01]
- [P02 · Production caveats, backups and upgrades][P02]
- [P03 · JavaScript migration files and automigrate][P03]
- [P04 · Extension via Go and JS][P04]
- [P05 · Collections and SQLite][P05]
- [P06 · Auth workflows and impersonation][P06]
- [P07 · Superuser CLI and settings upgrade example][P07]
- [P08 · Changelog and upgrade notes][P08]
- [P09 · Web API records and impersonation endpoint][P09]
- [P10 · Practitioner discussion of single-file PocketBase][P10]
- [P11 · PocketBase launch and maintainer answers][P11]

### Appwrite

- [A01 · Self-hosted Docker install][A01]
- [A02 · Self-hosted installation and feature boundary][A02]
- [A03 · CLI installation and project commands][A03]
- [A05 · Upgrade and migrate self-hosted installations][A05]
- [A06 · Self-hosted backup and restore][A06]
- [A07 · Users API, token and session controls][A07]
- [A08 · Project config via CLI][A08]
- [A09 · Appwrite launch and practitioner discussion][A09]
- [A10 · Local functions, reload and impersonation][A10]
- [A11 · CLI project setup and migration engineering walkthrough][A11]

### Neon

- [N01 · Neon branching, isolation and branch types][N01]
- [N02 · Neon CLI branch creation and deletion][N02]
- [N03 · Neon GitHub Actions guide][N03]
- [N04 · Neon Local Docker proxy and ephemeral branches][N04]
- [N05 · Neon branching and restore restrictions][N05]
- [N06 · Neon schema-only branches][N06]
- [N25 · Shepherd's use of Neon branches in CI][N25]

### Nhost

- [N07 · Nhost local development guide][N07]
- [N08 · Nhost CLI command documentation][N08]
- [N09 · Nhost CLI source][N09]
- [N21 · Nhost local seed workflow][N21]
- [N22 · Nhost CLI reference][N22]
- [N23 · Nhost cloud development alternative][N23]

### Hasura

- [N10 · Hasura v2 getting started with Docker][N10]
- [N11 · Hasura v2 migrations, metadata and seeds][N11]
- [N15 · Hasura v2 GraphQL API reference][N15]
- [N26 · Hasura v2 manage seeds][N26]
- [N27 · Hasura v2 manage SQL migrations][N27]
- [N28 · Hasura v2 manage GraphQL metadata][N28]
- [N29 · Hasura v2 automatic application in Docker][N29]
- [N34 · Hasura DDN local build with Docker Compose][N34]
- [N35 · Hasura DDN local build announcement][N35]
- [N36 · Hasura DDN versions and generation][N36]

### Xata

- [N17 · Xata present product and docs][N17]
- [N18 · Xata CLI package][N18]
- [N19 · Xata legacy TypeScript client and codegen][N19]
- [N24 · Xata open-source platform announcement on HN][N24]
- [N30 · Xata branch behavior and data choices][N30]
- [N31 · Xata platform branch operations][N31]
- [N32 · Xata Core self-managed branch engine][N32]
- [N33 · Xata GitHub App automatic branch lifecycle][N33]

### Prisma

- [R01 · Prisma local Postgres CLI and ports][R01]
- [R03 · Prisma seed command and version behavior][R03]
- [R04 · Prisma dev versus production migrations][R04]
- [R05 · Prisma shadow database and drift detection][R05]
- [R06 · Prisma generate][R06]
- [R07 · Prisma Studio usage][R07]
- [R08 · Prisma v7 breaking changes][R08]
- [R09 · Prisma database integration tests][R09]
- [R19 · Prisma 7 release and CLI workflow changes][R19]
- [R27 · Prisma local Postgres binding tracking issue][R27]
- [R28 · Published Prisma dev package metadata][R28]
- [R30 · Prisma 8 release candidate and upgrade path][R30]

### PGlite

- [R10 · PGlite package, persistence and single connection][R10]
- [R11 · PGlite constructor, transactions and data export][R11]
- [R12 · PGlite socket and multiplexing caveat][R12]
- [R13 · PGlite filesystems and persistence][R13]
- [R15 · PGlite source and docs][R15]
- [R16 · PGlite release history][R16]
- [R17 · Official PGlite socket package implementation][R17]
- [R20 · PGlite practitioner reports on HN][R20]
- [R21 · PGlite launch and engineering discussion][R21]
- [R22 · Pooled clients and extended-protocol interleaving report][R22]
- [R23 · Disconnect during a transaction report][R23]
- [R24 · Queue error recovery patch][R24]
- [R25 · Extended query batch isolation patch][R25]
- [R26 · PGlite supported extensions][R26]
- [R29 · Numeric practitioner report on PGlite integration tests][R29]

### Sample data and CI

- [B01 · Northwind Postgres port and upstream links][B01]
- [B02 · Pagila schema, inputs and license][B02]
- [B03 · Microsoft AdventureWorks editions and engine][B03]
- [B04 · TPC-H benchmark specification and scale factors][B04]
- [B05 · GitHub Actions Postgres service containers][B05]
- [B06 · Postgres logical dump docs][B06]
- [B07 · Testcontainers Postgres isolated tests][B07]
- [B08 · Northwind upstream sample repository][B08]

[A01]: https://appwrite.io/docs/advanced/self-hosting/installation
[A02]: https://appwrite.io/docs/advanced/self-hosting
[A03]: https://appwrite.io/docs/tooling/command-line/installation
[A05]: https://appwrite.io/docs/advanced/self-hosting/production/updates
[A06]: https://appwrite.io/docs/advanced/self-hosting/production/backups
[A07]: https://appwrite.io/docs/references/cloud/server-nodejs/users
[A08]: https://appwrite.io/docs/tooling/command-line/commands
[A09]: https://news.ycombinator.com/item?id=30769044
[A10]: https://appwrite.io/docs/products/functions/develop-locally
[A11]: https://appwrite.io/blog/post/introducing-new-appwrite-cli
[B01]: https://github.com/pthom/northwind_psql
[B02]: https://github.com/devrimgunduz/pagila
[B03]: https://learn.microsoft.com/en-us/sql/samples/adventureworks-install-configure?view=sql-server-ver17
[B04]: https://www.tpc.org/tpch/
[B05]: https://docs.github.com/en/actions/tutorials/use-containerized-services/create-postgresql-service-containers
[B06]: https://www.postgresql.org/docs/current/app-pgdump.html
[B07]: https://node.testcontainers.org/modules/postgresql/
[B08]: https://github.com/microsoft/sql-server-samples/tree/master/samples/databases/northwind-pubs
[C01]: https://docs.convex.dev/cli/local-deployments
[C02]: https://docs.convex.dev/cli/overview
[C03]: https://stack.convex.dev/anonymous-development
[C04]: https://docs.convex.dev/cli/reference/deployment
[C05]: https://raw.githubusercontent.com/get-convex/convex-backend/main/npm-packages/convex/CHANGELOG.md
[C06]: https://docs.convex.dev/database/schemas
[C07]: https://docs.convex.dev/database/import-export/import
[C08]: https://docs.convex.dev/database/import-export/export
[C09]: https://docs.convex.dev/testing/convex-test
[C10]: https://docs.convex.dev/testing/ci
[C11]: https://docs.convex.dev/dashboard/deployments/data
[C12]: https://docs.convex.dev/dashboard/deployments/logs
[C13]: https://docs.convex.dev/cli/reference/codegen
[C14]: https://docs.convex.dev/cli/reference/run
[C15]: https://docs.convex.dev/testing/convex-backend
[C16]: https://docs.convex.dev/cli/deploy-key-types
[C17]: https://github.com/convex/convex-backend
[C18]: https://raw.githubusercontent.com/get-convex/convex-backend/main/npm-packages/convex/src/cli/lib/localDeployment/download.ts
[C19]: https://docs.convex.dev/cli/reference/deploy
[C22]: https://github.com/convex/convex-backend/issues/619
[C23]: https://news.ycombinator.com/item?id=31831623
[C24]: https://docs.convex.dev/cli/reference/dev
[C25]: https://github.com/convex/convex-backend/issues/638
[C26]: https://github.com/convex/convex-backend/issues/672
[C28]: https://docs.convex.dev/dashboard/deployments/functions
[C29]: https://github.com/convex/migrations
[C30]: https://github.com/convex/convex-backend/releases
[D01]: https://directus.com/docs/getting-started/create-a-project
[D02]: https://directus.com/docs/self-hosting/deploying
[D05]: https://directus.com/docs/api/schema
[D06]: https://directus.com/docs/configuration/extensions
[D07]: https://directus.com/docs/guides/auth/access-control
[D09]: https://directus.com/docs/api/authentication
[D10]: https://directus.com/docs/releases/breaking-changes
[D11]: https://directus.com/docs/configuration/general
[D12]: https://directus.com/docs/api/users
[D13]: https://news.ycombinator.com/item?id=43150116
[D14]: https://github.com/directus/directus/issues/20439
[D15]: https://github.com/directus/directus/issues/25760
[D16]: https://directus.com/docs/configuration/migrations
[D17]: https://directus.com/docs/guides/environment-sync
[D18]: https://community.directus.com/t/directus-environment-sync-rfc/2362
[D19]: https://github.com/directus/directus/blob/main/api/src/cli/commands/schema/apply.ts
[D20]: https://directus.com/docs/guides/connect/sdk
[D21]: https://github.com/directus/docs/blob/main/content/tutorials/4.migration/promoting-changes-between-environments-in-directus.md
[F01]: https://firebase.google.com/docs/emulator-suite
[F02]: https://firebase.google.com/docs/emulator-suite/install_and_configure
[F03]: https://firebase.google.com/docs/emulator-suite/connect_auth
[F04]: https://firebase.google.com/docs/emulator-suite/connect_firestore
[F05]: https://firebase.google.com/docs/emulator-suite/connect_functions
[F06]: https://firebase.google.com/docs/emulator-suite/connect_storage
[F07]: https://firebase.google.com/docs/rules/unit-tests
[F08]: https://firebase.google.com/codelabs/firebase-emulator
[F09]: https://github.com/firebase/firebase-tools/releases
[F10]: https://github.com/firebase/quickstart-testing
[F11]: https://firebase.google.com/docs/sql-connect/data-connect-emulator-suite
[F12]: https://github.com/firebase/firebase-tools/issues/9744
[F13]: https://github.com/firebase/firebase-tools/issues/2034
[F14]: https://news.ycombinator.com/item?id=50378643
[F15]: https://blog.logrocket.com/using-firebase-emulator-suite-and-react-for-local-first-development/
[N01]: https://neon.com/docs/introduction/branching
[N02]: https://neon.com/docs/guides/branching-neon-cli
[N03]: https://neon.com/docs/guides/branching-github-actions
[N04]: https://neon.com/docs/local/neon-local
[N05]: https://neon.com/docs/guides/reset-from-parent
[N06]: https://neon.com/docs/guides/branching-schema-only
[N07]: https://docs.nhost.io/platform/cli/local-development
[N08]: https://docs.nhost.io/platform/cli
[N09]: https://github.com/nhost/nhost/tree/main/cli
[N10]: https://hasura.io/docs/2.0/getting-started/docker-simple/
[N11]: https://hasura.io/docs/2.0/migrations-metadata-seeds/overview/
[N15]: https://hasura.io/docs/2.0/api-reference/graphql-api/index/
[N17]: https://xata.io/docs/overview
[N18]: https://github.com/xataio/cli
[N19]: https://github.com/xataio/client-ts
[N21]: https://docs.nhost.io/platform/cli/seeds
[N22]: https://docs.nhost.io/reference/cli/commands
[N23]: https://docs.nhost.io/platform/cli/cloud-development
[N24]: https://news.ycombinator.com/item?id=47803480
[N25]: https://neon.com/blog/adopting-neon-branching-in-ci-cd-pipelines-a-practical-story-by-shepherd
[N26]: https://hasura.io/docs/2.0/migrations-metadata-seeds/manage-seeds/
[N27]: https://hasura.io/docs/2.0/migrations-metadata-seeds/manage-migrations/
[N28]: https://hasura.io/docs/2.0/migrations-metadata-seeds/manage-metadata/
[N29]: https://hasura.io/docs/2.0/migrations-metadata-seeds/auto-apply-migrations/
[N30]: https://xata.io/docs/core-concepts/branching
[N31]: https://xata.io/docs/platform/branch
[N32]: https://xata.io/open-source/xata-core
[N33]: https://xata.io/blog/introducing-the-xata-github-app
[N34]: https://hasura.io/docs/3.0/deployment/self-hosted/docker-compose-simple/
[N35]: https://hasura.io/blog/announcing-local-development-support-for-hasura-ddn
[N36]: https://hasura.io/docs/3.0/help/faq/
[P01]: https://pocketbase.io/docs/
[P02]: https://pocketbase.io/docs/going-to-production/
[P03]: https://pocketbase.io/docs/js-migrations/
[P04]: https://pocketbase.io/docs/js-overview/
[P05]: https://pocketbase.io/docs/collections/
[P06]: https://pocketbase.io/docs/authentication/
[P07]: https://pocketbase.io/v023upgrade/go/
[P08]: https://github.com/pocketbase/pocketbase/releases
[P09]: https://pocketbase.io/docs/api-records/
[P10]: https://news.ycombinator.com/item?id=46075320
[P11]: https://news.ycombinator.com/item?id=32013330
[R01]: https://www.prisma.io/docs/local-development/postgres
[R03]: https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/seeding
[R04]: https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production
[R05]: https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database
[R06]: https://www.prisma.io/docs/orm/v7/prisma-client/setup-and-configuration/generating-prisma-client
[R07]: https://www.prisma.io/docs/studio/getting-started
[R08]: https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7
[R09]: https://www.prisma.io/docs/orm/v7/prisma-client/testing/integration-testing
[R10]: https://pglite.dev/docs/
[R11]: https://pglite.dev/docs/api
[R12]: https://pglite.dev/docs/pglite-socket
[R13]: https://pglite.dev/docs/filesystems
[R15]: https://github.com/electric-sql/pglite
[R16]: https://github.com/electric-sql/pglite/releases
[R17]: https://github.com/electric-sql/pglite/tree/main/packages/pglite-socket
[R19]: https://github.com/prisma/orm/releases/tag/7.0.0
[R20]: https://news.ycombinator.com/item?id=46146133
[R21]: https://news.ycombinator.com/item?id=41224689
[R22]: https://github.com/electric-sql/pglite/issues/1046
[R23]: https://github.com/electric-sql/pglite/issues/985
[R24]: https://github.com/electric-sql/pglite/pull/1094
[R25]: https://github.com/electric-sql/pglite/issues/1192
[R26]: https://pglite.dev/extensions/
[R27]: https://github.com/prisma/orm/issues/29366
[R28]: https://registry.npmjs.org/@prisma%2Fdev/latest
[R29]: https://numeric.substack.com/p/righting-integration-testings-wrongs
[R30]: https://www.prisma.io/docs/guides/upgrade-prisma-orm
[S01]: https://supabase.com/docs/guides/local-development
[S02]: https://supabase.com/docs/guides/local-development/cli-workflows
[S03]: https://supabase.com/docs/guides/local-development/cli/getting-started
[S04]: https://supabase.com/docs/guides/local-development/seeding-your-database
[S05]: https://supabase.com/docs/guides/deployment/database-migrations
[S06]: https://supabase.com/docs/reference/cli/supabase-db-reset
[S07]: https://supabase.com/docs/guides/local-development/cli/config
[S08]: https://supabase.com/docs/guides/api/rest/generating-types
[S09]: https://supabase.com/docs/guides/deployment/branching
[S10]: https://supabase.com/docs/guides/deployment/branching/working-with-branches
[S11]: https://supabase.com/docs/guides/deployment/branching/github-integration
[S12]: https://supabase.com/docs/guides/local-development/testing/overview
[S13]: https://supabase.com/docs/guides/functions/development-environment
[S14]: https://supabase.com/docs/guides/deployment/managing-environments
[S15]: https://github.com/supabase/setup-cli
[S16]: https://supabase.com/docs/reference/javascript/auth-admin-createuser
[S17]: https://supabase.com/docs/reference/javascript/auth-admin-generatelink
[S18]: https://github.com/supabase/cli
[S19]: https://github.com/supabase/cli/releases
[S20]: https://supabase.com/docs/guides/local-development/declarative-database-schemas
[S21]: https://github.com/supabase/cli/issues/6686
[S22]: https://github.com/supabase/cli/issues/3512
[S23]: https://supabase.com/docs/guides/local-development/docker-and-native-runtimes
[S24]: https://raw.githubusercontent.com/supabase/cli/develop/apps/cli/docs/stack-commands.md
[S25]: https://github.com/orgs/supabase/discussions/52779
[S26]: https://github.com/supabase/cli/pull/7737
[S27]: https://github.com/supabase/cli/issues/7567
[S28]: https://github.com/supabase/cli/pull/7716
[S29]: https://github.com/supabase/cli/issues/5650
[S30]: https://github.com/supabase/cli/pull/7907
[S31]: https://github.com/supabase/cli/issues/7900
[S32]: https://github.com/orgs/supabase/discussions/14329
[S33]: https://news.ycombinator.com/item?id=49100518
[S34]: https://news.ycombinator.com/item?id=39627941
[S36]: https://supabase.com/blog/cli-v2-config-as-code
[C31]: https://news.ycombinator.com/item?id=43491476
