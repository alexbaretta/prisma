# Lossless JSON Fork Behavior

This fork changes Prisma `Json` column handling so JSON numeric tokens
can cross Prisma read and write boundaries without being coerced into
lossy JavaScript `number` values.

## Runtime Contract

Prisma Client reads JSON numeric tokens from `Json` fields as
`LosslessNumber` values. A value read from a JSON payload such as:

```json
{ "large": 9007199254740993, "decimal": 0.1234567890123456789 }
```

is not represented as:

```ts
{ large: 9007199254740992, decimal: 0.12345678901234568 }
```

The numeric tokens are preserved as lossless numeric values. Code that
previously assumed `typeof value === 'number'` for every JSON number
must be updated to handle `LosslessNumber`.

Generated clients expose `Prisma.LosslessNumber` through the Prisma
namespace. Use that value when constructing JSON payloads that must be
written as JSON numeric tokens without losing precision before Prisma
sees them.

```ts
await prisma.record.create({
  data: {
    payload: {
      large: new Prisma.LosslessNumber('9007199254740993'),
      decimal: new Prisma.LosslessNumber('0.1234567890123456789'),
    },
  },
})
```

Ordinary JavaScript `number` values are still accepted in JSON writes.
They are already lossy if user code constructed them imprecisely before
calling Prisma, so Prisma cannot recover the original token text.

`Prisma.Decimal` scalar fields are unchanged. Decimal scalar values are
not JSON numeric tokens, and JSON numeric tokens are not represented as
`Prisma.Decimal`.

## Null Semantics

SQL `NULL` and JSON `null` behavior is unchanged. `Prisma.DbNull`,
`Prisma.JsonNull`, and `Prisma.AnyNull` keep their existing filter and
write semantics. The lossless JSON codec only handles JSON text after
the existing null-sentinel path has selected a JSON value boundary.

## Raw Queries

Raw queries returning database JSON columns use the same lossless JSON
materializer as model reads. Numeric tokens inside those JSON values are
returned as `LosslessNumber`.

Raw queries that cast JSON to text, such as a PostgreSQL
`jsonb_column::text` expression, return plain strings. Prisma does not
reinterpret those text results as JSON values.

## Provider Limits

Prisma can preserve JSON numeric tokens only when the database and
adapter still provide Prisma with JSON text or an equivalent
JSON-preserving value boundary.

Known limits:

- PostgreSQL `jsonb` and CockroachDB JSONB may canonicalize JSON before
  Prisma reads it. Prisma preserves the canonical numeric token text it
  receives, not formatting that the database has already discarded.
- SQLite-family adapters preserve Prisma-written JSON values because
  Prisma writes JSON parameters as strings. Existing rows written by
  SQL functions or other clients may already have provider-specific
  representation changes that Prisma cannot reverse.
- D1 can return root JSON scalar numbers as JavaScript numbers before
  Prisma receives them. Once the adapter has already materialized a
  number as a JavaScript `number`, the original token is unavailable.
- SQL Server is not covered by the SQL adapter JSON text path used for
  this fork's lossless JSON work.

## Downstream Integration

Application repositories should keep Prisma-specific JSON utility types
behind repository or storage adapters. This fork makes the storage layer
safer for persisted JSON, but domain models and third-party canonical
payload contracts should not expose Prisma JSON implementation details
unless that is an explicit application contract.

## Database Time: Transaction Time and Statement Time

Two values stand for a time taken by the database server, never by the
client. Both are PostgreSQL only.

- `Prisma.transactionTime()` is the transaction's time, PostgreSQL
  `now()`: fixed when the transaction starts, the same for every
  statement of the transaction, and the time `@default(now())` and
  `@updatedAt` write.
- `Prisma.statementTime()` is the statement's time: PostgreSQL
  `clock_timestamp()` read once when the statement executes, the same
  instant for every row and every comparison of the statement.

`statementTime()` is not PostgreSQL's `statement_timestamp()`. That is
the time the server received the statement, and a row committed after
it can still be visible to the statement, so the row would look written
after the statement's time. The clock read when the statement executes
is later than the commit of every row the statement can see.

`plusSeconds(n)` and `minusSeconds(n)` shift either value by a finite
number or `Decimal` of seconds, bound as a query parameter. The value
type is `Prisma.DatabaseTime`.

```ts
await prisma.token.create({
  data: { issuedAt: Prisma.statementTime(), expiresAt: Prisma.statementTime().plusSeconds(900), doc: {} },
})

await prisma.token.findMany({
  where: { issuedAt: { lte: Prisma.statementTime() }, expiresAt: { gt: Prisma.statementTime() } },
})

await prisma.token.updateMany({
  where: { id },
  data: { revokedAt: Prisma.transactionTime() },
})

await prisma.token.findMany({
  where: { doc: { path: ['grant', 'until'], gt: Prisma.statementTime() } },
})
```

- Accepted where a single `DateTime` value is: filters `equals`, `not`,
  `lt`, `lte`, `gt`, `gte` (also in relation filters and `having`), and
  `DateTime` values in create, createMany, update, updateMany and upsert
  data, nested writes included. Not accepted in `in`/`notIn`, list
  fields, `set` operations, `Json` data, primary-identifier fields, or
  `@db.Time`/`@db.Timetz` fields.
- `timestamptz` columns get the time itself; Prisma's default
  `timestamp(3)` columns (UTC wall-clock time without a time zone) get
  it `AT TIME ZONE 'UTC'`, the offset applied first. Writing to
  `timestamp(3)` rounds to milliseconds, like a column `DEFAULT` on the
  same type; a stamp compared with a later time at microsecond precision
  is safest in a `@db.Timestamptz(6)` column.
- Json paths: the value at `path` is read as text and cast to
  `timestamptz`. A string without a UTC offset is read in the session's
  `TimeZone`; a value that is not a timestamp makes the statement fail
  with PostgreSQL's cast error (it is not treated as false). A missing
  path gives `NULL` and simply does not match. A Json comparison without
  `path` is refused.
- SQLite, MySQL, SQL Server and CockroachDB refuse both values when the
  query is built.
- One statement time per SQL statement: a statement that reads it
  defines
  `WITH "__prisma_clock" AS (SELECT clock_timestamp() AS "statement_timestamp")`
  and every statement time in it reads that value, so all rows an
  `updateMany` stamps get the same time and a filter on it can use an
  index on the column. An operation that runs several statements (an
  upsert, nested writes, a `createMany` split into batches) reads it once
  per statement. The transaction time needs no CTE.

### Database Time in Raw SQL

Both values can be values of a `Prisma.sql` template and of the tagged
`$queryRaw` / `$executeRaw`, on PostgreSQL. They are rendered into the
SQL text, never bound from the client; only an offset is bound.

```ts
const ranked = await prisma.$queryRaw`
  SELECT "id", RANK() OVER (ORDER BY "issuedAt") AS "rank" FROM "Token"
  WHERE "expiresAt" > ${Prisma.statementTime()}`

await prisma.$executeRaw`
  UPDATE "Token" SET "revokedAt" = ${Prisma.transactionTime()} WHERE "id" = ${id}`
```

- `transactionTime()` renders `now()` (with an offset,
  `(now() + make_interval(secs => $n))`).
- `statementTime()` renders the same read of the `__prisma_clock` CTE
  as the ORM's queries, and the client adds the CTE to the statement:
  as a `WITH` prefix when the SQL starts with `SELECT`, `INSERT`,
  `UPDATE`, `DELETE`, `MERGE`, `VALUES` or `(`, or as the first entry of
  a leading `WITH` / `WITH RECURSIVE`. Any other start (`EXPLAIN`, DDL,
  a leading comment) is refused, as is SQL that uses the name
  `__prisma_clock` itself.
- The values are `timestamptz`; compare them with a `timestamp` column
  as `${Prisma.statementTime()} AT TIME ZONE 'UTC'` yourself.
- `$queryRawUnsafe` / `$executeRawUnsafe`, typed SQL
  (`$queryRawTyped`), a database time inside an array or object value,
  and providers other than PostgreSQL refuse them.

## Pagination and `distinct` in SQL

On PostgreSQL the fork pages nested to-many reads and applies `distinct`
in the database instead of fetching every row and filtering in the
client:

- Nested `take`, `skip` and `cursor` on one-to-many relations are
  applied per parent with a `ROW_NUMBER()` window, so only each
  parent's page leaves the database.
- `distinct` runs as `DISTINCT ON` below the same window, at top level
  and nested, with any `orderBy`, `cursor`, `skip` and `take`. The
  `nativeDistinct` preview feature no longer changes anything on
  PostgreSQL. Under `relationLoadStrategy: 'join'`, a `distinct` whose
  `orderBy` does not start with the distinct fields makes the whole
  query use the `query` strategy.
- Results are the rows Prisma's in-memory processing keeps (the cursor
  condition, then the first row per distinct key, then the cursor
  position, `skip` and `take`), with the primary key appended as the
  final tiebreak, so rows with equal sort keys always come back in the
  same order.
- Still processed in the client: `distinct` on `@db.Json` or `@db.Xml`
  fields (PostgreSQL cannot compare them) and nested reads through
  implicit many-to-many relations. Other providers are unchanged.

## Relation Load Strategy Default and Strict Joins

With the `relationJoins` preview feature, the client generator block can
set the strategy of queries that do not choose one, and make an explicit
`relationLoadStrategy: 'join'` a guarantee:

```prisma
generator client {
  provider                   = "prisma-client"
  previewFeatures            = ["relationJoins"]
  relationLoadStrategy       = "query"
  strictRelationLoadStrategy = true
}
```

- `relationLoadStrategy` (`"query"` or `"join"`): the strategy of a query
  without a `relationLoadStrategy` argument. Without the setting the
  default stays `join`, as in stock Prisma. A per-query argument always
  wins.
- `strictRelationLoadStrategy` (default `false`): an explicit
  `relationLoadStrategy: 'join'` runs as one SQL statement without an
  in-memory step, or fails with an input error before any statement is
  sent. The error names the reason and the relation path: a `cursor`
  anywhere in the query, or a `distinct` that cannot be a `DISTINCT ON`
  (an `orderBy` that does not start with the distinct fields, a
  `@db.Json` or `@db.Xml` field, an implicit many-to-many relation). A
  negative `take` is allowed. For writes with `include`, the guarantee
  covers the read-back statement. Queries without an explicit `join` keep
  falling back to the `query` strategy.
- Both settings are validated by `prisma validate` and `prisma generate`:
  other values, either setting without `relationJoins` in the same block,
  or two client generators that disagree are errors. The schema engine
  ignores them, so migrations are unaffected.
- A `distinct` on a `@db.Json` or `@db.Xml` field is never sent as
  `DISTINCT ON` (PostgreSQL cannot compare those types); it is
  de-duplicated in the client, under both strategies.

## Single-Transaction `migrate deploy`

```sh
prisma-lossless migrate deploy --single-transaction
```

Without the flag, `migrate deploy` behaves as in upstream Prisma: each
migration statement commits on its own, so a failure can leave earlier
migrations applied. With the flag, all pending migrations and their
`_prisma_migrations` history rows run in one PostgreSQL transaction:
either every pending migration is applied, or none is.

- PostgreSQL only. Other providers, CockroachDB included, are refused
  before anything runs.
- Before any write, the pending migration scripts are scanned. A script
  is refused, naming the migration and statement, if it controls
  transactions itself (`START TRANSACTION`, `END`, `ABORT`, `ROLLBACK`,
  `PREPARE TRANSACTION`, `COMMIT PREPARED`, `ROLLBACK PREPARED`, or an
  unmatched or nested `BEGIN`/`COMMIT`) or contains a statement
  PostgreSQL cannot run inside a transaction (`CREATE INDEX
CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `REINDEX ... CONCURRENTLY`,
  `VACUUM`, `CREATE DATABASE`, `ALTER SYSTEM`). An exact `BEGIN; ...
COMMIT;` wrapper around a script is allowed and removed.
- A value added to an existing enum with `ALTER TYPE ... ADD VALUE`
  cannot be used later in the same transaction (PostgreSQL error
  `55P04`; nothing is applied). If the enum type itself is created by
  a migration in the same deploy, values added to it can be used.
- Locks are held until the final commit, so long deployments block
  other sessions. A concurrent deploy waits 10 seconds for the
  migration lock, then fails.
- The stored checksum is that of the original migration file.
- The flag needs a fork schema engine that reports the
  `applyMigrations.singleTransaction` capability; an older engine fails
  with an error instead of applying migrations one by one.

## Transaction Access Mode and Deferrability

Interactive and batch `$transaction` calls accept two options besides
`isolationLevel`, `maxWait` and `timeout`:

```ts
await prisma.$transaction(
  async (tx) => {
    // read-only work
  },
  {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    accessMode: Prisma.TransactionAccessMode.ReadOnly,
    deferrable: true,
  },
)

await prisma.$transaction([prisma.record.findMany(), prisma.record.count()], {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  accessMode: Prisma.TransactionAccessMode.ReadOnly,
})
```

- `accessMode` is `ReadWrite` or `ReadOnly`; when unset, the database
  default applies (read-write). `deferrable` is a boolean.
- With `@prisma-lossless/adapter-pg`, the whole mode goes into the
  transaction's single `BEGIN`, for example
  `BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE`. Without
  options it sends a plain `BEGIN`. No `SET TRANSACTION` is sent.
- A write inside a `ReadOnly` transaction fails with PostgreSQL error
  `25006` (`cannot execute INSERT in a read-only transaction`).
- `deferrable: true` is accepted only together with an explicit
  `Serializable` isolation level and `ReadOnly` access mode, which is
  the only combination where PostgreSQL honors it. Any other
  combination is rejected with `P2028` (`Invalid transaction mode`)
  before a connection is used.
- Other driver adapters reject `ReadOnly` and `deferrable: true` with
  `P2023` instead of ignoring them; `ReadWrite` and `deferrable: false`
  are the defaults and are accepted everywhere.
- Both options are per call only: the `PrismaClient` constructor's
  `transactionOptions` rejects them, a nested `$transaction` (which
  reuses the outer transaction) rejects them, and the Accelerate path
  rejects them.
- A batch `$transaction` that sets either option always runs in a
  transaction, even when Prisma would otherwise run its single query
  without one.

## PostgreSQL Extensions (Batch H)

PostgreSQL-only additions. Other providers do not offer the new inputs
(the client types and the query validation refuse them), and the new
schema arguments are schema validation errors there.

### `migrate deploy --to`

```sh
prisma-lossless migrate deploy --to 20261201120000_add_orders
```

Applies the pending migrations up to and including the named one, in
order, and stops. A name that is not in the migrations directory is
refused before anything is applied, listing the available names. It
combines with `--single-transaction`.

### Database Time as a Value

`prisma.$transactionTime()` returns the transaction's time, PostgreSQL
`now()` (the time of `Prisma.transactionTime()` and of
`DEFAULT CURRENT_TIMESTAMP` in the same transaction).
`prisma.$statementTime()` returns `clock_timestamp()` read when its own
statement executes (the time of `Prisma.statementTime()`). Both return a
`Date` and are refused on other providers.

### `@default(now())` and `@updatedAt` by the Database

On PostgreSQL, `@default(now())` and `@updatedAt` are filled by the
database with its transaction time `now()`, never with the client's
clock: `timestamptz` columns get `now()`, Prisma's default
`timestamp(3)` columns `now() AT TIME ZONE 'UTC'` (rounded to the
millisecond by the column). Every row and every statement of one
transaction gets the same instant, so `createdAt` and `updatedAt` of a
created row are equal. Other providers keep the client-generated value.

### Json Object and Key Filters

```ts
await prisma.doc.findMany({ where: { meta: { object_contains: { kind: 'a' } } } })
await prisma.doc.findMany({ where: { meta: { path: ['grant'], has_key: 'until' } } })
await prisma.doc.findMany({ where: { meta: { has_no_key: 'grant' } } })
```

- `object_contains`: the target (the field, or the value at `path`) is
  a JSON object containing the given object (`@>`).
- `has_key` / `has_no_key`: the target is an object with / without the
  key (`?`). They never match array elements or strings.
- A target that is not an object (or SQL `NULL`) matches none of them;
  `NOT` inverts them like the other Json filters.
- They need `jsonb` (Prisma's PostgreSQL `Json`); a `@db.Json` column
  fails in PostgreSQL.

### Substring Filter over JSON Array Elements

```ts
await prisma.doc.findMany({
  where: { meta: { path: ['tags'], array_element_contains: 'alph', mode: 'insensitive' } },
})
```

Matches rows whose target is an array with an element whose text
(`jsonb_array_elements_text`: strings unquoted, other values as JSON
text) contains the string; `mode: 'insensitive'` uses `ILIKE`. As with
`string_contains`, `%` and `_` in the input are not escaped. A target
that is not an array never matches and never fails the statement.

### `groupBy` over a Truncated `DateTime`

```ts
await prisma.event.groupBy({
  by: ['at', 'kind'],
  truncate: { at: 'day' },
  _sum: { amount: true },
  orderBy: { at: 'asc' },
})
```

Units: `second`, `minute`, `hour`, `day`, `week`, `month`, `quarter`,
`year`. A truncated field must be in `by`; it is selected and grouped as
`date_trunc(unit, column)`, in UTC for `timestamptz` columns, and
returned under its own name as the bucket start. `orderBy` on it sorts
by the bucket. `having` on a truncated field is refused (filter it in
`where`).

### `orderBy` and Cursor on a JSON Path

```ts
await prisma.item.findMany({
  orderBy: [{ meta: { path: ['rank'], sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
  cursor: { id: 42 },
  take: 20,
})
```

Orders by the `jsonb` value at the path (`col #> path`): numbers
numerically, strings by collation, and across types PostgreSQL's
`jsonb` order. A missing path is `NULL`. Cursor paging compares the same
expression; add a unique field (as above) for a stable order.

### `findUnique` on a `NULLS NOT DISTINCT` Unique

```prisma
model Slot {
  id     Int     @id
  tenant Int
  key    String?

  @@unique([tenant, key], nullsNotDistinct: true)
}
```

```ts
await prisma.slot.findUnique({ where: { tenant_key: { tenant: 1, key: null } } })
```

- Migrations create `CREATE UNIQUE INDEX ... NULLS NOT DISTINCT`
  (PostgreSQL 15 or later): at most one row per value, `NULL`
  included. Changing the argument recreates the index; introspection
  renders it back.
- The optional members of such a unique (also a single-field
  `@@unique([key], nullsNotDistinct: true)`) accept `null` in
  `findUnique`, `upsert`, `update`, `delete`, `connect` and `cursor`;
  a `null` member is matched with `IS NULL`.
- Only `@@unique` takes the argument; it is refused on `@@index`, on
  views and off PostgreSQL. A plain unique still refuses `null`.

### `CHECK` Constraints in the Schema

```prisma
model Order {
  id     Int    @id
  amount Int
  status String

  @@check(raw("amount > 0"), map: "Order_amount_check")
  @@check(raw("status IN ('open', 'closed')"), map: "Order_status_check", notValid: true)
}
```

- `raw()` holds the SQL boolean expression; `map` names the constraint
  and is required. Any number per model, over any columns. PostgreSQL
  only; refused on views.
- Migrations add `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)` (with
  `NOT VALID` for `notValid: true`: existing rows are not checked) and
  a comment `prisma:check <expression>` on the constraint. Do not edit
  or remove that comment: it marks the constraint as managed and holds
  the expression as written, which is what the next diff compares
  (PostgreSQL rewrites the expression it stores).
- A changed expression recreates the constraint; removing `notValid`
  runs `VALIDATE CONSTRAINT`; removing the `@@check` drops it. A
  migration that drops or recreates a column re-adds the table's
  checks after the column change.
- Checks without the comment (written by hand in a migration) are left
  alone. Declaring one by name in a `@@check` recreates it once as
  managed: without `notValid` that scans the table under an exclusive
  lock.
- Introspection renders managed checks as `@@check`; other checks keep
  the warning comment on the model.

### `groupBy` over the Elements of a JSON Array

```ts
await prisma.order.groupBy({
  by: ['tags'],
  unnest: { tags: true },
  _count: { _all: true },
  orderBy: { tags: 'asc' },
})
// [{ tags: 'x', _count: { _all: 2 } }, { tags: 'y', _count: { _all: 1 } }, ...]
```

`unnest` groups by each element of a `Json` field's array: the result
has one row per distinct element across the rows (with the other `by`
fields), the field holding the element as a JSON value. Elements are
compared and ordered as `jsonb` (strings before numbers). A row whose
field is not an array contributes nothing. The field must be in `by`;
at most one field; `having` on it is refused; other aggregates are over
the element rows.

#### The Strings at a JSON Path, in Byte Order

```ts
await prisma.tagged.groupBy({
  by: ['doc'],
  unnest: { doc: { path: ['tags'], where: { startsWith: 'a', gt: cursor } } },
  orderBy: { doc: 'asc' },
  take: 100,
})
// [{ doc: 'a1' }, { doc: 'a2' }, ...]: doc is a string
```

- The array at `path` (`[]`: the field itself) is unnested; the group
  key is the text of each element, typed `string`. An element that is
  not a JSON string (a number, boolean, object, array or JSON null)
  fails the statement with an error naming the field, the path and the
  element: it is never converted to text.
- `where.startsWith` keeps the elements with that prefix; `where.gt`
  those after the given string in byte order (`COLLATE "C"`), the same
  order as `orderBy: { doc: 'asc' }`, so a `gt` cursor with `take`
  pages through every element once. Descending order is refused.
- A row whose path is absent, null or not an array contributes
  nothing. `by` alone returns the distinct strings; the row `where`,
  `take`, `skip` and aggregates work as in any `groupBy`.

### Aggregates over JSON Array Elements

```ts
await prisma.order.aggregate({
  elementPath: { lines: ['amount'] },
  _elementCount: { lines: true },
  _elementSum: { lines: true },
})
// { _elementCount: { lines: 4 }, _elementSum: { lines: Decimal('12345678901234567890.423456789') } }
```

- `_elementCount`: the number of elements of the field's arrays, summed
  over the rows (`0` without rows).
- `_elementSum`: the exact sum (`numeric`, read as `Decimal`) of the
  elements, or with `elementPath` of the value at that path inside
  each element, summed over the rows (`null` without values). Numbers
  and numeric strings are summed; a missing path is skipped; any other
  value fails the query with PostgreSQL's cast error.
- They do not multiply rows: `_count` and the other aggregates of the
  same query are unchanged. Available in `aggregate` and `groupBy`
  (per group). A row whose field is not an array contributes nothing.

### Metrics: Filtered Aggregates in One Statement

```ts
const { _metrics } = await prisma.attempt.aggregate({
  where: { scopeId: 's' },
  metrics: [
    { count: true },
    { count: true, where: { doc: { path: ['state'], equals: 'paid' } } },
    { sum: { field: 'doc', path: ['total'] } },
    {
      elementSum: {
        field: 'doc',
        arrayPath: ['lines'],
        valuePath: ['quantity'],
        elementWhere: { valuePath: ['source', 'item_id'], in: ['a', 'b'] },
      },
    },
  ],
  _metrics: true,
})
// _metrics: [bigint, bigint, Decimal | null, Decimal | null]
```

- `aggregate` only, PostgreSQL only. `metrics` and `_metrics: true` go
  together; `metrics` is not empty and cannot be combined with `take`,
  `skip`, `cursor` or `orderBy`.
- One `SELECT` over the rows of the call's `where`; each metric is
  `<aggregate> FILTER (WHERE <its where>)`. A metric's `where` is a
  `<Model>WhereInput`; its relation conditions become subqueries.
- `_metrics` is a tuple aligned with `metrics`, typed element by
  element from a literal list: `count` is a `bigint` (0 when no row
  matches), `sum` and `elementSum` are `Decimal | null` (null when no
  row or element contributes).
- `sum`: an `Int`, `BigInt` or `Decimal` field, or the scalar value at
  `path` of a `Json` field (`path` is required there). `Float` fields
  are not offered. Sums are `numeric`, never `float8`.
- `elementSum`: per row, the sum of the value at `valuePath` over the
  elements of the array at `arrayPath` (`[]`: the field itself), only
  the elements whose text at `elementWhere.valuePath` is in
  `elementWhere.in`; then summed over the rows. A value that is not an
  array contributes nothing; a missing key adds nothing.
- A JSON value that is neither a number nor a numeric string fails the
  statement with PostgreSQL's cast error: it is never skipped.

### `arraySome`: Rows by a Value Inside JSON Array Elements

```ts
await prisma.attempt.findMany({
  where: { doc: { arraySome: { arrayPath: ['lines'], valuePath: ['source', 'item_id'], in: ['a', 'b'] } } },
})
```

- PostgreSQL only. Matches rows whose array at `arrayPath` has an
  element whose text at `valuePath` is in `in` (not empty). A missing
  or non-array value, or a missing key, does not match.
- `arrayPath` replaces `path`: the two are refused together. Several
  `arraySome` conditions combine with `AND`.
- Under `NOT`, as `array_element_contains`: arrays without such an
  element match; values that are not arrays match neither.

### Keyset Paging and an OR as a Union of Index-Ordered Branches

```ts
const page = await prisma.attempt.findMany({
  where: { scopeId, OR: [{ aAt: { not: null } }, { aAt: null, bAt: { not: null } }] },
  orderBy: [{ _coalesce: { fields: ['aAt', 'bAt'], sort: 'asc' } }, { id: 'asc' }],
  keysetAfter: [lastAt, lastId], // [Date, string], typed from orderBy
  orStrategy: {
    union: [{ orderBy: [{ aAt: 'asc' }, { id: 'asc' }] }, { orderBy: [{ bAt: 'asc' }, { id: 'asc' }] }],
  },
  take: 50,
})
```

PostgreSQL only.

- `orderBy: { _coalesce: { fields, sort } }` sorts by `COALESCE(f1, f2, ..)`
  (fields of the model, one scalar type). Rows whose fields are all null
  are excluded. A `cursor` is refused with it: use `keysetAfter`.
- `keysetAfter` (root `findMany`): the orderBy key values of the last
  row seen, typed as a tuple from the call's `orderBy` (a `_coalesce`
  key has its fields' type). It adds `(k1, k2, ..) > (v1, v2, ..)` (`<`
  when the keys sort `desc`; all keys sort the same way). The keys are
  plain scalar fields or `_coalesce`. Refused with `cursor` or `skip`,
  and for a `DateTime` key with more than millisecond precision
  (`@db.Timestamptz(6)`, `@db.Timestamp` without a precision): a `Date`
  cannot carry it.
- `orStrategy: { union: [{ orderBy }, ..] }`: the root `where` holds one
  top-level `OR`; one entry per `OR` branch, in order. Each branch runs
  as `SELECT pk FROM t WHERE <other conditions> AND <its branch> AND
<its keyset> ORDER BY <its orderBy> LIMIT take`, so it can use its own
  (partial) index; the statement keeps its `where`, `orderBy`, `take`,
  `select` and `include`, filtered by `pk IN (<branch> UNION ALL ..)`.
  A row two branches return appears once. Each branch `orderBy` has as
  many keys as the root `orderBy`, sorting the same way. Requires a
  positive `take`; refused with `cursor`, `skip` and `distinct`.
- The caller guarantees that each branch's `orderBy` sorts that
  branch's rows exactly as the root `orderBy` does (above, branch A has
  `aAt` set, so `COALESCE(aAt, bAt) = aAt`; branch B has `aAt` null). It
  cannot be checked when the query is built; when it does not hold,
  rows can be missing or out of order.
