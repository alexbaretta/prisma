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

## Database Clock

`Prisma.dbClock()` is the database server's clock when the statement
runs. On PostgreSQL it compiles to `clock_timestamp()`, never `now()`,
and it is never evaluated in the client. `plusSeconds(n)` and
`minusSeconds(n)` shift it by a finite number or `Decimal` of seconds,
bound as a query parameter.

```ts
await prisma.token.create({
  data: { expiresAt: Prisma.dbClock().plusSeconds(900), doc: {} },
})

await prisma.token.findMany({
  where: { expiresAt: { gt: Prisma.dbClock() } },
})

await prisma.token.findMany({
  where: { doc: { path: ['grant', 'until'], gt: Prisma.dbClock() } },
})
```

- Accepted where a single `DateTime` value is: filters `equals`, `not`,
  `lt`, `lte`, `gt`, `gte` (also in relation filters and `having`), and
  `DateTime` values in create, createMany, update, updateMany and upsert
  data, nested writes included. Not accepted in `in`/`notIn`, list
  fields, `set` operations, `Json` data, primary-identifier fields, or
  `@db.Time`/`@db.Timetz` fields.
- `timestamptz` columns get `clock_timestamp()`; Prisma's default
  `timestamp(3)` columns (UTC wall-clock time without a time zone) get
  `clock_timestamp() AT TIME ZONE 'UTC'`, the offset applied first.
  Writing to `timestamp(3)` rounds to milliseconds, like a column
  `DEFAULT` on the same type.
- Json paths: the value at `path` is read as text and cast to
  `timestamptz`. A string without a UTC offset is read in the session's
  `TimeZone`; a value that is not a timestamp makes the statement fail
  with PostgreSQL's cast error (it is not treated as false). A missing
  path gives `NULL` and simply does not match. A Json comparison without
  `path` is refused.
- PostgreSQL only: SQLite, MySQL, SQL Server and CockroachDB refuse the
  clock when the query is built.
- One instant per SQL statement: the statement defines
  `WITH "__prisma_clock" AS (SELECT clock_timestamp() AS "statement_timestamp")` and
  every clock in it reads that value, so all rows an `updateMany` stamps
  get the same time and a filter on the clock can use an index on the
  column. An operation that runs several statements (an upsert, nested
  writes, a `createMany` split into batches) reads the clock once per
  statement.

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
