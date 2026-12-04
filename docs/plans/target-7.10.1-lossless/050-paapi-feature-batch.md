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

### [DONE] Tasklet H-T: Remove the lossless dist tag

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

### [DONE] Tasklet H-12: UNION ALL, GROUPING SETS, FILTER, percentiles

Decision 2026-12-02 (user): H-12a discarded (its code deleted, never
committed); H-12c dropped; H-12b and H-12d superseded by P1 and P3.
P1 to P3 below are proposals: no code until the user approves them.
The uncommitted nullableElements change to the client data mapper
(query-plan.ts, data-mapper.ts and its test, written for H-12b) is
not used by P1 and is reverted on approval.

Peer answer 2026-12-02 (names renamed by the peer; summary):

- Drop: percentile_cont/interpolation, BigInt percentiles, HAVING,
  ROLLUP/CUBE; GROUPING SETS, percentile_disc and multi-branch UNION
  ALL are used only in a composite reporting statement PAAPI keeps as
  raw SQL. So H-12a (built, uncommitted) and H-12c are not needed.
- Keep: FILTER as per-aggregate conditions aligned with an array of
  aggregates (request 4: count, an element-filtered element sum and an
  exact scalar-JSON-path sum in one aggregate call, no grouping), and
  one model's OR as an index-ordered UNION ALL: branch A ordered by
  a_at, B by b_at (partial indexes), outer by COALESCE(a_at, b_at),
  id, keyset by row comparison in where, LIMIT n+1.
- Request 4 gaps: element sum with an element-level where; exact \_sum
  of a scalar JSON path; row filter "some element at path P has
  sub-path S in a list"; \_elementCount unused.
- Request 7 gaps: unnest a path inside a Json column; filter the
  element (prefix, > cursor in "C" order); order by it in byte order;
  take; relation filters on the rows.
  These broaden scope: revised tasklets wait for the user's approval.

Peer review of P1-P3, 2026-12-02: all three fit in shape; required
refinements (static type safety first):

- P1: \_metrics typed as a tuple from a const metrics tuple (count:
  bigint, never null; sum and elementSum: Decimal | null, null when no
  row or element matches); arraySome and elementWhere take
  { arrayPath, valuePath, in } (elements are objects; a missing key
  does not match; several arraySome combine with AND); the call-level
  where is the statement's WHERE, a metric's where only its FILTER;
  numeric casts only, never float8; $dbNow() documented and tested to
  run on the interactive transaction's connection (same now()).
- P2: the unnested key typed string (a path of non-strings refused or
  typed accordingly); an absent path yields no rows; gt, startsWith
  and orderBy in "C" collation (asc only); by alone = DISTINCT; where
  with to-one relation, JSON path equals/not JsonNull, to-many none
  with a JSON path filter inside (exists today, to be tested).
- P3: keysetAfter typed as a tuple from the orderBy keys (coalesce of
  columns of one type, else refused); timestamptz keys round-trip
  microseconds (a JS Date cannot: needs a precise cursor type); asc
  and desc (keyset and every branch order flip together); per-branch
  where + LIMIT, outer reorder + LIMIT; rows with both columns null
  excluded; whether a row in two branches can appear twice is
  documented; branch list checked against the OR branches (count and
  order), at compile time if possible.

The peer's $dbNow() refinement is met by tests already pushed:
db-clock "H-10: $dbNow is the transaction time" (in an interactive
transaction, $dbNow() equals now() of a raw statement in the same
transaction and stays equal across calls) and "H-9: now() defaults"
(createdAt of a row created in the transaction equals $dbNow()). No
tasklet.

#### [DROPPED] H-12a: Percentiles

Built and tested (compiler 7/7, functional 6/6), then discarded on
2026-12-02: PAAPI keeps percentile_disc inside a raw reporting
statement and never uses percentile_cont. Spike finding kept: array
aggregate columns (float8[], int8[], numeric[], text[], timestamp[])
map through the pg adapter and the client.

#### [DROPPED] H-12c: GROUPING SETS

PAAPI keeps them in the raw reporting statement.

#### [SUPERSEDED] H-12b: FILTER, by P1

#### [SUPERSEDED] H-12d: UNION ALL of index-ordered branches, by P3

#### [DONE] H-12 P1: Metrics with FILTER, and the arraySome row filter

```
PostgreSQL only; aggregate (not groupBy) gains a root argument
metrics (a non-empty list of Metric) and the selection _metrics:
true; one without the other is refused. _metrics is a tuple aligned
with metrics. A Metric holds exactly one kind and an optional where:
  { count: true, where? }                         -> bigint
  { sum: { field, path? }, where? }               -> Decimal | null
  { elementSum: { field, arrayPath, valuePath,
      elementWhere? }, where? }                   -> Decimal | null
  elementWhere: { valuePath: [String], in: [String] }
count is never null (0 when no row matches). sum: field is a Json
field with path (required: the scalar JSON value at the path), or an
Int, BigInt or Decimal field (no path); Float and other column
types are refused. A Json path sum is always numeric, never Float.
elementSum: per row, the sum of the value at valuePath over the
elements of the array at arrayPath whose value at
elementWhere.valuePath is in elementWhere.in; summed over the rows.
sum and elementSum are null when no row (or element) contributes.
Every sum is numeric (exact, read as Decimal); a JSON number or
numeric string is summed, any other non-null value fails the
statement with PostgreSQL's cast error (as H-4); a missing key adds
nothing.
SQL: one column per metric, aliased by its index, in the one
SELECT of the aggregate:
  count(*) FILTER (WHERE w)
  sum((f #>> path)::numeric) FILTER (WHERE w)
  sum((SELECT sum((e #>> valuePath)::numeric)
       FROM jsonb_array_elements(<guarded f #> arrayPath>) e
       WHERE e #>> elementWhere.valuePath = ANY($in))) FILTER (...)
FILTER is omitted without where. The call-level where is the
statement WHERE; a metric's where is only its FILTER, built by the
filter builder without top-level joins (relation conditions become
subqueries). Paths and in-lists are bound as parameters. Refused
with take, skip, cursor or orderBy (the aggregate would read rows
through a subquery; PAAPI does not need it).
Result: the result node gains a Tuple variant (an ordered list of
nodes); the client data mapper maps it to an array, so count reads
as bigint and sums as Decimal. Types: the generated metrics input
is a non-empty tuple type, so a literal list is inferred as a tuple
without as const, and _metrics is typed element by element
(bigint for count, Decimal | null for the sums).
New Json filter, in every <Model>WhereInput on PostgreSQL:
  { arraySome: { arrayPath: [String], valuePath: [String],
    in: [String] } }
= EXISTS (SELECT 1 FROM jsonb_array_elements(<guarded f #>
arrayPath>) e WHERE e #>> valuePath = ANY($in)). A non-array or
missing array, or a missing key, does not match; NOT inverts;
several combine with AND: [...]; refused together with path.
```

Pre-implementation review (P1), 2026-12-02:

- Problem: request 4 (count, an element-filtered element sum and an
  exact JSON-path sum in one statement, rows filtered by an element
  condition) and request 12 FILTER need raw SQL.
- Contract: one aggregate call returns a tuple aligned with metrics,
  each element exactly typed (bigint, Decimal | null); no float8
  anywhere; nothing changes for calls without metrics.
- Layer: query schema (the argument, the selection, the Json filter
  field; PostgreSQL only), query-structure (a Metrics selection), the
  aggregate SQL builder, the filter visitor (arraySome), the result
  node (Tuple) and the client data mapper, Result.ts, both
  generators (the tuple input type, the \_metrics output type).
- Rejected: one ARRAY[m1, m2, ..]::numeric[] column (the H-12b
  draft): count would read as Decimal, not bigint, and null elements
  need a special list mode; one column per kind of aggregate keyed
  by user labels (the query schema is static); groupBy support (not
  requested); float8 sums (lose digits).
- Departures from the peer-reviewed shape, accepted by the peer on
  2026-12-02: elementWhere has no arrayPath (it filters the elements
  of elementSum's own array); sum of a Float column is refused; take,
  skip, cursor and orderBy are refused with metrics. The peer's
  summed values are JSON numbers only; the (#>> path)::numeric cast
  stays, so exactness never goes through float8.
- Acceptance: the request 4 statement as one aggregate call returns
  exact results (a sum beyond float8 precision, a bigint count);
  nulls and empty arrays as specified; every refusal above has a
  test; the generated types infer the tuple (a types test fails on
  a wrong element type).
- Validation: compiler tests (SQL per kind, FILTER, arraySome,
  refusals); the client data mapper test for Tuple; a functional
  suite metrics-pg with types; make test-unit, pedantic; repo-root
  build.

Post-implementation review (P1), 2026-12-02: with metrics the
aggregate is one SELECT over the model's table (the call's where as
its WHERE, no sub-query), each metric <aggregate> FILTER (WHERE ..)
with its where built without top-level joins; every sum is numeric.
\_metrics is a new Tuple result node (Rust and the client data mapper,
which maps each element from the same row by its own type: BigInt,
Decimal). arraySome is a JsonTargetType carrying the value path, the
array path being the filter's JSON path, so the existing path, guard
and NOT handling apply unchanged. No existing plan or result changes
without the new inputs. Subproblems found during validation:

- The client runtime wraps aggregate keys into nested selections;
  \_metrics is scalar, so it gets its own key list (aggregateMap.ts).
- The client treats the plan as deep-readonly: Tuple elements are a
  readonly array (the client failed to typecheck before).
- The generated-type check failed for a counted metric with a where
  (typed Decimal): the element inferred from the literal does not
  satisfy { count: unknown } structurally; MetricsResult now keys on
  'count' extends keyof element (fails before, passes after).
- An aggregate with metrics and no selection is refused by the
  client's empty-select check first; the test selects \_count.
  Evidence: quaint doctests; compiler tests 6/6 (tests/metrics.rs);
  make test-unit (dmmf odoo snapshot and prisma-fmt get_dmmf snapshot
  updated: additions only) and pedantic clean; data-mapper tests 3/3;
  metrics-pg 6/6 with prisma-client-js and prisma-client-ts, generated
  types pass for both; json-elements-pg 5/5 and json-filters-pg 4/4
  unchanged; repo-root pnpm build 44/44.

#### [DONE] H-12 P2: groupBy over the strings at a JSON path

```
PostgreSQL only; groupBy unnest also takes
  unnest: { <Json field>: { path: [String],
    where?: { startsWith?: String, gt?: String } } }
(the H-7 form unnest: { field: true } is unchanged). The array at
path in each row is unnested (jsonb_array_elements over the guarded
value at path); the group key is the text of a JSON string element,
a String. Any other element, JSON null included, fails the statement:
the key is CASE jsonb_typeof(e) WHEN 'string' THEN e #>> '{}' ELSE
a deliberately failing cast of a message naming the element and the
path END, so the error names the bad element. where filters the
elements: starts_with(k, $p) and
k COLLATE "C" > $gt, bound as parameters. orderBy { <field>: 'asc' }
sorts by k COLLATE "C" (byte order); 'desc' is refused for the path
form. take, skip and the row where (relation filters, Json filters,
to-many none with a Json filter inside) work as in any groupBy; by
alone with no aggregate returns the distinct elements. A row whose
path is absent, null or not an array contributes nothing. The
generated GroupByPayload types the field as string for the path
form (both generators).
```

Decided by the peer, 2026-12-02 (its tags are validated as arrays of
unique strings, so anything else is corruption): a non-string element
fails the statement, not coerced to text; a JSON null element fails
too (the peer's preference), so the key stays string.

Pre-implementation review (P2), 2026-12-02:

- Problem: request 7 (distinct strings inside a Json column, paged
  by prefix and cursor in byte order) needs raw SQL; H-7 unnests
  only a whole column and sorts in jsonb order.
- Contract: one result row per distinct element text; the order and
  the gt cursor agree byte for byte ("C" collation), so paging with
  gt and take never skips or repeats an element.
- Layer: the groupBy unnest argument and its extractor (the H-7
  GroupByTransform), the aggregate SQL builder, both generators
  (the payload key type).
- Rejected: the H-7 element as key (jsonb order is not byte order
  and the key would be Json, not string); jsonb_array_elements_text
  (coerces numbers and booleans to text, hiding corruption); skipping
  non-string elements (silent);
  the database collation (differs from byte order, breaks the
  cursor); desc order (not requested; doubles the cursor rules).
- Acceptance: paging a Json column's strings with startsWith, gt and
  take returns every distinct element once, in byte order (a test
  with mixed case, accents and digits); absent and non-array paths
  add nothing; a number, object or null element fails the statement
  with an error naming it; the row filters listed above work; the
  payload key is typed string.
- Validation: compiler tests (SQL, collation, refusals: desc,
  having on the field, two unnested fields, SQLite); functional
  tests in json-elements-pg with types; make test-unit, pedantic;
  repo-root build.

Post-implementation review (P2), 2026-12-02: GroupByTransform gains
UnnestStrings (path, startsWith, gt) beside the H-7 Unnest, so the
lateral join, the grouping, the having refusal and the at-most-one
rule are shared. The lateral subquery scans jsonb_array_elements of
the guarded array at the path and computes the key there once, as
CASE string THEN text ELSE a failing cast of a message naming the
field, the path and the element; select, GROUP BY, the element
filters (starts_with, COLLATE "C" >) and ORDER BY (COLLATE "C")
reference its column. The result node types the key String; the
generated payload maps it to string (UnnestedStringKeys, keyed on
the entry's keys as MetricsResult). Subproblems found:

- The first build repeated the key expression in select, group and
  order; each copy bound its message as its own parameter, and
  PostgreSQL rejected the grouping (42803). The compiler test only
  compared text; the functional suite failed. The key now lives in
  the lateral subquery, and the compiler test asserts it appears
  once (it failed before the change of shape, passes after).
- Deviation: the functional tests are a new suite, unnest-strings-pg,
  not json-elements-pg: its corrupt rows would fail that suite's
  path-free unnest queries.
- prisma-fmt get_config tests are flaky (terminal colour state shared
  between parallel tests: 2 of 3 runs pass); not related to P2.
  Evidence: quaint doctests 3/3; compiler tests 4/4
  (tests/unnest_strings.rs) and metrics 6/6; make test-unit and
  pedantic clean; unnest-strings-pg 6/6 with prisma-client-js and
  prisma-client-ts, generated types pass for both; json-elements-pg
  5/5 and metrics-pg 6/6 unchanged; repo-root pnpm build 44/44.

#### [DONE] H-12 P3: OR as a UNION ALL of index-ordered branches

```
PostgreSQL only; findMany gains
- an orderBy entry { _coalesce: { fields: [f1, f2, ..], sort } }
  (fields of one scalar type, else refused) sorting by
  COALESCE(f1, f2, ..); rows where every field is null are excluded
  when it is used (an IS NOT NULL condition is added);
- keysetAfter: a tuple of the orderBy key values in their client
  types (DateTime as Date), typed from the call's orderBy; adds
  (k1, k2, ..) > ($1, $2, ..) to the where (< when the keys sort
  desc; mixed directions are refused); refused with cursor and skip,
  and refused when a DateTime key column holds more than millisecond
  precision (Timestamp(p) or Timestamptz(p) with p > 3), since a Date
  cannot carry it; asc and desc are both supported;
- orStrategy: { union: [{ orderBy }, ..] }: the root where must hold
  an OR with exactly that many branches, matched in order; checked
  when the query is built (the error is thrown before any SQL), and
  typed as a tuple of the OR tuple's length where the generated types
  can express it; branch k is SELECT pk FROM t WHERE common AND or_k AND
  keyset ORDER BY <branch k orderBy> LIMIT take; the statement keeps
  its root ORDER BY, LIMIT take, select and include, with the filter
  pk IN (SELECT pk FROM (b1 UNION ALL b2 ..) u), a row-value IN for
  a compound primary key. IN removes a row that two branches return:
  no row appears twice. Refused: no take
  or a negative take, cursor, skip, distinct.
Precondition owned by the caller and documented: each branch's
orderBy sorts that branch's rows exactly as the root orderBy does
(e.g. root COALESCE(a_at, b_at), id; branch A where a_at IS NOT
NULL ordered by a_at, id; branch B where a_at IS NULL AND b_at IS
NOT NULL ordered by b_at, id). It cannot be checked when the query
is built; a violation can drop or misorder rows silently.
```

Decided by the peer, 2026-12-02: the caller-owned precondition is
accepted. Its query: root (COALESCE(a_at, b_at), attempt_id); branch
A scope = $s AND a_at IS NOT NULL ordered by (a_at, attempt_id) on a
partial index; branch B the same on b_at, which meets the
precondition through the table's CHECK num_nonnulls(a_at, b_at) <= 1
(the peer may add a redundant a_at IS NULL). The window columns are
timestamptz(3): a Date cursor is exact, so the \_keyset selection of
the earlier draft is dropped. A typed lossless timestamp value (the
peer's preference over a string) does not exist in the fork and is
not part of P3.

Pre-implementation review (P3), 2026-12-02:

- Problem: request 12 (one model's OR paged by a coalesced timestamp
  with an index per branch) needs raw SQL; a plain OR cannot use the
  partial indexes and sorts the whole match.
- Contract: the result equals findMany with the plain OR, ordered by
  the root orderBy, take rows after keysetAfter, whenever the
  precondition holds; the last row's keys, passed back as
  keysetAfter, return the next page with no row skipped or repeated
  (millisecond columns; finer columns are refused).
- Layer: query schema (orderBy entry, selection, arguments;
  PostgreSQL only), query-structure (a Filter variant for the union,
  as H-12d), the filter builder and read builder, Result.ts and both
  generators (the keyset and branch tuple types).
- Rejected: a Date cursor on columns finer than milliseconds
  (refused instead: it would skip or repeat rows); a \_keyset
  selection with string timestamps (not needed at millisecond
  precision, one more name); an opaque string token (not typed,
  the peer asked for a typed tuple); rewriting every OR (changes
  existing plans); disjoint branches with NOT (b1) (wrong with NULL
  conditions); an outer UNION ALL without IN (duplicates).
- Departures from the peer-reviewed shape, accepted by the peer on
  2026-12-02: IN instead of a bare outer reorder (no duplicates);
  the branch count always checked when the query is built, typed as
  a tuple only where feasible; keysets on DateTime columns finer than
  milliseconds refused.
- Acceptance: paging a seeded table through every page with the
  union returns exactly the rows of the plain OR in the same order,
  for asc and desc, with keys that differ only in milliseconds, a
  compound primary key and a row matching both branches; EXPLAIN
  shows each partial index used; refusals tested; types infer the
  keyset tuple.
- Validation: compiler tests (SQL, refusals); a functional suite
  or-union-pg with types; make test-unit, pedantic; repo-root build.

Implementation refinements (P3), 2026-12-02, before code:

- Branch keyset: inside branch k the keyset compares the branch's own
  orderBy keys ((a_at, attempt_id) > ($c_at, $c_id)), not the root
  keys (COALESCE(..) is not sargable on the branch's partial index).
  Under the precondition the branch keys equal the root keys on that
  branch's rows. So each branch orderBy must have as many keys as the
  root and the same direction per key (checked when built).
- Keys: the root and branch orderBy entries used with keysetAfter or
  orStrategy are plain scalar fields (no relation hop, no JSON path)
  or \_coalesce; others are refused.
- The root where must hold exactly one top-level OR (beside its other
  top-level conditions, the common part); none or several are
  refused.
- The outer statement keeps the full root where and keyset and adds
  pk IN (union): a branch that breaks the precondition can at worst
  misorder, never return a row outside the OR.
- keysetAfter is declared as a list of Json (its elements differ in
  type); the engine converts each element to its key's type (Int,
  BigInt, Float, Decimal, String, Boolean, DateTime) and refuses a
  mismatch; the client types the tuple.
- Representation: two Filter variants (the keyset, the union), added
  to the root filter after the arguments are read, so both relation
  load strategies render them; OrderBy::Coalesce beside Relevance.
- Layer check: no client runtime change beyond types; no change to
  existing filters or orderings.

Post-implementation review (P3), 2026-12-02: OrderBy::Coalesce sits
beside Relevance (ordering builder, join-strategy selection); the
keyset and the union are Filter variants appended to the root filter
after the arguments are read, so the query and join strategies both
render them (the join strategy aliases the outer table; the root
keyset and the IN use the alias, each branch its own table). Each
branch is SELECT pk FROM t WHERE common AND or_k AND its keyset on its
own keys ORDER BY its keys LIMIT take, wrapped as SELECT pk FROM (..)
AS b (quaint renders union arms without parentheses); the statement
keeps its where, keyset, order, take, select and include and adds pk
IN (b0 UNION ALL b1 ..), a row IN for compound keys. keysetAfter is a
Json list converted per key type in the engine. Subproblems found:

- The \_coalesce fields arrive as field references (the model's
  ScalarFieldEnum), not strings; the extractor takes those.
- The client types: keysetAfter is a non-empty tuple of KeysetValue,
  orderBy also takes a non-empty tuple (so a literal list is inferred
  element by element), and findMany gains a KeysetAfterValidator
  (KeysetAfterCheck) that demands the tuple derived from orderBy.
  Structural conditional types failed on the inferred call literals
  (as in P1): the expected type came out never, then the check never
  fired; both now use keys and indexed access (the wrong-order case
  is a type error, a @ts-expect-error in or-union-pg proves it). An
  `as const` orderBy is not accepted (the generated \_coalesce fields
  are a mutable array); the docs show the inline form.
- The tuple union branch count is checked when the query is built
  only (the root OR is typed as an array, not a tuple).
- nested-pagination's generated-type check fails at a call whose
  where takes an `unknown` value: reproduced identically without the
  new validator, so not caused by P3 (left as is).
  Evidence: compiler tests 6/6 (tests/or_union.rs: branch SQL, desc,
  no keyset, compound keys, join strategy aliasing, 18 refusals,
  PostgreSQL only); make test-unit (core-tests unknown_argument and the
  DMMF snapshots updated: additions only) and pedantic clean;
  or-union-pg 7/7 with prisma-client-js and prisma-client-ts (paging
  every page in asc and desc equals the plain OR, take 1 and 7;
  overlapping branches return each row once; compound keys; EXPLAIN
  (GENERIC_PLAN) shows attempt_a and attempt_b used; refusals), types
  pass for both; json-order-by-pg, order-by-null, nested-pagination,
  metrics-pg and unnest-strings-pg pass; repo-root pnpm build 44/44.

#### New public names (for the user to confirm before H-R)

metrics, \_metrics, count, sum, elementSum, arrayPath, valuePath,
elementWhere, in, arraySome (P1); unnest { path, where: { startsWith,
gt } } (P2); \_coalesce { fields, sort }, keysetAfter, orStrategy
{ union } (P3). Prisma.transactionTime(), Prisma.statementTime(),
Prisma.DatabaseTime, $transactionTime(), $statementTime() (H-13).

Order: P1, P2, P3; one commit each (engines and prisma), with tests.

### [DONE] Tasklet H-13: Transaction time and statement time

```
Stakeholder requirement (2026-12-03): expose both database times, with
transparent names and no db prefix. Prisma.transactionTime() renders
now() (fixed at transaction start); Prisma.statementTime() renders the
clock read once per statement (clock_timestamp() through the existing
__prisma_clock CTE), not PostgreSQL's statement_timestamp(). Both take
plusSeconds/minusSeconds and are accepted wherever Prisma.dbClock() is
today (filters, having, relation filters, Json path comparisons,
create/createMany/update/updateMany/upsert data, nested writes). The
published Prisma.dbClock() is removed (no alias). prisma.$dbNow() and
prisma.$dbClock() (unpublished, H-10) become $transactionTime() and
$statementTime(). Both values are also accepted as values in
Prisma.sql / $queryRaw / $executeRaw templates on PostgreSQL, rendered
as SQL (offset bound), never bound from the client; the unsafe and
typed raw forms refuse them. Exported value type: Prisma.DatabaseTime
(replaces Prisma.DbClock). Wire tag and query-schema input object:
DatabaseTime { instant: "transaction" | "statement", offsetSeconds? }.
```

Approval: the user's "Make these changes, then we'll publish the
artifacts" (2026-12-03), after the proposal of the two APIs, raw SQL
support and the removal of `Prisma.dbClock()`, read as covering all
three; the user ruled that `dbClock` is not transparent and that the
`db` prefix is implied. File renames (`db_clock.rs`, `db-clock.ts`,
the `db-clock-*.json` fixtures, the `db-clock` suite) are not
authorized: files are edited in place and the renames are asked for
in the report. Engine-internal names (`DbClock` in query-structure,
quaint and the SQL builder, the `__prisma_clock` CTE text) are not
boundary names and stay.

Pre-implementation review (H-13a, the instant end to end), 2026-12-03:

- Problem: only one database time (statement) can be passed to a
  query; transaction time exists in the engine only for H-9 defaults.
- Contract: a database-time value carries a required instant
  (transaction or statement) and an optional decimal offset, rendered
  as `now()` or the statement clock, the offset added, then
  `AT TIME ZONE 'UTC'` for `timestamp` columns; the same SQL shapes as
  today otherwise.
- Layer: the value crosses client serializer, query-plan
  parameterization, protocol adapter, query schema, extractor,
  query-structure and SQL builder; each carries the instant. quaint
  already renders `DbInstant::Transaction` (H-9) but without offset;
  it gains the offset.
- Plan-cache hazard: `parameterize.ts` replaces the offset with a
  placeholder; the instant must be copied verbatim so it is part of
  the cached plan shape, or a statement-time plan could serve a
  transaction-time query. Test: same query shape with each instant in
  one client, after `pg_sleep`, both orders.
- Engine: `instant` is a required string field of the input object;
  a missing or unknown value is refused (no default).
- Rejected: two separate input objects/tags (duplicates the whole
  acceptance plumbing); defaulting a missing instant to statement
  (silent fallback); evaluating either time in the client.
- Validation: compiler tests for both instants (filter, write, offset,
  timestamp vs timestamptz, refusal of missing/unknown instant);
  quaint doc tests; parameterize unit test (instant kept verbatim);
  functional tests: in one interactive transaction after
  `pg_sleep(0.2)`, `transactionTime()` writes and compares equal to
  `$transactionTime()`, `statementTime()` later; updateMany stamps one
  instant; both orders of the cache test.

Pre-implementation review (H-13b, names and removal), 2026-12-03:

- Problem: `dbClock` does not say which time it is.
- Contract: public names `Prisma.transactionTime()`,
  `Prisma.statementTime()`, `Prisma.DatabaseTime`,
  `$transactionTime()`, `$statementTime()`; wire tag and DMMF scalar
  `DatabaseTime`; error texts name the API used.
- Layer: client runtime utils, generators (both), runtime exports,
  serializer, error rendering, deep clone, extension typings; engine
  schema constants and protocol adapter.
- Rejected: keeping `dbClock` as an alias (one thing, two names);
  a blanket search-and-replace across engine internals.
- Validation: unit tests of the value class and serializer; generator
  type tests (old names gone, new names typed); functional suite.

Pre-implementation review (H-13c, raw SQL), 2026-12-03:

- Problem: raw statements (window rankings, JSON aggregates) cannot
  compare with a database time; `serializeRawParameters` has no case
  for it and a client-bound Date would break the commit-visibility
  invariant.
- Contract: in a `Prisma.sql` template on PostgreSQL, a
  transaction-time value renders `now()` (offset:
  `(now() + make_interval(secs => $n))`), a statement-time value
  renders the statement clock read; every statement-time occurrence in
  one statement is one instant.
- Layer: the client's raw-query argument mapper (where `Sql` becomes
  text and values); no engine change, the raw text goes to the adapter.
- Duplicate-mechanism check: the CTE is the engine's mechanism; the
  raw path cannot reach the engine's SQL builder (raw text is opaque
  to it), so the client reproduces the same CTE text and read, one
  shared constant in the client, documented as mirroring quaint's.
- CTE placement: prefix `WITH <cte> ` when the text starts with
  SELECT, INSERT, UPDATE, DELETE, MERGE, VALUES or `(`; insert
  `<cte>, ` after a leading `WITH` / `WITH RECURSIVE`; otherwise
  (EXPLAIN, DDL, comments, ...) refuse. Refuse when any chunk already
  names `__prisma_clock`. The expansion composes new `Sql` objects (so
  `$n` numbering is recomputed) and never mutates the caller's.
- Rejected: inlining `clock_timestamp()` per occurrence (different
  instants); `statement_timestamp()` (precedes commits visible to the
  statement); binding a client Date; parsing SQL beyond the first
  keyword.
- Unsafe (`$queryRawUnsafe`/`$executeRawUnsafe`), typed SQL and
  non-PostgreSQL providers refuse database-time values with an
  actionable error.
- Validation: unit tests of the expansion (each placement, offsets and
  numbering, reserved name, refusals); functional: two statement-time
  occurrences around `pg_sleep(0.2)` in one statement are equal,
  transaction time equals `$transactionTime()` in a transaction, a
  Decimal offset binds through adapter-pg, refusals.

Post-implementation review (H-13), 2026-12-03:

- Engines (4340318450b): query-structure `DbClock` carries a
  `DbClockInstant`; the extractor reads the required `instant` string
  field of the `DatabaseTime` input object and refuses a missing or
  unknown one, naming the API in every refusal; the SQL builder maps
  the instant to quaint, whose transaction instant now takes an offset
  (`(now() + make_interval(secs => $n))`, then `AT TIME ZONE 'UTC'`
  for `timestamp`) and never defines the statement CTE. The statement
  instant renders exactly as before; H-9 defaults are unchanged.
- Client: `DatabaseTime` (instant, offset) replaces `DbClock`;
  `Prisma.transactionTime()`, `Prisma.statementTime()`,
  `$transactionTime()`, `$statementTime()` replace `Prisma.dbClock()`,
  `$dbNow()`, `$dbClock()` in both generators, the runtime exports and
  the extension typings; TSDoc and docs state why `statementTime` is
  not `statement_timestamp()`. The serializer sends the instant; query
  plan parameterization keeps it verbatim and binds only the offset.
- Raw SQL (`databaseTimeInRawSql.ts`, called from the raw query args
  mapper): composes new `Sql` objects (numbering recomputed, caller's
  query untouched); the CTE text and read are one constant pair,
  documented as quaint's; placement and refusals as designed. The
  unsafe and typed forms, CockroachDB, MySQL, SQLite and SQL Server
  refuse database times; a database time nested in an array or object
  value is refused instead of being serialized as JSON.
- Not done (needs authorization): renaming the files that still say
  db-clock (`db_clock.rs`, `db-clock.ts`, the `db-clock-*.json`
  fixtures and snapshots, the `db-clock` functional suite).
- Found in passing: the committed `db-clock` suite failed its SQLite
  type check (PostgreSQL-only `holderId` lines of the F-1 test without
  `@ts-test-if`); marked, since this tasklet edits that file.
- Evidence: compiler `db_clock` 16/16 (new: transaction-only and mixed
  instants, missing and unknown instant, imitation object, API names
  in refusals) and `queries` snapshots (three fixtures switched to the
  transaction instant); quaint lib and doc tests; `make pedantic`
  clean; `make test-unit` clean except psl `datamodel_tests`, the
  known colour-state flake, 1071/1071 with `CLICOLOR_FORCE=1`; DMMF,
  odoo and validation snapshots (name `DatabaseTime` only).
  `db-clock` functional 21/21 on PostgreSQL and 3/3 on SQLite with
  prisma-client-js and prisma-client-ts (new: transaction time writes
  and compares equal to `$transactionTime()` after `pg_sleep(0.2)`,
  revocation via updateMany, the plan-cache test with both instants in
  both orders, raw SQL: two statement-time reads around `pg_sleep`
  equal while `clock_timestamp()` moved 0.2 s, transaction time with a
  Decimal 1.5 s and number -2 s offset exact, a WITH ... UPDATE and a
  window ranking, unsafe and EXPLAIN refusals, SQLite refusal); types
  pass for both generators and providers; metrics-pg, json-filters-pg,
  unnest-strings-pg and or-union-pg pass; unit: runtime utils 25,
  client-engine-runtime 267, generators 21 and 50, client 718 / 1
  skipped (new `databaseTimeInRawSql` tests); repo-root pnpm build
  44/44.

### [DONE] Tasklets H-1 to H-12

Each request gets its own pre-implementation review here before its
code, in this order (smallest blast radius first): H-11, H-10, H-9,
H-2, H-6, H-8, H-3, H-5, H-4, H-7, H-1, H-12 (a to d).

### [DONE] Tasklet H-R: Releases

```
Engine wasm release (query compiler and schema wasm) and, if H-1 or
H-8 change migrations, schema-engine binaries built by the fork's CI
workflow; fork release; repo-root build and test with the recorded
exceptions; publish dry run; user publishes.
```

Progress (2026-12-03): engine release 6 built locally (no GitHub CI,
user decision 2026-12-03, after the workflow's darwin job never got a
runner): wasm 7.10.1-lossless.6 from prisma-engines 4340318450b;
schema-engine 7.10.1-lossless.3 from 845462a8253 for darwin-arm64
(native cargo build), linux-x64-openssl-3.0.x and
linux-arm64-openssl-3.0.x (upstream build images under Colima; QEMU
toolchain crashes retried). Each binary reports 845462a8253; Linux
dependencies and glibc ceilings match the CI-built .2 binaries.
Published by the user; npm shasums match the local tarballs. Pinned:
client, get-dmmf, internals, schema-files-loader, engines,
engines-version (enginesVersion 845462a8253), pnpm-workspace
minimumReleaseAgeExclude, lockfile; Version and getDmmf snapshots
(additions only).

Fork release 7.10.1-lossless.4 validation (2026-12-03): every fork
package bumped from .3 to .4 (versions, specifiers, the publish
scripts' release argument, MIGRATION_FROM_PRISMA.md, version snapshots
and publish test fixtures; lockfile); the schema-engine pins stay at
7.10.1-lossless.3. Repo-root pnpm build 44/44. Repo-root pnpm test on
the published engines (no PRISMA_SCHEMA_ENGINE_BINARY): the 33
recorded environment exceptions plus three outside this release: the
two ungated internals `createDatabase > mysql` tests (no MySQL
server: P1001) and adapter-better-sqlite3 `convertDriverError >
UniqueConstraintViolation` (upstream 3fa65ac134 added `table` without
updating the test; the release 6 gate's root run stopped there too).
Functional on PostgreSQL: db-clock 21, group-by-truncate 3,
json-elements-pg 5, json-filters-pg 4, json-order-by-pg 4, metrics-pg
6, nested-pagination 701, nulls-not-distinct-pg 5, or-union-pg 7,
relation-load-strategy 33, -default 18, -unsupported 15,
unnest-strings-pg 6; db-clock on SQLite 3. Found and fixed: three
inline error snapshots of relation-load-strategy-unsupported that list
a query's arguments were not updated for P1 (`metrics` on aggregate
and count) and P3 (`keysetAfter`, `orStrategy` on findMany). Publish
dry run: 15 packages at 7.10.1-lossless.4 on latest. Publication by
the user pending.

Published (2026-12-03): the user published all 15 fork packages at
7.10.1-lossless.4 on latest (npm lists each). Consumer smoke test
from the public registry in an empty project: `prisma-lossless
--version` reports cli and client 7.10.1-lossless.4, prisma-schema-wasm
7.10.1-lossless.6 (4340318450b) and schema-engine 845462a8253;
`db push` and `generate` succeed; at runtime `@default(now())` equals
`$transactionTime()`, `transactionTime().plusSeconds(900)` is exact,
a `statementTime()` stamp is 0.2 s after the transaction start, a
validity predicate on both columns matches, two raw `statementTime()`
reads in one statement are equal, and `Prisma.dbClock` is gone. The
retired `lossless` dist tag remains (H-T, the user's run).

H-12 effect on H-R: with H-12a discarded, the wasm release 6
tarballs (1ba75fb3425) match the engines head again; they are rebuilt
from the final head only if P1 to P3 land (the Version.test.ts PSL
line takes that commit). H-12 stays out of psl and schema-engine, so
the schema-engine build at 845462a8253 stays valid.

## 4. Follow-up Batch (user request, 2026-12-03)

The user's request, verbatim: "1) Fix sequence drift. Commit. 2) Fix
dbgenerated("now()") drift. Commit. 3) Rename "clock" files. Commit. 4) Run full tests. Run build. Upload to npm. 5) Update tag." Step 3
is the file-rename authorization H-13 left open. Engine artifacts are
built locally, never by GitHub CI (user rule, 2026-12-03).

### [DONE] Tasklet H-14: dbgenerated nextval default without drift

```
A column declared @default(dbgenerated("nextval('<seq>'::regclass)")),
the sequence shared by several tables and created in a hand-written
migration, must diff as unchanged against the database (PostgreSQL),
and the differ must never drop a sequence that a remaining
dbgenerated nextval default still references.
```

Pre-implementation review (H-14), 2026-12-03:

- Problem (PAAPI report, PostgreSQL 18.3): every `migrate diff`
  proposes `SET DEFAULT`, `DROP DEFAULT` and `DROP SEQUENCE` for such
  a column.
- Root cause: the describer reads the stored default as
  `Sequence(seq)` and marks the column auto-increment; the schema
  calculator keeps `DbGenerated("nextval(...)")`, not auto-increment.
  `defaults_match` has no arm for the pair (falls to
  `(_, DbGenerated) => false`: SET DEFAULT), the Postgres
  `column_autoincrement_changed` sees true -> false (DROP DEFAULT), and
  the renderer's DROP DEFAULT drops the sequence because its
  still-used check counts only `Sequence` defaults in the next schema,
  where the other tables' defaults are `DbGenerated` too.
- Contract: a `dbgenerated` expression equals a described default
  when the describer's own default parser, applied to the expression
  for the column's type, yields that same default (here
  `Sequence(seq)`); a sequence is in use while any next-schema column
  has a `Sequence(seq)` default or a `dbgenerated` default that parses
  to it.
- Layer: the schema-engine SQL differ (sql-schema-connector): a
  `SqlSchemaDifferFlavour` hook, implemented for PostgreSQL (and so
  CockroachDB) with the describer's parser exposed from
  sql-schema-describer; `column_autoincrement_changed` and the
  renderer's still-used check use the same helper.
- Rejected: string comparison of the expression with a rendered
  `nextval(...)` (casts, quoting and schema prefixes vary); turning
  the schema's dbgenerated into `Sequence` in the schema calculator
  (changes what CREATE TABLE renders, wrong layer); never dropping
  sequences at all (leaks the sequences of removed autoincrement
  columns).
- Limitation kept: the describer drops a schema qualifier from
  `nextval('schema.seq')`; matching follows it (same unqualified name),
  as today's `Sequence` comparisons do.
- Validation: migration tests on PostgreSQL that fail before the fix:
  two tables on one hand-made sequence via dbgenerated nextval push
  with no steps on the second push; removing one table's default keeps
  the shared sequence and the other default; plus the existing
  defaults, sequence and autoincrement migration tests.

Post-implementation review (H-14), 2026-12-03:

- sql-schema-describer: `postgres::describe_default_expression`, the
  describer's own `get_default_value` after removing parentheses that
  enclose the whole expression (as PostgreSQL stores it).
- sql-schema-connector: `SqlSchemaDifferFlavour::
db_generated_default_matches` (default false); the PostgreSQL
  flavour matches a `dbgenerated` expression that describes as
  `Sequence(s)` against a described `Sequence(s)` (H-15 extends it).
  `defaults_match` asks it first; the PostgreSQL
  `column_autoincrement_changed` keeps the column auto-incrementing in
  that case; the renderer's DROP SEQUENCE check counts `dbgenerated`
  defaults that describe as the sequence. CockroachDB keeps its own
  early return.
- Before the fix the drift was worse than reported: the proposed
  DROP SEQUENCE fails on PostgreSQL (`cannot drop sequence shared_seq
because other objects depend on it`).
- Evidence: the two new migration tests failed before the fix (that
  error) and pass after; describer unit tests (parentheses, nextval
  forms with and without a schema prefix, a non-matching expression)
  pass; full PostgreSQL `migration_tests` 1043 passed, 3 failed, all
  three failing the same way without the change on this machine
  (postgis not installed, the shadow-URL spelling test, the
  multi-schema shadow-database test); describer PostgreSQL tests pass;
  `make pedantic` clean.

### [DONE] Tasklet H-15: dbgenerated now() default without drift

```
A DateTime column declared @default(dbgenerated("now()")) (or an
equivalent such as CURRENT_TIMESTAMP) must diff as unchanged against
the database on PostgreSQL.
```

Pre-implementation review (H-15), 2026-12-03:

- Problem (PAAPI report): every `migrate diff` re-emits
  `ALTER COLUMN ... SET DEFAULT now()`.
- Root cause: `parse_datetime_default` reads the stored `now()` /
  `CURRENT_TIMESTAMP` as `Now`; the schema keeps `DbGenerated("now()")`;
  `defaults_match` has no arm for `(Now, DbGenerated)`.
- Contract and layer: the H-14 hook; the describer's parser yielding
  `Now` for the expression on the column's type means equal.
- Rejected: matching the strings "now()" / "current_timestamp"
  (misses spacing, parentheses and casts the parser already handles);
  rewriting dbgenerated("now()") into `Now` in the schema calculator
  (changes H-9's database-filled semantics and the rendered DDL).
- Validation: a PostgreSQL migration test that fails before the fix:
  `dbgenerated("now()")`, `dbgenerated("(now())")` and
  `dbgenerated("CURRENT_TIMESTAMP")` on DateTime columns push with no
  steps the second time; a changed expression (`now() + interval`) is
  still a change.

Post-implementation review (H-15), 2026-12-03: the PostgreSQL
`db_generated_default_matches` also matches an expression that
describes as `Now` against a described `Now`, and
`db_generated_equivalent` admits `Now`; nothing else changes (one
hook, the describer's parser, no string matching). Evidence: the new
migration test (`now()`, `(now())`, `CURRENT_TIMESTAMP`, and `now()`
on timestamptz) failed before and passes after; the control test (a
shifted expression is still a change) passes before and after;
describer unit tests for the clock forms pass; full PostgreSQL
`migration_tests` 1045 passed, the same 3 environment failures;
`make pedantic` clean.

### [DONE] Tasklet H-16: Rename the clock files

```
Rename the files that still say clock now that the values are
transaction time and statement time (H-13): db_clock.rs modules in
quaint, query-structure, the query-graph extractors, the SQL query
builder and the schema builder (db_clock_type.rs), the compiler test
db_clock.rs, the db-clock-*.json fixtures and their snapshots, the
client-runtime-utils db-clock.ts and its test, and the db-clock
functional suite. Module and import paths follow; behaviour and wire
names are unchanged.
```

Post-implementation review (H-16), 2026-12-03: files renamed with git
mv from db_clock / db-clock to database_time / database-time (quaint,
query-structure, the extractor, the SQL query builder, the schema's
database_time_type.rs, the compiler test, the eight fixtures and
their snapshots with their input_file headers, client-runtime-utils
database-time.ts and its test, the database-time functional suite);
only module declarations, import paths and one doc comment change.
In-code identifiers kept from H-13 (the engine-internal `DbClock`
type, `constants::db_clock`, the `__prisma_clock` CTE) are not files
and are unchanged. Evidence: compiler `database_time` 16 and `queries`
snapshots pass with no new snapshot files; quaint doc tests;
`make pedantic` clean; runtime utils 19; database-time functional 21
on PostgreSQL and 3 on SQLite, types for both.

### [DONE] Tasklet H-17: Keyset check on forwarded findMany args

```
Regression in 7.10.1-lossless.4 reported by the PAAPI session
(2026-12-03): a function forwarding a declared XFindManyArgs value to
findMany fails to compile (TS2379 / TS2345), because KeysetAfterCheck
(H-12 P3) checks keysetAfter even when it is optional and orderBy is
not a literal, deriving a never tuple. Check only a concrete keyset.
```

Pre-implementation review (H-17), 2026-12-03:

- Problem: with T the declared args type, `keysetAfter` is optional and
  its type the wide `readonly [KeysetValue, ...KeysetValue[]]`;
  `KeysetValues` of a non-literal orderBy collapses to never-tuples,
  so the check yields a required `{ keysetAfter: never... }` that no
  forwarded value satisfies. Reproduced in or-union-pg with both
  generators, with and without exactOptionalPropertyTypes (so it hits
  every consumer that forwards typed args, not only strict ones).
- Contract: the compile-time keyset check applies to a keyset the call
  certainly carries (a required `keysetAfter`) typed as a fixed-length
  tuple; anything else is validated at runtime by the query compiler
  (H-12 P3's per-key type check), as before.
- Layer: the client's result types (`KeysetAfterCheck` in Result.ts),
  shared by both generators.
- Rejected: dropping the check (loses the wrong-order compile error);
  special-casing the declared args type by name (generator coupling);
  telling consumers to `Omit` keysetAfter (hides the defect).
- Validation: or-union-pg gains a test with two forwarding functions
  (plain args; args with a `string[]` keyset) that failed to compile
  before and compile and run after; the existing @ts-expect-error for
  a wrong keyset order still errors.

Post-implementation review (H-17), 2026-12-03: `KeysetAfterCheck`
returns `{}` when `keysetAfter` is optional in T (`{} extends Pick`)
or not a fixed-length tuple (`number extends length`); the existing
check is unchanged otherwise. Evidence: or-union-pg 8/8 with
prisma-client-js and prisma-client-ts, functional types pass for
both, and the suite's generated tests compile with zero errors with
exactOptionalPropertyTypes off and on (both errors before the fix in
both modes); the wrong-order @ts-expect-error still fires.

### [DONE] Tasklet H-18: Port compilerHooks from 7.8.0-lossless

```
Request from the PAAPI session (2026-12-03), approved by the user
("Port first, then .5"): 7.8.0-lossless.17 accepted `compilerHooks`
in defineConfig and ran them in `prisma validate` and `prisma
generate`; the 7.10.1 line never received the feature and
defineConfig drops the key silently, switching off the consumer's
schema QA gate. No git history holds the 7.8.0 source (the last
commit on target-7.8.0-lossless predates the .17 publish), so the
published @prisma-lossless/config and @prisma-lossless/cli
7.8.0-lossless.17 builds are the reference.

config: export PrismaCompilerHook { name, check(input) =>
readonly PrismaCompilerHookDiagnostic[] },
PrismaCompilerHookDiagnostic { code, message } with an optional
fileName and, only with a fileName, both start and end, and
PrismaCompilerHookInput { schemaFiles: readonly [fileName,
content][], dmmf: DMMF.Document }. PrismaConfig and its shape gain
`compilerHooks?: readonly PrismaCompilerHook[]` (a hook is a plain
object with exactly a non-empty string `name` and a function
`check`); defineConfig forwards the key. defineConfig also decodes
its input against the PrismaConfig shape with unknown keys refused,
so a key the line does not support fails loudly.

internals: runCompilerHooks({ compilerHooks, schemaFiles, dmmf }),
ported from the .17 runner: a frozen input; per hook, the shape
check, unique names, a throwing check reported with its message, a
thenable refused ("Hooks must return synchronously."), a non-array
result refused, each diagnostic validated and formatted as
`[compiler hook "<name>"] <code>[ <file>[:<start>-<end>]]:
<message>`; any problem throws one Error "Compiler hook validation
failed:" listing them. getGenerators takes `compilerHooks` and runs
them on the DMMF it builds after schema validation.

cli: Generate passes config.compilerHooks to getGenerators (normal
and watch paths); Validate runs the hooks after the schema validates
when at least one is configured. migrate deploy does not run hooks
(as in .17).

Tests: config (forwarding, malformed hook and unknown key refused),
internals (runner: clean, diagnostics, every refusal), cli (a hook
diagnostic fails `prisma validate`, an empty result passes; a hook
diagnostic fails `prisma generate`).
```

Pre-implementation review (H-18), 2026-12-03:

- Problem: `defineConfig({ compilerHooks })` returns a config without
  the key (defineConfig copies known keys only), and the result is
  branded, so `parsePrismaConfigInternalShape` short-circuits and its
  `onExcessProperty: 'error'` never sees the input. validate and
  generate therefore succeed without running the hooks.
- Contract: a config key is either honoured or refused; the 7.8.0
  `compilerHooks` contract (types, runner semantics, call sites) holds
  on the 7.10.1 line.
- Layer: the config package owns the config contract (types, shape,
  defineConfig); internals owns the runner and getGenerators (as in
  the .17 build, where the runner sits beside getGenerators); the cli
  commands own the call sites.
- Rejected: checking unknown keys only in loadConfigFromFile (the
  branded short-circuit would still hide them, and the check belongs
  to defineConfig, which is what drops the key); running hooks inside
  getConfig/the wasm (wrong layer, and hooks are user JS); copying the
  minified runner verbatim (unreadable; port its semantics with named
  helpers and tests).
- Validation: the new config tests fail before the change (the key is
  dropped and unknown keys are accepted); the runner and command tests
  cover each refusal; config, internals and cli suites and repo-root
  `pnpm build` pass.

Subproblem (H-18a), 2026-12-03: the first runner imported the hook
predicate from @prisma-lossless/config as a value, which bundled the
config loader (c12, giget) into the client build, where esbuild's
`node:crypto` filler lacks `randomBytes`: `pnpm build` failed in
@prisma-lossless/client. Contract: internals takes only types from
the config package (as every other internals module does). Fix: the
runner keeps its own hook predicate, as the 7.8.0-lossless.17 build
did; config's predicate stays private to its shape. Rejected:
marking c12/giget external in the client build (moves a dependency
problem into a bundle it does not belong to). Validation: config,
internals and client build; the runner tests cover the predicate.

Subproblem (H-18b), 2026-12-03: with unknown keys refused, upstream
migrate fixtures that still pass the retired `earlyAccess` (six seed
fixtures) and `engine` / `adapter` / `experimental.adapter`
(sqlite-d1, unused) fail to load. The user chose to refuse every
unknown key, retired upstream keys included ("Refuse all"), so the
dead keys are removed from those fixtures; the e2e
prisma-init-corepack fixture uses upstream `prisma/config` and is
left alone. A scan of every fork defineConfig call finds no other
unsupported key. MIGRATION_FROM_PRISMA.md records both the restored
hooks and the refusal.

Post-implementation review (H-18), 2026-12-03: the config contract
holds a key or refuses it: defineConfig decodes its input against the
shape with `onExcessProperty: 'error'` before copying, so the branded
short-circuit can no longer hide a key. The runner ports the .17
semantics with named helpers (same messages, same order, same
diagnostic rules, frozen input); getGenerators runs it right after
the DMMF is built, before any generator starts; Validate runs it only
when hooks are configured; migrate deploy is unchanged. No call site
moves hooks across a trust boundary (they are the user's own config
code, run in the CLI process as before). Evidence: the config tests
failed before (7 of 18) and pass; the cli hook tests fail with the
call sites removed and pass with them; runner and getGenerators tests
pass. Repo-root `pnpm build` 44/44; config 150/150, cli 285/285;
internals and migrate fail only their recorded environment tests
(MySQL/SQL Server createDatabase; migrate's 33 all in the baseline).
Follow-up (H-18c), 2026-12-03: the CLI's `config` entry point
(`@prisma-lossless/cli/config`, where projects import defineConfig)
also re-exports PrismaCompilerHook, PrismaCompilerHookDiagnostic and
PrismaCompilerHookInput, so a project can type its hooks without a
direct dependency on @prisma-lossless/config; the cli Validate test
imports them through it. cli build and tests pass.

### [DONE] Tasklet H-19: pg connection loss as ConnectionClosed

```
Request from the PAAPI session (proposed 2026-12-03; taken up under
the user's standing goal "implement all outstanding feature requests
and bug fixes"): when node-postgres loses a connection it fails the
client's queries with plain Errors that carry no code ("Connection
terminated unexpectedly", then "Client has encountered a connection
error and is not queryable"). adapter-pg rethrows them untyped, so a
consumer can only recognize a connection loss by message text.

Rule (origin-based, as upstream's next-generation driver,
normalizePgClientError / hasLostConnection): pg emits `error` on a
Client only when its connection fails, so once a client has emitted
`error`, a failure of that client's query without a socket, TLS or
SQLSTATE code maps to { kind: 'ConnectionClosed' }. Coded errors keep
their mapping.

adapter-pg: a ConnectionLossWatch listens for `error` on a client.
PrismaPgAdapter runs each query on a client it checks out itself
(pool.connect, client.query, release; on failure release(error), so
pg-pool discards the client, exactly as pool.query does), watched for
the query's duration; executeScript uses the same path. A transaction
watches its client from BEGIN until commit/rollback.
convertDriverError takes the watch's verdict.

Tests: errors (uncoded error with and without a lost connection,
coded errors unchanged), pg (pool query and transaction query on a
client that emits `error` map to ConnectionClosed and the client is
released with the error; listeners removed), and a functional test
against PostgreSQL that terminates the transaction's backend.
```

Pre-implementation review (H-19), 2026-12-03:

- Problem: pg reports a lost connection with uncoded Errors;
  convertDriverError rethrows any error it cannot classify by code.
- Contract: driver-adapter errors classify connection loss as
  `ConnectionClosed` (already done for ECONNRESET); the classification
  must not rest on message text.
- Layer: adapter-pg, the only layer that sees the pg client and its
  events.
- Rejected: matching "Connection terminated" in the message (fragile,
  what the consumer already has to do); a permanent `error` listener
  on every pool client via the pool's `connect` event (it would also
  swallow the unhandled-error crash of clients that user code checks
  out of a shared pool); reading pg's private `_queryable` flag.
- Ordering evidence (pg 8.16.3 lib/client.js): on an unexpected end,
  the Client emits `error` synchronously and fails pending queries on
  the next tick with the same Error, so the watch has fired before the
  query's rejection reaches the adapter; queries issued later fail
  immediately on a client already marked lost.
- Validation: unit tests above fail before the change (the error is
  rethrown untyped) and pass after; the functional test shows the
  real pg ordering.

Post-implementation review (H-19), 2026-12-03: the classification
rests on the client's `error` event, never on message text;
ConnectionLossWatch listens only while the adapter owns the client
(one pool query, or one transaction) and is removed afterwards. The
pool path does what pool.query did (connect, query, release, and
release(error) on failure, which discards the client), so pool
behaviour is unchanged; executeScript shares it. Coded errors keep
their mapping, so a `57P01` delivered as the active query's error is
still a `postgres` error. Raw queries keep upstream's P2010 and carry
the ConnectionClosed driver adapter error in meta. Evidence: a probe
against PostgreSQL 18 shows pg emitting `error` (57P01, then
"Connection terminated unexpectedly") before the next query fails
with "not queryable"; the functional suite adapter-pg-connection-closed
fails 2/3 without the change (P2010 with an untyped error) and passes
3/3 with it; adapter-pg unit tests 89/89 (5 of the new ones failed
before the change); the two statement-name tests now stub the checked-
out client instead of `pool.query`. A broad js_pg functional run
(\_example, batch-transaction, interactive-transactions, raw-queries,
database-time, or-union-pg, JSON, tracing, driver-adapters,
extensions, decimal) passes 287/287; adapter-pg builds.

### [DONE] Tasklet H-20: Excess-key errors on findMany

```
Regression found by the 7.10.1-lossless.5 release gate (2026-12-03):
the upstream client type tests selectRelationCount and
unhappy-nested-or ("Expected an error, but found none") fail. An
unknown nested key in findMany's arguments no longer fails to compile.

Root cause (H-12 P3): the generated findMany carries the keyset check
as an inferred type parameter, `KeysetAfterValidator extends
KeysetAfterCheck<T, P>`, intersected naked into `args`. TypeScript
infers that parameter as the whole argument object, so the excess
keys sit inside the parameter's own type and are never reported.
Before H-17 the error still appeared by accident: an unknown nested
key makes T fall back to the declared FindManyArgs, on which the old
check failed and demanded a `keysetAfter`.

Fix: both generators intersect `KeysetAfterCheck<T, P>` into `args`
directly, with no type parameter (upstream's dependency validators
are unchanged). or-union-pg gains a guard that unknown nested and
top-level keys stay type errors on a keyset call.
```

Pre-implementation review (H-20), 2026-12-03:

- Problem: excess-property errors are lost on every generated
  findMany of a model with keysetAfter (all PostgreSQL models).
- Contract: the fork's keyset check adds a constraint to findMany's
  arguments; it must not weaken TypeScript's checking of them.
- Layer: the client generators (both), which emit the signature.
- Rejected: reverting H-17 (brings back the forwarding regression and
  keeps excess checks only by accident); reshaping KeysetAfterCheck
  (tested: even `KeysetAfterCheck = {}` loses the error, so the type
  parameter itself is the cause).
- Validation: the two upstream type tests fail with the H-17 tree
  and pass after; a tsc repro over the generated client shows unknown
  nested and top-level keys erroring, forwarded args compiling, a
  matching keyset compiling and a mistyped keyset erroring.

Post-implementation review (H-20), 2026-12-03: the keyset check is a
type in `args`, not a generic parameter, so the call's argument type
is inferred only into T as upstream does; the wrong-type keyset error
and the H-17 forwarding case are unchanged. Evidence: client type
tests 26/26; generator tests js 21/21, ts 50/50; or-union-pg 9/9 with
prisma-client-js and prisma-client-ts, and its generated tests
compile with zero errors with exactOptionalPropertyTypes off and on,
including the two new @ts-expect-error guards.

### [DONE] Tasklet H-R2: Release 7.10.1-lossless.5

```
schema-engine 7.10.1-lossless.4 for darwin-arm64,
linux-x64-openssl-3.0.x and linux-arm64-openssl-3.0.x built locally
from the H-14/H-15 engines commit; wasm stays 7.10.1-lossless.6 (H-14,
H-15 and H-16 do not change the wasm's behaviour). Pin, bump the fork
to 7.10.1-lossless.5, full repo-root tests and build, publish dry run;
the user approves the npm publish commands; consumer smoke test.
```

Progress (H-R2), 2026-12-03: schema-engine 7.10.1-lossless.4 is on
npm for all three platforms (shasums match the local builds; the
installed darwin binary is byte-identical). The tree pins it, sets
enginesVersion to c9604f95aff, and carries the fork at
7.10.1-lossless.5 (wasm stays .6). The first gate found H-20; the
final gate on the committed tree: build 44/44; 36 failures, exactly
the recorded baseline (none new, none gone); functional suites pass
with js_pg (110) and js_better_sqlite3 (62); publish dry run passes.
The user published with `pnpm publish-lossless-public` (2026-12-04).
Verification (verify-r8.sh): all 15 release packages are on npm at
7.10.1-lossless.5 with `latest` on it. A consumer project installed
from the registry: `validate` passes with a clean hook, fails with
the hook's diagnostic, and refuses `earlyAccess` by name; `generate`
and `db push` pass; `migrate diff --exit-code` reports no drift for a
dbgenerated("now()") column; the client's transaction time,
forwarded FindManyArgs, a keyset call, and P1017 after the
transaction's backend is terminated all behave as specified.

### [DONE] Tasklet H-T2: Tags

```
"Update tag": latest on 7.10.1-lossless.5 for every fork package and
the retired lossless dist tag removed (H-T).
```

Done (H-T, H-T2), 2026-12-04: the user approved
remove-lossless-tags.sh; the `lossless` dist tag is removed from all
20 fork packages (the two wasm packages on a second run, after their
first browser sign-ins expired). `latest` is the only dist tag: on
7.10.1-lossless.5 for the release packages, .6 for the wasm engines
and .4 for the schema engines.
