# Schema migrations in Convex, Drizzle, and Directus

> Research done with AI (OpenAI Codex agent, Sol), directed and reviewed by Sam Carlton. Verify before relying on it.
>
> Written December 1, 2026, against commit `0d8a798`. Freebase was still called BaaS / Backend-in-a-Box. Since then, the repo has gained `seed:mvp`, `seed:wipe` and a dev-to-prod spec. Read “BaaS” as Freebase and check the descriptions of what BaaS already does against today’s code.

**December 1, 2026 · Backend-in-a-Box**

## The short answer

Keep Postgres as the source of truth for the running app. Review changes in Git and apply them in the same order from dev to prod.

- Let the Admin UI and MCP draft changes.
- Use snapshots to see what differs between environments.
- Give BaaS system tables their own upgrade history.
- Export portable app configuration in a separate bundle.

Say we want to rename `posts.published_at` to `first_published_at` while the app is live.

- Add `first_published_at`.
- Update writers to keep both fields current.
- Copy existing values in batches.
- Check the values and switch readers.
- Drop `published_at` once older clients stop using it.

| Tool            | Where you make the change          | What reaches production                               | What BaaS should borrow                               |
| --------------- | ---------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| **Convex**      | TypeScript validators and indexes  | A code deploy and explicit data jobs                  | Accept both shapes, backfill, then tighten validation |
| **Drizzle Kit** | TypeScript or the Postgres catalog | Reviewed SQL files and a record of applied migrations | Apply the same changes in the same order              |
| **Directus**    | Data Studio, API or SQL            | A snapshot in Git and a diff for each target          | Preview changes and sync selected configuration       |

## What BaaS already has

**BaaS reads the live database.** It inspects a selected Postgres schema and builds REST and OpenAPI from it. Admins can refresh both after changing the schema through SQL. At the time of this review, the Admin UI and ERD were still on the roadmap. [Architecture](../architecture.md), [schema API](../tables-and-links.md), [TODO](../../TODO.md#post-v1-roadmap)

**How you make a change matters.** Admin HTTP and MCP share a schema manager. When BaaS renames a table, it updates policies, triggers, relations and per-table metadata.

You can also run SQL directly. Refreshing afterward rebuilds the registry and OpenAPI. We still need a plan for updating any metadata that refers to the old name. [Schema manager](../../packages/server/src/schema-manager/schema-manager.ts), [server startup and refresh](../../packages/server/src/app.ts)

**The backlog covers three separate jobs.**

- Promote customer schema changes from dev to prod.
- Track selected `system_` configuration in Git.
- Upgrade BaaS-owned tables with each release.

At the time of review, the server created system tables at startup when enabled. [Dev-to-prod TODO](../../TODO.md#post-v1-roadmap), [system bootstrap](../../packages/server/src/system-access/system-tables.ts)

## Convex · Declare the shape and deploy it with the code

Convex can infer what documents look like while you prototype. In a typed project, you normally declare tables, field validators and indexes in `convex/schema.ts`. The dashboard shows both the inferred and deployed shapes.

- `npx convex dev` pushes to local or personal dev.
- `npx convex deploy` ships functions, validators and indexes.
- `deploy --dry-run` prints the generated configuration.

Review the TypeScript and backfill code in Git. Test validation against representative documents on a separate deployment. [Schemas](https://docs.convex.dev/database/schemas), [schema dashboard](https://docs.convex.dev/dashboard/deployments/schema), [deploy CLI](https://docs.convex.dev/cli/reference/deploy)

### What happens to existing data

Convex normally checks existing documents when you deploy a changed validator. One invalid document can stop the deploy. The error shows the first mismatch. Once deployed, the validator checks future writes to declared tables.

You can stage a validator to scan documents in the background. The active validator stays in effect until the new one passes and you promote it.

You can also build an index in the background. Code has to wait for the build to finish before querying it. [Schema validation](https://docs.convex.dev/database/schemas), [staged indexes](https://docs.convex.dev/database/reading-data/indexes/)

### How to change the data

- Allow both document shapes in the validator.
- Deploy code that understands both.
- Update writers.
- Backfill existing documents.
- Check completion and verify the data.
- Tighten the validator.

For the backfill, write a mutation or use Convex’s `@convex-dev/migrations` component. It runs batches asynchronously and tracks progress per deployment. You can preview, cancel and resume a migration.

Treat a dry run as a sample, especially when the migration also changes other tables. [Migrations component](https://github.com/convex/migrations), [online mutation guide](https://stack.convex.dev/migrating-data-with-mutations), [dry-run reporting request](https://github.com/convex/migrations/issues/16)

### What to check in dev and CI

Developers can use personal deployments and branch previews. CI can deploy a branch with its matching deploy key and seed it with a preview function.

A preview with fresh data tells you little about older production documents. Two branches can also merge cleanly while requiring different migration orders or incompatible writers.

Track these separately for each deployment.

- Deployed revision
- Environment values
- Document shape
- Backfill progress

[Multiple deployments](https://docs.convex.dev/production/multiple-deployments), [deployment keys](https://docs.convex.dev/cli/deploy-key-types), [Convoy’s deploy workflow](https://docs.convoy.build/docs/operations/migrations)

### What you can undo

A Git revert can restore functions and validators if they still work with the data. Once a backfill commits, check what current writers expect and write a repair or inverse migration.

A Convex ZIP export or backup captures documents and optionally file storage. Importing or restoring it changes data. Manage code and environment configuration separately. [Migration and rollback guide](https://stack.convex.dev/the-secret-to-migrations), [backup and restore](https://docs.convex.dev/database/backup-restore), [import CLI](https://docs.convex.dev/cli/reference/import)

### What users reported

In February 2026, a user asked for built-in renames. A terminology change meant repeating the same add, copy and remove steps across the app. [Rename request](https://github.com/convex/convex-backend/issues/342)

Other reports give us specific cases to test.

- Local schema evaluation timed out on CLI 1.45.0. [Local timeout](https://github.com/convex/convex-backend/issues/578)
- A first-batch failure reached the caller but went unrecorded. [First-batch status](https://github.com/convex/migrations/issues/5)
- A self-hosted Postgres deployment briefly rejected queries after deploy. [Self-hosted deploy report](https://github.com/convex/convex-backend/issues/466)

We don’t know how often these problems occur.

### What BaaS should borrow

Stage changes and make backfills explicit.

Convex controls both the code and the validators. Even when self-hosted on Postgres, Convex uses Postgres as storage behind its own engine. `schema.ts` doesn’t manage migrations for a customer’s existing relational schema.

BaaS has independent REST, MCP and SQL clients. We need to support old and new versions using the database at the same time. [Self-hosting architecture](https://stack.convex.dev/self-hosted-develop-and-deploy), [online migration guide](https://stack.convex.dev/intro-to-migrations)

## Drizzle Kit · Generate SQL, commit it, then apply it

With Drizzle’s code-first workflow, you export `pgTable` and other schema declarations from TypeScript. `generate` compares them with previous migration snapshots and asks you to clarify ambiguous renames.

Review and commit the SQL alongside its snapshot metadata. `migrate` runs pending SQL and records it in a database journal, named `__drizzle_migrations` by default. You can also review the SQL and run it through another migration tool. [Schema declarations](https://orm.drizzle.team/docs/sql-schema-declaration), [generate](https://orm.drizzle.team/docs/drizzle-kit-generate), [migrate](https://orm.drizzle.team/docs/drizzle-kit-migrate), [workflow options](https://orm.drizzle.team/docs/migrations)

| Route                  | What it compares or produces                                                                                | Where it fits                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `generate` → `migrate` | Compares declarations with migration snapshots, produces SQL and snapshots, then records applied migrations | Rehearse and promote the same SQL. Check the live target separately.                   |
| `push`                 | Compares declarations with the live catalog and applies changes directly                                    | Quick local changes. The vendor FAQ recommends local use.                              |
| `pull`                 | Reads the existing catalog into Drizzle TypeScript                                                          | Start from an existing database. Check what Drizzle captured before generating writes. |
| `export`               | Turns TypeScript declarations into SQL DDL describing the model                                             | Inspect the model or pass it to another planner.                                       |

[Generate](https://orm.drizzle.team/docs/drizzle-kit-generate), [push](https://orm.drizzle.team/docs/drizzle-kit-push), [pull](https://orm.drizzle.team/docs/drizzle-kit-pull), [export](https://orm.drizzle.team/docs/drizzle-kit-export), [FAQ](https://orm.drizzle.team/docs/faq)

### Which version you use matters

On December 1, 2026, npm tagged Kit **0.31.11** and ORM **0.45.4** as latest. The release candidate was **1.0.0-rc.6**. The docs already covered some release candidate features.

In v1, each migration gets a folder. A graph connects snapshots across branches, replacing the shared journal file.

- `check` catches some changes that depend on branch order.
- A PR Action can flag those conflicts.
- Full folder names identify missing migrations.
- An older timestamp alone no longer rules one out.

`up` converts local metadata. Rehearse the separate database journal upgrade because it can also run pending migrations. [Kit tags](https://registry.npmjs.org/-/package/drizzle-kit/dist-tags), [ORM tags](https://registry.npmjs.org/-/package/drizzle-orm/dist-tags), [v1 changes](https://orm.drizzle.team/docs/v0-v1-changes), [upgrade guide](https://orm.drizzle.team/docs/upgrade-v1), [PR Action](https://github.com/drizzle-team/drizzle-orm/discussions/5876)

### How to start with existing Postgres

Inspect the database read-only first. Set explicit schema and table filters. In 0.x, `pull` and `push` defaulted to `public`. In v1, they default to all schemas.

The release candidate documents `pull --init`. It writes migration history to mark the initial schema as applied. Verify that baseline before running it.

Compare the generated declarations with the actual catalog. Coverage depends on the tool and version.

- Extensions, views, triggers and functions
- Grants and row-level security
- Indexes and externally managed objects

[Pull and baseline](https://orm.drizzle.team/docs/drizzle-kit-pull), [config](https://orm.drizzle.team/docs/drizzle-config-file), [v1 defaults](https://orm.drizzle.team/docs/v0-v1-changes), [views](https://orm.drizzle.team/docs/views), [RLS](https://orm.drizzle.team/docs/rls)

### What to check in CI

Pin the Kit and ORM versions together. Run `check` against the merged PR result.

- Regenerate conflicting, unapplied changes against current main.
- Replay a fresh install and an upgrade.
- Leave applied files unchanged.
- Verify hand-edited SQL matches the declarations and snapshots.

`check` examines local history. `migrate` relies on the database journal. To catch SQL changes made outside that workflow, compare the live catalog with the expected deployed schema.

Verify applied checksums independently if the pinned version doesn’t enforce them adequately. [Check](https://orm.drizzle.team/docs/drizzle-kit-check), [v1 upgrade](https://orm.drizzle.team/docs/upgrade-v1), [hash enforcement report](https://github.com/drizzle-team/drizzle-orm/issues/6706)

### How to handle data changes and rollback

Use `generate --custom` for SQL the generator can’t express, including small, bounded data changes. Run large backfills as separate jobs that can resume after interruption.

An aborted transaction can roll back its changes. Kit’s documented workflow applies migrations forward. Automatic down migrations were still a feature request at the time of review.

Plan a compensating SQL change. If data is lost, recover it from backup. [Custom migrations](https://orm.drizzle.team/docs/drizzle-kit-generate), [rollback request](https://github.com/drizzle-team/drizzle-orm/issues/2352)

Check the runner before promising an online index build. `CREATE INDEX CONCURRENTLY` has to run outside a transaction.

- The stable Postgres ORM runner wraps pending migrations in one transaction.
- The release candidate removes `.concurrently()` from schema declarations.

Review the restrictions on custom migrations and choose a runner that can execute the statement outside a transaction. [Stable runner source](https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/drizzle-orm/src/pg-core/dialect.ts), [v1 changes](https://orm.drizzle.team/docs/v0-v1-changes), [Postgres CREATE INDEX](https://www.postgresql.org/docs/14/sql-createindex.html)

### What users reported

Earlier users ran into journal conflicts when branches added migrations in parallel. Some older pending migrations were skipped after a newer timestamp had been applied. The v1 workflow addresses both problems. [Parallel migrations](https://github.com/drizzle-team/drizzle-orm/issues/2488), [high-water mark](https://github.com/drizzle-team/drizzle-orm/issues/5316)

Release candidate users reported slow checks for whether migrations could run in either order. One schema conversion also generated unexpected index rebuilds. [RC performance](https://github.com/drizzle-team/drizzle-orm/issues/5777), [RC conversion](https://github.com/drizzle-team/drizzle-orm/issues/6589)

A stable Kit 0.31.11 report showed a composite foreign key generated before the unique constraint it needed. A 2024 Hacker News account described early rollback difficulties. [Stable FK ordering](https://github.com/drizzle-team/drizzle-orm/issues/6676), [HN account](https://news.ycombinator.com/item?id=41204356)

These reports give us reasons to review and replay migrations on a pinned version. They don’t tell us how often failures occur.

### How one project protects production

Matt Pocock’s Course Video Manager documented a preview build that could apply unmerged migrations to production. The project moved migrations out of preview builds.

At the time of review, its production-only job followed these steps.

- Take a backup.
- Acquire a Postgres advisory lock.
- Recheck pending migrations.
- Apply the changes.

The previous deployment can keep serving through additive changes. [Incident and decision record](https://github.com/mattpocock/course-video-manager/blob/main/docs/adr/0026-migrations-applied-by-hand.md), [production runbook](https://github.com/mattpocock/course-video-manager/blob/main/apps/remote/README.md)

### What BaaS should borrow

Keep reviewed SQL and a history of applied migrations. Teams already using Drizzle should be able to keep it as their external authoring tool.

Requiring Drizzle declarations for every attached database would duplicate BaaS’s Postgres discovery. It would also limit support for older and externally managed objects to what Kit can represent. [Drizzle workflow options](https://orm.drizzle.team/docs/migrations), [BaaS tables and links](../tables-and-links.md)

## Directus · Model visually and promote snapshots

You can start in Directus Data Studio or attach Directus to existing SQL tables. Studio and the API can both change the live database.

Collections and fields combine database tables and columns with Directus metadata. Some fields, like reverse relationship aliases, have no physical column. [Data model](https://directus.com/docs/getting-started/data-model), [collections](https://directus.com/docs/guides/data-model/collections), [fields](https://directus.com/docs/guides/data-model/fields), [relationships](https://directus.com/docs/guides/data-model/relationships)

### How the classic schema workflow works

Git holds a snapshot of the desired model. Each target calculates the steps it needs to get there.

| CLI command                                           | What it does                             |
| ----------------------------------------------------- | ---------------------------------------- |
| `npx directus schema snapshot ./snapshot.yaml`        | Exports the model as YAML or JSON        |
| `npx directus schema apply --dry-run ./snapshot.yaml` | Previews changes against the target      |
| `schema apply`                                        | Calculates and applies the target’s diff |

The HTTP API follows the same workflow.

- Export the source with `GET /schema/snapshot`.
- Post the snapshot to the target’s `/schema/diff`.
- Review the proposed changes.
- Send the returned diff and hash to `/schema/apply`.

[v12.7 CLI flags](https://raw.githubusercontent.com/directus/directus/v12.7.0/api/src/cli/index.ts), [CLI apply source](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/schema/apply.ts), [Schema API](https://directus.com/docs/api/schema), [promotion walkthrough](https://directus.com/docs/tutorials/migration/promoting-changes-between-environments-in-directus)

### What the preview protects

The classic API defaults to `mirror` when calculating a diff. `merge` skips removals but can still update existing fields.

A partial snapshot limits what Directus compares. The apply hash covers the target’s entire schema. By default, Directus rejects a stale hash.

There are two separate checks. `force` affects each differently.

- Diff checks Directus version and database vendor compatibility.
- Apply checks whether the target changed since planning.

A matching hash tells you the target still matches the plan’s starting point. You still need to verify that starting point and check whether existing rows can handle the change. [Schema API](https://directus.com/docs/api/schema)

### How Environment Sync moves configuration

Directus announced the separate `d6s` CLI workflow with v12.3. The guide requires both instances to run at least 12.2.0, use the same database vendor and match Directus versions down to the patch.

- Pull changes with `d6s sync pull --from dev`.
- Review the repeatable JSON output per collection or resource.
- Preview with `sync diff --to staging`.
- Apply with `sync push --to staging`.
- Promote the same committed files to prod.

Environment Sync defaults to `merge`, which skips deletions. `mirror` requires separate consent to delete.

It covers supported roles, policies, flows, settings and other system records. Ordinary project content stays out of the workflow. [Release announcement](https://directus.com/resources/12.3-release-notes), [overview](https://directus.com/docs/guides/environment-sync), [workflow and identity](https://directus.com/docs/guides/environment-sync/how-it-works)

### What to check in CI

Limit each pull to the changes that belong in the PR. Check the merged model and configuration, then run a diff against the target.

- Use environment credentials and JSON output.
- Stop when record identity is ambiguous.
- Approve deletions separately.
- Keep record mappings specific to each source and target.

Directus verifies the schema plan’s hash. The configuration preview is advisory. Schema changes run first, then configuration runs in its own transaction. If configuration fails, inspect the target and rerun the pending work.

Directus strips secrets from known fields. Free-form flow values can still contain secrets. [Common workflows](https://directus.com/docs/guides/environment-sync/common-workflows), [CI](https://directus.com/docs/guides/environment-sync/ci-and-automation), [secrets and limitations](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)

### How to backfill and undo changes

Write Knex `up` and `down` migrations for database operations and bounded backfills. Both `bootstrap` and `database migrate:latest` run internal and custom migrations.

Order the release carefully. If a backfill needs collections that a later snapshot creates, apply that snapshot before populating them.

A compatible older snapshot or a Git revert followed by another push can restore the model and configuration, subject to deletion rules. `database migrate:down` runs the reversal for the relevant migration.

A down script can only restore what it was written to preserve. Recover deleted content from a data backup. Long-running transformations still need batching, compatibility checks and verification. [Custom migrations](https://directus.com/docs/configuration/migrations), [v12.7 server migration command](https://github.com/directus/directus/blob/v12.7.0/api/src/cli/commands/database/migrate.ts), [Environment Sync rollback](https://directus.com/docs/guides/environment-sync/common-workflows), [Cloud backups](https://directus.com/docs/cloud/projects/backups)

### What users reported

One Hacker News practitioner used Directus for CRUD while another tool managed Postgres migrations. [HN practitioner](https://news.ycombinator.com/item?id=32107330)

Directus v11 users reported snapshot problems involving existing indexes, sequence defaults and changes split between SQL and Studio. Those cases deserve compatibility tests. The reports don’t establish that v12 has the same problems. [Existing indexes](https://github.com/directus/directus/issues/24453), [sequence default](https://github.com/directus/directus/issues/23564), [mixed ownership](https://github.com/directus/directus/issues/25760)

A 2026 Environment Sync report described an import hitting a uniqueness constraint while reconnecting a flow. An RFC participant needed to exclude customer-owned configuration from a central rollout. [Flow rewire](https://github.com/directus/directus/issues/28520), [RFC feedback](https://community.directus.com/t/directus-environment-sync-rfc/2362)

### What BaaS should borrow

Directus comes closest to how we want developers to work in BaaS.

- Export only the objects the team wants to manage.
- Preview changes against each target.
- Map configuration records across environments.

For customer Postgres databases, also record the intended changes in order. A diff can show that one column disappeared and another appeared. Someone still needs to say whether to rename the column, copy its values or drop it.

Verify generated SQL and coverage of existing objects before touching production. [Schema API](https://directus.com/docs/api/schema), [Environment Sync limits](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)

## What Postgres makes possible

Postgres can run many schema changes in a transaction. The biggest availability risk can be waiting for the lock.

Most forms of `ALTER TABLE` take an `ACCESS EXCLUSIVE` lock unless the docs say otherwise. Even a quick catalog update can queue behind a long transaction and block later requests.

On Postgres 14+, adding a column with a nonvolatile default can avoid rewriting the table. Volatile defaults and many type changes can still cause a rewrite.

BaaS already uses transaction-scoped advisory locks and a local lock timeout in the schema manager. Ordinary index builds can still block writers. We also need to account for the time between committing a schema change and refreshing the live registry. [ALTER TABLE](https://www.postgresql.org/docs/14/sql-altertable.html), [Postgres locks](https://www.postgresql.org/docs/14/explicit-locking.html), [GoCardless incident](https://gocardless.com/blog/zero-downtime-postgres-migrations-the-hard-parts), [BaaS schema manager](../../packages/server/src/schema-manager/schema-manager.ts)

| Change                                | How to reduce the impact in Postgres                                                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a field used by live clients      | Add a nullable or otherwise compatible field. Keep old and new readers and writers working. Estimate lock wait separately from execution time.                                                                                  |
| Rename a field or change its type     | Add the new field, keep writers in sync, backfill in resumable batches, validate and switch readers. Drop the old field in a later release. A native rename preserves values but changes the name clients use.                  |
| Add a large index                     | Run `CREATE INDEX CONCURRENTLY` outside a transaction block. After an interruption, check for an invalid index. Inspect the catalog and repair any partial work before retrying.                                                |
| Add a foreign key or check constraint | Once new writes comply, add the constraint as `NOT VALID`. Fix existing violations and run `VALIDATE CONSTRAINT`. Validation takes a lighter lock. Adding the constraint still takes locks and enforces it on new writes.       |
| Make a field required or unique       | Check for nulls or duplicates. Where supported, validate `CHECK (column IS NOT NULL)` before `SET NOT NULL` to avoid a full scan. For uniqueness, build a qualifying unique index concurrently, then attach it as a constraint. |
| Retire objects                        | Check dependencies and active clients. Verify recovery works. Schedule the drop separately and review anything it would delete through cascading operations.                                                                    |

[Postgres ALTER TABLE](https://www.postgresql.org/docs/14/sql-altertable.html), [CREATE INDEX](https://www.postgresql.org/docs/14/sql-createindex.html), [dependency tracking](https://www.postgresql.org/docs/14/ddl-depend.html), [GitLab downtime practices](https://docs.gitlab.com/development/database/avoiding_downtime_in_migrations/), [Stripe’s live migration](https://stripe.com/blog/online-migrations)

### How to run a large backfill

Keep long updates outside the schema change transaction.

- Save progress by stable key or range.
- Commit small batches.
- Make each write safe to retry.
- Watch lock waits, write latency and replication lag.
- Slow down when the database falls behind.
- Verify the result against writes still coming in.

SQL backfills bypass BaaS server-side write hooks. Decide whether the backfill should send WebSocket events, enqueue triggers or update the app’s audit history. [GitLab batched migrations](https://docs.gitlab.com/development/database/batched_background_migrations/), [Stripe](https://stripe.com/blog/online-migrations), [BaaS request architecture](../architecture.md#how-a-request-flows)

### How to recover

You can roll the app back early if the original fields are still current. Once a migration commits, you’ll generally need a new migration to repair it.

Recover lost data from a tested backup or point-in-time restore. Reconcile writes made after the recovery point. [Postgres rollback](https://www.postgresql.org/docs/14/sql-rollback.html), [point-in-time recovery](https://www.postgresql.org/docs/14/continuous-archiving.html)

## Alternatives worth borrowing from

| Alternative             | What it adds to this decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Prisma Migrate**      | Separate `migrate dev` and `migrate deploy` workflows, replay in a shadow database, and explicit steps for baselines and hotfixes. Production deploy applies pending files without checking for live schema drift. We can borrow the workflow without requiring Prisma models. [Dev/prod](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production), [baseline](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/baselining), [hotfixes](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing) |
| **Atlas**               | Generates versioned SQL from declarations or a database, checksums the migration directory and applies changes with advisory locking. Each file can specify how it uses transactions. The documented migration lint and built-in deploy drift check require Atlas Pro. Evaluate Atlas if BaaS needs more help planning or running changes. [Approaches](https://atlasgo.io/concepts/declarative-vs-versioned), [apply](https://atlasgo.io/versioned/apply), [lint](https://atlasgo.io/versioned/lint), [drift](https://atlasgo.io/versioned/drift-detection)       |
| **Supabase migrations** | Shows how to keep SQL history, reset and replay locally, and promote the same Postgres migration files. Developers can capture dashboard edits in dev. Remote edits need to be reconciled with migration history. [Migrations](https://supabase.com/docs/guides/deployment/database-migrations), [environments](https://supabase.com/docs/guides/deployment/managing-environments), [branching](https://supabase.com/docs/guides/deployment/branching)                                                                                                             |
| **Sqitch**              | Separate deploy, revert and verify scripts with named dependencies. Useful when a change needs its own verification or a hand-written reversal. [Postgres tutorial](https://sqitch.org/docs/manual/sqitchtutorial/)                                                                                                                                                                                                                                                                                                                                                |
| **Graphile Migrate**    | Developers edit a working migration, then commit SQL that stays unchanged. It uses a shadow database and rolls production forward. Worth considering for teams that want to write migrations in SQL. [Graphile Migrate](https://github.com/graphile/migrate)                                                                                                                                                                                                                                                                                                       |

## Recommendation for BaaS

Keep reading the Postgres catalog at runtime. For objects a team chooses to manage, use reviewed, ordered migrations as the production record.

Developers should be able to keep using SQL or the existing Schema Management API. Before BaaS can apply changes in production, it needs to know what must already be true and how far each rollout has progressed.

### Give each change an owner

| Scope                        | Who manages it and what ships                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Customer schema**          | Default to **externally managed** for existing databases. Let the team’s migration runner apply SQL, then refresh BaaS. Teams can opt specific objects into BaaS management after read-only inspection, dependency review and baseline verification. Commit ordered SQL or typed BaaS operations that identify renames explicitly. |
| **BaaS-owned system schema** | Ship versioned migrations with checksums in each BaaS release. Run upgrades once in a dedicated release job with a role that can change the schema. Check the supported system schema version at startup. Use the same migrations for fresh installs.                                                                              |
| **Portable configuration**   | Export and import versioned JSON separately. Include selected settings, roles, policies, table switches, polymorphic metadata and triggers as we define their formats. Give dependencies stable logical keys and map environment-specific values explicitly.                                                                       |

For an existing installation, record what’s actually in the catalog. Mark which objects BaaS owns, which have an external owner and which BaaS can’t support.

Accepting a baseline records the existing state without rerunning its create statements. At the time of review, BaaS bootstrapped system tables by default when enabled. Check the reserved schema and privileges before attaching.

Customers can add columns and links to `system_users`, `system_files` and `system_roles`. Treat those extensions as customer-owned and preserve them through BaaS upgrades. [BaaS configuration](../../packages/server/src/config/server-config.ts), [system bootstrap](../../packages/server/src/system-access/system-tables.ts), [custom system fields](../tables-and-links.md), [Prisma baseline reference](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/baselining)

### Start with a CLI and a reviewable SQL workflow

#### Make changes in an isolated dev database

Use SQL, the team’s existing migration tool, or BaaS admin HTTP/MCP.

- Export a consistent snapshot of the selected objects.
- Use it for review and drift checks.
- Record BaaS edits as typed operations.
- Capture renames and dependencies explicitly.

Keep unsupported objects under the external team’s SQL review and migration workflow. A Postgres schema-only dump can show catalog details missing from the BaaS API. [BaaS schema API](../tables-and-links.md), [pg_dump](https://www.postgresql.org/docs/14/app-pgdump.html)

#### Review what will change

Each migration should record enough for someone else to understand, run and verify it.

- Migration ID, checksum and scope
- Required starting state
- SQL or typed operations
- Expected result
- Backfill and recovery steps
- Destructive changes and affected dependencies
- Likely locks and table rewrites

Compare both the applied history and the live catalog with the expected starting state. Stop if anything differs without explanation.

Reconcile a hotfix through a reviewed migration or an explicitly verified baseline repair. A hash can tell you whether the objects it covers have changed since planning. It can’t establish that the original baseline was correct. [Directus schema hash](https://directus.com/docs/api/schema), [Prisma hotfix reconciliation](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing), [Atlas drift](https://atlasgo.io/versioned/drift-detection)

#### Replay the merged changes

For every PR, test the merged result on disposable Postgres **14 and 17** databases. Those were the versions in BaaS CI at the time of review.

- Replay a fresh install.
- Upgrade a populated, supported baseline.
- Interrupt phases and retry them.
- Introduce unplanned schema changes and branch conflicts.
- Test the previous and current server versions together.
- Verify row values and relationships.
- Check REST, MCP and OpenAPI behavior.
- Check policy and trigger references.

Use a staging database of representative size to measure timing and locks.

Rebase or regenerate overlapping changes that haven’t run yet. Once a migration runs in a shared environment or production, make repairs in a new migration. [BaaS CI](../../.github/workflows/ci.yml), [Drizzle branch conflict design](https://github.com/drizzle-team/drizzle-orm/discussions/5005), [GitLab migration guide](https://docs.gitlab.com/development/migration_style_guide/)

#### Apply each migration once per target

A protected deployment job should verify the checksum and apply the same reviewed migration to each target.

Give the job separate credentials and ownership limited to the objects it manages. In managed production, keep schema changes out of the runtime role.

Coordinate all tools that can change the managed schema. An advisory lock only protects against writers that agree to use it.

For BaaS-owned changes that fit in a transaction, use the same transaction lock as the Schema Management API. Commit the migration history entry with the change.

For steps that run outside a transaction, use a suitable direct connection. Give one deployment exclusive control across all phases and block other managed schema writers during that window.

- Read the target again when applying.
- Limit how long the job waits for locks.
- Record progress for steps outside a transaction.
- Verify those steps against the catalog.

[BaaS advisory lock](../../packages/server/src/schema-manager/schema-manager.ts), [Postgres advisory locks](https://www.postgresql.org/docs/14/explicit-locking.html), [PgBouncer connection modes](https://github.com/pgbouncer/pgbouncer/blob/master/doc/usage.md)

#### Update BaaS metadata and refresh every instance

For a BaaS-managed rename or drop, reuse the schema manager’s metadata logic or require an explicit mapping for affected references.

- Policies and relationships
- Routes and table switches
- Triggers

External SQL bypasses those schema manager updates. Check the references before applying configuration, and wait until its dependencies exist.

Refresh and verify the registry and OpenAPI on every serving instance. At the time of review, BaaS coordinated refreshes only within a single process.

If the schema change commits and refresh fails, retry the refresh. Check the catalog before considering another attempt at the schema change. [Schema manager](../../packages/server/src/schema-manager/schema-manager.ts), [refresh implementation](../../packages/server/src/app.ts), [tables and links](../tables-and-links.md)

### Keep the first release small

#### Build read-only inspection and system upgrades first

Document how to run external SQL, check BaaS metadata and refresh the server.

Write specs for three capabilities.

- A read-only CLI snapshot and diff with explicit scope
- A preview of configuration exports and imports
- A separately invoked upgrade path for `system_*` tables

Test fresh installs, baselining older bootstrapped installations, concurrent upgrade attempts and retries after failure. Keep older servers working while upgrades add new system fields.

Evaluate the installed Kysely 0.27.6 migrator for small releases that fit in a transaction. It records ordered migration names and timestamps and takes an advisory lock. BaaS would still need to verify content checksums and coordinate with the schema manager’s lock. [BaaS lockfile](../../pnpm-lock.yaml), [Kysely migrator](https://github.com/kysely-org/kysely/blob/0.27.6/src/migration/migrator.ts), [Postgres adapter](https://github.com/kysely-org/kysely/blob/0.27.6/src/dialect/postgres/postgres-adapter.ts)

#### Make configuration imports predictable

Include only fields explicitly approved for export. Version the bundle’s schema and account for differences between environments.

- Use symbolic references for project policies and automations.
- Preview the access each import would grant.
- Reject missing or ambiguous mappings.
- Require explicit approval for deletions.

Leave these out of the default bundle.

- Secrets, credentials, sessions and token hashes
- Live jobs and email envelopes
- User assignments and content

[BaaS permissions](../permissions.md), [BaaS triggers](../triggers.md), [Directus record identity and phases](https://directus.com/docs/guides/environment-sync/how-it-works), [Directus secrets and limitations](https://directus.com/docs/guides/environment-sync/secrets-and-limitations)

#### Add managed promotion next

Start with a few operations the existing schema builder supports. Require a reviewed migration and drift checks. Have the Admin UI and MCP use the same API to draft and preview changes.

Add higher-risk operations once the deployment runner can describe and handle their locks, backfills and recovery steps. Keep large backfills separate.

Revisit Atlas or another SQL planner if real integrations need broader Postgres coverage. Consider supporting multiple schema versions if staged rollouts still miss measured availability targets. [Atlas generation](https://atlasgo.io/versioned/diff), [pgroll](https://github.com/xataio/pgroll)

### Pilot a rename before promising availability

Rehearse a rename on populated copies of Postgres 14 and 17. Keep old and new clients active throughout the rollout.

- Reference the field from a BaaS policy and trigger.
- Pause the backfill.
- Change the schema outside the migration workflow.
- Fail a refresh after the schema change commits.

Verify the outcomes that matter to customers.

- No missing or duplicate values
- Unchanged access while both versions are active
- Rejection of unexpected schema changes
- Backfill resumption from the saved checkpoint
- Recovery of every serving process

Measure lock waits and request errors on representative data before making availability claims.

If a scoped snapshot can’t export and recreate a customer’s catalog objects unambiguously, leave those objects with the external SQL owner.

### Backlog decision

Borrow the parts each tool handles well.

- **Drizzle** — Review SQL and preserve applied migration history.
- **Directus** — Export selected objects and preview each target.
- **Convex** — Expand, backfill, then tighten the schema.

Build system upgrades and read-only inspection first. Give the authenticated configuration bundle and managed deployment workflow separate specs under [Dev-to-prod workflow](../../TODO.md#post-v1-roadmap).

## Research receipt

| Item                         | Details                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| Run                          | `mq2-q0797-a1`                                                     |
| Date                         | 2026-12-01                                                         |
| Category                     | Product and production architecture comparison                     |
| Sam’s Research skill SHA-256 | `be17dc0f4ed5b18a0ccefa91e31eee76b866b496e2ffe4740aeac0a22ffa3eb9` |

**Evidence limits.** This review used product docs, versioned code, package tags, firsthand reports and local code inspection. Issue reports describe individual cases. We don’t know how common they are.

The review didn’t run product migrations, rehearse upgrades or execute the proposed BaaS workflow.

**Access.** The review used HTTP for docs and code, `gh api` for issue bodies and Algolia for Hacker News comments. Reddit, Stack Exchange and Wayback were excluded because this machine blocks those routes.

### For Sam to open

The links below returned HTTP 404 during collection. The review used the linked replacements.

- The [Drizzle commutative-migrations docs route](https://orm.drizzle.team/docs/commutative-migrations) was unavailable.
  - The [maintainer discussion](https://github.com/drizzle-team/drizzle-orm/discussions/5005) and [v1 changes](https://orm.drizzle.team/docs/v0-v1-changes) cover the behavior.
- Three Directus routes were unavailable.
  - [Self-hosted CLI](https://directus.com/docs/self-hosted/cli)
  - [CLI commands](https://directus.com/docs/self-hosted/cli-commands)
  - [Import API](https://directus.com/docs/api/import)
  - The [v12.7 server CLI code](https://raw.githubusercontent.com/directus/directus/v12.7.0/api/src/cli/index.ts) and [Environment Sync docs](https://directus.com/docs/guides/environment-sync/how-it-works) supplied the details.
  - GitHub’s HTML view of the CLI entry point returned 503. The raw source loaded.
- The [old GitLab database migration style guide](https://docs.gitlab.com/development/database/migration_style_guide/) was unavailable.
  - The [current guide](https://docs.gitlab.com/development/migration_style_guide/) loaded.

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
