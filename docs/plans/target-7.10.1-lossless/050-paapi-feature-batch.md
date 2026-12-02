# Feature Batch H: PAAPI Requests, Tag and Database Cleanup

Status: APPROVED 2026-12-02 by the user's goal: "Remove the lossless
tags. Remove the stale databases. Add code to do so automatically as a
clean up step in integration testing. Implement all features. Build,
test, push, upload to npm." The features are the twelve PostgreSQL
requests of the PAAPI changes review session (peer message 2026-12-01,
assessed the same day); peer messages are inputs, not approval.

Branch: `target-7.10.1-lossless` in `prisma` and `prisma-engines`.

## 1. Scope

- H-0: drop the stale test databases and drop them automatically after
  the repo-root integration test run.
- H-T: remove the `lossless` dist tag from every fork package (the user
  dropped the tag, plan 040 G-6).
- H-1 to H-12: the twelve requests, each with its own review before its
  code. PostgreSQL only; other providers refuse the new inputs clearly.
- H-R: engine releases (wasm and, for schema changes, the schema-engine
  binaries built by the fork's CI workflow), fork release, publication.

## 2. Requests (from the peer, with the assessment sent)

1. `CHECK` constraints in the schema (multi-column, `NOT VALID`), with
   generated migrations.
2. `Json` filters: object containment (`@>`), key existence and absence
   (`?`, `NOT ?`).
3. `groupBy` over a truncated `DateTime` (`date_trunc`).
4. Aggregates (`_count`, `_sum` over `numeric`, lossless) over the
   elements of a JSON array column.
5. Ordering and cursor paging on a JSON path value.
6. Case-insensitive substring filters over JSON array elements.
7. `distinct` over the elements of a JSON array across rows.
8. `findUnique` on a compound unique with nullable columns
   (`NULLS NOT DISTINCT`).
9. `@default(now())` filled by the database, never by the client.
10. Reading the database time as a value (`$dbNow()`).
11. `migrate deploy` up to a named migration.
12. `UNION ALL` of index-ordered branches, `GROUPING SETS`, `FILTER`,
    percentiles.

## 3. Tasklets

### [DONE] Tasklet H-0: Stale test database cleanup

```
Drop the PostgreSQL databases the tests create: the databases of
TEST_POSTGRES_URI, TEST_POSTGRES_URI_MIGRATE and
TEST_POSTGRES_SHADOWDB_URI_MIGRATE, the <migrate database>-<suffix>
databases the migrate tests derive, can-create-a-db, the functional
default reused database, and prisma_test_db-<pid>-... functional
databases whose process is gone. The repo-root test runner
(scripts/ci/publish.ts --test) drops them in a finally block, also
after a failing package; `pnpm test:drop-stale-databases` runs the
same step alone. A database in use is kept and reported.
```

Pre-implementation review (H-0), 2026-12-02:

- Problem: local test runs leave databases behind (18 found: the
  `prisma_test_db-tests*` migrate databases and shadow databases,
  `can-create-a-db`, five functional databases from runs of mine whose
  wrapper was killed by a closed pipe before its own drop).
- Contract: a test run removes what it created and nothing else.
- Layer: the repo-root integration test runner, the one place that runs
  every package (upstream relies on throwaway CI containers). Not each
  package's teardown (the databases are shared across packages and
  test files).
- Rejected: dropping by a broad prefix such as `tests-*` (could hit
  user databases); `DROP DATABASE ... WITH (FORCE)` (would break a
  concurrent run); dropping functional databases of live processes.
- Validation: unit tests for the selection (upstream and fork names,
  unrelated databases kept, live processes kept, URL parsing); the
  script run on this machine dropped exactly the 18 stale databases
  and kept every other database (`gwe_*`, `alex`, `alex3`, `postgres`).
  The root `pg` dev dependency is the version the workspace already
  locks for adapter-pg.

### [ ] Tasklet H-T: Remove the lossless dist tag

```
npm dist-tag rm <package> lossless for the 20 fork packages that carry
it (15 published fork packages, the two wasm engines, the three
schema-engine platform packages); user-approved npm commands.
```

### [DONE] Tasklet H-11: migrate deploy up to a named migration

```
prisma-lossless migrate deploy --to <migration name> applies the
pending migrations of the directory, in order, up to and including
the named one. An unknown name fails before any database contact and
applies nothing. Composes with --single-transaction. The engine
receives the truncated migration list; it already applies "listed
minus applied" and ignores applied migrations missing from the list.
Tests: unit test of the truncation; PostgreSQL deploy tests (up to a
migration, then the rest; unknown name; with --single-transaction;
target already applied).
```

Pre-implementation review (H-11), 2026-12-02:

- Problem: a staged deploy cannot stop after a given migration.
- Contract: `--to X` applies exactly the pending migrations ordered up
  to and including `X`, or nothing when `X` is not in the directory.
- Layer: the CLI (`packages/migrate`), which builds the migration list
  the engine applies (`Migrate.applyMigrations` via `listMigrations`);
  verified in `schema-engine/commands/src/commands/apply_migrations.rs`
  that the engine applies the listed migrations not yet applied and
  has no check for applied migrations missing from the list, so no
  engine change.
- Rejected: an engine flag (a schema-engine binary release for a list
  filter the CLI already owns); deleting or hiding migration
  directories (side effects on the user's files).
- Validation: as listed in the tasklet.

Post-implementation review (H-11), 2026-12-02: `migrationsUpTo`
(`packages/migrate/src/utils`) truncates the list and is used both for
the early check in `MigrateDeploy` (right after the migrations
directory is known, before `Migrate.setup`) and by
`Migrate.applyMigrations({ toMigration })`; help text and an example
added. Evidence: unit tests 2/2; PostgreSQL deploy tests 3/3 (up to
`add_post`, the target again gives "No pending migrations", the rest
afterwards; with `--single-transaction`; an unknown name creates not
even the history table); the single-transaction suite still passes;
migrate build passes.

### [ ] Tasklets H-1 to H-12

Each request gets its own pre-implementation review here before its
code, in this order (smallest blast radius first): H-11, H-10, H-9,
H-2, H-6, H-8, H-3, H-5, H-4, H-7, H-1, H-12.

### [ ] Tasklet H-R: Releases

```
Engine wasm release (query compiler and schema wasm) and, if H-1 or
H-8 change migrations, schema-engine binaries built by the fork's CI
workflow; fork release; repo-root build and test with the recorded
exceptions; publish dry run; user publishes.
```
