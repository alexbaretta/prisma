# Migrating From Stock Prisma

This fork uses lossless JSON handling for Prisma `Json` fields and
uses different npm package names so it can coexist with stock Prisma.

## Package Changes

Replace stock Prisma packages in your application:

```json
{
  "dependencies": {
    "@prisma-lossless/client": "7.10.1-lossless.4",
    "@prisma-lossless/adapter-pg": "7.10.1-lossless.4"
  },
  "devDependencies": {
    "@prisma-lossless/cli": "7.10.1-lossless.4"
  }
}
```

Remove these stock packages from direct application dependencies:

- `prisma`
- `@prisma/client`
- `@prisma/adapter-pg`

`@prisma-lossless/cli` rejects consumer projects that directly declare
`prisma` or `@prisma/*` packages in their dependency metadata. Remove
the stock packages before installing the lossless fork.

If the consumer uses pnpm 11, allow Prisma lifecycle scripts in the
consumer repository before running a normal install:

```yaml
allowBuilds:
  '@prisma-lossless/engines': true
  '@prisma-lossless/cli': true

onlyBuiltDependencies:
  - '@prisma-lossless/engines'
  - '@prisma-lossless/cli'
```

Use `7.10.1-lossless.4` or newer from the public npm registry with
normal package-manager commands:

```sh
pnpm add @prisma-lossless/client@7.10.1-lossless.4 \
  @prisma-lossless/adapter-pg@7.10.1-lossless.4
pnpm add -D @prisma-lossless/cli@7.10.1-lossless.4
```

## Breaking Changes for Fork Users

These changes affect projects already on an earlier lossless release.

### From the 7.8.0-based releases

- `@prisma-lossless/adapter-pg` (upstream Prisma 7.10.0, prisma#29587):
  a unique-constraint violation (PostgreSQL SQLSTATE `23505`) now
  reports the violated constraint as `constraint: { index: <name> }`
  whenever PostgreSQL names it, like foreign-key violations already
  did. `constraint: { fields }`, parsed from the error detail, remains
  only as the fallback when no constraint name is reported. Code that
  reads `constraint.fields` stops matching without an error: read
  `constraint.index` instead. The name tells apart unique indexes on
  the same columns, such as a full and a partial unique index.
- `compilerHooks` in `defineConfig` (`PrismaCompilerHook`, with
  `check({ schemaFiles, dmmf })` returning diagnostics) runs again
  from 7.10.1-lossless.5, in `prisma validate` and `prisma generate`
  with the 7.8.0 semantics. Releases 7.10.1-lossless.2 to .4 dropped
  the key without an error, so the hooks did not run there.

### From 7.10.1-lossless.4 and earlier

- `defineConfig` refuses keys it does not support and malformed values
  (for example a misspelled key or a hook without `check`) with
  "Invalid Prisma config passed to defineConfig()". Earlier releases
  dropped unknown keys silently.
- `@prisma-lossless/adapter-pg`: a query on a connection that
  node-postgres has lost ("Connection terminated unexpectedly", "Client
  has encountered a connection error and is not queryable") now fails
  with the driver adapter error `ConnectionClosed`: P1017 ("Server has
  closed the connection.") for model queries, and P2010 with
  `meta.driverAdapterError.cause.kind === 'ConnectionClosed'` for raw
  queries. Earlier releases rethrew pg's untyped error.

### From 7.10.1-lossless.2 and 7.10.1-lossless.3

- `Prisma.dbClock()` is removed. Use `Prisma.statementTime()` (the same
  per-statement `clock_timestamp()`) or `Prisma.transactionTime()`
  (`now()`, fixed when the transaction starts); see "Database Time" in
  `docs/lossless-json-fork.md`.
- On PostgreSQL, `@default(now())` and `@updatedAt` are filled by the
  database with its transaction time `now()` instead of the client's
  clock, so every row and statement of one transaction gets the same
  instant.

## Import Changes

Update runtime imports:

```ts
import { PrismaClient } from '@prisma-lossless/client'
import { PrismaPg } from '@prisma-lossless/adapter-pg'
```

Update Prisma config imports:

```ts
import { defineConfig } from '@prisma-lossless/cli/config'
```

Update CLI commands:

```sh
npx prisma-lossless generate
npx prisma-lossless migrate dev
npx prisma-lossless studio
```

## Regenerate

After changing dependencies and imports, reinstall and regenerate:

```sh
pnpm install --frozen-lockfile
pnpm exec prisma-lossless generate
```

Commit the resulting lockfile change so all environments resolve the
same lossless package versions.

## JSON Behavior Changes

Prisma `Json` fields now preserve JSON numeric tokens losslessly.
Large integers and precise decimal tokens read from JSON columns are
materialized as `Prisma.LosslessNumber` values instead of JavaScript
`number` values.

Code that assumes `typeof value === "number"` for JSON-field numbers
must be updated. Use `value.toString()` when you need the exact JSON
numeric token, or convert explicitly when precision loss is acceptable.

JavaScript `number` inputs remain accepted, but precision already lost
by user code cannot be recovered. Use `new Prisma.LosslessNumber(...)`
for JSON numbers that must be written without precision loss.

Raw SQL JSON parameters are covered by the same contract. Objects that
contain `Prisma.LosslessNumber` values may be passed directly through
`$queryRaw` and `$executeRaw` and cast to `jsonb`; no consumer-side
pre-stringification helper is required.
