# Feature Batch I: Raw SQL Sweep Features

Status: APPROVED 2026-12-16 by the GWEN plan `2026-12-16-raw-sql-sweep`
(its questions 3, 11 and 18). The stakeholder's method (2026-12-16): a
raw SQL pattern that repeats is a missing Prisma Lossless feature, to
be added to the fork. The stakeholder chose "Authorize an agent" for
building and publishing the `@prisma-lossless` releases the plan needs
(GWEN `AGENTS.md`, "Standing Prisma Lossless release publication").
The row lock comes from ruling R6 (stakeholder, 2026-12-19): known
contention keeps an explicit row lock under `READ COMMITTED`, and
defensive locks become `SERIALIZABLE`. Ruling R11 moves every claim onto
GWEN's async engine, so the row lock has no wait policy. That plan is
the request and the coding approval for every tasklet below. New public
names are confirmed by the user before I-R.

Branch: `target-7.10.1-lossless` in `prisma` and `prisma-engines`.

## 1. Scope

- I-2: calendar-month offsets on database time.
- I-3: JSON text order in byte collation, a key-selected array element
  in a JSON path, and `keysetAfter` on such a key across nulls.
- I-5: reading a sequence's next value.
- I-L: a row lock on the root finds.
- I-R: wasm builds and the release, then publication.

PostgreSQL only. Other providers refuse the new inputs clearly.

## 2. Tasklets

Order: I-2a, I-2b, I-3a, I-3b, I-5, I-La, I-Lb, I-Lc, I-R. Each
tasklet gets one commit in each repository it touches, with its tests.

### [DONE] Tasklet I-2a: Compile month offsets

```
DatabaseTime gains offsetMonths, an optional integer next to
offsetSeconds. Wire form: { instant, offsetSeconds?, offsetMonths? }.
PostgreSQL renders the instant, then + make_interval(months => $m),
then the seconds offset. Months always come first, whatever order the
client methods were called in, because interval arithmetic does not
commute. The session time zone applies (GWEN's pools are UTC), so
minusMonths(3) equals - INTERVAL '3 months', with month-end clamping
done by PostgreSQL. Other providers refuse it, as they refuse
database time today. Files: query-structure database_time.rs, schema
constants.rs (OFFSET_MONTHS) and fields/database_time_type.rs,
request-handlers protocol_adapter.rs, core extractors/database_time.rs,
sql-query-builder database_time.rs, quaint function/database_time.rs
and visitor/postgres.rs. Tests: query-compiler tests/database_time.rs
(months alone, months with seconds, a filter and a data value, both
instants, the refusal).
```

Pre-implementation review (I-2a), 2026-12-20:

- Problem: GWEN computes calendar-month windows (billing follow-ups,
  K08) in raw SQL, because database time has only a seconds offset and
  a month is not a fixed number of seconds.
- Contract: a months offset, bound as a parameter, applied before the
  seconds offset. The result equals PostgreSQL's own interval
  arithmetic on the same instant.
- Layer: the existing database-time value from the wire to quaint. The
  same path as `offsetSeconds`, so filters, data values and relation
  filters accept it with no new code paths.
- Rejected: a single interval string (needs parsing and lets the client
  build SQL text); summing months into seconds in the client (wrong
  across month lengths); applying offsets in call order (an order the
  caller cannot see would change the result; one fixed order is
  documented instead).
- Validation: compiler snapshot tests for each shape listed, and the
  functional suite of I-2b on `js_pg`.

Post-implementation review (I-2a), 2026-12-20: the offsets render as
specified, months bound as an `integer` (a value outside 32 bits is an
input error). The document parser truncates a fractional value for
every `Int` input, as upstream does for `take`, so the client's
safe-integer check (I-2b) is the refusal of fractions. quaint's
`FunctionType::arguments` now returns no arguments for the clock (its
offsets are not arbitrary arguments; the only callers look for a
single parameterized row). Validation: `database_time` 22 passed,
quaint's PostgreSQL visitor tests and doctests passed, the `queries`
snapshots passed.

### [DONE] Tasklet I-2b: Add plusMonths and minusMonths to the client

```
DatabaseTime.plusMonths(n) and minusMonths(n), n a safe integer,
otherwise a validation error naming the method. They compose with the
seconds methods: the client sums each kind and documents that months
apply first. toString shows them. Raw Prisma.sql interpolation renders
them as I-2a does. The months offset becomes a placeholder in the
parameterized plan, as the seconds offset is. Files:
client-runtime-utils database-time.ts, json-protocol index.ts, client
serializeJsonQuery.ts and raw-query/databaseTimeInRawSql.ts,
client-engine-runtime parameterization/parameterize.ts. Tests:
parameterize.test.ts, client-runtime-utils database-time.test.ts, and
the functional suite database-time on js_pg (a filter against
- interval '3 months', both instants, raw interpolation, the
non-integer refusal, minusSeconds(1).minusMonths(1) equal to
minusMonths(1).minusSeconds(1) on a month end).
```

Pre-implementation review (I-2b), 2026-12-20:

- Problem: the client cannot express I-2a's offset.
- Contract: two methods, the same validation style as `plusSeconds`;
  the same value works in model queries and in raw SQL templates.
- Layer: the existing `DatabaseTime` value class, serializer, raw SQL
  renderer and parameterizer.
- Rejected: a `plusInterval` taking a string (a second syntax to
  validate); a separate value type (two names for one value).
- Validation: the unit and functional tests listed.

### [DONE] Tasklet I-3a: Compile JSON text order and its keyset

```
A Json field's orderBy accepts { path, sort, nulls?, as: 'text',
collation: 'bytes' }, ordering by #>> text in COLLATE "C". A path
segment may be { elementWhere: { key, equals }, then: <segment> },
selecting the first array element whose key member equals the given
string, rendered as a bound jsonb_path_query_first variable, never
interpolated. The existing keysetAfter (H-12 P3) accepts such a JSON
text key, whose tuple element may be null: rows strictly after that
position in the ordering, NULLS LAST ascending and NULLS FIRST
descending, the unique field as tiebreak, expanded as an OR of prefix
equalities instead of a row-value comparison where a key can be null
(a row comparison drops nulls), so a page survives the cursor row's
deletion. No second keyset argument. Files: query-structure
order_by.rs and filter/keyset.rs, schema order_by_objects.rs and
fields/arguments.rs, core extractors/query_arguments.rs and
extractors/keyset.rs, sql-query-builder ordering.rs and
filter/visitor.rs, quaint visitor/postgres.rs, prisma-fmt
get_dmmf.rs. Tests: query-compiler tests/json_order_by.rs (text order,
byte collation, the keyed element, keysetAfter both ways across nulls,
bound variables).
```

Pre-implementation review (I-3a), 2026-12-20:

- Problem: GWEN's NAPI lists page in raw SQL by a string inside JSON
  (a stored field, a customData key, a payment transaction field) in
  byte order. H-5 orders by the jsonb value, which sorts strings in the
  database collation and cannot select an array element by key, and
  H-12 P3's `keysetAfter` takes no JSON key and no nulls.
- Contract: text order in `"C"` collation; a keyed element bound as a
  jsonpath variable; keyset positions that include null.
- Layer: H-5's order-by path and H-12 P3's keyset, extended in place.
- Rejected: a second keyset argument (two ways to page); a row-value
  comparison (drops nulls); interpolating the key into the jsonpath
  (injection); ordering by jsonb value (wrong order for strings).
- Validation: the compiler tests listed, and I-3b's functional suite.

Post-implementation review (I-3a), 2026-12-20: deviation from the
contract above, decided at implementation. A query-schema list holds
one element type, so a path cannot mix strings and element objects;
the shape is `{ path, elementWhere?: { key, equals, path? }, sort,
nulls?, as?: 'text', collation?: 'bytes' }`. `path` leads to the
array; `elementWhere.path` reads inside the selected element. This
allows one element step per ordering, which covers the three NAPI
shapes, and drops the unlisted name `then`. `as: 'text'` without a
collation orders in the database collation; a collation without
`as: 'text'` is an input error. The element is
`jsonb_path_query_first(<array>, 'strict $[*] ? (exists
(@.keyvalue() ? (@.key == $k && @.value == $v)))',
jsonb_build_object('k', $1::text, 'v', $2::text), true)`: the key and
value are bound, a non-array gives NULL, and a non-object element is
skipped. `keysetAfter` takes a JSON text key with default nulls only;
a jsonb value key stays refused. Keysets without a nullable key keep
the row comparison. Validation: `json_order_by` 13, `or_union` 6 and
`queries` passed; quaint doctests passed; `prisma-fmt` passed with no
DMMF change (its schemas have no PostgreSQL Json field).

### [DONE] Tasklet I-3b: Type JSON text order and its keyset

```
The generated input types carry the JSON text orderBy entry, and
keysetAfter's tuple element for it is string | null. Files:
TSClient/Input.ts and TSClient/Args.ts of client-generator-ts and
client-generator-js, and client types/exported/Result.ts
(KeysetValues, which derives the tuple from the orderBy). Tests: a new
functional suite json-order-by-pg on js_pg (a stored field, a
customData key, a payment transaction field; pages forward and
backward; a deleted cursor row; non-ASCII strings in byte order) and
the types.
```

Pre-implementation review (I-3b), 2026-12-20:

- Problem: the generated client does not type I-3a's inputs.
- Contract: static types that match the DMMF, with the keyset tuple
  derived from the orderBy, as today.
- Layer: the two generators and `KeysetValues`.
- Rejected: an untyped `Prisma.JsonValue` key (loses the tuple check).
- Validation: the functional suite and its type tests.

Post-implementation review (I-3b), 2026-12-20: the order input
(`JsonPathOrderInput` with `elementWhere`, `as` and `collation`) is
generated from the DMMF with no generator change. `keysetAfter`'s
elements take `null`, and `KeysetValues` derives `string | null` for
an entry with `as`, so `KeysetAfterCheck` refuses a number for a text
key. Args.ts needs no change. The existing `json-order-by-pg` suite
(H-5) gains a `Doc` model and the cases: the three NAPI shapes, pages
both ways across nulls, a deleted cursor row, byte order with upper
case and non-ASCII text, and the types. It runs on the dev wasm with
I-2b, I-5 and I-Lc; that evidence is recorded at I-R.

### [DONE] Tasklet I-5: Add a sequence's next value to the client

```
$nextSequenceValue({ table, column }) on PostgreSQL clients and
interactive transaction clients returns a bigint from
SELECT nextval(pg_get_serial_sequence($1, $2)), the schema-qualified
table and the column bound as parameters, never interpolated, because
a serial column's sequence name is derived and may be truncated at 63
characters. An unknown table or a column without a sequence is an
error naming both. Other providers refuse it. Files: client
getPrismaClient.ts, PrismaClient.ts of client-generator-ts and
client-generator-js, client types/exported/Extensions.ts. Tests: a new
functional suite next-sequence-value-pg on js_pg (consecutive values,
a table name longer than the sequence's truncated name, inside a
transaction, a missing sequence's error, an injection attempt as a
name) and the SQLite refusal.
```

Pre-implementation review (I-5), 2026-12-20:

- Problem: GWEN reserves serial values before inserts with raw
  `nextval`, naming the derived and sometimes truncated sequence (K12).
- Contract: one method that resolves the sequence from the table and
  column inside PostgreSQL, with both bound.
- Layer: the client, as a fixed parameterized raw statement through the
  existing raw query path. No engine change is needed.
- Rejected: taking the sequence name (the derived name is the problem);
  an engine operation (more surface for one statement).
- Validation: the functional suite listed.

Post-implementation review (I-5), 2026-12-20: the statement is
`SELECT nextval(pg_get_serial_sequence($1::text, $2::text)) AS "value"
WHERE EXISTS (<the column in pg_attribute of to_regclass($1)>)`, with
explicit casts so both uses of a parameter infer one type. An unknown
table or column returns no row, and a column without a sequence
returns a null value; both are the same error naming both. So an
injection attempt is an unknown name, and nothing is interpolated. The
table follows PostgreSQL's regclass quoting (`'"Credential"'`). Typed
on both generators' clients and on the extension client type, refused
at run time on other providers, as `$transactionTime` is. Tests: a new
functional suite `next-sequence-value-pg` on PostgreSQL and SQLite; it
runs on the dev wasm with I-2b, I-3b and I-Lc, and that evidence is
recorded at I-R.

### [DONE] Tasklet I-La: Add the locking clause to quaint

```
Select gains an optional locking clause: a mode (Update, NoKeyUpdate,
Share) and the table it locks. The visitor writes FOR <mode> OF <that
table's alias, or its name> after LIMIT and OFFSET, and before the
trailing comment. There is no wait policy. Files: quaint ast/select.rs,
visitor.rs and visitor/postgres.rs. Tests: visitor tests for each mode,
an aliased and an unaliased table, with LIMIT and OFFSET.
```

Pre-implementation review (I-La), 2026-12-20:

- Problem: quaint's `Select` cannot express a locking clause.
- Contract: three modes, always with `OF` one table, so a joined
  statement never locks more than the named table.
- Layer: the AST and the PostgreSQL visitor. Other visitors never
  receive one, because the compiler only builds it for PostgreSQL.
- Rejected: `SKIP LOCKED` and `NOWAIT` (R11 moves the claims that used
  them onto GWEN's async engine); a lock without `OF` (it would lock
  joined tables).
- Validation: the visitor tests listed.

Post-implementation review (I-La), 2026-12-20: `Select::lock_rows(mode,
of)` stores the locked table's alias (or name), and the generic
`visit_select` writes it after `LIMIT`/`OFFSET` through
`visit_row_lock`. PostgreSQL renders the clause; every other visitor
refuses it with an input error. Validation: 4 visitor tests (each
mode with `LIMIT` and `OFFSET`, an unaliased table before a comment, a
join locking only the named table, the SQLite refusal), the doctest,
and quaint's 63 PostgreSQL visitor tests passed.

### [DONE] Tasklet I-Lb: Compile the row lock

```
PostgreSQL only; other providers' schemas lack the argument, so a call
is a validation error naming it. The root findUnique,
findUniqueOrThrow, findFirst, findFirstOrThrow and findMany fields take
rowLock: RowLockMode, an enum in the prisma namespace with the values
update, noKeyUpdate and share (FOR UPDATE, FOR NO KEY UPDATE,
FOR SHARE). The root statement ends in FOR <mode> OF <root table
alias>, after LIMIT and OFFSET, so only the queried model's rows are
locked: relation filters are subqueries and stay unlocked, and an
included relation (either load strategy) is never locked. Rows are
locked in the statement's order, so a findMany with rowLock needs an
orderBy, and refuses a negative take (the client would reverse the
locked order), distinct and orStrategy (PostgreSQL refuses FOR UPDATE
with DISTINCT and UNION). Each refusal is an input error naming
rowLock and the other argument. Nested relation selections never take
the argument. The mode is structural, not a query parameter. Files:
query-structure query_arguments.rs; schema constants.rs,
identifier_type.rs, build/enum_types.rs, fields/arguments.rs,
output_types/query_type.rs; core query_ast/read.rs,
extractors/query_arguments.rs, read/one.rs, write/utils.rs;
query-compiler translate/query/read.rs; sql-query-builder lib.rs.
Tests: query-compiler tests/row_lock.rs (each mode on each find, OF the
root alias with a relation filter and with a join-strategy include,
after LIMIT, the four refusals, SQLite's missing argument), and the
argument lists of prisma-fmt get_dmmf.rs and core-tests
unknown_argument.expected.json.
```

Pre-implementation review (I-Lb), 2026-12-20:

- Problem: GWEN keeps row locks under R6 (68 kept rows) and can only
  take them in raw SQL today.
- Contract: a lock on the queried model's rows only, in a defined
  order, refused wherever PostgreSQL or the client would change which
  rows are locked or in what order.
- Layer: the query schema (argument and enum), the extractor, the read
  AST and the root select builder.
- Rejected: locking includes or relation filters (wider locks than
  asked, and deadlock risk); a lock without an order on `findMany`
  (lock order would depend on the plan); a bound mode parameter (the
  SQL text differs per mode).
- Validation: the compiler tests listed, and I-Lc's functional suite.

Post-implementation review (I-Lb), 2026-12-20: `QueryArguments` and
`RecordQuery` carry `row_lock`; the five root find fields take the
`rowLock` argument only on PostgreSQL. The extractor refuses a negative
`take`, `distinct` and `orStrategy`, `findMany` (not `findFirst`)
refuses a missing `orderBy`, and each message names `rowLock` and the
other argument. Both builders lock only the root: the join strategy by
its alias, the query strategy by the unaliased root table's name.
Relation filters (joins and subqueries) and includes stay unlocked.
Validation: tests/row_lock.rs (8 tests), the query-compiler, query-core
and core-tests suites, and prisma-fmt with the DMMF expectation
updated (the `rowLock` argument on the five fields; no new type outside
`RowLockMode`) passed.

### [DONE] Tasklet I-Lc: Add the row lock to the client

```
The generated find arguments carry rowLock?: RowLockMode from the DMMF
(Prisma.RowLockMode, a string literal union). count's arguments,
derived from findMany's, exclude it as they exclude
relationLoadStrategy. A call with rowLock outside a transaction
(interactive or batch) is refused by the client before it reaches the
engine, with an error naming the method: an autocommit statement
would release the lock at once. A findUnique with rowLock is never
batched into a findMany (getBatchId returns none), so each lock is
taken in its call's order. Files: client RequestHandler.ts and
jsonProtocol/getBatchId.ts, TSClient/Model.ts of client-generator-ts
and client-generator-js. Tests: getBatchId.test.ts;
parameterize.test.ts (the mode stays structural); the argument list
of relation-load-strategy-unsupported/preview-feature-disabled.ts; a
new functional suite row-lock-pg on js_pg (each mode blocks the
conflicting statement of a second transaction and not a compatible
one, ordered findMany locks, findUnique in a transaction unbatched, an
include left unlocked, the refusal outside a transaction, the engine's
refusals), and the types (rowLock accepted on the finds, refused on
count).
```

Pre-implementation review (I-Lc), 2026-12-20:

- Problem: a lock taken outside a transaction is released at once, and
  `findUnique` batching would merge locks into one unordered statement.
- Contract: refusal outside a transaction; no batching with a lock.
- Layer: the request handler (which knows the transaction) and the
  batch key.
- Rejected: an engine-side refusal (the engine does not know whether
  the caller is in a transaction).
- Validation: the unit and functional tests listed.

Post-implementation review (I-Lc), 2026-12-20: the request handler
refuses `rowLock` without a transaction (a validation error naming the
method), and a batch transaction of one locking query takes the batch
path, as one stating a transaction mode does, so the lock is held
until commit. `getBatchId` returns none for a locking findUnique;
count's arguments omit `rowLock`. The functional run found that the
engine's batch compaction still merged two locking findUniques of one
interactive transaction into a findMany without the lock: fixed in the
engines ("Compile the row lock: never compact a locking batch"; a
batch holding a row lock is not compacted). Evidence, on a dev wasm of
the engines branch through an uncommitted pnpm override (removed
afterwards): getBatchId 4, parameterize 38, generators js 21 and ts
50; on js_pg, database-time, json-order-by-pg, next-sequence-value-pg
and row-lock-pg 52 passed; row-lock-pg types 3 passed;
relation-load-strategy-unsupported 15 passed on js_better_sqlite3 and
13 of 15 on js_pg. The two js_pg failures (aggregate and count, whose
PostgreSQL lists also hold H-12's `metrics`) predate this sweep; their
snapshots are unchanged. The suites' own faults are fixed in "Run the
sweep's functional suites". The months clamp in database-time is now
compared as a timestamp without zone.

### [ ] Tasklet I-R: Release 7.10.1-lossless.6

```
Both wasm packages, query-compiler-wasm and prisma-schema-wasm, are
built locally at 7.10.1-lossless.7 from the I-2a, I-3a and I-Lb
engines tree: cargo build --profile release
--target=wasm32-unknown-unknown -p prisma-schema-build, then
WASM_BUILD_PROFILE=release NPM_PACKAGE_VERSION=7.10.1-lossless.7
out=<dir> ./prisma-schema-wasm/scripts/install.sh, and
./build.sh 7.10.1-lossless.7 <out> for the query compiler. The schema
engine is unchanged and stays 7.10.1-lossless.4. Pin both wasm
packages at .7, bump the fork from 7.10.1-lossless.5 to .6 (every file
outside docs/plans naming .5, pnpm-workspace.yaml's
minimumReleaseAgeExclude, the version snapshots and getDmmf.test.ts
snapshot). Gate: repo-root build, repo-root tests with exactly the
recorded baseline failures, the functional suites with js_pg and
js_better_sqlite3, publish dry run. Publish both wasm packages, then
pnpm publish-lossless-public; latest on the new versions; every
release package answers npm view; a consumer smoke test runs generate
and the four features.
```

New public names (for the user to confirm before I-R): `offsetMonths`,
`plusMonths`, `minusMonths` (I-2); `as: 'text'`, `collation: 'bytes'`,
`elementWhere` (I-3); `$nextSequenceValue` (I-5); `rowLock`,
`RowLockMode`, `update`, `noKeyUpdate`, `share` (I-L).
