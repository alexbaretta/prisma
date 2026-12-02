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

### [DONE] Tasklet H-10: Database time as a value

```
prisma.$dbNow() returns the transaction's database time (PostgreSQL
now()) and prisma.$dbClock() the clock when the statement runs
(clock_timestamp(), the clock of Prisma.dbClock()), both as a Date;
on an interactive transaction client they run on its connection, in
a batch transaction they share it. Other providers refuse them. Typed
on PrismaClient (both generators) and on extended clients.
```

Pre-implementation review (H-10), 2026-12-02:

- Problem: the transaction's database time can only be read with raw
  SQL.
- Contract: a `Date` equal to PostgreSQL's `now()` (stable within a
  transaction) or `clock_timestamp()` on the connection of the caller's
  transaction.
- Layer: the client runtime, on the existing raw-query path
  (`$queryRawInternal`), so transactions, batches, extensions and the
  adapter's time-zone handling (F-2) apply unchanged; typings in both
  generators' `PrismaClient` and in `DynamicClientExtensionThisBuiltin`.
- Rejected: a new protocol action or engine operation (the raw path
  already carries it); reading the time in the client.
- Validation: functional tests on PostgreSQL (stable within an
  interactive transaction and equal to raw `now()`, the clock advancing
  after `pg_sleep`, a batch sharing one time, plain and extended
  clients) and the SQLite refusal; types for both providers.

Post-implementation review (H-10), 2026-12-02: `$dbNow()` and
`$dbClock()` in `getPrismaClient.ts` (`_readDbTime` over
`$queryRawInternal` with `SELECT now()` / `SELECT clock_timestamp()`,
refusing non-PostgreSQL providers with a validation error); typed in
both generators' `PrismaClient` and in
`DynamicClientExtensionThisBuiltin`; not on the interactive-transaction
deny list, so transaction clients have them. Evidence: `db-clock`
14/14 on PostgreSQL (new: stable within an interactive transaction and
equal to raw `now()`, the clock 150+ ms later after `pg_sleep(0.2)`, a
batch sharing one time, plain and extended clients) and 2/2 on SQLite
(refusal); types for both providers; generators 50 and 21, client 716
/ 1 skipped.

### [ ] Tasklet H-9: @default(now()) and @updatedAt by the database

```
On PostgreSQL the now() value generator of @default(now()) and
@updatedAt is rendered in SQL as now() (the transaction time, the
time of a column DEFAULT CURRENT_TIMESTAMP): bare for timestamptz
columns, now() AT TIME ZONE 'UTC' for Prisma's UTC timestamp columns
(and date/time). The compiler no longer binds it to a value the
client generates. Inserts (create, createMany, upsert, nested) and
updates alike; RETURNING gives the stored value. Other providers keep
the client-generated value.
```

Pre-implementation review (H-9), 2026-12-02:

- Problem: `@default(now())` and `@updatedAt` are filled from the
  application clock: `request_now` is `PrismaValue::generator_now()`,
  bound by the compiler (`translate/query.rs`) to the client runtime's
  `NowGenerator` (`new Date()`).
- Contract (peer request 9): the database fills these timestamps. One
  instant per transaction, as `DEFAULT CURRENT_TIMESTAMP`, so
  `createdAt` and `updatedAt` of one create stay equal.
- Layer: the SQL builder renders the generator for PostgreSQL (as it
  renders the clock of feature A); quaint's `DbClock` gains a
  transaction-time instant rendered `now()` (no statement CTE); the
  compiler leaves `now` generator calls in the write for PostgreSQL.
- Rejected: omitting the column so the column `DEFAULT` applies (a
  column without a default would fail, and `@updatedAt` has no
  default); `clock_timestamp()` (a different instant per statement and
  per row); doing only `@default(now())` (a create would then get
  `createdAt` from the database and `updatedAt` from the client).
- Validation: compiler snapshots (create, update, upsert, createMany);
  functional tests on PostgreSQL (values equal to the transaction's
  `now()`, independent of a skewed client clock, on `timestamptz` and
  `timestamp(3)` columns, createdAt equal to updatedAt on create);
  SQLite unchanged.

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
