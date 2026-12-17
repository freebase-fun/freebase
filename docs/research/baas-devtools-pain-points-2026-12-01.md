# Local development pain points in backend-as-a-service tools

2026-12-01

> Research done with AI (OpenAI Codex agent, Sol), directed and reviewed by Sam Carlton. Verify before relying on it.
>
> Written 2026-12-01 against commit `0d8a798`, when this project was still called BaaS / Backend-in-a-Box (now Freebase). Since then the repo gained `seed:mvp`, `seed:wipe` and a dev-to-prod spec, so read "BaaS" as Freebase and check the "current state" notes against today's code.

The local loop works when a developer can start the backend, load familiar data, sign in as the right person, and reproduce a failure on another machine. Backend tools make parts of that loop easy, then lose time to runtime setup, hidden state, or differences between local and hosted environments.

**Recommendation.** Prototype a Docker-free daily loop with PGlite. Keep real Postgres in GitHub CI. Give both modes the same fixtures and auth checks. Make demo rows safe to remove and test users easy to sign in as through the normal auth path.

| Daily job                  | Where developers get stuck                                                                                             | BaaS direction                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Start, edit and inspect    | Native binaries can need downloads and ports. Docker stacks add image pulls and service health checks. [C01][] [S01][] | One command, with a visible data path and logs.                                     |
| Test the change            | Emulators and embedded databases can miss production behavior. [F02][] [E06][]                                         | Use PGlite for iteration and real Postgres to check the release.                    |
| Recreate data and identity | Reset can erase scratch data. A simulated identity can skip sign-in logic. [S17][] [IU27841][]                         | Load a known fixture, remove only its rows, and sign in through the real auth flow. |

## Starting point in BaaS

- The checkout runs one Node server against Postgres 14+. The quickstart uses Postgres 16 in Compose and the dev script watches server code. The server loads environment configuration and initializes its own `system_*` tables on boot. The DB client uses `pg.Pool` and Kysely with transaction-local statement timeouts. [README](../../README.md) · [Quickstart](../quickstart.md) · [CLI](../../packages/server/src/cli.ts) · [Database client](../../packages/server/src/db/database-client.ts)
- GitHub Actions already provides Postgres 14 and 17 service containers and builds the BaaS image in the 17 job. The integration runner can use `TEST_DATABASE_URL`. The runner currently resets the entire `public` schema on that URL. It needs a disposable CI target. Docker mode should build on this path. [CI workflow](../../.github/workflows/ci.yml) · [Test runner](../../testing/postgres/src/index.ts)
- The same server gates REST, MCP and WebSockets with live role and policy data. The API explorer and schema reload already exist. The browser admin UI, tracked config export and upgrades to managed system tables are roadmap items. [Architecture](../architecture.md) · [Auth](../auth.md) · [TODO](../../TODO.md)

## Convex

**First run and offline use.** `npx convex dev` can provision an anonymous local deployment without signing in. The CLI downloads the native backend on a cold setup, runs it as a child process, and watches files to type-check, regenerate bindings and push changes. Closing the parent takes down the backend and clears its logs. New deployments use project-local `.convex` state as of CLI 1.32, with existing deployments grandfathered. The earlier single-command write-up describes a home-directory path. Treat that as release history. [C01][] [C02][] [C03][] [C04][] [C05][] [C21][]

- **Version and download failures.** The changelog records GitHub download rate-limit fixes and deterministic Windows code-generation ordering fixes. Reports cover undocumented Node requirements on an older CLI, Windows ARM64 artifacts, and a pinned backend that still tried to fetch the latest release during first-run provisioning. The maintainer closed a previous offline failure after fixing reuse of an already-selected cached binary, with cold and new-project cases called out separately. Reports about telemetry and activity pings show why a warm-start test should run with networking disabled. An account-free setup can still need internet on the first run. [IC153][] [IC638][] [IC672][] [IC635][] [IJ73][] [C24][] [IJ131][] [C05][]
- **Process and workspace collisions.** The most-reacted backend issue in the title search asked for predictable local ports. Other reports concern automatic `.env.local` writes, one-shot commands lingering after readiness, and the local bind address. The CLI removed misleading `--local` and `--cloud` flags in 1.40 in favor of explicit deployment selection. In 1.41, anonymous deployments got separate dashboard servers to prevent the dashboard from selecting the wrong backend. [IC288][] [IJ93][] [IJ195][] [IC200][] [C05][]
- **Startup time and resource use.** One Linux report on CLI 1.43 and a September 2026 binary observed a first schema push with many indexes and a search index take 30–90 seconds intermittently, against 3–10 seconds when that case ran normally. Another report observed abandoned executor directories roughly 75–100 MB each and a commenter saw orphaned processes on macOS. Other reports describe schema-evaluation and runtime timeouts. These are versioned observations with different triggers. They do not establish a typical boot time or memory footprint. [IC586][] [IC580][] [IC578][] [IC611][] [IC608][]

**Parity, tests and auth.** The local binary exercises the real backend more closely than `convex-test`, including backend limits. The mock can control time and inject an identity with `withIdentity`. That helps test permission logic, while an actual login is needed to test token verification, redirects and session state. Local Node actions use the installed Node, have host filesystem access, and lack cloud ingress for provider callbacks unless you provide a reachable endpoint. CI can run the project test script or provision its own deployment. The local runner has scheduling and determinism tradeoffs. [C01][] [C06][] [C07][] [C12][] [C22][] [C23][]

**Data, logs and upgrades.** The import guide uses CSV, JSONL or ZIP. Replacing a table with empty JSONL clears it. Importing a ZIP fixture can bring IDs and relationships across when its formats support them. Data transformations still require application-level migrations even though schema changes are declared in TypeScript. Function logs can be tailed and correlated by request ID, with short dashboard history. Local dashboard access has browser-specific localhost limits. CLI 1.45 replaced the old snapshot export/import upgrade step with an in-place upgrade, addressing time and prompts tied to local data size. [C04][] [C05][] [C08][] [C09][] [C16][] [C17][] [C01][]

**Hosted and self-hosted costs.** Cloud previews and usage have plan limits, and the local guide calls out linked cloud AI Gateway usage as billable even when the function runs locally. Self-hosting keeps the Convex programming model but adds responsibility for storage, admin keys, backups and coordinated backend/dashboard upgrades. One dashboard HTTP 500 report and reports about SQLite runtime behavior illustrate separate maintenance surfaces. Convex's own migration demo rewrites queries, mutations, actions, subscriptions and transaction boundaries when leaving the runtime for Postgres. It is a vendor demonstration of effort. One HN developer said the extent of an app rewrite kept them from adopting Convex in the first place. [C01][] [C14][] [C15][] [C18][] [C19][] [IC553][] [IC495][] [M04][] [HN41260776][]

## Supabase

**The CLI installs quickly. The stack has a longer path to readiness.** The npm route needs Node 20+, and the default `supabase start` workflow needs a Docker-compatible runtime. First run pulls the service images and tooling. The CLI reference recommends at least **7 GB RAM** for all services and lets developers exclude unused services. Local Studio and email capture come with the stack. Edge Functions use the hot-reload setting for local changes and have a V8 inspector path. Calling back into the host from a container can require different hostnames. Cached services can support local work offline, but check each operation separately, including typegen, image pulls, OAuth and optional services. [S01][] [S08][] [S24][] [IS265][] [IS3546][] [S32][]

**Docker-free Supabase has a different startup contract.** The experimental `stack` workflow began in CLI 2.119.0 and remains opt-in in v3. On supported Linux and Apple silicon macOS, native mode downloads verified archives and runs services as separate host processes. Windows and Intel Macs still need a container runtime. Postgres starts first and other services can start on demand. Native mode still needs a first-run download and shares the host's process table and file locks. It keeps state separately from standard Docker development. Current docs recommend containers when running several local projects. Early reports cover a Functions restart that failed and gateway keep-alive behavior seen in local dev and CI. [S33][] [S34][] [S35][] [S36][] [IS7009][] [IS6975][]

| Reported failure                                                    | Scope and follow-through                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Storage migration prevented startup** (41 reactions, 21 comments) | Linking a project could leave Storage migration state that the local image did not understand. A reporter confirmed the fix in CLI 2.62.10. A separate linked Postgres image regression was fixed in image versions 15.8.1.095 and 17.4.1.038, per a maintainer. [IS4466][] [RLS01][] [IS3632][]                                                                                                                                                                                                |
| **Docker or service health failure hid the cause**                  | Podman support took two years from request to closure, and its health-check fixes went through a targeted PR. Other threads report Vector health failures and CI packages going missing during an upgrade. One connection bug behaved differently with `--debug`. [IS265][] [PRS2359][] [IS2588][] [IS5257][] [IS4142][]                                                                                                                                                                        |
| **CI depended on platform schemas and CLI version**                 | An upgrade exposed `pgsodium` assumptions. A typegen regression in 2.106.0 demanded a cloud token even for local or URL-based generation. The maintainer linked a patch and suggested pinning to 2.105.0 in the interim. Current docs describe local and GitHub Actions typegen paths. [IS3358][] [IS5551][] [PRS5553][] [S07][] [S09][]                                                                                                                                                        |
| **Studio behaved differently across modes**                         | Local log views returned 500/502 in reported versions. Local/self-hosted SQL snippets took from October 2023 to January 2026 for a documented solution (49 reactions, 74 comments). An auth-hook impersonation report shows that reading user metadata in Studio cannot test claims made during sign-in. A user-deletion regression was confirmed fixed in CLI 2.15.8, followed by a later report of the symptom. [IU18891][] [IU33549][] [IU17941][] [S29][] [IU27841][] [IU32901][] [RLS03][] |

**Local auth is useful when you set it up like the hosted flow.** Mailpit catches local sign-in and reset messages, and test phone numbers can use fixed codes. Email confirmation defaults differ between local and hosted setups. The workflow guide distinguishes seeded records from login-capable users and recommends the Auth admin API or Studio for the latter. Run at least one real sign-in with the intended claims, callback URL and role. [S30][] [S31][] [S08][] [IU27841][]

**Schema drift is expensive to debug.** Teams can capture schema changes from Studio or generate migrations from declared schema files. These two workflows have different inputs. Editing the remote dashboard can bypass the migration history. A long-running `db diff` thread documented the legacy engine omitting a view's `security_invoker` option (28 reactions, January 2023 to January 2026). One commenter said this drove them away. A maintainer pointed to pg-delta and a user verified that case. Current guides make pg-delta the default and describe a separate command for declarative sync. Other reports documented missing grants and repeated JOIN-view diffs in older CLI versions. Review migration SQL and test a clean replay before assuming that a successful generation preserved behavior. [S02][] [S04][] [S19][] [IS792][] [IS4027][] [IS4068][] [RLS02][] [S25][]

**A reset is a rebuild.** Supabase applies migrations, then runs seed files in configured order. A local reset can lose scratch rows. Refreshing a preview by recreating it can lose ad hoc test edits, too. Older reports cover seeds firing triggers and generating duplicate keys, CLI SQL seeding with `COPY`, and an extra `supabase/` prefix in the branch executor. The request for a schema-specific reset matters for BaaS because deleting demo rows should not require destroying the developer's working database. [S03][] [S17][] [S06][] [IS184][] [IS2636][] [IS1420][] [IS4793][] [IS2626][]

**Target selection and branches.** Old reports describe opaque linked targets, a destructive confirmation defaulting to yes, and difficulty avoiding accidental writes to production. CLI v3 defaults database commands that can run locally to the local stack, requires explicit remote targeting for them, and defaults hosted write confirmations to No. Hosted-only commands can still pick the linked project. Hosted branches are data-less by default, with exceptions when explicitly populated. They can drift after another branch merges. New branch permissions can differ if grants were never recorded in a migration. Preview teardown on PR close differs from persistent environments. Dedicated project compute accrues while running and branch compute is a separate line item. The pricing page says free projects pause after a week of inactivity. A solo developer on HN reported 402s across their app after exceeding the free egress allowance. A highly reacted GitHub request asked for a lower paid tier. [IS4637][] [IS3910][] [IS1875][] [S18][] [S35][] [S05][] [S06][] [S26][] [IS3551][] [S21][] [S22][] [S23][] [S14][] [IU4792][] [HN47846253][]

**Self-hosting and leaving.** Self-hosted Studio manages one project, with many settings in environment variables. Operators own upgrades, secrets, backup and restore. Logs and analytics take extra configuration in the published Compose setup. Reports include self-hosting documentation gaps and storage setup trouble. Supabase's restore docs spell out managed-schema customizations and encryption key handling. For actual exits, fuyu.gg reports that moving Postgres was easier than replacing Supabase Auth and rewriting app calls. Tabhive describes using a direct SQL connection before moving to PlanetScale and Better Auth. Jesse Peplinski reports migrating in slices to Convex and finding OAuth and waitlist regressions only in browser smoke tests. Yves moved Supabase hosting while switching from Firebase Auth and had to arrange SMTP and change email templates. The common dependency is the behavior around the rows. [S11][] [S12][] [S16][] [S20][] [IU12963][] [IU16857][] [M01][] [M02][] [M03][] [M05][]

## Directus

**Startup, persistence and watch mode.** The documented Docker quickstart starts Studio and the API together. Use mounted database, uploads and extensions for persistence and pin the image. An initial admin can be provisioned through environment variables for automation. Reports cover a container starting before Postgres was ready, missing SQLite bindings after 11.5.0, and a PM2 restart loop in 11.10.1 that the 11.10.2 release addresses. Extension iteration spans a bundle watcher and Directus's own reload path. Windows bind mounts may need polling. The docs also flag an incompatibility between auto-reload and an external extension storage location. [D01][] [D07][] [D16][] [D17][] [ID20542][] [ID24727][] [ID25673][] [D12][] [ID18721][] [ID20169][] [ID20380][]

**Schema, config and content change on separate tracks.** The schema API snapshots collections, fields and relations, with version/vendor compatibility and a target hash to detect stale diffs. Custom hydration migrations depend on schema order. The newer Environment Sync workflow writes schema and config to Git, shows a plan, and tracks ID mappings across instances. App content still has its own transfer path. A snapshot bug made already-created tables look new to Directus. Users combining app SQL migrations with Directus reported being pinned to 11.9.3 more than a year later. Another thread documented stale metadata after snapshot apply that surfaced as a permission error. [D04][] [D13][] [D14][] [D15][] [ID25760][] [ID17117][] [ID20428][] [ID6359][]

**Upgrades can invalidate local assumptions.** Directus 12 introduced active license enforcement with immediate enforcement on new instances and a 30-day grace period on upgrades. Its release notes name SSO and custom access rules among the affected features. A 12.1.1 report hit a collection cap from the CLI despite an active license in Studio, which mattered for CI. Separately, an HN commenter who had run Directus in healthcare said an earlier license change drove them away. Another practitioner described switching to Django after auth integration friction. These are firsthand reasons for moving, with limited detail on cutover effort. [D11][] [ID27833][] [HN43150116][] [HN32067627][]

## Other tools

### Firebase Emulator Suite

A subset of services uses Java, downloaded emulators need caching, and ports and shutdown can fail. CLI v15 requires Java 21 even though the general setup guide still lists 11+. Firestore's emulator does not enforce compound indexes or every production limit. With a real project ID, calls to services you forgot to emulate may reach the hosted project. The auth emulator can seed users and simulate flows, but it emits unsigned tokens and omits production rate limits. [F01][] [F02][] [F03][] [F06][] [F07][] [IF2027][] [IF2379][] [IF3578][]

**BaaS implication.** Use a disposable target by default and document exactly what passes locally. Follow Firebase's `emulators:exec` pattern for a bounded CI lifecycle.

**What shipped and what still diverges.** User requests for an auth emulator (193 reactions) and export on exit eventually shipped. The older Firestore index request remained open after more than six years (146 reactions), as did the scheduled-functions request (141 reactions). The Storage emulator's signed-URL request is another open gap. Auth supports a UI, programmatic user creation and local provider flows, while data snapshots can import/export between runs. The Functions emulator has local logs and a shell, and the rules test SDK can inject identities and clear data. A competing emulator's author reported large local data runs hitting the JVM's memory limit. That is firsthand pain but the competing product's speedups are self-reported, without a comparison on BaaS workloads. [IF1677][] [IF2224][] [IF2027][] [IF2034][] [IF3400][] [F01][] [F03][] [F04][] [F05][] [F07][] [F08][] [HN50378643][]

**Leaving Firebase.** Traba reports that increasingly relational queries and per-operation costs drove a gradual Firestore-to-Postgres migration. A second developer describes rewriting Firestore and Functions while retaining Firebase Auth because continuity for users still mattered. These are firsthand migration accounts. Their effort and cost vary with data model and deployment. [M08][] [M09][]

### PocketBase

Extract a native binary and run `serve`. SQLite data lives under `pb_data`, migrations and hooks live separately, and the admin dashboard ships with the server. A two-year CSV/JSON import request drew 91 reactions and closed as out of scope. A backup request exposed the distinction between copying `pb_data` and reconstructing app code. Pre-1.0 upgrades can require application and auth changes, as the 0.23 migration shows. An HN user said they switched to TrailBase over nullable-column behavior. [P01][] [P02][] [P03][] [P04][] [P05][] [P06][] [IP48][] [IP7460][] [HN46075320][]

**BaaS implication.** Keep a one-command experience, with a visible data directory, repeatable imports and explicit upgrade steps.

### Appwrite

Full self-hosted setup needs Docker Compose. The installer recommends at least two CPU cores, 4 GB RAM and 2 GB swap and can use a browser wizard. The 2024 CLI added local function watch/run after a request for relief from redeploying every edit. It still uses Docker and setup/log-in. Its guide says local function runs skip permissions, events, cron and timeouts. `--user-id` generates user headers for an existing user on that path. The reproducible-projects thread led to pull/push config support. Upgrade hops and migrations depend on the starting version. [A01][] [A02][] [A04][] [A06][] [A10][] [A11][] [A12][] [A14][] [IA5425][] [IA3449][] [IA547][]

**BaaS implication.** Keep headless boot simple and make a signed-in end-to-end smoke test exercise the real server behavior.

### Neon

Neon Local is a Docker proxy to a cloud database. A branch can inherit real data, so choose a schema-only or safe parent for preview. PR-per-branch CI can saturate concurrent compute limits. Scale-to-zero adds a wake-up step and logical replication can keep compute active. Branch and restore-history limits affect cost. The free plan docs say exhausting some quotas also blocks connections for export. [N01][] [N02][] [N03][] [N04][] [N05][] [N08][]

**BaaS implication.** Cloud branches make a useful supplemental check. Daily dev and basic export need a path that works with no cloud credentials or quotas.

### Nhost

`nhost up` brings up Postgres, Hasura, Auth, storage, functions, and mail capture in Docker. The CLI can allocate volumes by Git branch, while first startup and `--apply-seeds` affect when seeds run. A fresh local init historically produced inconsistent metadata. In late 2026, separate reports described success exit codes after migration/seed failures, generated seeds with psql directives the apply path could not read, and a metadata export hang. The cloud-connected workflow documents that changes made directly in its remote console escape local tracking. [H01][] [H06][] [H07][] [H08][] [H09][] [IH5182][] [IH5336][] [IH5382][]

**BaaS implication.** Test failed setup exits, round-trip generated seeds through the actual loader, and show which config was applied.

### Hasura GraphQL Engine v2

Schema SQL, Hasura metadata and seed files are distinct. Migrations and metadata can auto-apply through a container entrypoint. A long-running request to add seeds raised a real restart/retry problem because seeds are stateless. The v3 CLI-migrations image has a setting to reject inconsistent metadata. One Console bug made inconsistent metadata difficult to diagnose. [G01][] [G05][] [G06][] [G07][] [G08][] [IG2431][] [IG7914][] [IG7328][]

**BaaS implication.** Report the failing phase and replay both schema and policy/config from a fresh checkout before claiming parity.

### Xata

Copy-on-write branches and anonymization address the wait and privacy cost of copying useful data. Xata's open-source deployment uses infrastructure beyond a local Postgres process. Its issue tracker has reports on same-project branch creation contention and fixed locale defaults. In the launch HN thread, a former user described difficulty estimating Lite pricing and moving their app to Prisma's Postgres hosting. Xata announced that it joined ClickHouse. Current hosted and legacy product terms should be checked separately. [X01][] [X02][] [X04][] [IX17][] [IX8][] [HN44016289][]

**BaaS implication.** Keep the starter fixture self-contained and plan exports around Postgres and app behavior, even when a vendor offers fast branching.

### Prisma

`prisma dev` embeds PGlite and offers a TCP URL, but its documented stale lock state can block restart after a crash. Migrate dev replays history in a shadow database to detect drift, which needs extra privileges or a separate URL. Prisma 7 requires explicit seed and generation steps where developers might expect the old implicit behavior. Build caches can keep a stale generated client. The Prisma repo documents missing PGlite assets in bundles and a specific hang with the Cloudflare Worker socket path. [R01][] [R02][] [R03][] [R04][] [R05][] [R06][] [R08][] [R09][]

**BaaS implication.** Expose the processes and paths under the shortcut. CI should prove the schema and the generated artifact match.

## PGlite and the Postgres boundary

**Confirmed.** PGlite runs Postgres compiled to WebAssembly in Node, and supports memory or filesystem storage. Its socket package speaks the Postgres wire protocol so existing tools can connect. It multiplexes clients onto one underlying connection and documents a default limit of one client and no SSL. A report with `pg-pool` describes interleaved query batches and queue stalls, and another raises buffer copying for large messages. The changelog records fixes for port-zero forwarding, release of broken connection slots and some JDBC startup behaviors. Extension availability depends on the WASM build. PostGIS drew sustained interest, and other extension requests remain open. A historical major-upgrade report illustrates why a PGlite data-directory snapshot has a version boundary. [E01][] [E02][] [E03][] [E05][] [E06][] [E07][] [E08][] [E10][] [IE1046][] [IE1192][] [IE1181][] [IE708][] [IE11][] [IE381][] [IE289][]

**Inference for BaaS.** Try a pinned socket build first because BaaS already uses `pg.Pool` and Kysely. Verify driver error mapping, bigint and time parsing, statement timeout and rollback, schema introspection, DDL and refresh, and background jobs contending with requests. BaaS queues use `FOR UPDATE SKIP LOCKED` and WebSockets fan out after commits. A serial embedded lane can show query and application correctness while missing inter-session behavior. Check application-owned writes and their events, plus the behavior of SQL imports that run outside those hooks. If protocol tests fail with the real BaaS workload, evaluate a small in-process adapter against the same test contract. Keep external Postgres available for unsupported extensions, connection behavior and load. [Database client](../../packages/server/src/db/database-client.ts) · [Architecture](../architecture.md) · [E06][] [IE1046][] [HN41224689][] [HN46146133][]

**Startup evidence is uneven.** Supabase and Appwrite publish capacity guidance for their documented installs. Convex and Firebase reports describe particular regressions or workloads. PocketBase's single artifact and PGlite's embedded engine remove orchestration steps, but the sources do not establish an end-to-end winner on startup, edit-to-ready time or memory. Measure clean install, cold boot, cached boot with networking disabled, warm restart, first authenticated query, edit-to-ready, idle and peak RSS, disk after repeated stops, and two worktrees running together. Use identical data and publish the hardware and versions. [S24][] [A02][] [IC586][] [IC580][] [HN50378643][] [P01][] [E01][]

## Evidence and access

- **Confirmed in sources** covers documented behavior, versioned code and release notes. **Reported** means a maintainer or practitioner observed something. A closed issue can reflect a stale bot or a workaround. The rank and proposals are inferences for this repo.
- **Search method.** GitHub searches ranked reactions within repo-and-topic queries, then checked issue bodies, comments, dates and linked fixes via `gh`. HN threads and comments were opened via Algolia search and item endpoints. Official docs and primary practitioner write-ups were fetched directly. Reaction counts are snapshots of the selected issues. They cannot compare prevalence across projects. The local repo and public reports were read. No comparative runtime benchmark was run.
- **Unresolved checks.** Run on the supported OSes with a pinned PGlite build. Validate login in the future local Admin UI. Test actual Google and GitHub callbacks separately. Check exact compatibility and load cost for a pinned Pagila revision. The strongest concrete example of a Convex runtime exit in this search was the vendor walkthrough.
- **For Sam to open.** Reddit, Stack Exchange and Wayback were excluded under this machine's access constraints. The [Directus HN licensing discussion][HN43150116] points to a historical [Directus pricing snapshot](https://web.archive.org/web/20220619075129/https://directus.io/pricing/self-hosted) that stayed unread here, so the historical price claim is unverified. The old [Directus CLI route](https://directus.io/docs/guides/cli) returned 404. The linked current migration and sync guides provided replacement evidence. The [new PocketBase repository homepage](https://ganigeorgiev.com/pocketbase) returned no readable text over the headless route. PocketBase documentation and the maintainer's GitHub notice remained readable. [IP7872][]
- **Research receipt.** Run `mq2-q0799-a1` · technical product and developer workflow comparison · 2026-12-01 · Sam's Research skill SHA-256 `be17dc0f4ed5b18a0ccefa91e31eee76b866b496e2ffe4740aeac0a22ffa3eb9`.

## Fixture and rollout choices

**Fixture choice.** If the pinned Pagila schema takes too much adaptation for both engines, a PostgreSQL port of Northwind offers a smaller orders/products/customer workflow. Verify the source and terms for the exact revision. AdventureWorks ships as a SQL Server sample and would require a port. TPC-H defines an analytical workload and is better suited to an optional performance track. Pick after running a clean load on both engines with the actual BaaS introspector, a representative nested read, and two seeded users. [T02][] [T03][] [T04][] [T05][]

**What would change the recommendation.** If PGlite cannot reliably preserve transaction semantics for ordinary BaaS requests plus its background jobs, ship the Postgres CI/development path first and keep the embedded mode experimental until the adapter passes. If Pagila requires too many engine-specific changes, use the smaller fixture. If the frontend lacks a callback that can finish the normal login flow, deliver headless user creation and standard sign-in first, then add `--open` through the app's callback.

## Ranked pitfalls for BaaS

**Ranking is a product judgment.** Data loss and false confidence rank above minutes saved. Within that order, prioritize failures that recur on routine edits and fresh CI runs. Treat the checks below as proposed acceptance criteria.

1. **Erase the wrong data** — **Wipe-seed-data command**

   Require a workspace-owned local target or a disposable CI database stamped by the runner. Verify workspace ownership, then show the database name, fixture revision and deletion counts before applying. Keep a ledger of fixture-owned rows and relationships. Delete transactionally in dependency order, with a dry run and a repeat invocation that reports zero changes. Preserve schema, unrelated rows, users, and developer edits. If an edited fixture row or a developer-owned dependent row blocks cleanup, report it and stop before deleting anything. A full clean-room rebuild should be a distinct operation. [IS1875][] [IS2626][] [S17][] [C08][]

2. **Pass locally and fail on real Postgres** — **PGlite local dev + Docker mode for GitHub CI**

   Run the same application contract in both lanes, and retain the existing Postgres 14/17 matrix. Cover real concurrency, rollback and cancellation, locks, extension/major-version differences, and REST/MCP/WebSocket policy enforcement with concurrent requests. Use the Actions service already defined in the workflow or the integration runner's existing provisioning path. Wait for migrations, seed and health before testing. No browser prompts or cloud credentials in base CI. A failing SQL file must produce a nonzero exit and a precise log. [IE1046][] [F02][] [IH5182][] [R02][]

3. **Fake an identity and miss the bug** — **Create-test-user command**

   Create or reuse a named local human through the existing user/role path. Default to a non-admin role, with examples for a customer and a support user. Make `--open` optional. Reuse BaaS's magic-link pattern or a comparable short-lived, single-use local callback to finish through the real login/session issuer in the app. Restrict the handoff to the selected loopback app and consume it on a POST. Keep access/refresh tokens out of URLs, logs and terminal output. Offer a headless path that can sign in normally. Verify two users see different permitted rows, a callback is consumed only once, and the same sign-in exercises refresh, session revocation and WebSocket policy. Reserve external OAuth/OIDC, SMTP delivery and callback reachability for explicit integration tests. [BaaS auth](../auth.md) · [IU27841][] [F03][] [A10][] [M03][]

4. **Seed a demo that proves very little** — **Seed command**

   Ship one pinned, small relational fixture with a readable schema and deterministic keys. My starting choice is a curated **Pagila** fixture with customers, inventory, rentals and payments, plus two BaaS role personas, a restricted row and a cross-table query. Keep schema setup and demo rows distinct. Review the chosen upstream revision for license, extensions, partition behavior and loader directives. Verify the same import in PGlite and the oldest supported Postgres, including sequences, foreign keys, restart, repeat load and mid-load rollback. Make events and external email/webhook side effects explicit. [T02][] [S03][] [IS2636][] [IS1420][] [IH5336][]

5. **Trade Docker setup for hidden downloads and wedged processes** — **PGlite local dev**

   From an installed checkout, one command should start independently of a cloud account. Print the local URL, explorer link, active database and filesystem path. Pin the WASM and socket versions, keep data and ports worktree-scoped, bind to loopback, fail clearly on conflicts, and clean up owned children and sockets on exit. Measure cold install with network access, then verify cached startup with networking disabled. A source reload should preserve rows and reconnect the client. External schema edits should either refresh introspection or point to `POST /system/schema/refresh`. [C05][] [IC288][] [IC580][] [IC635][] [IJ73][] [D17][] [E08][] [R01][]

6. **Leave developers guessing what failed** — **Both dev modes and all three data/auth commands**

   Show target and phases for boot, migration, seed and readiness. Keep request IDs and a bounded local log after a restart, with secrets redacted. Use the API explorer and job inspection that already exist, and make the Admin UI open on the same verified workspace when it ships. CI should retain logs on failure. Document exact version prerequisites, cache contents, watcher behavior, and the local limits on extensions and external integrations. [C17][] [IU18891][] [IU17941][] [F07][] [IH5382][]

7. **Turn an upgrade or dashboard edit into an unreplayable environment** — **Docker mode + PGlite + seed**

   Pin runtime/image, fixture and config revisions in the repo. Prove fresh replay and an upgrade from the previous supported local state. Test failed migration recovery, preserve a logical SQL export path, and report incompatible data-directory versions before writing. Keep application DDL, replayable BaaS config, demo data, and credentials distinct. Compare generated OpenAPI or client artifacts to the migrated schema in CI where relevant. BaaS already has dynamic introspection and OpenAPI. Type generation can stay optional. [S19][] [IS792][] [D14][] [G08][] [R05][] [IE289][] [T06][]

8. **Make everyday testing depend on paid or shared infrastructure** — **PGlite local dev + Docker mode for GitHub CI**

   Keep cloud previews opt-in. Use synthetic seed data for PRs and show a cloud preview's target and lifetime before provisioning. Document the export boundary for app rows, BaaS-config data, identity mapping and files so self-hosters can restore and switch Postgres providers. Test restore and sign-in together. [S05][] [N02][] [N05][] [X01][] [M01][] [M05][]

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
