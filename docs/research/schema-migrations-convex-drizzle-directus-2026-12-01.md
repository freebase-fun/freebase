# Schema migrations in Convex, Drizzle, and Directus

> Research done with AI (OpenAI Codex agent, Sol), directed and reviewed by Sam Carlton. Verify before relying on it.
>
> Written 2026-12-01 against commit `0d8a798`, when this project was still called BaaS / Backend-in-a-Box (now Freebase). Since then the repo gained `seed:mvp`, `seed:wipe` and a dev-to-prod spec, so read "BaaS" as Freebase and check the "current state" notes against today's code.

**December 1, 2026 · Backend-in-a-Box**

## The short answer

**Recommendation.** Keep Postgres as the live source of truth. Promote reviewed, ordered changes from dev to prod. Let the Admin UI and MCP help draft changes, and use snapshots to see what differs. Give BaaS’s own system tables an upgrade history and export app configuration through a separate, explicit bundle.

For example, to rename `posts.published_at` to `first_published_at`, add the new field first. Update writers, copy old values in batches, and switch readers. Drop the old field after the older clients stop using it.

| Tool            | Where you make the change          | What reaches production                   | What BaaS should borrow                       |
| --------------- | ---------------------------------- | ----------------------------------------- | --------------------------------------------- |
| **Convex**      | TypeScript validators and indexes  | A code deploy, plus explicit data jobs    | Widen first, backfill, then tighten           |
| **Drizzle Kit** | TypeScript or the Postgres catalog | Reviewed SQL files and an applied history | Promote the same ordered change               |
| **Directus**    | Data Studio, API, or SQL           | A Git snapshot and a target-specific diff | Preview changes and sync scoped configuration |

## What BaaS already has

- **Live discovery.** BaaS inspects a selected Postgres schema, builds REST and OpenAPI from it, and exposes an admin refresh for external DDL. Its Admin UI and ERD are roadmap items. [Architecture](../architecture.md), [schema API](../tables-and-links.md), [TODO](../../TODO.md#post-v1-roadmap)
- **Two authoring paths.** Admin HTTP and MCP use the same schema manager. SQL also works. A BaaS table rename updates BaaS policy, trigger, relation, and per-table metadata. External SQL plus refresh rebuilds the registry and OpenAPI, so a promotion workflow needs an explicit plan for affected metadata. [Schema manager](../../packages/server/src/schema-manager/schema-manager.ts), [server startup and refresh](../../packages/server/src/app.ts)
- **Three backlog needs.** Customer schema promotion, Git-tracked `system_` configuration, and release upgrades for BaaS-owned tables are distinct jobs. Server startup currently bootstraps system tables when enabled. [Dev-to-prod TODO](../../TODO.md#post-v1-roadmap), [system bootstrap](../../packages/server/src/system-access/system-tables.ts)

## Convex · Declare the shape and deploy it with the code

**Confirmed.** Convex can infer a document shape during prototyping. The normal typed workflow declares tables, field validators, and indexes in `convex/schema.ts`. The dashboard can show the inferred and deployed shapes. `npx convex dev` pushes to a local or personal development deployment. `npx convex deploy` pushes functions, validators, and indexes to the selected target. Review TypeScript and backfill code in Git. `deploy --dry-run` prints the generated configuration. Rehearse validation against representative documents on a separate deployment. [Schemas](https://docs.convex.dev/database/schemas), [schema dashboard](https://docs.convex.dev/dashboard/deployments/schema), [deploy CLI](https://docs.convex.dev/cli/reference/deploy)

- **Existing data.** Deploying a changed validator ordinarily checks the existing documents. One invalid document can fail the push, and the error reports the first mismatch. Future writes to declared tables are then validated. A staged validator can run the scan in the background while the active validator remains in force. Promote the staged validator only after it passes. A staged index similarly builds in the background and must finish before code can query it. [Schema validation](https://docs.convex.dev/database/schemas), [staged indexes](https://docs.convex.dev/database/reading-data/indexes/)
- **Backfill.** Widen the validator and ship code that accepts both shapes. Update writers, then run an explicit mutation or use the first-party `@convex-dev/migrations` component. It processes batches asynchronously, tracks progress per deployment, and supports dry runs, cancellation and resumption. Inspect completion and data invariants before tightening. Treat the dry run as a sample, especially if the code also changes other tables. [Migrations component](https://github.com/convex/migrations), [online mutation guide](https://stack.convex.dev/migrating-data-with-mutations), [dry-run reporting request](https://github.com/convex/migrations/issues/16)
- **Dev, CI, and drift.** Use personal deployments and branch previews. CI can deploy a branch with the matching deploy key and seed it with a preview function. Git merge resolves the TypeScript, but a preview with fresh data cannot prove compatibility with older prod documents. Team branches can also disagree on migration order or writer compatibility even when their code merges cleanly. Track the deployed revision, environment values, data shape and backfill status separately. [Multiple deployments](https://docs.convex.dev/production/multiple-deployments), [deployment keys](https://docs.convex.dev/cli/deploy-key-types), [Convoy’s deploy workflow](https://docs.convoy.build/docs/operations/migrations)
- **Undo and snapshots.** A compatible Git revert can redeploy functions and validators. If a backfill already committed changes, write a repair or inverse migration and check what current writers expect. A Convex ZIP export or backup is primarily a snapshot of documents with optional file storage. Restore or import is a data operation, and code and environment configuration have their own lifecycle. [Migration and rollback guide](https://stack.convex.dev/the-secret-to-migrations), [backup and restore](https://docs.convex.dev/database/backup-restore), [import CLI](https://docs.convex.dev/cli/reference/import)

**Reported experience.** A February 2026 user requested first-class renames because a terminology change required repeating add, copy and remove across the app. Another reported a local schema evaluation timeout on CLI 1.45.0. A migrations-component issue documents that a first-batch failure can surface in the caller without appearing in persisted status. One self-hosted deployment report described transient query rejections after deploy on its Postgres-backed setup. These reports identify things to test and observe. Their frequency is unknown. [Rename request](https://github.com/convex/convex-backend/issues/342), [local timeout](https://github.com/convex/convex-backend/issues/578), [first-batch status](https://github.com/convex/migrations/issues/5), [self-hosted deploy report](https://github.com/convex/convex-backend/issues/466)

**BaaS inference.** Copy the staged rollout and explicit backfill model. Convex’s self-hosted Postgres option is storage behind the Convex engine. It does not turn `schema.ts` into a migration layer over a customer’s relational schema. Convex’s coordinated code and validator transition depends on owning both layers. BaaS has independent REST, MCP and SQL clients that can overlap across versions. [Self-hosting architecture](https://stack.convex.dev/self-hosted-develop-and-deploy), [online migration guide](https://stack.convex.dev/intro-to-migrations)

## Drizzle Kit · Generate SQL, commit it, then apply it

**Confirmed.** In code-first mode, export `pgTable` and other schema declarations from TypeScript. `generate` compares the declarations with prior migration snapshots and asks about ambiguous renames. Commit and review the generated SQL with the corresponding snapshot metadata. `migrate` runs pending SQL and records it in the configured database journal, `__drizzle_migrations` by default. The SQL can also be reviewed and run with another migration system. [Schema declarations](https://orm.drizzle.team/docs/sql-schema-declaration), [generate](https://orm.drizzle.team/docs/drizzle-kit-generate), [migrate](https://orm.drizzle.team/docs/drizzle-kit-migrate), [workflow options](https://orm.drizzle.team/docs/migrations)

| Route                  | What it compares or produces                                                                      | Where it fits                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `generate` → `migrate` | Declared model versus migration snapshot history → reviewable SQL and snapshots → applied journal | Rehearsal and promotion of the same SQL. Verify the live target separately.                        |
| `push`                 | Declared model versus the target’s live catalog → statements applied directly                     | Quick local iteration. The vendor FAQ recommends local use.                                        |
| `pull`                 | Existing catalog → Drizzle TypeScript                                                             | DB-first teams or initial adoption. Check what was represented before using it to generate writes. |
| `export`               | TypeScript → SQL DDL representation                                                               | Inspect or feed to a separate planner. The output describes model state.                           |

[Generate](https://orm.drizzle.team/docs/drizzle-kit-generate), [push](https://orm.drizzle.team/docs/drizzle-kit-push), [pull](https://orm.drizzle.team/docs/drizzle-kit-pull), [export](https://orm.drizzle.team/docs/drizzle-kit-export), [FAQ](https://orm.drizzle.team/docs/faq)

- **Stable versus RC.** npm tagged Kit **0.31.11** and ORM **0.45.4** as latest, with **1.0.0-rc.6** as RC on the research date. The current docs describe RC features as well. The v1 history moves away from the shared journal file to per-migration folders and a snapshot graph. Its `check` detects some order-dependent DDL across branch forks. A PR Action can surface those findings, and missing migrations are identified by full folder name rather than a timestamp high-water mark. `up` converts local metadata. Rehearse the separate database-journal upgrade as it can also apply pending migrations. [Kit tags](https://registry.npmjs.org/-/package/drizzle-kit/dist-tags), [ORM tags](https://registry.npmjs.org/-/package/drizzle-orm/dist-tags), [v1 changes](https://orm.drizzle.team/docs/v0-v1-changes), [upgrade guide](https://orm.drizzle.team/docs/upgrade-v1), [PR Action](https://github.com/drizzle-team/drizzle-orm/discussions/5876)
- **Existing Postgres.** Start with read-only introspection on the intended scope. The RC documents `pull --init`, which writes migration history to mark the initial schema applied. Treat that as a write and verify the baseline first. Configure explicit schema and table filters. The v1 scope for `pull` and `push` defaults to all schemas, whereas 0.x defaulted to `public`. Verify extensions, views, triggers, functions, grants, RLS, indexes and any external objects against the actual catalog. A type declaration models only the features represented in that tool and version. [Pull and baseline](https://orm.drizzle.team/docs/drizzle-kit-pull), [config](https://orm.drizzle.team/docs/drizzle-config-file), [v1 defaults](https://orm.drizzle.team/docs/v0-v1-changes), [views](https://orm.drizzle.team/docs/views), [RLS](https://orm.drizzle.team/docs/rls)
- **CI and drift.** Use a pinned Kit/ORM pair and run `check` on the merged PR result. Regenerate conflicting unapplied changes against current main, then replay a clean build and an upgrade. Keep applied files immutable. Check that custom edits to generated SQL still produce the state represented by the declarations and snapshots. `check` examines local history and `migrate` consumes the recorded state. Compare the expected deployed catalog to the actual catalog to find out-of-band DDL, and verify applied checksums independently if the chosen version provides insufficient enforcement. [Check](https://orm.drizzle.team/docs/drizzle-kit-check), [v1 upgrade](https://orm.drizzle.team/docs/upgrade-v1), [hash enforcement report](https://github.com/drizzle-team/drizzle-orm/issues/6706)
- **Data and rollback.** Use `generate --custom` for reviewed SQL that the generator cannot express, including bounded data changes. Use a separate restartable job for large backfills. An aborted transaction can roll back its changes. The documented Kit workflow applies forward migrations, and automatic down migration remains a feature request. Plan a compensating SQL change, or recover from backup after data loss. Use an execution path that supports statements such as `CREATE INDEX CONCURRENTLY` outside a transaction. The stable PostgreSQL ORM runner wraps pending migrations in one transaction. The RC removes `.concurrently()` from the schema declaration. Review custom migration constraints and the actual runner before assuming an index can build online. [Custom migrations](https://orm.drizzle.team/docs/drizzle-kit-generate), [rollback request](https://github.com/drizzle-team/drizzle-orm/issues/2352), [stable runner source](https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/drizzle-orm/src/pg-core/dialect.ts), [v1 changes](https://orm.drizzle.team/docs/v0-v1-changes), [Postgres CREATE INDEX](https://www.postgresql.org/docs/14/sql-createindex.html)

**Reported experience.** Earlier users reported parallel journal collisions and older pending migrations skipped after a later timestamp was applied. The v1 flow addresses these problems, while RC users have reported slow commutativity checks and schema conversion generating surprise index rebuilds. A recent stable Kit 0.31.11 report shows a composite foreign key emitted before its required unique constraint. A 2024 HN report adds early rollback friction. Each is evidence for replay and review of a pinned version. It gives no rate of failure. [Parallel migrations](https://github.com/drizzle-team/drizzle-orm/issues/2488), [high-water mark](https://github.com/drizzle-team/drizzle-orm/issues/5316), [RC performance](https://github.com/drizzle-team/drizzle-orm/issues/5777), [RC conversion](https://github.com/drizzle-team/drizzle-orm/issues/6589), [stable FK ordering](https://github.com/drizzle-team/drizzle-orm/issues/6676), [HN account](https://news.ycombinator.com/item?id=41204356)

**Production example.** Matt Pocock’s Course Video Manager recorded a preview build that could apply unmerged migrations to production. The project moved migration execution out of preview builds. Its current runbook describes a production-only job that takes a backup, acquires a Postgres advisory lock and rechecks the pending list before applying. Its previous deployment can keep serving through additive changes. [Incident and decision record](https://github.com/mattpocock/course-video-manager/blob/main/docs/adr/0026-migrations-applied-by-hand.md), [production runbook](https://github.com/mattpocock/course-video-manager/blob/main/apps/remote/README.md)

**BaaS inference.** Copy the reviewable SQL and migration-history pattern. Support Drizzle as an external authoring option for teams that already use it. Requiring Drizzle declarations for every attached database would duplicate BaaS’s existing Postgres discovery and constrain older or externally owned objects to what Kit can model. [Drizzle workflow options](https://orm.drizzle.team/docs/migrations), [BaaS tables and links](../tables-and-links.md)

## Directus · Model visually and promote snapshots

**Confirmed.** Directus works UI-first in Data Studio and DB-first when attached to SQL tables. Collections and fields combine physical tables and columns with Directus metadata. Some fields, such as reverse relationship aliases, have no physical column. Studio and the API can change the live database. [Data model](https://directus.com/docs/getting-started/data-model), [collections](https://directus.com/docs/guides/data-model/collections), [fields](https://directus.com/docs/guides/data-model/fields), [relationships](https://directus.com/docs/guides/data-model/relationships)

- **Classic schema CLI/API.** `npx directus schema snapshot ./snapshot.yaml` exports the data model as YAML or JSON. `npx directus schema apply --dry-run ./snapshot.yaml` previews the changes against the target. `schema apply` computes and applies a target-relative diff. Over HTTP, export from source with `GET /schema/snapshot`, post it to the target’s `/schema/diff`, review, then send the returned diff and hash to the target’s `/schema/apply`. Git holds the snapshot. Each target computes its own steps. [v12.7 CLI flags](https://raw.githubusercontent.com/directus/directus/v12.7.0/api/src/cli/index.ts), [CLI apply source](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/schema/apply.ts), [Schema API](https://directus.com/docs/api/schema), [promotion walkthrough](https://directus.com/docs/tutorials/migration/promoting-changes-between-environments-in-directus)
- **Scope and drift.** The current API defaults to `mirror` for diff. `merge` suppresses removals but can still update existing fields. A partial snapshot limits the diff scope, while the apply hash covers the full target schema. Stale hashes cause apply to fail by default. Version/vendor compatibility at diff and stale-hash checking at apply are distinct gates with distinct `force` effects. A matching hash says the target still matches the state used to plan. It cannot tell whether the original target was expected or whether its rows can tolerate a change. [Schema API](https://directus.com/docs/api/schema)
- **Environment Sync.** Directus announced the separate `d6s` CLI workflow with v12.3. The guide requires matching Directus versions, including patch, and the same DB vendor, with both instances at least 12.2.0. Run `d6s sync pull --from dev`, review deterministic JSON per collection or resource, then `sync diff --to staging` and `sync push --to staging`. Repeat for prod using the same committed files. Default `merge` suppresses deletions. `mirror` needs separate delete consent. Configuration includes supported roles, policies, flows, settings and other system records. Ordinary project content is outside this workflow. [Release announcement](https://directus.com/resources/12.3-release-notes), [overview](https://directus.com/docs/guides/environment-sync), [workflow and identity](https://directus.com/docs/guides/environment-sync/how-it-works)
- **Teams and CI.** Scope pulls so unrelated work stays out of the PR. Check the merged desired state and run a target diff. CI uses environment credentials and JSON output, stops on ambiguous record identity, and can gate deletions independently. Record mappings belong to a source/target pair. The tool’s schema plan is hash-checked, while the configuration preview is advisory. Schema runs first and configuration has its own transaction. If phase two fails, inspect the target and rerun the pending work. Secret stripping is field-aware and free-form flow values can still carry secrets. [Common workflows](https://directus.com/docs/guides/environment-sync/common-workflows), [CI](https://directus.com/docs/guides/environment-sync/ci-and-automation), [secrets and limitations](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)
- **Backfill and undo.** Write hand-authored Knex `up`/`down` migrations for DB operations and bounded backfills. `bootstrap` or `database migrate:latest` runs internal and custom migrations, so the release must explicitly order any hydration that needs collections created by a later snapshot apply. A compatible old snapshot or Git revert plus another push can restore model/config shape under the tool’s deletion rules. `database migrate:down` runs the relevant reversal for that migration path. A down script restores only what it was written to preserve. Recover deleted content from a data backup. Long-running transformations still need batching, compatibility and verification. [Custom migrations](https://directus.com/docs/configuration/migrations), [v12.7 server migration command](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/database/migrate.ts), [Environment Sync rollback](https://directus.com/docs/guides/environment-sync/common-workflows), [Cloud backups](https://directus.com/docs/cloud/projects/backups)

**Reported experience.** A practitioner on HN used Directus for CRUD alongside an external Postgres migration owner. Directus users have reported snapshot trouble with pre-existing indexes, sequence defaults, and mixed SQL/Studio ownership in v11. A 2026 Environment Sync report describes a flow rewire hitting a uniqueness constraint during import. An RFC participant described needing to exclude customer-owned configuration in a central rollout. These are distinct failure modes. Older v11 reports warrant compatibility tests and do not establish that v12 reproduces them. [HN practitioner](https://news.ycombinator.com/item?id=32107330), [existing indexes](https://github.com/directus/directus/issues/24453), [sequence default](https://github.com/directus/directus/issues/23564), [mixed ownership](https://github.com/directus/directus/issues/25760), [flow rewire](https://github.com/directus/directus/issues/28520), [RFC feedback](https://community.directus.com/t/directus-environment-sync-rfc/2362)

**BaaS inference.** Directus gives BaaS its closest interaction model. Copy scoped snapshots, target previews and configuration identity mapping. For customer Postgres, pair those with an ordered change artifact so a rename, copy and drop remain deliberate steps. A schema diff can describe how shapes differ, while the intended transformation still needs a human or an explicit authoring operation. Treat generated DDL and existing object coverage as things to verify before touching production. [Schema API](https://directus.com/docs/api/schema), [Environment Sync limits](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)

## What Postgres makes possible

**Confirmed.** Postgres can make many schema changes transactionally. Locks still matter. Most `ALTER TABLE` forms take an `ACCESS EXCLUSIVE` lock unless documented otherwise. Even a fast catalog change can queue behind a long transaction and block later traffic. On Postgres 14+, adding a column with a nonvolatile default can avoid rewriting the table. Volatile defaults and many type changes can rewrite it. In BaaS, live registry refresh and DDL availability are two different operations. The schema manager already uses transaction-scoped advisory locking and a local lock timeout. Its ordinary index builds can still block writers. [ALTER TABLE](https://www.postgresql.org/docs/14/sql-altertable.html), [Postgres locks](https://www.postgresql.org/docs/14/explicit-locking.html), [GoCardless incident](https://gocardless.com/blog/zero-downtime-postgres-migrations-the-hard-parts), [BaaS schema manager](../../packages/server/src/schema-manager/schema-manager.ts)

| Change                                | A lower-impact Postgres pattern                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a field used by live clients      | Add a nullable or compatible field. Keep old and new readers and writers working through the rollout. Estimate lock acquisition separately from execution.                                                                       |
| Rename or change a type               | Add the new field, synchronize writers, backfill in resumable batches, validate, switch readers, then drop the old field in a later release. A native rename preserves database values but changes the name clients use.         |
| Add a large index                     | Use `CREATE INDEX CONCURRENTLY` outside a transaction block. Check for an invalid index after interruption. Recover according to observed catalog state before retrying.                                                         |
| Add a foreign key or check constraint | Once new writes comply, add it `NOT VALID`, fix old violations, then `VALIDATE CONSTRAINT`. Validation uses a lighter lock. Adding the constraint itself still takes locks and enforces it on new writes.                        |
| Make a field required or unique       | Check for nulls or duplicates first. On supported cases, validate a `CHECK (column IS NOT NULL)` before `SET NOT NULL` to avoid its full scan. Build a qualifying unique index concurrently before attaching it as a constraint. |
| Retire objects                        | Inventory dependencies and active clients, ensure reliable recovery, and schedule the drop separately. Review cascading operations explicitly.                                                                                   |

[Postgres ALTER TABLE](https://www.postgresql.org/docs/14/sql-altertable.html), [CREATE INDEX](https://www.postgresql.org/docs/14/sql-createindex.html), [dependency tracking](https://www.postgresql.org/docs/14/ddl-depend.html), [GitLab downtime practices](https://docs.gitlab.com/development/database/avoiding_downtime_in_migrations/), [Stripe’s live migration](https://stripe.com/blog/online-migrations)

**Backfill and recovery.** Keep long updates out of the DDL transaction. Checkpoint by stable key or range, commit small batches, make writes safe to retry, and throttle against lock waits, write latency and replication lag. Check the end condition against current writes. SQL backfills bypass BaaS server-side write hooks, so decide explicitly whether a backfill should send WebSocket events, enqueue triggers, or affect application audit state. An early app rollback can use the original fields while they remain current. A committed migration generally needs a forward repair. Recover lost data from a tested backup or point-in-time restore, with reconciliation for writes after the recovery point. [GitLab batched migrations](https://docs.gitlab.com/development/database/batched_background_migrations/), [Stripe](https://stripe.com/blog/online-migrations), [Postgres rollback](https://www.postgresql.org/docs/14/sql-rollback.html), [point-in-time recovery](https://www.postgresql.org/docs/14/continuous-archiving.html), [BaaS request architecture](../architecture.md#how-a-request-flows)

## Alternatives worth borrowing from

| Alternative             | What it adds to this decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Prisma Migrate**      | A clear `migrate dev` / `migrate deploy` split, shadow database replay, and explicit baselining and hotfix reconciliation. Production deploy applies pending files and does not detect live schema drift. Borrow the workflow without requiring Prisma models. [Dev/prod](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production), [baseline](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/baselining), [hotfixes](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing) |
| **Atlas**               | It can generate versioned SQL from declarative or database state, checksum the directory, and apply with advisory locking and explicit per-file transaction modes. Its documented migration lint and built-in deploy drift check require Atlas Pro. Evaluate it if BaaS needs a richer planner or execution tool. [Approaches](https://atlasgo.io/concepts/declarative-vs-versioned), [apply](https://atlasgo.io/versioned/apply), [lint](https://atlasgo.io/versioned/lint), [drift](https://atlasgo.io/versioned/drift-detection)                |
| **Supabase migrations** | A Postgres-first precedent for SQL history, local reset and replay, and promoting the same migration files. Dashboard edits can be captured in dev. Remote edits need reconciliation with migration history. [Migrations](https://supabase.com/docs/guides/deployment/database-migrations), [environments](https://supabase.com/docs/guides/deployment/managing-environments), [branching](https://supabase.com/docs/guides/deployment/branching)                                                                                                  |
| **Sqitch**              | Deploy, revert and verify scripts plus named dependencies. A useful model when verification or a hand-authored inverse matters enough to require separate files. [Postgres tutorial](https://sqitch.org/docs/manual/sqitchtutorial/)                                                                                                                                                                                                                                                                                                               |
| **Graphile Migrate**    | A lightweight Postgres-first authoring loop with a mutable development migration, immutable committed SQL, a shadow database and roll-forward production workflow. A candidate for teams that want SQL as the authoring language. [Graphile Migrate](https://github.com/graphile/migrate)                                                                                                                                                                                                                                                          |

## Recommendation for BaaS

**Judgment.** Keep Postgres catalog discovery for runtime. Make reviewed, ordered migrations the production record for objects a team chooses to manage. Keep direct SQL and the existing Schema Management API as valid authoring paths. Add explicit preconditions and rollout state before introducing a production apply surface.

### 1. Give each change an owner

| Scope                        | Recommended owner and artifact                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Customer schema**          | Default to **externally managed** when attaching to an existing database. Let its established runner apply SQL, then refresh BaaS. Optionally adopt an explicit allowlist of BaaS-managed objects after read-only inspection, dependency review and baseline verification. Commit ordered SQL or typed BaaS operations with explicit rename intent. |
| **BaaS-owned system schema** | Ship a versioned, checksummed system migration set with BaaS releases. Run upgrades once in a dedicated release job with a DDL role. At startup, check the supported system schema version. Use the same release migrations to initialize a fresh installation.                                                                                     |
| **Portable configuration**   | Provide a separate versioned JSON export/import for selected settings, roles, policies, table switches, polymorphic metadata and triggers as their formats are specified. Refer to dependencies by stable logical keys and map environment-specific values explicitly.                                                                              |

For an existing installation, baseline the **observed** catalog and record what is owned, externally managed, or unsupported. An accepted baseline records an existing state without re-running its create statements. BaaS defaults to system bootstrap today when system tables are enabled, so verify the reserved schema and privileges before attachment. Treat custom columns and links on `system_users`, `system_files`, and `system_roles` as customer-owned extensions. Versioned release DDL should preserve them. [BaaS configuration](../../packages/server/src/config/server-config.ts), [system bootstrap](../../packages/server/src/system-access/system-tables.ts), [custom system fields](../tables-and-links.md), [Prisma baseline reference](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/baselining)

### 2. Start with a CLI and an auditable SQL workflow

1. **Author on an isolated dev database.** Use SQL, an existing migration tool, or BaaS admin HTTP/MCP. Export a canonical, scoped snapshot for review and drift checks. Capture BaaS edits as typed operations with explicit renames and dependencies. For objects outside BaaS’s supported operation set, keep SQL review and ownership in the external workflow. A Postgres schema-only dump is useful alongside the BaaS schema view for catalog details the API does not expose. [BaaS schema API](../tables-and-links.md), [pg_dump](https://www.postgresql.org/docs/14/app-pgdump.html)
2. **Review the actual transition.** Record migration ID, checksum, scope, prerequisite state, operations or SQL, expected post-state and any backfill or recovery steps. Show destructive operations, dependencies and any likely locks or rewrites. Compare expected applied history **and** the actual catalog against the expected prior state. If there is unexplained drift, stop. Reconcile a hotfix with a reviewed migration or an explicitly verified baseline repair. A single hash can keep a plan fresh within its fingerprinted scope. It cannot establish that the baseline was correct. [Directus schema hash](https://directus.com/docs/api/schema), [Prisma hotfix reconciliation](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing), [Atlas drift](https://atlasgo.io/versioned/drift-detection)
3. **Replay after merging.** On each PR, apply the merged result to disposable Postgres **14 and 17**, matching the current BaaS CI matrix. Test fresh replay and an upgrade from a populated supported baseline. Exercise retries, interrupted phases, off-plan drift, conflicts between branches and previous/current server compatibility. Verify row invariants, REST/MCP/OpenAPI behavior and policy/trigger references. Use a representative-size staging rehearsal for timing and locks. Rebase or regenerate unapplied overlapping changes. Add a new repair migration once an artifact has run in a shared or production target. [BaaS CI](../../.github/workflows/ci.yml), [Drizzle branch conflict design](https://github.com/drizzle-team/drizzle-orm/discussions/5005), [GitLab migration guide](https://docs.gitlab.com/development/migration_style_guide/)
4. **Promote once per target.** A protected deployment job applies the same reviewed artifact and verifies its checksum. Use a separate migration credential with object ownership scoped to the job and a runtime role without DDL in managed production. Serialize writers that participate in the protocol. Use the same transaction lock as the Schema Management API for BaaS-owned transactional changes. For nontransactional steps, use an appropriate direct connection and an exclusive deployment mechanism that spans the phases, and gate other managed writers during the window. An advisory lock protects against cooperating writers only. Re-read the target in the apply phase, use bounded lock waits, journal transactional changes with their commit, and keep explicit states and catalog verification for nontransactional steps. [BaaS advisory lock](../../packages/server/src/schema-manager/schema-manager.ts), [Postgres advisory locks](https://www.postgresql.org/docs/14/explicit-locking.html), [PgBouncer connection modes](https://github.com/pgbouncer/pgbouncer/blob/master/doc/usage.md)
5. **Reconcile BaaS behavior and refresh.** For a BaaS-managed rename or drop, reuse the metadata logic or require an explicit translation for affected policies, relationships, routes, table switches and triggers. External SQL bypasses those schema-manager operations. Apply config only when its dependencies exist, then refresh and verify every serving instance’s registry and OpenAPI. Current refresh serialization is process-local. If DDL commits and refresh fails, retry the refresh and verify the catalog before considering any DDL retry. [Schema manager](../../packages/server/src/schema-manager/schema-manager.ts), [refresh implementation](../../packages/server/src/app.ts), [tables and links](../tables-and-links.md)

### 3. Make the first release small

- **Build first.** Document the external SQL → BaaS metadata check → refresh path. Spec a read-only CLI snapshot/diff with an explicit scope, a config export/import preview, and one separately invoked `system_*` upgrade path. Test fresh install, legacy bootstrap baselining, a concurrent upgrade attempt, and retry after failure. Keep older servers compatible during the expand phase of system-table upgrades. Evaluate the installed Kysely 0.27.6 migrator for these bounded transactional releases. It provides an ordered name/timestamp history and an advisory lock. BaaS would still need content checksum validation and coordination with its schema-manager lock. [BaaS lockfile](../../pnpm-lock.yaml), [Kysely migrator](https://github.com/kysely-org/kysely/blob/0.27.6/src/migration/migrator.ts), [Postgres adapter](https://github.com/kysely-org/kysely/blob/0.27.6/src/dialect/postgres/postgres-adapter.ts)
- **Config import defaults.** Use a positive list of portable fields. Represent project policy and automation references symbolically, preview effective grants, and reject unresolved or ambiguous mappings. Keep secrets, sessions, token hashes, credentials, live jobs, email envelopes, user assignments and content outside the default bundle. Require explicit approval for deletions. Treat config export as both schema-versioned and environment-aware. [BaaS permissions](../permissions.md), [BaaS triggers](../triggers.md), [Directus record identity and phases](https://directus.com/docs/guides/environment-sync/how-it-works), [Directus secrets and limitations](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)
- **Add managed promotion after that.** Start with a narrow set of existing builder operations, a reviewed artifact and drift checks. Keep Admin UI/MCP as clients of the same draft and preview API. Add capabilities for higher-risk changes only after the deployment runner can represent their lock, backfill and recovery requirements. Keep large backfills separate. Re-evaluate Atlas or another SQL planner if real integrations demand wider object coverage, and consider multi-version schemas if coordinated expand/contract still cannot meet measured availability targets. [Atlas generation](https://atlasgo.io/versioned/diff), [pgroll](https://github.com/xataio/pgroll)

**Pilot to settle the open questions.** Rehearse a rename on a populated Postgres 14 and 17 copy with both old and new callers active, a BaaS policy and trigger referring to the field, a paused backfill, an out-of-band DDL change, and a failed post-commit refresh. Confirm no missing or duplicate values, unchanged access during the overlap, drift rejection, a restart from the checkpoint, and recovery of each serving process. Measure lock wait and request errors on representative data before publishing any availability claim. If the scoped snapshot cannot round-trip customer catalog objects without ambiguity, keep those objects under the external SQL owner.

**Decision for the backlog.** Adopt **Drizzle-style reviewed SQL and immutable history, Directus-style scoped export and preview, and Convex-style expand/backfill/contract**. Implement the system upgrade path and read-only inspection first. Ship the authenticated configuration bundle and managed apply workflow as separately reviewable specs under [Dev-to-prod workflow](../../TODO.md#post-v1-roadmap).

## Research receipt

- **Run** `mq2-q0797-a1` · **Date** 2026-12-01 · **Category** product and production architecture comparison.
- **Sam’s Research skill SHA-256** `be17dc0f4ed5b18a0ccefa91e31eee76b866b496e2ffe4740aeac0a22ffa3eb9`.
- **Evidence limits.** Product behavior comes from docs, versioned code, package tags, and firsthand reports. Issue reports are examples, with no denominator. This was a source review with local code inspection. Product migrations, upgrade rehearsals, and the proposed BaaS flow were not executed.
- **Access.** Read docs and code via HTTP, issue bodies via `gh api`, and HN comments via Algolia. Reddit, Stack Exchange, and Wayback were excluded because those routes are blocked on this machine. Dead docs routes and the replacements used are recorded below.

### For Sam to open

The following routes returned HTTP 404 during collection. The memo uses the linked replacements.

- The [Drizzle commutative-migrations docs route](https://orm.drizzle.team/docs/commutative-migrations) returned 404. The [maintainer discussion](https://github.com/drizzle-team/drizzle-orm/discussions/5005) and [v1 changes](https://orm.drizzle.team/docs/v0-v1-changes) cover the behavior.
- The [Directus self-hosted CLI route](https://directus.com/docs/self-hosted/cli), [CLI commands route](https://directus.com/docs/self-hosted/cli-commands) and [import API route](https://directus.com/docs/api/import) returned 404. The [v12.7 server CLI code](https://raw.githubusercontent.com/directus/directus/v12.7.0/api/src/cli/index.ts) and [Environment Sync docs](https://directus.com/docs/guides/environment-sync/how-it-works) supplied the relevant details. The GitHub HTML view of the CLI entry point returned 503. Its raw source loaded.
- The [old GitLab database migration style-guide route](https://docs.gitlab.com/development/database/migration_style_guide/) returned 404. The [current guide](https://docs.gitlab.com/development/migration_style_guide/) loaded.

## Sources

165 distinct external sources opened and read, grouped below. Issue and HN links identify firsthand reports. Dates and versions qualify the findings in the text.

### BaaS workspace

- [README](../../README.md)
- [Dev-to-prod backlog](../../TODO.md#post-v1-roadmap)
- [Architecture](../architecture.md) and [request flow](../architecture.md#how-a-request-flows)
- [Schema Management API](../tables-and-links.md)
- [Permissions](../permissions.md) and [triggers](../triggers.md)
- [Schema manager](../../packages/server/src/schema-manager/schema-manager.ts), [server startup and refresh](../../packages/server/src/app.ts), [system bootstrap](../../packages/server/src/system-access/system-tables.ts) and [server config](../../packages/server/src/config/server-config.ts)
- [CI workflow](../../.github/workflows/ci.yml) and [pinned dependency versions](../../pnpm-lock.yaml)

### Convex

- [Schema definition, validation, staged validators](https://docs.convex.dev/database/schemas)
- [Schema file conventions](https://docs.convex.dev/config/schema.ts)
- [Validator philosophy](https://docs.convex.dev/database/advanced/schema-philosophy)
- [Indexes and staged builds](https://docs.convex.dev/database/reading-data/indexes/)
- [Schema and index status in the dashboard](https://docs.convex.dev/dashboard/deployments/schema)
- [Deployment history and audit events](https://docs.convex.dev/dashboard/deployments/history)
- [Development command](https://docs.convex.dev/cli/reference/dev)
- [Deploy command, dry run and previews](https://docs.convex.dev/cli/reference/deploy)
- [Data import modes and constraints](https://docs.convex.dev/cli/reference/import)
- [Data export format](https://docs.convex.dev/cli/reference/export)
- [Backup, restore and what they cover](https://docs.convex.dev/database/backup-restore)
- [Staging and separate deployments](https://docs.convex.dev/production/multiple-deployments)
- [Monorepos and multi-repo deployment](https://docs.convex.dev/production/multiple-repos)
- [Deployment-specific environment variables](https://docs.convex.dev/production/environment-variables)
- [CI deployments and preview seeding](https://docs.convex.dev/production/hosting/vercel)
- [Custom CI and deploy keys](https://docs.convex.dev/production/hosting/custom)
- [Local development persistence and setup](https://docs.convex.dev/cli/local-deployments)
- [Deploy-key scopes](https://docs.convex.dev/cli/deploy-key-types)
- [Mock-backed testing and boundaries](https://docs.convex.dev/testing/convex-test)
- [Tests against a real Convex backend](https://docs.convex.dev/testing/convex-backend)
- [Recent first-party guide to migrations and undo](https://stack.convex.dev/the-secret-to-migrations)
- [Online migration sequence and compatibility](https://stack.convex.dev/intro-to-migrations)
- [Stateful batched mutations](https://stack.convex.dev/migrating-data-with-mutations)
- [Postgres as storage for the Convex engine](https://stack.convex.dev/self-hosted-develop-and-deploy)
- [Migrations component and operator controls](https://github.com/convex/migrations)
- [Open-source runtime and self-hosting](https://github.com/convex/convex-backend)
- [Convoy’s own deployment and migration runbook](https://docs.convoy.build/docs/operations/migrations)
- [Report of local schema evaluation timeout](https://github.com/convex/convex-backend/issues/578)
- [Request for rename workflows](https://github.com/convex/convex-backend/issues/342)
- [Self-hosted deploy and active client query failures report](https://github.com/convex/convex-backend/issues/466)
- [Resolved scoped deployment key issue](https://github.com/convex/convex-backend/issues/535)
- [First-batch failure state visibility report](https://github.com/convex/migrations/issues/5)
- [Dry-run change reporting request](https://github.com/convex/migrations/issues/16)
- [Earlier migration file layout constraint](https://github.com/convex/migrations/issues/28)
- [Earlier migration package installation/deploy incident](https://github.com/convex/migrations/issues/14)
- [Convex npm distribution tags](https://registry.npmjs.org/-/package/convex/dist-tags)
- [Convex migration component npm distribution tags](https://registry.npmjs.org/-/package/@convex-dev/migrations/dist-tags)

### Drizzle Kit

- [TypeScript table declarations](https://orm.drizzle.team/docs/sql-schema-declaration)
- [Options for adopting migration workflows](https://orm.drizzle.team/docs/migrations)
- [CLI and workflow overview](https://orm.drizzle.team/docs/kit-overview)
- [Snapshot comparison and custom migrations](https://orm.drizzle.team/docs/drizzle-kit-generate)
- [SQL runner and database journal](https://orm.drizzle.team/docs/drizzle-kit-migrate)
- [Introspect, diff and apply live](https://orm.drizzle.team/docs/drizzle-kit-push)
- [Introspection and initial migration](https://orm.drizzle.team/docs/drizzle-kit-pull)
- [History and collision check](https://orm.drizzle.team/docs/drizzle-kit-check)
- [Snapshot upgrade](https://orm.drizzle.team/docs/drizzle-kit-up)
- [Export TypeScript schema to DDL](https://orm.drizzle.team/docs/drizzle-kit-export)
- [Config, migration metadata, scope and filters](https://orm.drizzle.team/docs/drizzle-config-file)
- [v0.31 index definition capabilities](https://orm.drizzle.team/docs/latest-releases/drizzle-orm-v0310)
- [Index and constraint declarations](https://orm.drizzle.team/docs/indexes-constraints)
- [Postgres roles and policies support](https://orm.drizzle.team/docs/rls)
- [Postgres view declarations](https://orm.drizzle.team/docs/views)
- [Distinction between generate and push](https://orm.drizzle.team/docs/faq)
- [v1 changes to snapshots, branch checks and concurrent indexes](https://orm.drizzle.team/docs/v0-v1-changes)
- [RC conversion and database history upgrade](https://orm.drizzle.team/docs/upgrade-v1)
- [Seed utility and supported databases](https://orm.drizzle.team/docs/seed-overview)
- [Maintainers’ commutative migration design](https://github.com/drizzle-team/drizzle-orm/discussions/5005)
- [Maintainers’ PR check Action](https://github.com/drizzle-team/drizzle-orm/discussions/5876)
- [Requests for rollback and proposed workarounds](https://github.com/drizzle-team/drizzle-orm/discussions/1339)
- [Practitioner PR collision checker](https://github.com/drizzle-team/drizzle-orm/discussions/5522)
- [Rollback feature request](https://github.com/drizzle-team/drizzle-orm/issues/2352)
- [Earlier snapshot merge conflict report](https://github.com/drizzle-team/drizzle-orm/issues/2488)
- [v0 timestamp high-water issue and beta fix](https://github.com/drizzle-team/drizzle-orm/issues/5316)
- [RC.2 performance report](https://github.com/drizzle-team/drizzle-orm/issues/5777)
- [RC.5 snapshot normalization report](https://github.com/drizzle-team/drizzle-orm/issues/6589)
- [RC custom migration merge report](https://github.com/drizzle-team/drizzle-orm/issues/6310)
- [Postgres FK dependency ordering report](https://github.com/drizzle-team/drizzle-orm/issues/6676)
- [Applied-migration hash comparison report](https://github.com/drizzle-team/drizzle-orm/issues/6706)
- [Earlier batch transaction report and maintainer follow-up](https://github.com/drizzle-team/drizzle-orm/issues/3249)
- [Drizzle Kit latest and RC npm distribution tags](https://registry.npmjs.org/-/package/drizzle-kit/dist-tags)
- [Drizzle ORM latest and RC npm distribution tags](https://registry.npmjs.org/-/package/drizzle-orm/dist-tags)
- [Stable PostgreSQL runner transaction and high-water mark implementation](https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/drizzle-orm/src/pg-core/dialect.ts)
- [Release announcing the newer migration history behavior](https://github.com/drizzle-team/drizzle-orm/releases/tag/v1.0.0-beta.16)
- [Course Video Manager’s preview migration incident and rollout decision](https://github.com/mattpocock/course-video-manager/blob/main/docs/adr/0026-migrations-applied-by-hand.md)
- [Course Video Manager’s Postgres production migration runbook](https://github.com/mattpocock/course-video-manager/blob/main/apps/remote/README.md)

### Directus

- [Studio data model introduction](https://directus.com/docs/getting-started/data-model)
- [Collection mapping and metadata](https://directus.com/docs/guides/data-model/collections)
- [Physical and alias fields](https://directus.com/docs/guides/data-model/fields)
- [Relationship types](https://directus.com/docs/guides/data-model/relationships)
- [Postgres settings and database role](https://directus.com/docs/configuration/database)
- [Custom Knex migrations and ordering](https://directus.com/docs/configuration/migrations)
- [Admin snapshot, diff and apply API](https://directus.com/docs/api/schema)
- [Collections API](https://directus.com/docs/api/collections)
- [Fields API](https://directus.com/docs/api/fields)
- [Relations API](https://directus.com/docs/api/relations)
- [Original snapshot promotion flow](https://directus.com/docs/tutorials/migration/promoting-changes-between-environments-in-directus)
- [Current Environment Sync overview and compatibility](https://directus.com/docs/guides/environment-sync)
- [Git-friendly pull, diff and push walkthrough](https://directus.com/docs/guides/environment-sync/quickstart)
- [Diff, identity, ordering and failure recovery](https://directus.com/docs/guides/environment-sync/how-it-works)
- [Adoption, rollback, drift and scoped promotion](https://directus.com/docs/guides/environment-sync/common-workflows)
- [Pull-request preview and CI deployment](https://directus.com/docs/guides/environment-sync/ci-and-automation)
- [Secret handling and sync limitations](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)
- [CLI flags, config resources and scopes](https://directus.com/docs/guides/environment-sync/reference)
- [Cloud backup descriptions](https://directus.com/docs/cloud/projects/backups)
- [v12.3 Environment Sync announcement](https://directus.com/resources/12.3-release-notes)
- [RFC and user feedback from multi-environment setups](https://community.directus.com/t/directus-environment-sync-rfc/2362)
- [Third-party directus-sync extension](https://directus.com/extensions/directus-extension-sync)
- [Third-party Schema Sync workflow](https://directus.com/extensions/directus-extension-schema-sync)
- [v11.10 snapshot drift report](https://github.com/directus/directus/issues/25760)
- [Existing self-indexed Postgres column report](https://github.com/directus/directus/issues/24453)
- [Postgres sequence default snapshot report](https://github.com/directus/directus/issues/23564)
- [SQLite-to-Postgres diff report](https://github.com/directus/directus/issues/24669)
- [Constraint error on snapshot apply](https://github.com/directus/directus/issues/20568)
- [Cluster migration concurrency report](https://github.com/directus/directus/issues/23707)
- [Environment Sync flow identity collision report](https://github.com/directus/directus/issues/28520)
- [Directus npm distribution tags](https://registry.npmjs.org/-/package/directus/dist-tags)
- [Directus current release](https://github.com/directus/directus/releases/tag/v12.7.0)
- [v12.7 server CLI snapshot implementation](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/schema/snapshot.ts)
- [v12.7 server CLI apply and dry run](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/schema/apply.ts)
- [v12.7 server CLI internal and custom migration commands](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/database/migrate.ts)
- [v12.7 bootstrap implementation](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/bootstrap/index.ts)
- [Environment Sync CLI package and binary names](https://github.com/directus/directus/blob/v12.7.0/packages/cli/package.json)
- [Self-hosted release upgrade procedure](https://directus.com/docs/self-hosting/upgrading)
- [Exact server CLI flags for snapshot, apply and downgrade](https://raw.githubusercontent.com/directus/directus/v12.7.0/api/src/cli/index.ts)
- [Environment Sync CLI npm distribution tags](https://registry.npmjs.org/-/package/@directus/cli/dist-tags)

### Postgres and production migrations

- [ALTER TABLE locks, rewrites and NOT VALID](https://www.postgresql.org/docs/14/sql-altertable.html)
- [Concurrent index build caveats](https://www.postgresql.org/docs/14/sql-createindex.html)
- [Table locks and advisory locks](https://www.postgresql.org/docs/14/explicit-locking.html)
- [DDL timeout controls](https://www.postgresql.org/docs/14/runtime-config-client.html)
- [Schema-only and selective dumps](https://www.postgresql.org/docs/14/app-pgdump.html)
- [Selective restore and dependency caveats](https://www.postgresql.org/docs/14/app-pgrestore.html)
- [Point-in-time recovery](https://www.postgresql.org/docs/14/continuous-archiving.html)
- [Explicit locking and scope](https://www.postgresql.org/docs/14/sql-lock.html)
- [Deferrable constraint checks](https://www.postgresql.org/docs/14/sql-set-constraints.html)
- [Transaction semantics](https://www.postgresql.org/docs/14/sql-begin.html)
- [Transaction rollback](https://www.postgresql.org/docs/14/sql-rollback.html)
- [Enum changes and commit visibility](https://www.postgresql.org/docs/14/sql-altertype.html)
- [Invalid index catalog state](https://www.postgresql.org/docs/14/catalog-pg-index.html)
- [Object privileges and ownership](https://www.postgresql.org/docs/14/ddl-priv.html)
- [Dependencies and CASCADE](https://www.postgresql.org/docs/14/ddl-depend.html)
- [Stripe’s live dual-write and backfill rollout](https://stripe.com/blog/online-migrations)
- [GoCardless’s lock and rewrite analysis](https://gocardless.com/blog/zero-downtime-postgres-migrations-the-hard-parts)
- [GoCardless’s lock timeout and review practice](https://gocardless.com/blog/zero-downtime-postgres-migrations-a-little-help)
- [Fast defaults and rewrite exception](https://brandur.org/postgres-default)
- [GitLab’s batched backfills](https://docs.gitlab.com/development/database/batched_background_migrations/)
- [GitLab’s compatibility playbook](https://docs.gitlab.com/development/database/avoiding_downtime_in_migrations/)
- [Postgres unsafe operations and remedies in Rails](https://github.com/ankane/strong_migrations)
- [Two-schema online changes and rollback trade-offs](https://github.com/xataio/pgroll)
- [Transaction pooling and session locks](https://github.com/pgbouncer/pgbouncer/blob/master/doc/usage.md)
- [GitLab migration style guide](https://docs.gitlab.com/development/migration_style_guide/)

### Alternatives

- [Prisma develop and deploy separation](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production)
- [Prisma baseline for an existing database](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/baselining)
- [Prisma failed and out-of-band change reconciliation](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing)
- [Prisma shadow DB and drift scope](https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database)
- [Atlas migration styles](https://atlasgo.io/concepts/declarative-vs-versioned)
- [Atlas versioned plan apply](https://atlasgo.io/versioned/apply)
- [Atlas SQL generation](https://atlasgo.io/versioned/diff)
- [Atlas migration lint](https://atlasgo.io/versioned/lint)
- [Atlas target drift checks](https://atlasgo.io/versioned/drift-detection)
- [Atlas migration-directory import](https://atlasgo.io/versioned/import)
- [Supabase SQL author, replay and push](https://supabase.com/docs/guides/deployment/database-migrations)
- [Supabase staging and production usage](https://supabase.com/docs/guides/deployment/managing-environments)
- [Supabase CI setup](https://supabase.com/docs/guides/deployment/ci/testing)
- [Supabase branch previews](https://supabase.com/docs/guides/deployment/branching)
- [Supabase local stack](https://supabase.com/docs/guides/local-development/database-migrations)
- [Sqitch Postgres deploy, revert and verify](https://sqitch.org/docs/manual/sqitchtutorial/)
- [Sqitch rebase and testing](https://sqitch.org/docs/manual/sqitch-rebase/)
- [Graphile Migrate current and committed SQL workflows](https://github.com/graphile/migrate)
- [BaaS dependency’s migration ordering, history and transaction code](https://github.com/kysely-org/kysely/blob/0.27.6/src/migration/migrator.ts)
- [BaaS dependency’s Postgres migration advisory lock](https://github.com/kysely-org/kysely/blob/0.27.6/src/dialect/postgres/postgres-adapter.ts)

### Hacker News practitioner reports

- [Drizzle early migration and rollback friction](https://news.ycombinator.com/item?id=41204356)
- [Directus used with separate SQL schema ownership](https://news.ycombinator.com/item?id=32107330)
- [Directus existing-database trial and composite-key caveat](https://news.ycombinator.com/item?id=43152067)
- [Postgres production lock queue observations](https://news.ycombinator.com/item?id=40770885)
- [Practitioner view on decoupling Drizzle and database migrations](https://news.ycombinator.com/item?id=43179011)
