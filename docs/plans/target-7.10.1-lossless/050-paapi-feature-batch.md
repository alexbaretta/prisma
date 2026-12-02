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

### [DONE] Tasklet H-9: @default(now()) and @updatedAt by the database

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

Post-implementation review (H-9), 2026-12-02: engines `2479ef3f5fa`.
The generator is rendered by the SQL builder (`db_clock.rs`) and left
unbound by the compiler only for PostgreSQL writes; raw queries are
excluded before `wq.model()`. No client-side compensation. Evidence:
`tests/database_now.rs` 5/5, `make test-unit` green, `db-clock` 15/15
on PostgreSQL (3 runs) and 2/2 on SQLite on a dev wasm of the branch.
The functional test compares a `timestamp(3)` value with the JS `Date`
of the microsecond instant to within the database's rounding (0-1 ms).

### [DONE] Tasklet H-2: Json object containment and key filters

```
PostgreSQL Json filters, with the existing optional path:
object_contains: Json (target is an object containing the given
object, jsonb @>), has_key: String and has_no_key: String (target is
an object with / without the key, jsonb ?). NOT inverts them as the
other Json filters. Offered only on PostgreSQL. Rendered with the
existing type guard (jsonb_typeof = 'object') so ? never matches
array elements.
```

Pre-implementation review (H-2), 2026-12-02:

- Problem: no Json filter for object containment or key existence.
- Contract: `object_contains: v` matches rows whose target (the field,
  or the value at `path`) is a JSON object and `target @> v`;
  `has_key: k` rows whose target is an object with key `k`;
  `has_no_key: k` rows whose target is an object without `k`. A SQL
  NULL or non-object target matches none of them (as `array_contains`
  with a non-array target).
- Layer: the query schema offers the fields (so validation and the
  DMMF, hence the client types, follow); the filter extractor maps them
  to `json_contains`/`json_not_contains` with two new
  `JsonTargetType`s, `Object` and `Key`; the SQL filter visitor renders
  them next to `array_contains`. No new `ScalarCondition`.
- Rejected: `jsonb_exists()` instead of `?` (cannot use a GIN index);
  `has_no_key` as `NOT has_key` only (the peer asked for both; NOT
  stays available).
- Note: `@>` and `?` need `jsonb`, Prisma's PostgreSQL `Json` type; a
  `@db.Json` column fails in PostgreSQL ("operator does not exist").
- Validation: compiler tests for the SQL (field and path, NOT);
  functional tests on PostgreSQL; the fields are absent on SQLite.

Post-implementation review (H-2), 2026-12-02: engines `004d61c5818`.
No new condition type; `has_no_key` is `NOT has_key` inside the
extractor, so the visitor keeps one rendering. Evidence:
`tests/json_filters.rs`, `json-filters-pg` 4/4 (object, array, string,
JSON null, SQL NULL rows), types pass.

### [DONE] Tasklet H-6: Substring filter over JSON array elements

```
PostgreSQL Json filter array_element_contains: String, with the
existing path and mode: rows whose target is an array with at least
one element whose text contains the string (case-insensitive with
mode: insensitive). Rendered EXISTS (SELECT 1 FROM
jsonb_array_elements_text(target) AS e(v) WHERE e.v LIKE / ILIKE
'%...%') with the array type guard; the pattern is built as for
string_contains (wildcards are not escaped, as upstream). Uppercase
NOT inverts it.
```

Pre-implementation review (H-6), 2026-12-02:

- Problem: `string_contains` tests a JSON string, `array_contains` an
  exact element; no filter matches a substring inside array elements.
- Contract: true when the target is an array and some element's text
  (`jsonb_array_elements_text`: strings unquoted, other values as
  JSON text) contains the input, case-folded with `insensitive`.
- Layer: query schema (field), filter extractor (`json_contains` with
  a new `JsonTargetType::ArrayElement`), SQL filter visitor; quaint
  gains a PostgreSQL-only `JsonArrayElementsLike` function rendering
  the `EXISTS` (quaint has no set-returning functions in `FROM`).
- Rejected: casting the array to text and using `LIKE` (matches keys,
  quotes and separators); a client-side filter.
- Validation: compiler tests (SQL, path, insensitive, NOT);
  functional tests on PostgreSQL.

Subproblem review (H-6 non-array targets), 2026-12-02:

- Problem: with any row whose target is not an array (object, string,
  JSON null), the negated filter fails: `ERROR: cannot extract
elements from an object` (reproduced on PostgreSQL 18 with the
  rendered `EXISTS (...) OR JSONB_TYPEOF(..) != 'array'`). The type
  guard beside the `EXISTS` does not protect it: PostgreSQL does not
  promise to evaluate `AND`/`OR` operands in order.
- Contract: a non-array or NULL target never matches and never fails.
- Layer: quaint's PostgreSQL rendering of `json_array_elements_like`,
  which owns the set-returning call: it scans
  `CASE WHEN JSONB_TYPEOF(x) = 'array' THEN x END`, so a non-array
  is a NULL argument and yields no elements. The outer guard stays
  (it gives NOT its meaning for non-arrays).
- Rejected: relying on operand order (unspecified); a
  `jsonb_path_exists` rewrite (a different matcher than LIKE).
- Validation: the quaint doctest and compiler tests show the guard;
  the functional suite has object, string, JSON null and SQL NULL
  rows under the plain and the NOT filter.

Post-implementation review (H-6), 2026-12-02: engines `1de8ea0e6b4`
and the guard fix `45ca956efae` (subproblem above: failing compiler
test and doctest first). Evidence: `json-filters-pg` 4/4 including the
NOT filter over non-array targets; types pass.

### [DONE] Tasklet H-3: groupBy over a truncated DateTime

```
groupBy accepts truncate: { <DateTime field>: 'second' | 'minute' |
'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year' } on
PostgreSQL. Each truncated field must be in `by`; it is selected and
grouped as date_trunc(unit, column) (date_trunc(unit, column, 'UTC')
for timestamptz, so buckets are UTC like Prisma's timestamp columns)
and returned under its own name; orderBy on it sorts by the bucket.
having on a truncated field is refused (the raw column is not
grouped). Other providers do not offer the argument.
```

Pre-implementation review (H-3), 2026-12-02:

- Problem: grouping by day or hour needs raw SQL.
- Contract: the result has one row per bucket of the truncated fields
  (and the other `by` fields), the field's value is the bucket start,
  aggregates are over the bucket's rows.
- Layer: query schema (`truncate` input object per model with the
  model's DateTime fields, enum `DateTimeTruncation`); the `groupBy`
  extractor validates and carries `(field, unit)` pairs in
  `AggregateRecordsQuery`; `QueryBuilder::build_aggregate` passes them
  to `read::group_by_aggregate`, which builds the select from
  `unordered_select` and replaces the truncated field in the
  selection, `GROUP BY` and the matching `ORDER BY` entries (the
  definitions align with `args.order_by`); quaint gains a PostgreSQL
  `date_trunc` function (other visitors refuse it).
- Rejected: `by` entries as objects (changes the shape of `by`, which
  the generated TypeScript types special-case); grouping by an output
  alias (PostgreSQL resolves `GROUP BY name` to the input column
  first).
- Validation: compiler tests (SQL for timestamp and timestamptz,
  orderBy on the bucket, refusals: field not in `by`, `having` on a
  truncated field, SQLite); functional tests on PostgreSQL; the
  generated groupBy types accept `truncate`.

Post-implementation review (H-3), 2026-12-02: engines `60b12ec6bc7`.
The truncation lives in the aggregate query and its SQL builder; the
refusals are in the extractor, before SQL. The odoo DMMF snapshot
diff is additions only. Evidence: `tests/group_by_truncate.rs`,
`group-by-truncate` 3/3 on PostgreSQL, types pass.

### [DONE] Tasklet H-5: orderBy and cursor on a JSON path

```
On PostgreSQL a Json field accepts orderBy: { <field>: { path: [...],
sort: 'asc' | 'desc', nulls?: 'first' | 'last' } }, ordering by the
jsonb value at the path (jsonb order: numbers numerically, strings
by collation, across types null < string < number < boolean < array
< object); a missing path is NULL. A cursor on such an ordering uses
the same expression (the cursor condition compares order columns),
with the primary key as tiebreak like other non-unique orderings.
```

Pre-implementation review (H-5), 2026-12-02:

- Problem: ordering or keyset paging by a value inside a Json document
  needs raw SQL.
- Contract: rows ordered by `col #> path` (jsonb) in the given
  direction and nulls order; a cursor page starts at the cursor row in
  that order.
- Layer: query schema (a `JsonPathOrderInput` shape for Json fields on
  PostgreSQL), the orderBy extractor (`OrderByScalar` gains an optional
  JSON path; two construction sites), the SQL order builder (the order
  column becomes the existing `json_extract` of the column); the cursor
  condition and the per-parent window already use the order column
  expression.
- Rejected: a new `OrderBy` variant (many exhaustive matches for the
  same behaviour as a scalar ordering); ordering by the text of the
  value (`#>>`: numbers would sort as text).
- Validation: compiler tests (ORDER BY expression, nulls, a cursor
  condition on the path); functional tests on PostgreSQL (numeric and
  string values, missing paths, a cursor page, a nested ordering).

Post-implementation review (H-5), 2026-12-02: engines `17ae4f3aa32`.
`OrderByScalar` carries the path; the SQL order builder wraps the
column in the existing `json_extract`; cursor and stable-ordering
logic treat the ordering as nullable and non-unique. The quaint
NULLS-spacing fix is an upstream bug with its own regression test.
Evidence: `tests/json_order_by.rs` 3/3, `json-order-by-pg` 4/4 (numeric
order, nulls first/last, strings, nested path, forward and backward
cursor pages crossing into NULLs), types pass.

### [DONE] Tasklet H-8: findUnique on a nulls-not-distinct compound unique

```
PSL: @@unique([a, b], nullsNotDistinct: true), PostgreSQL only (a
validation error elsewhere). Migrations render CREATE UNIQUE INDEX
... NULLS NOT DISTINCT (PostgreSQL 15+); the differ recreates the
index when the flag changes; the describer reads
pg_index.indnullsnotdistinct on servers that have it and
introspection renders the argument. The query schema makes the
optional fields of such a compound unique input nullable, so
findUnique / upsert / update / delete / connect accept
{ a_b: { a: 1, b: null } }, rendered b IS NULL. A compound value
with a null is never compacted into a findMany batch.
```

Pre-implementation review (H-8), 2026-12-02:

- Problem: a compound unique with a nullable column cannot be used in
  `findUnique` with a null value (the compound input fields are
  non-nullable), so callers fall back to `findFirst`.
- Contract: a null lookup is unique only if the index treats NULLs as
  equal; PostgreSQL 15 `NULLS NOT DISTINCT` gives that guarantee. The
  schema must say so for the client to offer it.
- Layer: psl (argument, validation, walker), the schema engine
  (calculator to the Postgres schema extension, describer, differ,
  renderer, introspection), the query schema (nullable compound
  input fields), batch compaction (refuse null compound values). The
  filter already renders `equals: null` as `IS NULL`.
- Rejected: allowing null in every compound unique (not unique: a
  plain unique index allows many `(1, NULL)` rows); partial unique
  indexes (a predicate Prisma cannot reason about); emulating
  findUnique with findFirst in the client (hides the contract).
- Validation: psl tests (accepted on PostgreSQL, refused elsewhere and
  on `@@id`/`@@index`); schema-engine tests (rendered SQL, describe,
  idempotent re-diff, flag change recreates, introspection); compiler
  tests (`IS NULL`, no compaction); a functional test (findUnique,
  upsert with a null member).

Subproblem review (H-8 cursor), 2026-12-02:

- Problem: the nullable unique input is also `cursor`'s type. The
  cursor row is located with a row comparison, `("a","b") = ($1,$2)`;
  with `$2` NULL it matches nothing and the page is silently empty
  (compiled SQL observed).
- Contract: a cursor addresses exactly the row its unique value
  names, null members included.
- Layer: the SQL cursor condition (`cursor_condition::build`), which
  owns the lookup: with a null member it renders one comparison per
  column, `IS NULL` for null members; without nulls the row
  comparison is unchanged.
- Rejected: refusing null in `cursor` (the schema type accepts it,
  so the refusal would be a second contract for the same input);
  `IS NOT DISTINCT FROM` for every cursor (changes every cursor query
  and defeats index use on some planners).
- Validation: a compiler test (both cursor forms render `IS NULL`);
  the functional suite pages from a null-member cursor.

Post-implementation review (H-8), 2026-12-02: engines `e5b05029666`.
The guarantee lives where it is enforced (the index); the query schema
offers null only for indexes that carry it; the null lookup is
rendered by the existing `equals: null` path and by the cursor
condition, which owns its row lookup; compaction refuses what it
cannot express. Subproblems found by testing: the cursor (review
above); single-column indexes were routed to field-level `@unique`,
which has no such argument, so introspection lost the flag (fixed in
the field and model pairing). Evidence: psl fixtures 6/6; migration
tests 4/4 and the index migration tests 201/201 on PostgreSQL 18;
introspection simple tests 10/10 (the two other PostgreSQL
introspection failures are environmental: the server's time zone in a
timestamptz default and PostgreSQL 18's view SQL text); describer
snapshots gain only the new field; compiler tests 5/5; `make
test-unit` 1823/0; pedantic clean; `nulls-not-distinct-pg` 5/5 and
types on a dev wasm with a locally built schema engine
(`PRISMA_SCHEMA_ENGINE_BINARY`). The describer query with `false`
(servers before 15, CockroachDB) was run through psql.

### [DONE] Tasklet H-1: CHECK constraints in the schema

```
PSL (PostgreSQL only): @@check(raw("<SQL boolean expression>"),
map: "<constraint name>", notValid?: Boolean) on models, any number,
over any columns. map is required (migrations address the constraint
by name). Migrations: ALTER TABLE ADD CONSTRAINT <map> CHECK (<expr>)
[NOT VALID], then COMMENT ON CONSTRAINT <map> ON <table> IS
'prisma:check <expr>'. The comment marks the constraint as managed
and keeps the expression as written, so diffs compare the PSL text
with the comment, never with PostgreSQL's canonical form. Managed
checks: added, dropped (no longer in PSL), recreated (expression
changed), validated (notValid removed: VALIDATE CONSTRAINT).
Unmanaged checks (no marker, e.g. hand-written in a migration) are
ignored as today, unless PSL declares one by name: then it is
recreated once, as managed. Introspection renders managed checks as
@@check; unmanaged ones keep today's warning.
```

Pre-implementation review (H-1), 2026-12-02:

- Problem: `CHECK` constraints live only in hand-written migration
  SQL; the schema cannot declare them and `migrate dev` cannot
  generate them.
- Contract: the schema declares named checks; migrations make the
  database match; re-diffing an applied schema yields no steps.
- Layer: psl (attribute, `raw()` argument as partial indexes,
  validation), the schema calculator (Postgres extension: managed
  checks), the describer (`pg_constraint` contype `c`, `convalidated`,
  the constraint comment), the Postgres differ and renderer,
  introspection.
- Rejected: comparing the PSL expression with `pg_get_constraintdef`
  (PostgreSQL rewrites expressions, e.g. adds casts and parentheses:
  every `migrate dev` would recreate the constraint); managing every
  check in the database (would drop hand-written checks of existing
  projects on the first migration); an unnamed `@@check` (positional
  names change when checks are reordered).
- Validation: psl tests (accepted, refused off PostgreSQL, `map`
  required, duplicate names); schema-engine tests against PostgreSQL
  (rendered SQL, idempotent re-diff, expression change, `notValid`
  added and removed, removal drops only managed checks, a hand-written
  check survives, adoption by name); introspection of managed and
  unmanaged checks.

Post-implementation review (H-1), 2026-12-02: engines `86698c40920`.
The schema owns managed checks only; hand-written ones keep upstream
behaviour, so existing projects lose nothing on their first migration.
Ordering lives in the step enum (drops first, adds last) and in the
differ hook, which re-adds a table's checks around column drops
(PostgreSQL drops constraints with their columns). Evidence: psl
fixtures 9/9; migration tests 7/7 (the column test asserts the drop
precedes the AlterTable and the add follows the column drop); the full
PostgreSQL migration suite 1043/1 (the failure needs postgis, absent
locally); introspection simple 35/35; introspection 578/6, the six
environmental (PostgreSQL 18 view and `EXTRACT` text, the server's
time zone, ANSI colour in an expected error); describer 33/33;
`make test-unit` 1832/0; pedantic clean.

### [DONE] Tasklet H-7: groupBy over the elements of a JSON array

```
groupBy accepts unnest: { <Json field>: true } on PostgreSQL. The
field must be in `by`; each row contributes one group member per
element of its array (CROSS JOIN LATERAL jsonb_array_elements over
the field, guarded so a non-array contributes nothing), and the field
is selected and grouped as the element (a Json value). groupBy({ by:
['tags'], unnest: { tags: true }, _count: { _all: true } }) returns
the distinct elements across rows with their frequencies; orderBy on
the field sorts by the element (jsonb order). Aggregates of other
fields are over the element rows. having on an unnested field is
refused. At most one unnested field.
```

Pre-implementation review (H-7), 2026-12-02:

- Problem: the distinct values of a JSON array across rows need raw
  SQL (`SELECT DISTINCT jsonb_array_elements_text(...)`).
- Assumption: the peer did not answer the request for the SQL; the
  request is taken at face value (distinct values across rows).
- Contract: one result row per distinct element (with the other `by`
  fields), elements compared as `jsonb`; rows without an array add
  nothing.
- Layer: the groupBy argument and its extractor (as `truncate`, H-3),
  the aggregate SQL builder (a lateral join and the element column).
  No new client operation: the generated groupBy types take the
  argument from the DMMF.
- Rejected: a new model action `distinctElements` (client runtime,
  both generators and the DMMF mapping would change for one query
  shape); `distinct` on findMany (returns records, not values);
  text elements (`jsonb_array_elements_text` loses the JSON type of
  numbers and booleans).
- Validation: compiler tests (SQL, guard, refusals: not in `by`,
  `having`, two fields, non-Json field, SQLite); a functional test
  (distinct values, counts, ordering, rows without arrays).

Post-implementation review (H-7), 2026-12-02: engines `f7c34d792af`.
The H-3 truncation and the unnest are one group-key transform
(`GroupByTransform`), so select, group and order replacement is shared
instead of duplicated; the lateral join lives in the same select
builder. Evidence: compiler tests 3/3 and the H-3 tests unchanged; the
compiled SQL run on PostgreSQL (objects, strings, null and empty
arrays contribute nothing); `json-elements-pg` H-7 tests on a dev wasm
(numeric elements come back as `LosslessNumber`, the fork's Json
contract); `group-by-truncate` 3/3 after the refactor; types pass.

### [DONE] Tasklet H-4: aggregates over the elements of a JSON array

```
aggregate and groupBy offer, on PostgreSQL, for Json fields:
_elementCount: { <field>: true } (Int: the number of elements of the
arrays, summed over the rows) and _elementSum: { <field>: true }
(Decimal: the sum of the numeric elements, summed over the rows, as
numeric: lossless). An optional root argument elementPath: { <field>:
[...] } sums the value at that path inside each element (arrays of
objects). Rows whose field is not an array count 0 and add nothing;
an element value that is not a number (or a numeric string) fails the
statement with PostgreSQL's cast error.
```

Pre-implementation review (H-4), 2026-12-02:

- Problem: counting and summing the elements of JSON arrays needs raw
  SQL.
- Assumption: the peer did not answer; the request is taken at face
  value (per-row element aggregates, then aggregated over the rows or
  groups).
- Contract: `_elementCount` is the total number of elements, an
  `Int`; `_elementSum` the exact sum (`numeric`, read as `Decimal`).
  They do not change `_count`, `_sum` or row multiplicity: each row
  contributes a scalar subquery (`(SELECT count(*), sum(...) FROM
jsonb_array_elements(<guarded field>))`), aggregated with `SUM`.
- Layer: query schema (two aggregate output fields and the
  `elementPath` argument, PostgreSQL only), `AggregationSelection`
  (two variants), the aggregate SQL builder, the result mapping by
  selection identifiers. Both client generators list the aggregate
  output types by name: they gain the two new types.
- Rejected: a lateral unnest (multiplies rows and changes the other
  aggregates); summing as `float8` (loses precision); silently
  skipping non-numeric elements (hides bad data).
- Validation: compiler tests (SQL, guard, path, refusals); functional
  tests on PostgreSQL (aggregate and groupBy, Decimal precision, empty
  and non-array rows, the cast error); generated types.

Post-implementation review (H-4), 2026-12-02: engines `9434d821ba7`.
Per-row scalar subqueries keep the row count, so the other aggregates
of the query are untouched; the sum is `numeric` end to end and read
as `Decimal`. Subproblem found by the functional test: the client
runtime moves only listed aggregate keys into the selection
(`aggregateMap`) and types only listed keys (`Aggregate`), so
`_elementCount`/`_elementSum` were sent as arguments; both lists gain
the two keys, and both generators list the two new output types.
Evidence: quaint doctests; compiler tests 4/4; the compiled SQL on
PostgreSQL (exact sum `12345678901234567890.423456789`, the cast error
for a non-numeric element); `json-elements-pg` 5/5 and types (the
generated client declares the new types); `make test-unit` 1839/0;
pedantic clean.

### [DONE] Tasklet H-F1: PostgreSQL-only checks without a datasource

Pre-implementation review (H-F1), 2026-12-02:

- Problem: the repo-root gate found `getDMMF` of a schema without a
  datasource panicking (`empty_connector.rs: unreachable`): the
  PostgreSQL-only checks of H-2, H-3, H-4, H-5 and H-7 in the query
  schema, and of H-1 and H-8 in psl validation, call
  `connector.flavour()`, which the empty connector (no datasource)
  does not implement.
- Contract: without a datasource the schema has no PostgreSQL
  features and validation and the DMMF never panic.
- Layer: psl's `Connector` gains `is_postgres()` (default: the
  flavour is Postgres; the empty connector answers false); the fork's
  checks use it.
- Rejected: implementing `flavour()` on the empty connector (it has
  no flavour; upstream relies on the panic elsewhere); catching the
  panic in the DMMF caller (hides it).
- Validation: a DMMF test and a psl test without a datasource that
  panic before the fix; the internals getDMMF tests.

Post-implementation review (H-F1), 2026-12-02: engines `845462a8253`.
The empty connector answers the question instead of the callers
guarding it; the fork's checks ask `is_postgres()`. Evidence: the DMMF
test and two psl fixtures panicked before the fix and pass after; psl
validation 232/232; `make test-unit` 1842/0; pedantic clean. The
schema-engine CI build and the wasm release 6 are rebuilt from this
commit. The internals getDMMF "simple model, no datasource" test is
rerun after pinning release 6.

### [ ] Tasklet H-12: UNION ALL, GROUPING SETS, FILTER, percentiles

Pending: the peer did not provide the queries to replace (asked
2026-12-02). Without them there is no contract to implement; recorded
as not done, to be specified with the peer.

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
