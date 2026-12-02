# PAAPI Features A–D: Read-back

Status: APPROVED by the user on 2026-11-28 (U1 npm packages, U2
toolchain install, U3 plan). Six PAAPI corrections received during
approval are folded into section 7 (marked "PAAPI correction"). Requested by the
"PAAPI changes review" session (spec received 2026-11-26). The user
directed this work onto branch `target-7.10.1-lossless` (both repos).
Approval of the features themselves must come from the user in this
session; a relayed approval is not sufficient.

Repos and pins:

- `prisma` fork: branch `target-7.10.1-lossless`, `7.10.1-lossless.1`.
- `prisma-engines`: branch `target-7.10.1-lossless` at `d1b3f377`.

Evidence below was gathered by reading code at those commits. "Verified"
means read in source; "inferred" means reasoned from source, not run.

## 0. Prerequisite: the fork does not build its own engines (verified)

Every feature below changes Rust code, but today the fork consumes stock
engine artifacts:

- Query compiler: stock npm `@prisma/query-compiler-wasm`
  `8.1.0-1.d1b3f377…` (one fork manifest depends on it).
- Schema engine (used by `migrate deploy`): the native binary, downloaded
  by `fetch-engine` from `https://binaries.prisma.sh` (or
  `PRISMA_ENGINES_MIRROR`) by engines hash. `Migrate.setup` always uses
  `SchemaEngineCLI` (native binary), never the wasm schema engine.

So A, B and C require building `query-compiler-wasm` from the forked
`prisma-engines` and shipping it (e.g. as
`@prisma-lossless/query-compiler-wasm`), and D requires building
`schema-engine` binaries for every supported platform and hosting them
(a mirror plus a fork engines hash), or a different delivery for D. This
is release engineering the spec does not mention; it needs its own
decision and tasklets before any feature lands.

## 1. Features restated

### A. Database clock as a query value

A new client value means "the database server's clock at statement
execution". On PostgreSQL it compiles to `clock_timestamp()`, never
`now()`/`CURRENT_TIMESTAMP`, and is never evaluated or cached in the
client. An offset form adds a bound number of seconds.

Accepted positions:

- DateTime scalar filters `equals`, `not`, `lt`, `lte`, `gt`, `gte`,
  including inside `AND`/`OR`/`NOT` and relation filters, in every read
  and bulk operation that takes `where`.
- DateTime field values in `data` of every create/update/upsert form,
  including nested writes.
- Json path filters with `lt`/`lte`/`gt`/`gte`: the value at `path` is
  read as text, cast to `timestamptz`, and compared; a non-string or
  unparsable value makes the statement fail with PostgreSQL's cast error.

Out of scope: general SQL expressions, column-to-column comparisons
across relations, MySQL. Not accepted in `in`/`notIn`, in non-DateTime
fields, or as a Json field value in `data` (see 4).

### B. Nested take/skip/cursor in SQL

For a to-many `include`/`select` under a parent query that can return
several rows, `take`, `skip` and `cursor` are applied per parent in SQL,
so the client never receives child rows it discards. Results per parent
equal today's (see 4 on ties). Applies at any depth, for relation load
strategies "query" and "join".

Verified current state: under "query", any parent that is not unique
forces in-memory pagination (`in_memory_processing.rs:35-52`); the child
SQL is `WHERE "authorId" IN (...)` with no per-parent limit. Under
"join", nested `take`/`skip` are already `LIMIT`/`OFFSET` inside each
`LEFT JOIN LATERAL`, but any cursor makes the whole query fall back to
"query" (`read/utils.rs:273,303-309`).

Out of scope: providers other than PostgreSQL (their in-memory path
stays); top-level pagination (already SQL).

### C. Distinct in SQL by default

On PostgreSQL, `distinct` runs in SQL without the `nativeDistinct`
preview feature, at top level and nested, with results equal to today's.
Verified current state: with the flag, it is native only when `orderBy`
is empty (`query_arguments.rs:185-195`); otherwise it runs in memory,
first row in SQL order wins, then pagination. Nested distinct is native
only under the "join" strategy with a compatible `orderBy`.

Out of scope: other providers.

### D. Single-transaction `migrate deploy`

An opt-in flag makes `migrate deploy` apply every pending migration and
its `_prisma_migrations` row in one transaction, under the existing
advisory lock: all commit or none. On error everything rolls back, the
command exits non-zero naming the migration and statement, and no failed
history row is left. Before starting, pending scripts containing
statements PostgreSQL cannot run in a transaction block (or their own
transaction control) are refused, applying nothing. PostgreSQL only;
other providers reject the flag. Without the flag, behavior is unchanged.

Verified current state: today each statement runs as its own
`simple_query` and autocommits (`native/mod.rs:150-233`); there is no
per-migration transaction. History rows are written on the same
connection (`sql_migration_persistence.rs`). The lock is a session-level
`pg_advisory_lock(72707369)` acquired with a 10 s timeout and released
when the engine process ends.

## 2. Expected SQL

Approximate; quoting, aliases, selected columns and `OFFSET` placement
follow the compiler. Path elements are bound parameters today, not a
`'{a,b}'` literal.

A1 (writes, then read):

```sql
INSERT INTO "public"."Token" ("expiresAt","doc")
VALUES (clock_timestamp() + make_interval(secs => $1), $2)
RETURNING "id","issuedAt","expiresAt","doc"
-- $1 = -60 / 60 / 3600 (signed seconds), $2 = '{}'

SELECT "t"."id","t"."issuedAt","t"."expiresAt","t"."doc"
FROM "public"."Token" AS "t"
WHERE "t"."expiresAt" > clock_timestamp()
```

A4:

```sql
SELECT ... FROM "public"."Token" AS "t"
WHERE (("t"."doc" #>> ARRAY[$1,$2]::text[])::timestamptz)
      > clock_timestamp()
-- $1 = 'grant', $2 = 'until'; no JSONB_TYPEOF guard
```

B1 (query strategy; child query for the loaded authors):

```sql
SELECT "w"."id","w"."authorId","w"."title","w"."createdAt"
FROM (
  SELECT "p"."id","p"."authorId","p"."title","p"."createdAt",
         ROW_NUMBER() OVER (PARTITION BY "p"."authorId"
                            ORDER BY "p"."createdAt" DESC,
                                     "p"."id" ASC) AS "__prisma_rn"
  FROM "public"."Post" AS "p"
  WHERE "p"."authorId" IN ($1,$2,$3)
) AS "w"
WHERE "w"."__prisma_rn" > $4 AND "w"."__prisma_rn" <= $5
ORDER BY "w"."authorId", "w"."__prisma_rn"
-- $4 = skip (0), $5 = skip + take (1)
```

C2:

```sql
SELECT "d"."id","d"."authorId","d"."title","d"."createdAt"
FROM (
  SELECT DISTINCT ON ("p"."authorId")
         "p"."id","p"."authorId","p"."title","p"."createdAt"
  FROM "public"."Post" AS "p"
  ORDER BY "p"."authorId" ASC, "p"."title" ASC, "p"."id" ASC
) AS "d"
ORDER BY "d"."title" ASC, "d"."id" ASC
LIMIT $1 OFFSET $2
```

D2 with the flag (001 and 002 valid, 003 fails):

```text
SELECT pg_advisory_lock(72707369)        -- session lock, held to the end
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (...)   -- if missing
SELECT ... FROM "_prisma_migrations"     -- list history
-- pre-scan of 001..003 for non-transactional statements: passes
BEGIN
INSERT INTO "_prisma_migrations" (id, checksum, started_at,
  migration_name, ...) VALUES (...)      -- 001
<001 statements, each a simple_query>
UPDATE "_prisma_migrations" SET applied_steps_count = ... WHERE id = $1
UPDATE "_prisma_migrations" SET finished_at = $1 WHERE id = $2
...same for 002...
INSERT INTO "_prisma_migrations" (...)   -- 003
<003 statement>                          -- ERROR
ROLLBACK                                 -- no record_failed_step
-- exit non-zero naming 003 and the statement; process exit releases lock
```

Afterwards: no `Author`/`Post` tables and no history rows. The empty
`_prisma_migrations` table remains if this run created it; it is
bookkeeping, not schema from the migrations (alternative: create it
inside the transaction so it rolls back too).

## 3. Proposed public API names

- `Prisma.dbClock()` returns an immutable `DbClock` value.
- `DbClock#plusSeconds(n)` and `DbClock#minusSeconds(n)` return new
  `DbClock` values; `n` is a finite `number` or a `Decimal`. Both compile
  to `clock_timestamp() + make_interval(secs => $n)` with a signed bound
  `n`; non-finite values are rejected in the client.
- JSON protocol tag: `{ "$type": "DbClock", "value": { "offsetSeconds":
"<decimal string>" } }`.
- `prisma-lossless migrate deploy --single-transaction`.

## 4. Ambiguities, conflicts and test concerns

Distribution:

1. Section 0: building and shipping fork engine artifacts is required and
   unscoped.

Feature A:

2. Default `DateTime` on PostgreSQL is `timestamp(3)` without time zone,
   holding UTC wall-clock values. A bare `clock_timestamp()` compared
   with or written to such a column converts through the session
   `TimeZone`. Proposal: emit `(clock_timestamp() AT TIME ZONE 'UTC')`
   for `timestamp` columns and bare `clock_timestamp()` for `timestamptz`
   columns. The spec's schema uses `Timestamptz(6)`, so its tests do not
   exercise this; add a test on a default `timestamp(3)` column.
3. Writing to `timestamp(3)` rounds microseconds, so a stamp can be up to
   0.5 ms ahead of the clock that produced it.
4. A5 cannot tell `clock_timestamp()` from `now()`: in T1 the new row is
   invisible because of the snapshot either way, and in a fresh
   transaction `now()` is also after the commit. Proposed extra test A7:
   in one interactive transaction, create a token with
   `expiresAt: dbClock()`, run `SELECT pg_sleep(0.2)`, then count
   `expiresAt < dbClock()`. That gives 1 with `clock_timestamp()` and 0
   with `now()`.
5. A4: rows where the path is missing give `NULL` and are simply not
   matched, which is not an error. Whether the cast error fires depends
   on the plan reaching the bad row; with only the A4 rows it is
   deterministic.
6. Typing: appending `DbClock` to the TS `DateTime` input type would also
   admit it in `in`/`notIn` lists and `set` positions. Narrower generated
   types are needed for the listed operators only; Json `gt`/`lt` need a
   special case. A6 (`doc: dbClock()`) should fail to type-check, because
   `DbClock` has function-valued members and `InputJsonValue` does not
   admit those. Rust must also reject the tag in Json `data`.
7. Spoofing: user JSON containing `"$type": "DbClock"` in Json positions
   must never be read as the clock. Only values the serializer produced
   from a `DbClock` instance may carry the tag, and the engine accepts it
   only in DateTime and Json-filter positions.
8. Plan cache: the offset must be parameterized, or every distinct offset
   creates a new cached plan.
9. A clock value used in a unique or id field (e.g. an upsert key) could
   be echoed back from the input instead of being read from the
   database. Reject the clock in id and unique-selector positions.
10. SQLite: the compiler cannot see the adapter's DateTime storage format
    (ISO text by default, or epoch milliseconds).
    `strftime('%Y-%m-%dT%H:%M:%f+00:00','now')` is millisecond precision
    and fixed per statement, so it is not `clock_timestamp()` semantics.
    Proposal: reject on SQLite at query build time with a clear error.

Feature B:

11. Ties: today, with a user `orderBy`, no primary-key tiebreak is added
    (`finalize_arguments` adds one only when `orderBy` is empty). Rows
    with tied sort keys therefore come back in whatever order Postgres
    returns, and "same results as today" is not defined for ties.
    Proposal: always append the primary key inside the window and in the
    outer `ORDER BY`. The spec's seeds use distinct `createdAt`, so B1–B4
    are unaffected.
12. Cursor per parent today: the cursor `WHERE` is applied in SQL, then
    in memory each parent's list is sliced from the cursor row, and
    parents that lack it get `[]`. The SQL version keeps that `WHERE` and
    adds `MAX(CASE WHEN pk = $c THEN 1 END) OVER (PARTITION BY fk)` to
    drop parents without the cursor row. With the primary-key tiebreak,
    the cursor row is `rn = 1`. Without the tiebreak, B3 is exact only
    because the seed's `createdAt` values are distinct.
13. Negative take: the window uses the reversed order, and the outer
    `ORDER BY` restores the requested order, so no client-side reversal
    is needed.
14. Many-to-many: the spec's schema has no m2m relation. Is implicit m2m
    in scope? If so, the partition key is the join-table column, and
    tests need adding.
15. B5's premise is wrong. Today findUnique limits nested take in SQL,
    but findFirst does not: it is a list query with `LIMIT 1`, so its
    nested take runs in memory (inferred from code, no snapshot). For
    findFirst this would be new behavior. Proposal: B5 asserts SQL
    limiting for both findFirst and findUnique.
16. B2 compares against "unmodified 7.10.1". Proposal: compare against
    results computed from the deterministic seed inside the test, and
    keep an optional run against stock `@prisma/client@7.10.1` as a
    one-off check, not a CI test.
17. Row counts: assert through a counting wrapper around the driver
    adapter (`queryRaw` row totals per test), not through logs.
18. Child `orderBy` on relation fields or `_count` must stay inside the
    inner query. Each form needs a test.

Feature C:

19. "No in-memory distinct remains for PostgreSQL" covers relation-field
    and `_count` `orderBy`, and `distinct` combined with `cursor`. Each
    needs SQL support and a test. Top-level `distinct` with `cursor` also
    needs its current order of operations checked before porting.
20. Nested distinct (C3): proposal is
    `ROW_NUMBER() OVER (PARTITION BY fk, <distinct cols> ORDER BY <user
order, pk>) = 1`, then B's pagination window. This avoids `DISTINCT
ON`'s rule that `ORDER BY` must start with the distinct columns. Top
    level keeps `DISTINCT ON` as specified (C1 asserts it).
21. Ties, same as point 11. Today the first row in SQL order wins, which
    is non-deterministic for tied keys.

Feature D:

22. Conflict with stock migrations: Prisma's own generated
    enum-alteration migrations contain `BEGIN` ... `COMMIT`
    (`postgres/renderer.rs:935,1040`), so a literal refusal rule rejects
    them. Executing them inside the outer transaction is worse: the inner
    `COMMIT` would silently commit everything so far. Options:
    - (a) refuse them, as the spec literally says;
    - (b) recognise only the exact generated wrapper (`BEGIN` as the
      first and `COMMIT` as the last statement of a block) and drop it;
      refuse any other transaction control.

    I recommend (b). This is the user's decision.

23. D6 conflicts with the lock timeout. The advisory lock is taken with a
    10 s timeout, so the second deploy waits at most 10 s and then fails
    with a lock-timeout error; it doesn't wait for the first to finish.
    D6 holds only while the first run finishes within 10 s. Proposals:
    keep the timeout and document it, or make it configurable.
24. The refusal list must also cover `START TRANSACTION`, `END`, `ABORT`,
    `COMMIT/ROLLBACK PREPARED` and `PREPARE TRANSACTION`, and the scanner
    must skip comments and quoted or dollar-quoted text. sqlparser may
    not parse `VACUUM`, `REINDEX CONCURRENTLY` or `ALTER SYSTEM`, so the
    scan has to fail closed: a lexical scan for leading keywords in each
    statement.
25. On error, do not call the failed-step update, because inside an
    aborted transaction it fails with 25P02 and hides the real error. The
    error must say that nothing was applied.
26. One long transaction holds DDL locks for the whole run, and no
    `statement_timeout` is set. This is a documentation point.
27. Reject the flag for CockroachDB, which has no advisory lock and
    different DDL transaction rules, and for MySQL, SQLite and SQL
    Server.
28. An old or stock schema-engine binary would silently ignore the new
    JSON-RPC field. The TS side must check that the engine is the fork
    build and fail fast otherwise.

## 5. Rust versus TypeScript

| Area         | prisma-engines (Rust)                                                                                                                                                                                                       | prisma (TypeScript)                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Distribution | build `query-compiler-wasm`; build and host `schema-engine` binaries                                                                                                                                                        | consume fork artifacts; `fetch-engine` mirror/hash                                                                                         |
| A            | protocol adapter tag; `parse_scalar`; new value variant; quaint `clock_timestamp()`, interval and cast nodes; filter and write hooks in `sql-query-builder`; Json `#>>`/`::timestamptz` branch; rejection in other dialects | `DbClock` class and `Prisma.dbClock()`; serializer branch; json-protocol tag; generated typings (both generators); parameterize the offset |
| B            | `in_memory_processing.rs` decision; window wrapper in `sql-query-builder`; one-to-many and m2m read paths; snapshots                                                                                                        | none expected (interpreter already tolerates `process` without pagination); functional tests with a row-counting adapter                   |
| C            | distinct gating; `DISTINCT ON` wrapper; nested window; snapshots                                                                                                                                                            | functional tests                                                                                                                           |
| D            | `ApplyMigrationsInput.single_transaction`; transactional branch in `apply_migrations.rs`; pre-scan; provider rejection; error text                                                                                          | `--single-transaction` flag, help, completion; `Migrate.applyMigrations` parameter; fork-engine check; functional tests                    |

The TS interpreter needs no change for A (the clock is a SQL string
chunk) or B/C (per the current `process` node semantics); this is
inferred and will be confirmed by tests.

## 6. Amendments from the PAAPI session (2026-11-28)

Received as a peer message; mirrored in the requester's SPEC.md. They
are inputs, not user approval.

- Distribution is in scope and comes first. Proposed: public npm
  `@prisma-lossless/query-compiler-wasm`, and per-platform npm packages
  for schema-engine resolved by the CLI. Platforms: macOS arm64, Linux
  x64 glibc + OpenSSL 3, Linux musl + OpenSSL 3 (x64, arm64). The
  delivery mechanism is the user's decision.
- A: emit `(clock_timestamp() + offset) AT TIME ZONE 'UTC'` for
  `timestamp` columns and bare `clock_timestamp() + offset` for
  `timestamptz`; add `seenAt DateTime?` (default type) to `Token` and
  run A1–A3 and A7 on both column types; keep A5, add A7; document
  millisecond rounding and that offset-less JSON strings are cast in
  the session time zone; reject on SQLite; points 6–9 as proposed.
- B: always append the model's full primary key (all columns of a
  composite key) as the last tiebreak in the window and the outer
  `ORDER BY`; implicit m2m out of scope, with one test that its results
  are unchanged; B5 asserts SQL limiting for findFirst and findUnique.
- C: every distinct form runs in SQL with a test; any form that cannot
  be expressed in SQL is listed in this plan before implementation.
- D: option (b) widened: drop any top-level, non-nested exact `BEGIN`
  and the next `COMMIT` (whole file or a block); refuse all other
  transaction control. New tests D7 (whole-file wrapper applied), D8
  (generated enum block applied), D9 (stray `COMMIT` refused). Keep the
  10 s lock timeout; D6 asserts "nothing pending, or lock-timeout error
  with nothing applied". Create `_prisma_migrations` inside the
  transaction.

## 7. Implementation plan (APPROVED 2026-11-28)

Branch: `target-7.10.1-lossless` in both `prisma` and `prisma-engines`
(user directive, 2026-11-28). Commits: one per tasklet in each repo it
touches, header `[target 7.10.1] <title>`. Each tasklet starts with a
pre-implementation review recorded here and ends with a
post-implementation review and evidence. Publishing to npm and pushing
stay user-owned; only dry runs are performed.

Toolchain facts (verified 2026-11-28): stable Rust 1.95 is installed;
`prisma-engines` pins 1.97.1; no `wasm32-unknown-unknown` target, no
`wasm-bindgen`/`wasm-pack`, no cross-compiler; Docker (colima) exists.
`packages/client/helpers/build.ts` bundles the query-compiler wasm into
the client runtime at build time.

User decisions required before coding:

- U1 Distribution mechanism (T0b, T0c): DECIDED, public npm packages
  (`@prisma-lossless/query-compiler-wasm`,
  `@prisma-lossless/prisma-schema-wasm`, per-platform schema-engine
  packages as CLI optionalDependencies). Reconfirmed 2026-11-30 after
  the options discussion: W1 (wasm packages on npm) + S1 (one
  schema-engine npm package per platform); no download mirror.
- U2 Download/install the Rust 1.97.1 toolchain, the
  `wasm32-unknown-unknown` target, `wasm-bindgen-cli` at the version in
  `Cargo.lock`, and Linux build images (T0a): APPROVED.
- U3 This tasklet plan: APPROVED.

### [DONE] Tasklet T0a: Engine build toolchain

```
After U2, install via rustup the toolchain pinned in
prisma-engines/rust-toolchain.toml with the wasm32-unknown-unknown
target, and wasm-bindgen-cli at the Cargo.lock version. Build the
unchanged engines at d1b3f377: query-compiler-wasm via its build.sh
and schema-engine for macOS arm64. Record exact commands in this plan.
Linux targets build in Docker images (glibc + OpenSSL 3; musl +
OpenSSL 3 for x64 and arm64). No engine source change.
```

Pre-implementation review (T0a):

- Problem: the fork cannot build any engine, so A-D cannot ship.
- Contract: fork engine artifacts are built from `prisma-engines` at
  the recorded commit with upstream's own build recipes.
- Layer: build tooling only; no source change in either repo.
- Solution: install the pinned toolchain; run upstream's
  `query-compiler-wasm/build.sh`, `prisma-schema-wasm/scripts/install.sh`
  and `cargo build -p schema-engine-cli`; build Linux binaries in the
  upstream `prismagraphql/build:*` images exactly as
  `.github/workflows/utils/constructDockerBuildCommand.sh` does.
- Rejected: building Linux binaries in generic `rust:*` images (newer
  glibc baseline than upstream; binaries would not run where stock
  ones do).
- Validation: built artifacts are byte-identical (JS/types) or
  near-identical in size (wasm, native) to stock, and report the same
  engine version.

Commands (as run; `$S` is a scratch directory, nothing is written into
either repo):

```
# rustup installs 1.97.1 and its targets from rust-toolchain.toml on
# first cargo use; jq and numfmt (coreutils) were already installed.
cargo install wasm-bindgen-cli --version 0.2.105 --locked
brew install binaryen               # wasm-opt version 133
cd prisma-engines/query-compiler/query-compiler-wasm
WASM_BUILD_PROFILE=release ./build.sh 7.10.1-lossless.1 \
  $S/engines-build/query-compiler-wasm fast
WASM_BUILD_PROFILE=release ./build.sh 7.10.1-lossless.1 \
  $S/engines-build/query-compiler-wasm small
cd prisma-engines
cargo build --profile release --target=wasm32-unknown-unknown \
  -p prisma-schema-build
WASM_BUILD_PROFILE=release NPM_PACKAGE_VERSION=7.10.1-lossless.1 \
  out=$S/engines-build/prisma-schema-wasm \
  ./prisma-schema-wasm/scripts/install.sh
cargo build --release -p schema-engine-cli     # darwin-arm64
```

Linux, first attempt (SUPERSEDED, see "Linux: BLOCKED" below and the
GitHub Actions workflow that replaced it): per target, the image ran
as linux/amd64 under QEMU emulation on the arm64 colima VM; source
mounted read-only, target dir in a named volume; host `~/.cargo/bin`
not mounted:

```
docker run --rm --platform linux/amd64 \
  -e SQLITE_MAX_VARIABLE_NUMBER=250000 -e SQLITE_MAX_EXPR_DEPTH=10000 \
  -e LIBZ_SYS_STATIC=1 -e CARGO_TARGET_DIR=/root/target \
  -w /root/build -v prisma-engines:/root/build:ro \
  -v prisma-lossless-target-<name>:/root/target -v <out>:/root/out \
  <image> bash -c "git config --global --add safe.directory \
  /root/build && cargo build --release -p schema-engine-cli \
  --manifest-path schema-engine/cli/Cargo.toml [--target <triple>] \
  && cp /root/target/[<triple>/]release/schema-engine /root/out/"
```

| name                           | image                          | triple                     |
| ------------------------------ | ------------------------------ | -------------------------- |
| rhel-openssl-3.0.x             | rhel-libssl3.0.x               | (host)                     |
| linux-musl-openssl-3.0.x       | alpine-libssl3.0.x             | (host)                     |
| linux-arm64-openssl-3.0.x      | cross-linux-arm-ssl-3.0.x      | aarch64-unknown-linux-gnu  |
| linux-musl-arm64-openssl-3.0.x | cross-linux-musl-arm-ssl-3.0.x | aarch64-unknown-linux-musl |

glibc arm64 is included because "glibc + OpenSSL 3" names no
architecture and Debian-based containers on Apple silicon resolve to
it. The musl rows were later dropped (approved targets below).

Evidence:

- query-compiler-wasm (5 providers x fast/small): all 20 JS/`.d.ts`
  files identical to stock `8.1.0-1.d1b3f377…`; wasm sizes within
  0.2%.
- prisma-schema-wasm: JS/`.d.ts` identical to stock; wasm 3,164,282
  vs 3,165,164 bytes.
- schema-engine darwin-arm64: `--version` prints
  `schema-engine-cli d1b3f377ca835d73fd50954a5e22128b9ebdd6b8`, same as
  stock; 25,596,240 vs 25,594,512 bytes.
- Linux: BLOCKED. The colima VM (aarch64, vz, `rosetta: false`) runs
  the amd64 `prismagraphql/build:*` images through QEMU user
  emulation; the first build (rhel-openssl-3.0.x, 2026-11-30 18:53)
  failed with `linking with cc failed: signal: 11 (SIGSEGV)` while
  linking the `parking_lot_core` build script. All four upstream
  images are amd64, so all four targets are affected. Driver stopped;
  needs a user decision on the build host (Rosetta in colima, an
  x86_64 host or CI, or native arm64 images for the arm64 targets).

Schema-engine targets (user, 2026-11-30): APPROVED. Build exactly
darwin-arm64, linux x64 glibc OpenSSL 3 (published as
`debian-openssl-3.0.x` and `rhel-openssl-3.0.x`) and linux arm64 glibc
OpenSSL 3 (`linux-arm64-openssl-3.0.x`); no musl; nobody uses Intel
Macs or Windows. Build host for the Linux targets: GitHub Actions on
the public fork `alexbaretta/prisma-engines` if it costs nothing
(standard runners are free for public repositories).

Linux build workflow (user approved writing it, 2026-11-30):
`prisma-engines/.github/workflows/build-lossless-schema-engine.yml`.

- Builds rhel-openssl-3.0.x (`prismagraphql/build:rhel-libssl3.0.x`)
  and linux-arm64-openssl-3.0.x (`cross-linux-arm-ssl-3.0.x`,
  `--target aarch64-unknown-linux-gnu`) on `ubuntu-24.04` with
  upstream's docker build command, restricted to `schema-engine-cli`
  (upstream also builds `prisma-fmt`, which the fork does not ship).
- Commit input: a full 40-hex SHA, default
  `d1b3f377ca835d73fd50954a5e22128b9ebdd6b8`; anything else fails
  fast; the checked-out `HEAD` is verified.
- Output artifact per target: `schema-engine`, `.sha256`,
  `build-info.txt` (commit, image digest, `file`, highest GLIBC
  symbol version, NEEDED libraries). The x64 job also asserts
  `--version` is `schema-engine-cli <commit>`; the arm64 binary is
  checked locally in a native arm64 container.
- Triggers: `workflow_dispatch` (GitHub lists it only once the file
  is on the default branch) and `push` to `target-7.10.1-lossless`
  limited to changes of this file; push runs build the default
  commit.
- Validation: YAML parses (js-yaml); every `run:` script passes
  `bash -n`; the commit check accepts empty (default) and full SHAs
  and rejects a short SHA, a branch name, uppercase hex and an
  injected `; rm -rf /`.
- Committed as `84b81c4462` in `prisma-engines`; pushed by the user
  (SSH over `ssh.github.com:443`, since port 22 is blocked on this
  network). Run 46570988490 (push trigger, commit `d1b3f377`)
  succeeded 2026-12-01T03:53Z: both jobs green; the x64 `--version`
  check passed. Artifacts: `schema-engine-rhel-openssl-3.0.x-<sha>`
  (8,896,510 B, `sha256:bd24bf98…`) and
  `schema-engine-linux-arm64-openssl-3.0.x-<sha>` (8,624,085 B,
  `sha256:7fb375df…`).
- Downloaded by the user; the zip SHA-256s equal the artifact
  digests, and each binary matches its `.sha256`:
  - rhel-openssl-3.0.x: `7116e002…f1311f`, 23,516,472 B, x86-64 ELF,
    highest symbol GLIBC_2.16, NEEDED libssl.so.3 libcrypto.so.3
    libgcc_s librt libpthread libm libdl libc; `--version`
    `schema-engine-cli d1b3f377…` (CI).
  - linux-arm64-openssl-3.0.x: `81d8f205…7876ce`, 23,094,152 B,
    aarch64 ELF, highest symbol GLIBC_2.18, same NEEDED set minus
    librt; `--version` `schema-engine-cli d1b3f377…` run natively in
    arm64 `debian:bookworm-slim` (glibc 2.36) and `ubuntu:22.04`
    (glibc 2.35) with the distro libssl3 resolved.
  - Both images pinned in `build-info.txt`
    (`prismagraphql/build@sha256:aac10c66…`, `@sha256:c2964e65…`).
- GitHub annotated both jobs: `actions/checkout@v4` and
  `actions/upload-artifact@v4` target the deprecated Node 20. Bumped
  to `@v7` (both `runs.using: node24`; v7 release notes have no
  change affecting this workflow: upload still zips by default,
  checkout's new block applies only to fork PRs under
  `pull_request_target`/`workflow_run`). YAML and `bash -n` checks
  rerun. The bump's own CI run happens on the next push (the push
  trigger fires because the file changes); it also rebuilds
  `d1b3f377`, so its checksums show whether the build reproduces.
- Follow-up run 46573717138 (push of `a3738c9d02`, actions @v7):
  both jobs green, zero annotations (Node 20 warning gone). Artifact
  zips have the same sizes as run 46570988490 (8,896,510 and
  8,624,085 B) but different zip digests (zip metadata). Downloaded
  by the user: zip SHA-256s equal the new digests (`f4999f6a…`,
  `e4d4e0ea…`); both binaries are byte-identical to run 46570988490
  (`7116e002…f1311f`, `81d8f205…7876ce`) and `build-info.txt` is
  unchanged, image digests included. The build reproduces.

Post-implementation review (T0a): no engine source changed; every
artifact comes from upstream's recipes (build scripts, build images,
build command), only the build host differs for Linux. The local
QEMU attempt was a wrong-host choice and is recorded above; it left
`prismagraphql/build:rhel-libssl3.0.x` (4.25 GB) and two
`prisma-lossless-*` Docker volumes in colima, pending the user's
decision on removal.

Platform requirements (PAAPI session, 2026-11-30):

- Schema engine invoked on: darwin-arm64; linux x64 glibc OpenSSL 3
  (Prisma targets `debian-openssl-3.0.x` and `rhel-openssl-3.0.x`,
  which upstream ships as one binary built on glibc 2.17); linux arm64
  glibc OpenSSL 3 (`linux-arm64-openssl-3.0.x`, a dev container on
  Apple Silicon). Developers also run Linux x64 laptops (user,
  2026-11-30), covered by the x64 glibc target.
- Installed but never invoked: linux-musl x64 and arm64 (OpenSSL 3);
  `node_modules` may be installed on one architecture and copied into
  an image of the other.
- Install and `prisma generate` must succeed when no platform package
  matches; fail fast only when the schema engine is invoked. Musl
  packages are then optional. No CI system or cloud job runs the CLI.
- Consequence for T0c: "fail fast when none matches" applies at
  schema-engine invocation, not at install, postinstall or generate.

### [DONE] Tasklet T0b: Fork query-compiler and prisma-schema wasm

```
Package the T0a builds as @prisma-lossless/query-compiler-wasm and
@prisma-lossless/prisma-schema-wasm at the fork version. Switch
packages/client and packages/internals from @prisma/query-compiler-
wasm (including helpers/build.ts resolution), and internals, get-dmmf
and schema-files-loader from @prisma/prisma-schema-wasm. Prove the
unchanged builds are equivalent: client and internals unit tests,
getDmmf snapshots, the lossless-json functional suite on pg and
sqlite, and pnpm build. Add a test that no fork package resolves the
stock packages. Publish dry run only.
```

PAAPI correction 1: the DMMF (and so generated input types) comes from
`prisma-schema-wasm` built from `prisma-engines`, so it ships with the
fork too.

Pre-implementation review (T0b):

- Problem: client, internals, get-dmmf, schema-files-loader and the
  CLI build consume stock `@prisma/query-compiler-wasm` and
  `@prisma/prisma-schema-wasm`, so engine changes cannot reach users.
- Contract: every engine artifact the fork bundles comes from a
  `@prisma-lossless/*` package built from `alexbaretta/prisma-engines`;
  no fork manifest names the stock packages.
- Layer: package identity in `prisma-engines` (the two `package.json`
  templates the build scripts copy) and dependency wiring in `prisma`.
  Both wasm packages are bundled at build time (client
  `helpers/build.ts`, CLI `helpers/build.ts`), so they are build
  inputs, not runtime dependencies of published packages.
- Solution (W1): in `prisma-engines`, rename the two templates to
  `@prisma-lossless/query-compiler-wasm` and
  `@prisma-lossless/prisma-schema-wasm` with the fork repository URL;
  the user publishes them from the T0a build output (`npm publish
--dry-run` here). In `prisma`, replace every stock reference
  (manifests, `helpers/build.ts` resolution and externals,
  `internals/src/wasm.ts` version lookup, the `Version` PSL line and
  error labels, `scripts/bump-engines.ts`) and refresh the lockfile.
  Local validation before publish uses an uncommitted pnpm override
  to the packed tarballs; the `prisma` commit waits for the publish
  because its lockfile must resolve from the registry.
- Rejected: committing the wasm into `prisma` as vendored workspace
  packages (W2, user declined: ~30 MB of git history per engine
  change); building engines inside the `prisma` build (W3, makes every
  fork build need Rust).
- Validation: client and internals unit tests, getDmmf snapshots,
  CLI `Version` test, the lossless-json functional suite on pg and
  sqlite, `pnpm build`; a new workspace test fails if any
  `packages/*/package.json` names a stock wasm package; `npm publish
--dry-run` of both packages shows the fork name and version.

T0b changes (the `prisma-engines` part is committed as `7de76961fb`,
2026-11-30, so the published packages match a commit):

- `prisma-engines`: `query-compiler/query-compiler-wasm/package.json`
  and `prisma-schema-wasm/package.json` renamed to the fork scope and
  repository; new `script/check-lossless-wasm-package.sh <dir> <name>
<version>` checks a built package's name, version, repository and
  wasm payload before publishing.
- `prisma`: manifests of client (dev), internals, get-dmmf and
  schema-files-loader; client and CLI `helpers/build.ts`; migrate and
  schema-files-loader build externals; `internals/src/wasm.ts`;
  engine-command error labels; get-dmmf import and messages;
  `scripts/bump-engines.ts`; `.github/actions/setup/action.yml`;
  `PRISMA_AGENTS.md`; `pnpm-workspace.yaml` `minimumReleaseAgeExclude`
  (stock wasm entries replaced by the fork's); CLI `Version` snapshot
  (`PSL : @prisma-lossless/prisma-schema-wasm 7.10.1-lossless.1`); new
  `scripts/fork-engine-packages.test.ts`; the
  `vendored-support-packages` example of an externally owned package
  now uses `@prisma/schema-engine-wasm`.
- Left unchanged: upstream's `.github/workflows/v7-update-engines-
version.yml` (upstream automation the fork does not run) and the
  upstream publish workflows in `prisma-engines`.
- `@prisma/schema-engine-wasm` stays stock: `Migrate.setup` never uses
  it (section 0), and no feature changes it.

T0b evidence (with an uncommitted `pnpm-workspace.yaml` override to
`npm pack` tarballs of the T0a build; removed before commit):

- `check-lossless-wasm-package.sh`: passes for both builds; fails
  with an actionable message for a stock name, a wrong version, a
  non-fork expected name, an empty wasm, a missing `package.json`;
  usage error (exit 2) without arguments.
- `npm publish --dry-run --access public --tag lossless`:
  `@prisma-lossless/query-compiler-wasm@7.10.1-lossless.1` (51 files,
  9.0 MB) and `@prisma-lossless/prisma-schema-wasm@7.10.1-lossless.1`
  (6 files, 954 kB).
- `scripts/fork-engine-packages.test.ts`: 4 of 6 fail on the
  pre-change tree (stock manifests, stock specifiers in client/CLI
  build helpers and sources, no fork versions), 6/6 pass after; with
  `vendored-support-packages.test.ts`, 21/21.
- `pnpm build`: 44/44. The CLI `build/` wasm files are byte-identical
  to the T0a outputs (`prisma_schema_build_bg.wasm` and all 10
  `query_compiler_*` files).
- Unit: client jest 697 passed / 1 skipped (215 snapshots); CLI
  `Version` 2/2; schema-files-loader 28/28; internals 152 passed, 2
  failed (MySQL `createDatabase`, server not running; same as the
  Tasklet 5 baseline), getDmmf 17 passed / 2 skipped.
- Functional lossless-json: js_pg 5 passed, js_better_sqlite3 3
  passed; same tests as the pre-change baseline. The per-run database
  `prisma_test_db-96079-20261130-185722-o3hjx` was dropped afterwards.
- Process note: the first internals run omitted the baseline test
  environment, so it used `.db.env` defaults and did not skip MSSQL
  (2 extra P1001 failures). It created no new database (the
  hard-coded `can-create-a-db`, already present since Tasklet 5, was
  recreated). It was rerun with the baseline environment for the
  result above.

Post-implementation review (T0b):

- Bypasses the product path? No: the client and CLI builds resolve
  the fork packages through the same `require.resolve` paths and
  bundle them exactly as before.
- Duplicates a mechanism? No: the packages are produced by upstream's
  build scripts, and only the templates' identity changes.
- Wrong layer / hidden contract violation? The new test enforces the
  contract at the manifest and source level; the publish validator
  still forbids stock identities in the published graph.
- Known regression: `prisma version` PSL line now shows
  `7.10.1-lossless.1` rather than an engines hash; T0d adds an
  explicit fork engine identity.
- Published by the user, 2026-11-30, from the T0a build output with
  `npm publish --access public --tag lossless` plus `npm dist-tag add
... latest` (npm requires a tag for prereleases and 2FA for
  publishing): `@prisma-lossless/query-compiler-wasm@7.10.1-lossless.1`
  (shasum `cb646f5f…`) and `@prisma-lossless/prisma-schema-wasm@
7.10.1-lossless.1` (`703357c1…`), both equal to the locally tested
  tarballs; dist-tags `latest` and `lossless`.
- Temporary override removed; `pnpm install` resolves both from the
  registry. `pnpm-lock.yaml`: the two stock wasm packages are gone, the
  fork ones carry the published integrity hashes, no scratch paths;
  one unrelated line records npm's new deprecation notice for the
  already-locked `@opentelemetry/sdk-trace-base@2.1.0`.
- Final validation against the registry packages: `pnpm build` 44/44;
  all 11 bundled CLI wasm files byte-identical to the T0a outputs;
  `fork-engine-packages` + `vendored-support-packages` 21/21;
  schema-files-loader 28/28; CLI `Version` 2/2; client 697 passed / 1
  skipped; internals 152 passed / 2 failed (MySQL, baseline) with
  getDmmf 17 passed / 2 skipped; lossless-json js_pg 5 passed,
  js_better_sqlite3 3 passed. Per-run database dropped; Postgres
  database list unchanged.

### [DONE] Tasklet T0c: Fork schema-engine platform packages

```
Create per-platform packages (names per U1, e.g.
@prisma-lossless/schema-engine-darwin-arm64,
-linux-x64-openssl-3.0.x, -linux-musl-openssl-3.0.x,
-linux-musl-arm64-openssl-3.0.x) containing the T0a binaries, wired
as optionalDependencies of the CLI. Change resolveBinary for the
schema engine to resolve the installed platform package and fail
fast with an actionable error when none matches; no silent fallback
to binaries.prisma.sh. Tests: resolution success, missing-platform
error, PRISMA_SCHEMA_ENGINE_BINARY override still honored. Stop the
packages/engines postinstall (ensureNeededBinariesExist) from
downloading a stock schema-engine, with a test that installation
fetches nothing from binaries.prisma.sh. Migrate unit tests pass with
the fork binary.
```

PAAPI correction 5: otherwise a stock binary can still be found on
disk.

Pre-implementation review (T0c), 2026-11-30. User decisions (U),
same day: delete all the dead files in step 6 including the stock
binary; build darwin-arm64 on a CI `macos-14` runner (step 2).

Code facts:

- `packages/engines` (public, a runtime dependency of the CLI and
  external to the CLI bundle) has a `postinstall` that downloads the
  stock schema engine from `binaries.prisma.sh` into the package
  directory (`src/scripts/postinstall.ts`, `failSilent: true`), plus
  `src/scripts/localinstall.ts` (dev engine overrides) and
  `ensureNeededBinariesExist`.
- The CLI calls `ensureNeededBinariesExist` (a download) before
  `--version` and before `version`, `init`, `migrate`, `db`,
  `generate`, `validate`, `format`, `telemetry` (`bin.ts:145`,
  `CLI.ts:57,81`). So today `generate` needs a schema-engine
  download, which contradicts the platform requirement.
- `internals/src/resolveBinary.ts` (used by `SchemaEngineCLI`,
  `schemaEngineCommands`, `getEngineVersion`/`prisma version`): an
  explicit path, then `PRISMA_SCHEMA_ENGINE_BINARY`, then four disk
  locations (`getEnginesPath()` and three bundle-relative paths)
  where a downloaded stock binary would be found.

Problem / contract / layer:

- Problem: the schema engine the fork runs is the stock binary from
  `binaries.prisma.sh`; install and `generate` depend on that
  download.
- Contract: the schema engine comes only from a
  `@prisma-lossless/schema-engine-*` platform package built from
  `alexbaretta/prisma-engines`, or from an explicit
  `PRISMA_SCHEMA_ENGINE_BINARY`; nothing downloads engines; install
  and `generate` never need the engine; invoking it on an
  unsupported platform fails fast with an actionable error.
- Layer: package identity and publishing in `prisma-engines` (as for
  the wasm packages, W1/S1); resolution in `@prisma-lossless/engines`
  (the public package that already owns the engine location and is
  resolved at runtime from its real install directory); callers keep
  using `internals` `resolveBinary`.

Solution:

1. `prisma-engines`: templates `schema-engine/npm/<name>/package.json`
   and `script/pack-schema-engine-package.sh <name> <binary>
<version> <outdir>` (copies the binary as `schema-engine` with mode
   0755, sets the version, checks the ELF/Mach-O architecture and,
   when runnable, `--version`). Packages, each with `os`, `cpu` and
   (Linux) `libc: ["glibc"]`, `files: ["schema-engine"]`:
   - `@prisma-lossless/schema-engine-darwin-arm64`
   - `@prisma-lossless/schema-engine-linux-x64-openssl-3.0.x`
     (serves Prisma targets `debian-openssl-3.0.x` and
     `rhel-openssl-3.0.x`)
   - `@prisma-lossless/schema-engine-linux-arm64-openssl-3.0.x`
     The user publishes them (tags `lossless`, `latest`).
2. (U) Build darwin-arm64 in the same GitHub workflow on a
   `macos-14` (Apple Silicon) runner, free for public repositories,
   so all three binaries come from one recorded CI run per engine
   commit. Alternative: keep the local darwin build.
3. `@prisma-lossless/engines`: the three packages become
   `optionalDependencies` (exact version); new
   `resolveSchemaEnginePath(binaryTarget)` maps a Prisma binary target
   to its package (a typed `Record` of supported targets), resolves
   `<package>/schema-engine` from the engines package location, and
   throws an actionable error naming the detected target, the
   supported targets and `PRISMA_SCHEMA_ENGINE_BINARY` when the target
   is unsupported or its package is not installed (e.g. musl, or
   `node_modules` copied from another architecture). The
   `postinstall` script entry is removed.
4. `internals` `resolveBinary`: explicit path, then the env override,
   then `resolveSchemaEnginePath`; the four disk-search fallbacks are
   removed so a stock binary on disk is never used.
5. CLI: no `ensureNeededBinariesExist`/`download`; the schema engine
   is resolved only where it is invoked. `prisma version` keeps its
   existing behavior of printing the resolution error and exiting 1.
6. (U) Delete the now-dead files: `packages/engines/scripts/
postinstall.js`, `src/scripts/postinstall.ts`,
   `src/scripts/localinstall.ts`, `src/__tests__/
ensureNeededBinariesExist.test.ts`, and the downloaded stock binary
   `packages/engines/schema-engine-darwin-arm64` (gitignored).
   `@prisma-lossless/fetch-engine` stays (BinaryType, env-var map) but
   is no longer called to download.

Rejected: a mirror or `PRISMA_ENGINES_MIRROR` pointing at fork
binaries (S2, declined); keeping the disk-search fallbacks "for
compatibility" (would silently run a stock binary, a hidden contract
violation); resolving from the CLI package (pnpm's isolated layout
would not see packages that are not the CLI's own dependencies, and
the engines package already owns engine location).

Validation:

- `prisma-engines`: pack script success and failure cases (wrong
  architecture, missing binary, bad version); `npm pack --dry-run`
  shows mode 0755 and the platform fields.
- `prisma`: unit tests for `resolveSchemaEnginePath` (each supported
  target maps to its package; unsupported target and missing package
  fail with the actionable message), `resolveBinary` (env override
  wins; no disk fallback is consulted), the CLI (no download is
  attempted for `generate`/`version`); a manifest test that
  `@prisma-lossless/engines` has no install-time scripts and lists
  exactly the three platform packages as optional.
- Before publish: uncommitted pnpm override to packed tarballs, as in
  T0b; migrate unit tests (Postgres and SQLite subsets) with the fork
  binary resolved from the platform package; CLI `Version` snapshot
  shows the platform-package path; `pnpm build`.
- Not covered locally: Linux resolution end to end (needs a Linux
  host); covered by unit tests on the mapping plus the CI binaries'
  native `--version` checks.

T0c progress (2026-11-30):

- `prisma-engines` committed as `c7493e279d` (templates, pack script,
  macOS CI job); CI run of the new job pending the user's push.
- Pack script: the three packages assemble from the T0a/CI binaries
  (mode 0755 in `npm pack`); nine failure cases rejected (wrong
  architecture x2, unknown name, missing binary, bad version,
  non-empty outdir, wrong commit, short commit, usage).
- `prisma` (uncommitted; temporary pnpm override to packed tarballs):
  pnpm installed only the darwin package on this Mac and skipped both
  Linux packages; `pnpm build` 44/44 (`engines/dist` has no scripts);
  engines tests 21/21; internals `resolveBinary` +
  `getEngineVersion` 6/6 (the latter runs the fork binary resolved
  from the platform package); CLI `CLI` + `Version` 7/7 (snapshot path
  sanitized as `schema-engine-PLATFORM_PACKAGE/schema-engine`).
- Full migrate suite with the fork binary: 338 passed / 33 failed vs
  the Tasklet 5 baseline 335 / 36; the failing set is a strict subset
  of the baseline (MySQL down, naming snapshots); the 3 no longer
  failing are the version-footer snapshots fixed after the baseline.
  It recreated the same 11 `prisma_test_db-tests*` databases as
  Tasklet 5; dropped on the user's instruction, list restored.
- Deleted (user-approved): `packages/engines/scripts/postinstall.js`,
  `src/scripts/postinstall.ts`, `src/scripts/localinstall.ts`,
  `src/__tests__/ensureNeededBinariesExist.test.ts`, and the stock
  binary `packages/engines/schema-engine-darwin-arm64` (25,594,512 B,
  `schema-engine-cli d1b3f377…`).
- CI run 46580634839 (push of `c7493e279d`, commit `d1b3f377`): all
  three jobs green; darwin-arm64 on `macos-15` (rustc 1.97.1, minimum
  macOS 11.0, system libraries only) passed its `--version` check on
  the runner. Zips match their artifact digests (`6d6d2644…`,
  `5adfd1a5…`, `12067a81…`); the Linux binaries are byte-identical to
  the two earlier runs. The darwin binary (`7981878c…`, 25,594,528 B)
  differs from the local T0a build (different host), so the published
  darwin package uses the CI binary.
- Gatekeeper: running the browser-downloaded darwin binary was blocked
  (`com.apple.quarantine`, not notarized; Killed: 9). Not relevant to
  users: npm/pnpm-installed files carry no quarantine flag. Verified
  by packing the package and extracting the tarball: no quarantine
  attribute, `--version` `schema-engine-cli d1b3f377…`, same sha256.
  The quarantine flag was not removed from any file.
- Packages assembled from the CI binaries with the pack script, ready
  to publish (`npm pack`: darwin 10.7 MB, linux-x64 8.9 MB,
  linux-arm64 8.6 MB).
- Published by the user, 2026-11-30, from the CI binaries (tags
  `lossless` and `latest`): darwin-arm64 (shasum `6bfb2447…`),
  linux-x64-openssl-3.0.x (`8ab5ab39…`), linux-arm64-openssl-3.0.x
  (`b7aa663e…`), each equal to the packed tarball. npm staged the
  linux-x64 publish (first publish of that name): it showed only a
  `0.0.0-stage` placeholder until the user approved the staged
  version on npmjs.com; the placeholder version remains (left in
  place).
- Temporary override removed; the three packages added to
  `minimumReleaseAgeExclude`; `pnpm install` resolves them from the
  registry (lockfile records integrity and `os`/`cpu`/`libc`; only the
  darwin package is installed on this Mac; the installed binary has no
  quarantine attribute and prints `schema-engine-cli d1b3f377…`).
- Final validation against the registry packages: `pnpm build` 44/44;
  fork-engine + vendored package tests 21/21; engines 21/21; CLI `CLI`
  - `Version` 7/7; internals 157 passed / 2 failed (MySQL, baseline);
    migrate 338 passed / 33 failed, identical failure set to the
    earlier T0c run and a subset of the Tasklet 5 baseline;
    lossless-json js_pg 5 passed, js_better_sqlite3 3 passed.
- A T0c-caused snapshot failure found in the first final run and
  fixed: internals `createDatabase > sqlite - invalid cwd` embedded the
  old engine path `/engines/schema-engine-TEST_PLATFORM`; the test now
  normalizes the platform-package path to
  `<schema-engine-platform-package>/schema-engine`.

Post-implementation review (T0c):

- Bypasses the product path? No: `SchemaEngineCLI`,
  `schemaEngineCommands` and `prisma version` still go through
  `resolveBinary`; only its last step changed.
- Duplicates a mechanism? No: the download mechanism is removed rather
  than paralleled; the env override is the existing one.
- Wrong layer? Resolution lives in `@prisma-lossless/engines`, the
  public package that already owned engine location and that resolves
  from its own install directory, so pnpm's isolated layout works.
- Hidden contract violation? No silent fallback remains: unsupported
  target, missing package and missing binary each throw
  `SchemaEngineUnavailableError` with the detected target, the
  supported targets and the override; install and `generate` never
  touch the engine.

- Out of scope, recorded: `cli/src/bin.ts` `pkg` path annotations and
  `cli/package.json` `pkg.assets` still name the old engine paths
  (inert); a third-party generator declaring `requiresEngines` can
  still trigger `getBinaryPathsByVersion` downloads (fork generators
  declare none).

### [DONE] Tasklet T0d: Fork engine identity

```
Expose a fork marker from the schema engine (e.g. in --version and an
RPC capability) and from the query compiler, so TS can fail fast when
a stock engine is used with fork-only features (needed by D, point
28). Tests for match and mismatch.
```

Pre-implementation review (T0d), 2026-11-30. User decisions, same
day: design APPROVED as written (`--version` unchanged); U1 own
counter for engine package versions; U2 two engine releases as
proposed.

Code facts: the schema engine's `--version` prints only
`schema-engine-cli <GIT_HASH>` (structopt), which upstream TS parsing
and snapshots depend on; its JSON-RPC methods are a fixed list
(`json-rpc-api/src/method_names.rs`, dispatched in `core/src/rpc.rs`),
and an unknown method gets JSON-RPC error -32601 from `jsonrpc_core`;
`query-compiler-wasm` exports only `QueryCompiler`;
`prisma-schema-wasm` exports no version (its version is read from
`internals` package.json, hence the T0b PSL-line regression).

- Problem: TS cannot tell a fork engine from a stock one, so a stock
  engine would silently ignore fork-only inputs (point 28).
- Contract: every fork engine reports `{ fork: "prisma-lossless",
engine, commit, capabilities }`; TS requires the specific capability
  before using a fork-only feature and fails fast otherwise.
- Layer: the engines report identity (Rust); the TS caller that owns
  the feature checks it (migrate for the schema engine, the client
  build for the bundled query compiler).

Solution:

1. Rust: a small shared crate `libs/fork-identity` (fork name, commit
   from `GIT_HASH`, serde struct). Schema engine: new JSON-RPC method
   `getForkIdentity` (no database access), capabilities empty until
   D-2 adds `applyMigrations.singleTransaction`. `--version` unchanged.
   `query-compiler-wasm` and `prisma-schema-wasm`: exported
   `forkIdentity()` returning the same JSON (capabilities filled by
   A/B/C later).
2. TS: `SchemaEngineCLI.getForkIdentity()` and
   `assertForkCapability(name)`; -32601 or a missing capability throws
   a typed `SchemaEngineNotForkError` naming the binary path and the
   capability. Not called by existing commands (no behavior change);
   D-3 calls it. Client `helpers/build.ts` asserts every bundled query
   compiler reports the fork identity (build fails otherwise).
   `prisma version` PSL line shows the prisma-schema-wasm commit.
3. Release: new engine artifacts at a new version (U1), built by CI
   (darwin/Linux schema engine; `DEFAULT_COMMIT` updated, since
   dispatch needs the workflow on the default branch) and locally
   (wasm), published by the user, then the switch.

Rejected: changing the `--version` string (breaks upstream parsing,
and the CLI's version probe is a different process from the one that
applies migrations); probing support by sending the fork-only field
and inspecting behavior (unsafe: the stock engine would act on it).

Validation: Rust unit tests for the RPC method and wasm exports; TS
unit tests for match, method-not-found and missing capability (mocked
RPC), an integration test against the real fork binary, and a build
assertion test for the query compiler identity.

(U1) Engine artifact versions: the five engine packages are pinned at
`7.10.1-lossless.1`, the same as the unpublished fork release. Proposed:
engine packages get their own counter (next `7.10.1-lossless.2`),
independent of the fork's release version; consumers pin one exact
engine version (the engines test that pins optionalDependencies to the
engines package version is relaxed to "one exact version for all
three").

(U2) Engine release batching: each engine release costs a CI build,
packing, five publishes with 2FA approvals and a switch. Proposed
order: Rust parts of T0d, D-1 and D-2, then one engine release, then
the TS parts of T0d and D-3; later A-1, A-2, B-1, B-2, C-1, C-2 (Rust)
as a second release, then their TS tasklets. Rust tasklets are still
committed one by one in `prisma-engines` with their own tests.

T0d evidence (2026-11-30):

- Rust: `prisma-engines` `f404ba7484` (identity crate, `getForkIdentity`,
  wasm `forkIdentity()`), released as engine release 2 (`03842a04`,
  packages `7.10.1-lossless.2`, published by the user; shasums match the
  verified tarballs).
- TS: `internals` `forkIdentity.ts` (`parseForkIdentity`,
  `assertForkCapability`, `assertForkWasmModule`) and
  `getPrismaSchemaWasmForkIdentity`; `SchemaEngineCLI.getForkIdentity`
  (JSON-RPC -32601 becomes `ForkEngineIdentityError`); client build
  refuses a query compiler without the `forkIdentity` export; `prisma
version` PSL line shows the commit again; pins moved to
  `7.10.1-lossless.2`; `engines-version` set to `03842a04…`.
- Against the registry release 2: `pnpm build` 44/44; package guard
  tests 21/21; engines 21/21; internals `forkIdentity` + `resolveBinary`
  18/18; CLI `CLI` + `Version` 7/7; client 697 passed / 1 skipped;
  internals full suite 169 passed / 2 failed (MySQL, baseline) after the
  generator subproblem below; lossless-json js_pg 5, js_better_sqlite3 3.

T0d subproblem (found 2026-11-30 in the release-2 validation; user
decision the same day: "fork engine or fail"):

- Problem: with `enginesVersion` set to the fork commit, generators that
  declare `requiresEngines: ['schemaEngine']` make
  `getBinaryPathsByVersion` download a stock schema engine from
  `binaries.prisma.sh` for every requested binary target, which now 404s
  (7 `getGenerators` tests). Before, it silently fetched stock engines,
  contrary to T0c's contract.
- Contract: no engine is downloaded; a generator gets the fork schema
  engine for a requested binary target only if that target is served by
  the platform package of the current machine (e.g. `rhel-openssl-3.0.x`
  and `debian-openssl-3.0.x` share one package), resolved as
  `resolveBinary` does (explicit override, then the platform package);
  any other requested target fails fast with an error naming the target
  and the supported ones.
- Layer: `internals/src/get-generators/utils/getBinaryPathsByVersion.ts`
  (the only place generators get engine paths); the Netlify target
  augmentation and `binaryPathsOverride` keep their meaning.
- Rejected: keeping the stock hash so downloads keep working (stock
  engines reach generators; "Default Engines Hash" no longer names the
  fork engines); refusing every request (needlessly breaks a generator
  asking for the current platform).
- Validation: `getGenerators` tests updated to the new contract (native
  target served from the platform package path; foreign targets fail
  with the new error); a unit test that no download happens.
- Done: fixtures `valid-minimal-schema.prisma` and
  `missing-models-sqlite-schema.prisma` ask for `native` (they asked for
  Intel `darwin` and `darwin-arm64`, which upstream downloaded); the two
  env-var tests with foreign targets now assert the new error;
  `getGenerators` 16/16; `assertTargetServedByThisMachine` 6/6.

### [DONE] Tasklet T0e: Remove the fetch-engine download path

```
Remove fetch-engine's engine download path, which nothing in the fork
calls since T0c and whose tests fail since T0d (they fetch the fork
engine commit from binaries.prisma.sh, which does not host it).
Delete download.ts, downloadZip.ts, cleanupCache.ts, getHash.ts,
chmodPlusX.ts, log.ts, scripts/test.ts, __tests__/download.test.ts,
__tests__/__utils__/getFiles.ts and the four __tests__ fixture-dir
.gitkeep files. Drop getCacheDir, getDownloadUrl and overwriteFile
from utils.ts and allEngineEnvVarsSet from env.ts; index.ts exports
only BinaryType, env, getProxyAgent. Keep getRootCacheDir (cli
DebugInfo) and its tests. Drop the dependencies only the removed code
used; refresh pnpm-lock.yaml. CLI.test.ts loses its download mock.
README describes what remains.
```

Pre-implementation review (T0e), 2026-12-01:

- Observed: repo-root `pnpm test` (plan 020, section 5): fetch-engine
  7 failed / 15 passed, all in `download.test.ts`, each a 404 from
  `binaries.prisma.sh/all_commits/03842a04.../...`.
- Violated contract: "Fork engine or fail" (T0c/T0d): the fork never
  downloads engines, so a download path, and tests that download the
  fork commit from upstream, contradict it. The code is dead: no
  package imports `download`, `getCacheDir`, `overwriteFile` or
  `allEngineEnvVarsSet`; the only outside reference is `CLI.test.ts`
  mocking `download` to assert it is never called.
- Layer: fetch-engine itself, which owns the download path. What other
  packages use stays: `BinaryType`, `engineEnvVarMap`,
  `getBinaryEnvVarPath` (internals), `getProxyAgent` (internals error
  reporting), `getRootCacheDir` (cli `DebugInfo`, by source path).
- Rejected: hosting fork binaries on GitHub as a download mirror
  (reverses U1, "no download mirror", and keeps dead code alive);
  pinning the tests to a stock upstream commit (tests code the fork
  never runs); skipping the tests (hides the dead path).
- Out of scope, reported: `DebugInfo` still prints the engine cache
  directory; `client`, `client-generator-js` and `-ts` still list
  fetch-engine as a dependency without importing it; the gitignored
  binaries earlier test runs downloaded under `src/__tests__/` are
  left in place (deleting them needs the user's OK).
- Validation: `pnpm build`; fetch-engine tests (`getProxyAgent`,
  `utils`) pass; internals and cli tests pass at their baselines;
  `rg` shows no remaining reference to the removed symbols; repo-root
  `pnpm test` with fetch-engine green.

Post-implementation review and evidence (T0e), 2026-12-01:

- Done as reviewed; the user approved deleting the 13 tracked files and
  the 16 gitignored binaries (317 MB) earlier download runs had left
  in `src/__tests__/all`. `src/__tests__/.gitignore` is kept.
- Dependencies dropped from what the remaining code no longer imports:
  `@prisma-lossless/engines-version` and `@prisma-lossless/get-platform`
  (runtime) and 12 dev dependencies. Kept: `@prisma-lossless/debug`,
  `find-cache-dir`, `fs-extra` (`getRootCacheDir`, bundled into the
  CLI by source path), the two proxy agents and `kleur`.
  `pnpm-lock.yaml`: 84 lines removed, none added; every importer hunk
  is in `packages/fetch-engine`, the rest are orphaned packages.
- Guard replaced: `CLI.test.ts` no longer mocks `download` (it does
  not exist); the new `index.test.ts` pins fetch-engine's export
  surface. It failed before the change (8 download-path exports) and
  passes after.
- Out of scope, reported: `DebugInfo` still prints the cache directory
  and the `PRISMA_ENGINES_MIRROR`, `PRISMA_BINARIES_MIRROR` and
  `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING` variables; `cli`, `client`,
  `client-generator-js` and `-ts` list fetch-engine without importing
  `download`.
- Evidence: `pnpm build` 44/44; fetch-engine 14/14; root `scripts/`
  tests 59/59; cli `CLI`, `DebugInfo`, `Version` 13/13; eslint clean;
  no remaining reference to a removed symbol.

### [DONE] Tasklet D-1: Transaction-control scanner (Rust)

```
In sql-schema-connector, add a PostgreSQL lexical scanner that skips
-- and nested /* */ comments, '...' with '' escapes, E'...', "ident"
and $tag$...$tag$, splits statements on top-level semicolons, and
classifies each statement's leading keywords. Output: the statement list
D-2 executes, with exact BEGIN ... next COMMIT top-level pairs
removed, or a refusal
naming the migration and statement for: unmatched or nested
BEGIN/COMMIT, START TRANSACTION, END, ABORT, ROLLBACK, PREPARE
TRANSACTION, COMMIT/ROLLBACK PREPARED, CREATE/DROP INDEX
CONCURRENTLY, REINDEX ... CONCURRENTLY, VACUUM, CREATE DATABASE, ALTER
SYSTEM. Fails closed on unterminated quotes or comments. Rust unit
tests for every case, including the generated enum block.
```

PAAPI correction 2: one splitter. D-2 executes D-1's statement list;
the original script is never re-split.

Pre-implementation review (D-1), 2026-11-30:

- Problem: wrapping all pending migrations in one transaction is unsafe
  if a script ends the transaction itself (`COMMIT`, `END`, ...) or
  contains statements PostgreSQL refuses inside a transaction block.
- Contract: before any write, every pending script is either reduced to
  a list of statements that are safe inside one outer transaction, or
  refused with the migration, the statement number and the reason.
  Anything the scanner cannot classify with certainty is refused.
- Layer: `sql-schema-connector`, PostgreSQL flavour (pure function, no
  I/O), new module `flavour/postgres/single_transaction_script.rs`.
- Solution: a lexer over the script (byte indices; all delimiters are
  ASCII) with states for `--` and nested `/* */` comments, `'...'` with
  `''`, `E'...'` with backslash escapes, `"..."` with `""`, and
  `$tag$...$tag$` (tag empty or an identifier; `$1` is not a quote).
  Top-level `;` ends a statement; comment-only statements are dropped.
  Each statement's top-level words (outside quotes and comments,
  uppercased) classify it:
  - exact `BEGIN` opens a wrapper, the next exact `COMMIT` closes it;
    both are dropped. Nested `BEGIN`, unmatched `BEGIN` at end of
    script and stray `COMMIT` are refused.
  - refused as transaction control: `BEGIN`/`COMMIT` with any extra
    words (`BEGIN ISOLATION LEVEL ...`, `COMMIT AND CHAIN`), `START
TRANSACTION`, `END`, `ABORT`, `ROLLBACK` (except `ROLLBACK [WORK |
TRANSACTION] TO ...`), `PREPARE TRANSACTION`, `COMMIT PREPARED`,
    `ROLLBACK PREPARED`.
  - refused as not runnable in a transaction block: `CREATE [UNIQUE]
INDEX ... CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `REINDEX` with
    `CONCURRENTLY` or of a `DATABASE`/`SYSTEM`, `VACUUM`, `CREATE
DATABASE`, `ALTER SYSTEM` (the spec's list), plus, from the
    PostgreSQL documentation of the same restriction, `DROP DATABASE`,
    `CREATE/DROP TABLESPACE`, bare `CLUSTER`, `DISCARD ALL` and
    `CREATE/ALTER/DROP SUBSCRIPTION` (conservative).
  - refused: SQL-standard function bodies (`BEGIN ATOMIC` in `CREATE
FUNCTION/PROCEDURE`), whose inner `;` a lexical splitter cannot
    handle; unterminated quotes or comments.
  - allowed: `SAVEPOINT`, `RELEASE`, `ROLLBACK TO` (they do not end
    the transaction), so a kept wrapper may contain them (open point
    from Z, settled here).
- Rejected: reusing sqlparser's splitter (it does not parse every
  statement and falls back to one unsplit script, so it cannot fail
  closed, see point 24); regex matching on raw text (comments and
  quoted text would cause false positives and misses).
- Validation: Rust unit tests for every rule above, the generated enum
  migration (`postgres/renderer.rs` wrapper), quoting edge cases
  (`$tag$` with `;` and `COMMIT` inside, `E'\''`, nested comments) and
  statement numbering in refusals.

D-1 evidence (2026-11-30): committed in `prisma-engines` as
`54a19ff814`. 18 unit tests pass (`cargo test -p sql-schema-connector
--features all-native --lib single_transaction_script`), covering every
rule above, the generated enum wrapper, whole-file and multiple
wrappers, savepoints, quoting and comment edge cases, `$1` and `a$b`,
non-ASCII text, unterminated text and refusal excerpts; `cargo fmt` and
clippy `-D warnings` clean. Until D-2 calls it, the module carries
`#[expect(dead_code)]`, which D-2 removes.

### [DONE] Tasklet D-2: Single-transaction apply (Rust)

```
Add #[serde(default)] single_transaction: bool to ApplyMigrationsInput.
In apply_migrations.rs, when set: reject non-PostgreSQL providers
(including CockroachDB); take the advisory lock; list history (a
missing table means all migrations are pending); scan exactly that
pending set with D-1 before any write; BEGIN; create
_prisma_migrations if missing; for each pending migration insert the
started row with the checksum of the original file (wrapper
included), execute D-1's statement list without re-splitting, record
step and finished; COMMIT. On error:
ROLLBACK, skip record_failed_step, return ApplyMigrationError naming
the migration and statement with a note that nothing was applied.
Engine tests against PostgreSQL for commit, rollback and refusal.
```

PAAPI corrections 3 and 4: checksum of the original file; under the
lock, list history, scan that pending set, then BEGIN.

Pre-implementation review (D-2), 2026-11-30:

- Code facts: `initialize` both checks that an uninitialized database
  is empty (P3005) and creates `_prisma_migrations`; persistence and
  scripts run on the connector's single connection; on failure the
  existing path records a failed step and raises P3018, whose text tells
  the user to recover with `migrate resolve`, which is wrong after a
  full rollback.
- Contract: with `singleTransaction`, either every pending migration
  and its history row commit together or nothing changes (no history
  rows, no `_prisma_migrations` created by this run), and the error
  says so; other providers are refused before anything is touched.
- Layer: `schema-commands` `apply_migrations` orchestrates; new
  `SchemaConnector` methods with a default "not supported" error
  (`prepare_single_transaction_script`, `begin_transaction`,
  `commit_transaction`, `rollback_transaction`,
  `apply_prepared_statements`) implemented for PostgreSQL only.
- Solution: `#[serde(default)] single_transaction: bool` on
  `ApplyMigrationsInput`. When set: refuse unless `connector_type()`
  is `postgresql` (CockroachDB, MySQL, SQLite, SQL Server refused);
  acquire the lock; list history (table missing means everything is
  pending; failed rows are reported as today); run D-1 on every pending
  script before any write; `BEGIN`; `initialize` (creates the table
  inside the transaction); per migration: record started (checksum of
  the original file), apply D-1's statements, record step and finished;
  `COMMIT`. On any error after `BEGIN`: `ROLLBACK`, no failed-step
  write, and a fork error naming the migration, statement number and
  database error, ending "Nothing was applied". The schema engine adds
  the capability `applyMigrations.singleTransaction` (T0d).
- Errors (user decision 2026-11-30: new fork codes instead of the
  plan's P3018): new fork-only user-facing codes in a range upstream does not
  use, P3901 (failed and rolled back), P3902 (script refused, D-1) and
  P3903 (provider not supported).
- Rejected: calling the existing per-migration path inside a transaction
  (it re-splits and records failed steps, both forbidden here); a
  separate connection for history writes (would escape the
  transaction).
- Validation: engine tests against local PostgreSQL in
  `sql-migration-tests` (commit of several migrations; rollback leaves
  no tables, no rows and no `_prisma_migrations`; refusal applies
  nothing; generated enum wrapper applied; stray `COMMIT` refused;
  stored checksum equals the original file's; non-PostgreSQL refused),
  plus the existing apply-migrations tests unchanged.

D-2 implementation note: instead of five connector primitives, one
`SchemaConnector::apply_migrations_in_single_transaction(migrations,
namespaces, filters)` (default: P3903) keeps `BEGIN`/`COMMIT` inside
the SQL connector; it uses a private `SqlConnector::
execute_prepared_statement` (PostgreSQL native only; the driver-adapter
connection and other flavours return an error). The command layer
refuses non-PostgreSQL providers before the lock. The statement error
formatting of `apply_migration_script` was extracted into a shared
helper (behavior unchanged; covered by the existing error tests).

D-2 evidence (2026-11-30), engine tests against a throwaway
`postgres:18-alpine` container (PostgreSQL 18.6, port 54399, removed
afterwards; the local server was not used because the engine harness
drops and creates databases named after test functions):

- New `sql-migration-tests` `apply_migrations::single_transaction`
  10/10 on PostgreSQL (9 PostgreSQL tests confirmed run by their
  databases in the container) and the provider-refusal test on SQLite:
  commit of several migrations with history rows, checksums equal to
  the original files and `applied_steps_count` 1; only pending
  migrations applied; a failing statement rolls back everything (no
  tables, no `_prisma_migrations`, P3901 naming migration, statement 2
  and 42P01); a failure after an earlier normal apply leaves the
  existing history untouched; `CREATE INDEX CONCURRENTLY` refused
  before any write (P3902, exact message); stray `COMMIT` refused (D9);
  whole-file wrapper applied with the original checksum (D7); generated
  enum wrapper applied (D8); a non-empty uninitialized database gives
  P3005 with nothing created; other providers refused with P3903.
- Regression on PostgreSQL: `apply_migrations` 31/31, `errors` 34/34,
  `advisory_locking` 1/1, `migration_persistence_tests` 6/6,
  `migrations::postgres` 43 passed / 7 failed, all 7 needing the
  `vector` extension that the image lacks (environment);
  `migration_with_shadow_database` failed only on a rerun against the
  persistent `postgres` database (not idempotent) and passed after
  resetting it. On SQLite: `apply_migrations` 31/31.
- `schema-engine-cli` `cli_tests` 27 passed on PostgreSQL;
  `introspect_multi_postgres_force` failed once in the parallel run and
  passed alone. `getForkIdentity` now reports
  `applyMigrations.singleTransaction`.
- Builds: native `schema-engine-cli`; wasm `schema-engine-wasm` with
  `postgresql` and with `sqlite` only (no warnings); `cargo fmt` and
  clippy `-D warnings` clean for the touched crates.

### [DONE] Tasklet D-3: migrate deploy --single-transaction (TS)

```
Add --single-transaction to MigrateDeploy (args, help, completion),
pass it through Migrate.applyMigrations and EngineArgs types, reject
non-postgresql providers before calling the engine, and fail fast via
T0d if the engine lacks the capability. Functional tests D1-D9 in
packages/migrate against local PostgreSQL, D6 per the amendment, D7
also asserting the stored checksum equals the original file's.
Docs: lock timeout, ALTER TYPE ADD VALUE limit, long-lock warning.
```

Pre-implementation review (D-3), 2026-11-30:

- Problem: users need the flag, and a stock or older engine must not
  silently ignore it (point 28); non-PostgreSQL providers must be
  refused before anything happens.
- Contract: `migrate deploy --single-transaction` either applies every
  pending migration and its history row or nothing; it refuses
  non-PostgreSQL providers and engines without the capability before
  any side effect (including creating a missing database).
- Layer: CLI command (`MigrateDeploy`: flag, help, provider check,
  early capability check), `Migrate.applyMigrations({ singleTransaction
})` (asserts the capability itself, so no caller can bypass it), the
  engine input type (`singleTransaction?`), `SchemaEngineCLI` (T0d
  `getForkIdentity`, -32601 mapped to `ForkEngineIdentityError`).
- Rejected: checking the engine version string (not tied to the
  capability); sending the flag and inspecting the outcome (a stock
  engine would apply non-atomically).
- Docs: the help text states the guarantee, the refusals, the enum
  `ADD VALUE` limit, that locks are held until the end, and the 10 s
  lock wait. There is no completion file for `migrate deploy`, so none
  is added.
- Tests (`packages/migrate`, local PostgreSQL, D1-D9 as defined by the
  PAAPI spec, received 2026-11-30): D1 one transaction (history rows
  and new tables share one `xmin`), D2 rollback (P3901, no tables, no
  `_prisma_migrations`) plus its no-flag control (P3018, failed row),
  D3 only pending applied in one transaction, D4 refusal before any
  write (P3902), D5 enum value used in the same transaction (P3901,
  55P04, nothing applied), D6 concurrent deploys, D7 whole-file wrapper
  with the original checksum, D8 generated enum block, D9 stray
  `COMMIT`; SQLite refused before touching the database; a stand-in
  stock engine answering -32601 fails fast.
- D5 correction (2026-11-30, reported to the PAAPI session): PostgreSQL
  allows using a value added by `ALTER TYPE ... ADD VALUE` in the same
  transaction when the enum type was created in that transaction, so the
  spec's D5 (with `001` creating "Kind" in the same deploy) exits 0. D5
  now applies `001` with a normal deploy first, then `002`+`003` with
  the flag (P3901, 55P04, nothing applied); a D5 variant asserts the
  same-transaction case succeeds. The help text's enum note says "added
  to an existing enum".

D-3 evidence (2026-11-30): `MigrateDeploySingleTransaction.test.ts`
13/13 on local PostgreSQL (`prisma_test_db-` names; the per-test
database is dropped by its teardown) and SQLite, against the registry
release 2; full migrate suite 351 passed / 33 failed, the failing set
identical to the T0c run (MySQL down, database-name snapshots).

Engine release 2 (U2, first batch: T0d Rust, D-1, D-2), procedure:

1. Build both wasm packages locally at the release commit after
   `cargo clean -p prisma-schema-build -p query-compiler-wasm -p
build-utils --release --target wasm32-unknown-unknown`: build-utils'
   build script declares no rerun trigger, so a cached build keeps an
   older `GIT_HASH` (observed: `c7493e27` survived even with `GIT_HASH`
   exported). The build script now fails unless every wasm file embeds
   the release commit. Release 2: all 10 query-compiler files and
   prisma-schema-wasm embed `03842a04…`; `forkIdentity()` reports it.
2. Set `DEFAULT_COMMIT` in `build-lossless-schema-engine.yml` to the
   release commit (release 2: `prisma-engines` `791c6c9e67`); the user pushes; CI builds the three schema-engine
   binaries; the user downloads them; checksums and `getForkIdentity`
   checked; pack with `script/pack-schema-engine-package.sh`.
3. The user publishes the five packages at `7.10.1-lossless.2` (tags
   `lossless`, `latest`).
   Release 2 evidence: CI run 46591878343 (push of `791c6c9e67`,
   commit `03842a04`) green on all three jobs; zip digests
   `cf60ce32…` (darwin), `afbfb184…` (x64), `e3dcffd9…` (arm64) match;
   `build-info.txt`: commit `03842a04…`, GLIBC_2.16 / 2.18, macOS 11.0.
   From the packed tarballs: darwin (no quarantine attribute) and
   linux-arm64 (arm64 `node:22-bookworm-slim` with libssl3) print
   `schema-engine-cli 03842a04…` and answer `getForkIdentity` with
   `applyMigrations.singleTransaction`; x64 `--version` verified on the
   CI runner. Packed shasums: query-compiler-wasm `ee76f699…`,
   prisma-schema-wasm `f4d87196…`, schema-engine-darwin-arm64
   `12d04eb2…`, linux-x64 `c532d75a…`, linux-arm64 `a6049a72…`.
4. Switch `prisma`: the five pins, `minimumReleaseAgeExclude`,
   `engines-version` `enginesVersion` set to the release commit (the
   fork's engines, shown as "Default Engines Hash"), lockfile; then the
   T0d TS and D-3 validation, commits.

### Execution decisions for A-C (2026-12-01)

The user asked to implement A, B and C ("Don't mislead me into
believing you are done. Implement all features.") and authorized
pushing to GitHub as necessary (key rule in `~/.claude/CLAUDE.md`:
the SSH key is used only for the requested pushes). Publishing to npm
stays user-owned (two-factor approval).

- Engines affected: only `@prisma-lossless/query-compiler-wasm` (SQL)
  and `@prisma-lossless/prisma-schema-wasm` (DMMF for A's typings).
  The schema-engine binaries are untouched and stay at
  `7.10.1-lossless.2`; `enginesVersion` is informational only.
- Cadence: Rust tasklets first, each committed in `prisma-engines`
  (A-1, A-2, B-1, B-2, C-1, C-2) with snapshot and unit tests. The
  TypeScript tasklets (A-3, A-4, B-3, C-3) are developed against
  local wasm builds through an uncommitted `pnpm-workspace.yaml`
  override (as in T0b) and are not committed while they pass only
  with the override. Then one engine release (`7.10.1-lossless.3`
  of the two wasm packages, published by the user), the pin moves to
  it, the TS tasklets are verified and committed, then Z releases the
  fork packages (user publishes).
- Test oracle for B and C: the connector test kit cannot run as is
  (its executor uses `@prisma/*` workspace packages from a sibling
  checkout and fetches over port 22). Instead a differential check
  runs one seed and a matrix of queries (orderBy forms, skip,
  positive and negative take, cursor on id and on another unique,
  distinct, depth 2, query and join strategies) through the published
  `7.10.1-lossless.1` client (today's in-memory behaviour) and the new
  build, comparing results per parent; plus committed functional
  tests B1-B5 and C1-C3 with expected results computed from the seed
  and transferred-row bounds from a counting adapter.
- Uncommitted TypeScript work is mirrored outside the scratchpad
  (which was cleared once) until it can be committed.

### [DONE] Tasklet A-1: DbClock value through the engine (Rust)

```
Protocol adapter: parse {"$type":"DbClock","value":{"offsetSeconds"}}
into a new value variant carrying a decimal offset (bound as a
placeholder when parameterized). Add a DbClock input type to the query schema
builder in exactly the accepted positions: DateTime scalar filters
equals/not/lt/lte/gt/gte, DateTime write values, and Json path
filters lt/lte/gt/gte. Validation and the DMMF both derive from it;
it is absent from in/notIn, set, Json data, id and unique selectors,
and non-DateTime fields, which yield validation errors. Snapshot,
DMMF and unit tests for accept and reject.
```

PAAPI correction 1: one source of truth for accepted positions, in the
Rust query schema.

Pre-implementation review (A-1 and A-2), 2026-12-01:

- Problem: a query value meaning "the server clock when the statement
  runs", accepted only in the spec's positions, rendered as
  `clock_timestamp()` (plus a bound offset) on PostgreSQL.
- Contract: protocol tag `{"$type":"DbClock","value":{}}` (bare) or
  `{"$type":"DbClock","value":{"offsetSeconds": <Decimal tag or
Param>}}` (offset). Bare and offset differ structurally, so a bare
  clock renders without an interval even though offsets are
  placeholders. Accepted: DateTime, non-list `equals`, `not`
  (shorthand), `lt`/`lte`/`gt`/`gte` in every filter type built from
  the DateTime scalar filter (where, nested `not`, relation filters,
  and groupBy `having` with `_min`/`_max`, which share the types);
  Json `lt`/`lte`/`gt`/`gte` with a `path`; DateTime non-list values
  in create, createMany, update, updateMany and upsert data, nested
  included, except primary-key fields. Rejected by validation: `in`,
  `notIn`, list fields, `set` operations, Json `data`, id fields, any
  other type. Rejected at query build: non-PostgreSQL connectors
  (CockroachDB included) and a Json comparison without `path`.
- Layers (prisma-engines): `ArgumentValue::DbClock` from the protocol
  adapter only (a plain object never matches the clock, a clock never
  matches another object); a `DbClock`-tagged input object in the
  query schema, the single source of the accepted positions; the DMMF
  renders it as the scalar `DbClock` (generators map that name to the
  runtime class); `ConditionValue::DbClock` and
  `ScalarWriteOperation::DbClock` in query-structure; a new PostgreSQL
  capability `DatabaseClock` gates the extractor; quaint nodes for
  `clock_timestamp()`, `make_interval(secs => $n)` and `AT TIME ZONE
'UTC'`; the SQL builder picks bare `clock_timestamp()` for
  `timestamptz` columns and `(clock_timestamp() + offset) AT TIME ZONE
'UTC'` for `timestamp` (Prisma's default `timestamp(3)`), and
  `((col #>> path)::timestamptz)` for Json paths without the
  `JSONB_TYPEOF` guard.
- A-1 and A-2 land together: `ConditionValue` is matched
  exhaustively across the SQL builder, so A-1 alone would need stub
  arms (dead code). One commit, both tasklets.
- Rejected: a new `PrismaValue` variant (ripples through every value
  match and the query-plan format for no gain); accepting a plain
  `{offsetSeconds}` object as the clock (spoofable); computing the
  time in the client; splicing the offset into SQL text (plan-cache
  pollution and injection risk); a separate TS accept list (two
  sources of truth).
- Validation: query-compiler snapshot tests for each position and
  each rendering (timestamp vs timestamptz, bare vs offset, Json
  path, having, createMany, update, upsert); parser and extractor unit
  tests for accept and reject (spoofed object, list, in/notIn, id,
  Json data, SQLite/CockroachDB, Json without path); DMMF snapshot;
  `make pedantic` scope (fmt, clippy) for touched crates.

### [DONE] Tasklet A-2: DbClock SQL rendering (Rust)

```
quaint: clock_timestamp() function, interval addition via
make_interval(secs => $n), AT TIME ZONE 'UTC', and a cast node;
non-PostgreSQL visitors return a clear unsupported error.
sql-query-builder: render the clock in filters before field.value,
in INSERT/UPDATE values, and in Json path comparisons as
((col #>> path)::timestamptz) without the JSONB_TYPEOF guard. Choose
the UTC conversion from the column native type (timestamp vs
timestamptz), offset applied before conversion. Reject on SQLite,
MySQL, SQL Server, CockroachDB at build time. Snapshots per position.
```

Post-implementation review and evidence (A-1 and A-2), 2026-12-01:

- Done as reviewed (one `prisma-engines` commit), with these changes:
  - PostgreSQL gate: the connector capability set is a full 64-bit
    flag set, so the extractor checks the connector flavour
    (`Flavour::Postgres`; CockroachDB, SQLite, MySQL, SQL Server and
    MongoDB are refused with "supported only on PostgreSQL").
  - `@db.Time`/`@db.Timetz` fields refuse the clock (PostgreSQL has no
    time-of-day vs timestamp comparison); `@db.Date` and `timestamp`
    columns get `AT TIME ZONE 'UTC'`, `timestamptz` the bare clock.
  - Writes exclude every field of the model's primary identifier, not
    only `@id` (a model without `@id` is identified by a unique field,
    whose new value the compiler must know without the database).
  - Validation messages for an invalid DateTime now list `DbClock`
    among the allowed types (true; field references appear the same
    way upstream); one core-tests snapshot updated.
  - The unused MongoDB connector and the connector test kit's GraphQL
    adapter got explicit arms (error and unreachable respectively).
  - Constant offsets are numeric string parameters; a parameterized
    offset is a `Float` placeholder (PrismaValueType has no Decimal).
- Evidence: `cargo test -p query-compiler`: the 62 existing snapshots
  unchanged, 8 new `db-clock-*` snapshots (filter with bare, constant
  and placeholder offsets on `timestamptz` and `timestamp`, `not`
  shorthand, Json path `((doc #>> path))::timestamptz`, relation
  filter, create with nested create, createMany, updateMany, upsert,
  groupBy `having`), 10 rejection tests (`in`/`notIn`, non-DateTime,
  list field, Json data, identifier field, spoofed plain object, Json
  without path, `@db.Time`, SQLite, CockroachDB); 2 quaint doctests;
  DMMF: odoo snapshot regenerated, diff 12,264 added `DbClock` scalar
  references and nothing removed; `make test-unit` 1779 passed, 0
  failed (with `CLICOLOR_FORCE=1`; psl's expect tests assume colour);
  `make pedantic` clean. D-2's test file was unformatted and got its
  own formatting commit.
- Not yet verified against a real PostgreSQL: that is A-4, through
  local wasm builds.

### [DONE] Tasklet A-3: DbClock client API and typings (TS)

```
Add DbClock (immutable, plusSeconds/minusSeconds, finite number or
Decimal) and Prisma.dbClock() to the runtime; serialize only real
DbClock instances to the tag; add the json-protocol type; make the
parameterizer bind offsetSeconds. client-generator-ts and -js render
the DbClock input type from the DMMF (from A-1) without their own
accept list. Unit tests for serialization and spoofed tags; type tests
for A6.
```

### [DONE] Tasklet A-4: DbClock functional tests

```
Functional suite on PostgreSQL with the spec schema plus seenAt
DateTime? (timestamp(3)): A1-A3 and A7 on timestamptz and timestamp
columns, A4, A5, and SQLite rejection. Assert from captured SQL that
no timestamp parameter is bound. Document rounding and JSON-string
time zone behavior.
```

Review and status (A-3 and A-4), 2026-12-01:

- Process note: this review was written after the code, not before;
  the design followed the A-1/A-2 review.
- Problem: the client must send the clock only for real `DbClock`
  values, bind its offset, and type it only where the engine accepts it.
- Layers: `DbClock` (immutable, no `toJSON`, finite offsets) and
  `dbClock()` in client-runtime-utils, re-exported by the client
  runtime and as `Prisma.dbClock` / `Prisma.DbClock` by both
  generators; the serializer emits the tag only for instances (a plain
  object with `$type` is sent as `Raw`); the parameterizer binds the
  offset as a `Float` placeholder (unknown tags are otherwise opaque, so
  every offset would compile its own plan); the json-protocol type; the
  generators map the DMMF scalar `DbClock` (A-1) to the runtime type, so
  the typings come from the engine's single accept list.
- Rejected: a TypeScript accept list (second source of truth); a
  `toJSON` on `DbClock` (it would make `InputJsonValue` accept it).
- Evidence (local engines `7.10.1-lossless.3` built from
  `825b89b6d37`, uncommitted `pnpm-workspace.yaml` override):
  `DbClock` unit tests 9/9; serializer 65/65 (bare, offset, spoofed
  object sent as `Raw`); parameterizer 110/110 (offset bound, bare clock
  unchanged, one shape for every offset); client 715 passed / 1
  skipped; client-engine-runtime 262/262; generators 50/50 and 21/21;
  internals: the DMMF size snapshots (chinook, odoo) grow by the
  `DbClock` references and are updated, 2 mysql failures (baseline);
  cli: only `Version` differs (the schema wasm now reports commit
  `825b89b...` while `enginesVersion` is the schema engine's
  `03842a04...`; settled at the release).
- A-4 functional suite `db-clock` (PostgreSQL 7/7, SQLite 1/1, both
  variants type-check): A1 filters on `timestamptz` and `timestamp`,
  no timestamp parameter bound; A2 measured in SQL (`expiresAt`,
  `seenAt` 900 s after `issuedAt`); A3; A4 including the cast error;
  A5; A7 (1 and 1, where `now()` would give 0); A6 at runtime and as
  `@ts-expect-error`; SQLite refused at build time.
- Found, not changed: adapter-pg reads `timestamptz` correctly only in
  UTC sessions (`normalize_timestamptz` replaces any offset with
  `+00:00`; upstream code). On this machine (server `TimeZone`
  America/Los_Angeles) `issuedAt` reads 8 h early; A2 therefore
  measures the stored values in SQL. `column > clock_timestamp()`
  cannot use an index (volatile; sequential scan), while
  `(SELECT clock_timestamp())` can (InitPlan, once per statement,
  after the snapshot). The spec mandates the bare form; documented.
- Status: done in the working tree until engine release 3; committed
  after it, verified against the registry packages (see "Engine
  release 3").

Pre-implementation review (B-1 and B-2), 2026-12-01 (process note:
recorded during implementation; the design below was settled and
reviewed before the code was written):

- Problem: a nested one-to-many read with `take`/`skip`/`cursor` under
  several parents fetches every child and paginates per parent in the
  client (`process` with `linkingFields`).
- Contract: per parent, exactly the rows the in-memory step keeps
  (order, cursor position, skip, |take|, negative take), with the full
  primary key as the final tiebreak; no other child row transferred.
- Oracle first: the functional suite `nested-pagination` (seed per the
  spec plus ties, a nullable order column, a non-primary unique cursor,
  every value type, an implicit m2m, the composite-key `Revision`)
  checks every query against a JavaScript reference of the in-memory
  semantics. Run on the A build (in-memory pagination) it matches on
  every tie-free case under both strategies; ties differ (today's order
  among ties is arbitrary) and the row bounds fail, as expected.
- Layer: `sql-query-builder::per_parent` wraps the query's own select
  (`read::unordered_select`, refactored out of `into_select`: same
  joins, filter, parent link and cursor condition) as
  `(SELECT ..., ROW_NUMBER() OVER (PARTITION BY fk ORDER BY order, pk)
AS rn ...) AS w`; without a cursor `skip < rn <= skip + |take|`; with
  a cursor an inner join with the cursor row's own `(fk, rn)` and
  `c.rn + skip <= rn < c.rn + skip + |take|` (the cursor row has one
  parent, so other parents return nothing; quaint has no `CASE` or
  window aggregate, so no per-partition `MAX`). Outer `ORDER BY fk, rn`
  (`rn DESC` for a negative take: the window counts in the reversed
  order). A `QueryBuilder::build_get_records_per_parent` method; the
  compiler uses it on PostgreSQL for one-to-many children whenever
  pagination would otherwise run in memory (several parents, or an
  unstable or null cursor), without `distinct` (C-2) or m2m.
- Join strategy: nested take/skip are already `LIMIT`/`OFFSET` in the
  lateral join; a nested cursor already falls back to the query
  strategy, which now lands on this SQL path (B-2 for join).
- Rejected: per-parent `LATERAL ... LIMIT` for the query strategy
  (needs a parent row source the child query does not have); a
  `QueryArguments` field (would travel through every builder); keeping
  the cursor search in memory (transfers rows).
- Validation: query-compiler snapshots for take/skip, negative take,
  cursor, unique cursor with skip, and the two existing nested
  pagination snapshots; the functional suite with exact row bounds;
  workspace unit tests; pedantic.

### [DONE] Tasklet B-1: Per-parent window for one-to-many (Rust)

```
For query-strategy nested one-to-many reads on PostgreSQL with take,
skip or cursor, stop extracting in-memory pagination and emit the
ROW_NUMBER() OVER (PARTITION BY fk ORDER BY user order, full pk)
wrapper, filtered to skip < rn <= skip + take, outer ORDER BY fk, rn.
Negative take orders the window reversed and the outer query restores
the requested order. Always append the full primary key as the last
tiebreak. Relation and _count orderBy stay in the inner query. m2m
unchanged. Applies to findFirst parents too. Snapshots.
```

### [DONE] Tasklet B-2: Per-parent cursor (Rust)

```
Keep the cursor condition in the inner query and add
MAX(CASE WHEN pk = cursor THEN 1 END) OVER (PARTITION BY fk) to drop
parents without the cursor row; count rn from the cursor row. Join
strategy: route cursor queries through the B-1 path instead of the
whole-query fallback where possible; any remaining fallback must land
on the B-1/B-2 SQL path so no child row is discarded in memory. B-3
row-count bounds hold under both strategies. Tests.
```

Post-implementation review and evidence (B-1 and B-2), 2026-12-01:

- Done as reviewed, plus: the join strategy also orders a paginated
  nested read on PostgreSQL by the primary key last (lateral
  `ORDER BY ..., pk LIMIT/OFFSET`); without it ties made pages
  non-deterministic under `join` (13 suite failures, all ties). The
  "primary key fields not already ordered by" rule is one helper
  (`ordering::primary_key_tiebreak`) used by both paths.
- Review: the window reuses the query's own select (no second filter,
  join or cursor builder); `IN` chunking still splits parents only;
  with a cursor the query is not chunkable (as before), so the
  repeated parent list is safe.
- Evidence (local wasm, sha256 of the built, installed and client
  runtime copies equal): `nested-pagination` all pass under query and
  join strategies (7 orderings incl. ties, nullable, relation and
  `_count` x 13 pagination forms incl. negative take, skip past the
  end, cursor by id and by `slug`, cursor in another parent's
  children, cursor with negative take; exact transferred-row bounds;
  B4 depth 2; B5 findFirst and findUnique; all value types; implicit
  m2m unchanged; a unique parent with a tie ordering and a cursor), 177
  tests; `db-clock` still 8/8; engine `make test-unit` 1779/0 and
  `make pedantic` clean. Engine commit `f438bc49584`. query-compiler snapshots: the
  two existing nested-pagination snapshots lose their `process` step,
  6 new snapshots (take/skip, negative take, cursor, unique cursor
  with skip, join-strategy tiebreak).
- Found, not fixed (upstream): the join strategy fails on a nested
  `orderBy: { relation: { _count } }` ("column t3.id does not exist");
  the suite skips that combination with a comment.
- Report: PostgreSQL sorts a parent's whole partition (1,005 rows read
  and sorted) but stops the window early (run condition), so only the
  page leaves the database; the spec bounds transferred rows.

### [DONE] Tasklet B-3: Nested pagination functional tests

```
Add a row-counting wrapper around the pg driver adapter for tests.
Seed per spec; B1-B5 under query and join strategies with expected
results computed from the seed; transferred-row bounds; m2m unchanged
test; one-off comparison against stock 7.10.1 recorded as evidence.
```

Pre-implementation review (C-1 and C-2), 2026-12-01:

- Problem: on PostgreSQL `distinct` runs in memory unless
  `nativeDistinct` is on and `orderBy` is empty (query strategy) or
  `orderBy` starts with the distinct fields (join strategy); nested
  distinct always runs in memory.
- Today's semantics (confirmed by the `nested-pagination` suite on the
  B build, which still de-duplicates in memory): rows in query order
  (reversed for a negative take), the SQL cursor condition first, then
  the first row per key, then cursor position, skip and take. A cursor
  on a row that is not its key's first row still starts the page there
  (rows before it are filtered out in SQL). Under the join strategy a
  distinct without `orderBy` is native and ordered by the distinct
  fields, with an arbitrary row per key.
- Layer and design (query strategy, PostgreSQL, top level and nested):
  the B window builder gains a distinct level. Inner: `SELECT DISTINCT
ON (fk..., distinct...) <columns>, <order expressions as columns>
... WHERE <filter, link, cursor> ORDER BY fk..., distinct...,
<order>, <pk>`; the window then numbers those rows per parent by the
  projected order columns and the primary key, and the B outer query
  pages them. Top level: no partition; never batched or chunked (a
  chunk would de-duplicate and page alone), so a list parameter larger
  than the bind limit fails instead of returning wrong rows.
- Join strategy: where the distinct is native today (orderBy empty or
  starting with the distinct fields) it stays native, with the primary
  key appended to its `ORDER BY` so the row per key is deterministic;
  otherwise the whole query falls back to the query strategy, PostgreSQL
  only, checked recursively like the nested cursor.
- `can_distinct_in_db` is not changed: `into_select`'s plain
  `DISTINCT ON` (aggregate, m2m and join callers) would be invalid
  with other orderings; the routing happens at the compiler's
  decision sites, as for B.
- Listed before coding (amendment 19): forms kept in memory on
  PostgreSQL:
  - distinct on a field whose PostgreSQL type has no equality operator
    (`@db.Json` json, `@db.Xml` xml): `DISTINCT ON` cannot compare
    them; today's in-memory step compares their serialized values;
  - nested distinct through an implicit many-to-many relation (out of
    scope per amendment 14, as for B).
- Rejected: flipping `can_distinct_in_db` (breaks the other callers);
  `ROW_NUMBER() = 1` at the top level (the spec asks for `DISTINCT ON`;
  the inner `DISTINCT ON` per parent does the same nested).
- Validation: the suite's distinct matrix (3 keys x 7 orderings x 6
  page forms, nested and top level, both strategies, C1-C3, json and
  xml) with exact row bounds; snapshots; engine unit tests; pedantic.

### [DONE] Tasklet C-1: Top-level DISTINCT ON in SQL (Rust)

```
On PostgreSQL drop the nativeDistinct gate. Emit DISTINCT ON
(distinct cols) ORDER BY distinct cols, user order, full pk in an
inner query and apply user orderBy, skip, take and cursor outside.
Cover scalar, relation and _count orderBy and distinct with cursor.
Any form that cannot be expressed is listed here before coding.
nativeDistinct becomes a no-op on PostgreSQL. Snapshots.
```

### [DONE] Tasklet C-2: Nested distinct per parent (Rust)

```
For nested to-many distinct on PostgreSQL, add ROW_NUMBER() OVER
(PARTITION BY fk, distinct cols ORDER BY user order, full pk) = 1 in
an inner query before the B-1 window; remove in-memory distinct for
PostgreSQL in both strategies. Snapshots.
```

Post-implementation review (C-1 and C-2), 2026-12-01:

- Implemented as reviewed: `QueryArguments::distinct_by_window`
  (PostgreSQL, no `@db.Json`/`@db.Xml` distinct field) is the single
  predicate. The compiler routes a top-level query-strategy read with
  it to `build_get_records_per_parent` with no parent link (one
  window, `Chunkable::No`, never batched) and a nested one-to-many
  read through `reads_per_parent_in_db`, so neither leaves a
  `distinct` or pagination step in memory. The join strategy falls
  back to the query strategy when the distinct is not native
  (`get_relation_load_strategy`, recursive over nested one-to-many
  reads); a native `DISTINCT ON` gets the distinct fields its
  `orderBy` does not list, then the primary key, appended to its
  `ORDER BY` (nested and top level). `nativeDistinct` no longer
  changes anything on PostgreSQL.
- Found during implementation: the projected order column must be
  the ordering's own expression, not `order_column`: for `_count` the
  ordering is `COALESCE(count, 0)` and a bare count would sort rows
  without relations as NULL (first under DESC). Caught by the new
  `nested-distinct-count-orderby` snapshot before any run.
- Test reference corrected (not the SQL): the runtime today applies
  the SQL cursor condition (which keeps the cursor row's ties and,
  on nullable ordering fields, every NULL row; with a NULL cursor
  value every row), then keeps the first row per key, then looks for
  the cursor row and returns no rows when it is gone. The reference
  sliced at the cursor before de-duplicating, which differs only for
  tie or NULL orderings with a cursor on a row that is not its key's
  first; it now follows the runtime. With the primary-key tiebreak
  the SQL is the deterministic form of today's algorithm. The join
  expectation without `orderBy` is native only without pagination:
  `take`, `skip` and `cursor` add Prisma's implicit `orderBy id`,
  which falls back to the query strategy.
- Review: no in-memory step remains for PostgreSQL distinct except
  the listed json/xml and implicit m2m forms; `can_distinct_in_db`
  and its other callers (aggregate, m2m, join) are unchanged; the
  window reuses the query's own select, filter, joins and cursor
  condition; no new contract crosses a trust boundary.
- Evidence (local wasm `dev-engines-c1`, sha256 of built, installed
  and client runtime copies equal): `nested-pagination` 650/650
  (B part plus the distinct matrix: 3 distinct keys x 7 orderings x
  6 page forms, nested and top level, query and join strategies,
  exact transferred-row bounds; C1-C3; json and xml distinct);
  `db-clock` 8/8. query-compiler snapshots: the 7 existing distinct
  snapshots change (in-memory `process` steps replaced by the window,
  native join distinct gains its tiebreak), 4 new ones (top-level
  orderBy, top-level relation orderBy with cursor and negative take,
  top-level native join, nested `_count` orderBy). Engine
  `make test-unit` 1779/0 (`CLICOLOR_FORCE=1`), `make pedantic`
  clean. Engine commit `bf05b13f8ca`.

### [DONE] Tasklet C-3: Distinct functional tests

```
C1-C3 with transferred-row bounds, plus one test per orderBy form
and distinct with cursor, under query and join strategies.
```

Review and status (B-3 and C-3), 2026-12-01:

- One suite, `nested-pagination`, holds both tasklets (shared seed,
  reference and counting adapter), committed together.
- Counting adapter: wraps the pg driver adapter and records every
  query's SQL, columns and row count; bounds count rows carrying the
  `slug` column (child rows), so parent queries do not count.
- Reference: Prisma's in-memory semantics per parent with the primary
  key as the final tiebreak: the SQL cursor condition (rows ordered
  before the cursor row are gone; its ties stay, and on a nullable
  ordering field every NULL row stays, all rows when the cursor value
  is NULL), the first row per distinct key, the cursor row's
  position (no rows when it is gone), skip, take, negative take.
- One-off comparison against stock 7.10.1 (amendment 16): replaced by
  the baseline runs recorded in the B and C reviews (the suite on the
  A and B builds, whose pagination and distinct still ran in memory).
  B: every tie-free case matched. C: every tie-free case matched except
  join-strategy pages without `orderBy` but with pagination, where the
  test wrongly expected the native distinct order (the implicit
  `orderBy id` makes Prisma use the query strategy; corrected); the
  transferred-row bounds and C1's `DISTINCT ON` check failed there, as
  expected before C.
- Evidence: see "Engine release 3" (650/650 against the registry
  packages).

Engine release 3 (2026-12-01):

- Built from `prisma-engines` `bf05b13f8ca` (A, B and C) with
  `GIT_HASH` pinned; `check-lossless-wasm-package.sh` passes for both
  packages; every wasm file embeds the commit. Before publishing, the
  tarballs were tested through the local override: built, installed
  and client-runtime wasm sha256 equal (`0817702b...`),
  `nested-pagination` 650/650, `db-clock` 8/8.
- Published by the user from those tarballs (`npm publish <tgz>
--access public --tag lossless`, then `npm dist-tag add ... latest`):
  `@prisma-lossless/query-compiler-wasm@7.10.1-lossless.3` (shasum
  `a15cb6e3...`) and `@prisma-lossless/prisma-schema-wasm@
7.10.1-lossless.3` (`8c9a8f0d...`); dist-tags `latest` and
  `lossless`. The schema-engine binaries stay at `7.10.1-lossless.2`.
- Pin: manifests, `minimumReleaseAgeExclude` and the lockfile move to
  `.3` (lockfile: only the two packages change, with the published
  integrity hashes; no local paths). pnpm verifies the release age of
  existing lockfile entries before resolving, so the install ran once
  with `.2` also excluded; the committed file excludes only `.3`, and
  `pnpm install --frozen-lockfile` passes with it.
- CLI `Version`: the schema wasm reports its own commit
  (`bf05b13f8ca...`), no longer equal to `enginesVersion`
  (`03842a04...`, the schema engine's); upstream's test already notes
  the two need not match. The snapshot names the commit literally.
- Validation against the registry packages: `pnpm build` 44/44;
  runtime wasm equal to the tested release; client-runtime-utils 15,
  client-engine-runtime 262, generators 50 and 21, internals 176 (the
  2 mysql failures are the known no-server baseline), cli 282 (after
  the snapshot update), root `scripts` tests 59; functional
  `nested-pagination` 650/650 and `db-clock` 8/8 on PostgreSQL,
  `db-clock` 1/1 on SQLite.

### [DONE] Tasklet Z: Release validation

```
Rebuild fork engines with all changes, bump to the next fork version,
repo-root pnpm build and pnpm test (environment exceptions recorded),
engine test suites for touched crates, publish dry run of all fork
packages including the new engine packages.
```

Pre-implementation review (Z), 2026-12-01:

- Problem: the published fork packages are `7.10.1-lossless.1`
  (without A-C); the tree now carries A-D features and pins engine
  release 3. npm versions are immutable, so a release needs a new
  version.
- Contract: every fork package records one release version, every
  `@prisma-lossless/*` specifier names it, and the publish script's
  `--lossless-public-release` argument matches
  (`validateLosslessPublicPackageMetadata`); engine pins are not fork
  package versions and stay (`.3` wasm, `.2` schema engine).
- Change: `7.10.1-lossless.1` becomes `7.10.1-lossless.2` in every
  file outside `docs/plans` that names it (67 files: package
  versions and specifiers, the two root publish scripts,
  MIGRATION_FROM_PRISMA.md's install instructions, CLI and generator
  test snapshots that print the version, publish script tests); the
  lockfile follows by `pnpm install`. Plan documents keep their
  historical `.1` references.
- Rejected: publishing over `.1` (impossible); bumping only the
  packages that changed (the validator requires one version across
  the published graph, and mixed versions would break the documented
  install line).
- Validation: no `7.10.1-lossless.1` left outside `docs/plans` and
  the lockfile's history-free entries; repo-root `pnpm build` and
  `pnpm test` (environment exceptions recorded against the known
  baseline); `pnpm publish-lossless-public-dryrun` for all 15
  packages; engine suites already run for the touched crates
  (`make test-unit` 1779/0, pedantic clean at `bf05b13f8ca`). The
  user publishes.

Post-implementation review and evidence (Z), 2026-12-01:

- Applied as reviewed: 67 files (with `perl`, a following digit
  excluded); the lockfile changes only the 167 fork version lines; no
  `7.10.1-lossless.1` remains outside `docs/plans`.
- Repo-root `pnpm build` 44/44. Repo-root `pnpm test` stopped at
  `adapter-better-sqlite3`; every later package's `test` ran in the
  same order and environment: all pass (client 716 passed / 1
  skipped, cli 267, client-engine-runtime 262, query-plan-executor
  115, generators 50 and 21, all adapters, engines, config, ...)
  except the recorded exceptions, unchanged: `adapter-better-sqlite3`
  (upstream `UniqueConstraintViolation` test), internals 2 mysql
  `createDatabase`, migrate 33 (identical set to the plan 020 run),
  integration-tests 260 (mysql and mariadb files only).
- `pnpm publish-lossless-public-dryrun` (argument updated to `.2`):
  exit 0, all 15 packages at `7.10.1-lossless.2` on the `lossless`
  tag, then `latest`.
- Engines: release 3 (`bf05b13f8ca`) for the two wasm packages,
  validated above; schema engine `7.10.1-lossless.2` unchanged.
- Pending (user-owned): `pnpm publish-lossless-public` for
  `7.10.1-lossless.2`.

### Bugs found during A-C (user: "all three bugs are in scope",

2026-12-01)

Order: F-1, F-2, F-3, then one engine release (`7.10.1-lossless.4` of
the two wasm packages, user-published), the pin, and a fork release
validation as in Z. Each fix starts with a test that fails before it.

### [DONE] Tasklet F-1: One database clock per statement

```
Render every DbClock in a PostgreSQL statement as a read of one
statement-level CTE: WITH "__prisma_clock" AS (SELECT
clock_timestamp() AS "statement_timestamp") prefixed to the
statement (merged into an existing WITH), each clock (SELECT
"__prisma_clock"."statement_timestamp" FROM "__prisma_clock"),
offset and AT TIME ZONE 'UTC' applied around it.
One instant per statement, and an index on the compared column is
usable. Other connectors fail fast if a clock reaches their visitor.
Tests: quaint unit tests (one and two clocks, existing WITH, insert,
update), the db-clock snapshots, functional A8 (one instant across an
updateMany) and A9 (EXPLAIN uses the index).
```

Pre-implementation review (F-1), 2026-12-01:

- Observed: `"expiresAt" > clock_timestamp()` cannot use an index
  (EXPLAIN: sequential scan with a filter); `clock_timestamp()` is
  volatile and evaluated per row, so one `updateMany` stamped 50,000
  rows with 192 distinct values.
- Violated contract: "the server clock when the statement runs" is
  one instant per statement (user, 2026-12-01: "determined once per
  statement, not once per evaluation"), and a clock filter must be
  usable as an index condition.
- Layer: quaint's PostgreSQL visitor, which renders the clock (A-2).
  The visitor records that a clock was rendered and prefixes the
  statement-level CTE after visiting; an existing leading `WITH` gets
  the clock CTE as its first entry.
- Evidence (PostgreSQL 18, 100,000 rows): the CTE form gives `Index
Scan ... Index Cond: (exp > (InitPlan 2).col1 ...)` on `timestamptz`
  and `timestamp(3)` (with `AT TIME ZONE 'UTC'`), and two references
  share one evaluation; 50,000 updated rows carry 1 distinct stamp.
  Without `MATERIALIZED`: PostgreSQL never inlines a CTE calling a
  volatile function, and the keyword is a syntax error before 12.
- Rejected: `(SELECT clock_timestamp())` per reference (index usable,
  but two references in one statement read two instants);
  `now()`/`statement_timestamp()` (transaction or statement start,
  not when the statement runs; A7); a client-side timestamp (spec).
- Validation: as listed in the tasklet; the existing db-clock
  snapshots and functional tests (A1-A7) still pass.

Post-implementation review (F-1), 2026-12-01 (approved by the user
2026-12-01):

- quaint: `Visitor::visit_db_clock` (default: an error, "supported
  only on PostgreSQL", so another visitor never renders other SQL);
  the PostgreSQL visitor renders `(SELECT "__prisma_clock"."statement_timestamp" FROM
"__prisma_clock")` with the offset and `AT TIME ZONE 'UTC'` around
  it, records the use, and after visiting prefixes the CTE (first entry
  of an existing `WITH`/`WITH RECURSIVE`). Only one layer changes; the
  compiler's PostgreSQL gate stays the guard for CockroachDB, which
  shares the visitor.
- Red on `.3`: A8 5,000 distinct `expiresAt` stamps (14 for
  `timestamp(3)` `seenAt`) after one `updateMany`; A9 `Seq Scan` with
  `enable_seqscan = off`.
- Evidence (dev wasm `903df3d7...`, built, installed and runtime copies
  equal): quaint visitor tests 201/201 (6 new: two clocks one CTE,
  subquery, existing `WITH`, insert and update, no clock no CTE, other
  visitors refuse), doctests 110/110; quaint's live-database tests need
  `TEST_PSQL`/`TEST_MYSQL`/`TEST_MSSQL` servers (not run; they do not
  render the clock); query-compiler: 8 db-clock snapshots and the
  `db_clock.rs` acceptance test updated to the CTE form; `make
test-unit` 1779/0, `make pedantic` clean. Functional db-clock 12/12
  on PostgreSQL: A1-A7, A8 (1 and 1 distinct stamps), A9 (`Index
Cond`), and every statement shape executed (createMany, upsert both
  branches, update, groupBy `having`, relation filter, join and query
  nested filters, a nested cursor page, a top-level distinct window,
  deleteMany); SQLite 1/1; both type-check.
- Documented: one instant per SQL statement; an operation with several
  statements reads the clock once per statement.
- User review (2026-12-01): approved, with the CTE column named
  `statement_timestamp` rather than `now`, which suggested
  PostgreSQL's `now()` (the transaction start). Renamed in quaint, the
  tests, snapshots (identical apart from the name once whitespace is
  ignored), docs and this plan.

### [DONE] Tasklet F-2: adapter-pg keeps timestamptz offsets

```
normalize_timestamptz (adapter-pg conversion.ts) replaces whatever
UTC offset PostgreSQL sends with +00:00, so a timestamptz read in a
session whose TimeZone is not UTC is shifted by the offset. Keep the
offset (ISO 'T' separator, +HH or +HH:MM as sent; the runtime's
normalizeDateTime already accepts both); convert an offset with
seconds (historical zones) to UTC. Same for timestamptz arrays.
Write path (found by the functional test): formatDateTime sends a
DateTime parameter as UTC wall-clock time without an offset, so
PostgreSQL reads a timestamptz parameter in the session's time zone;
append +00:00 (a timestamp column ignores the offset).
Tests: unit tests for -08, +05:30, +00 and seconds offsets, arrays,
and the parameter format; functional: a client whose session TimeZone
is America/Los_Angeles writes and reads timestamptz instants
unchanged (stored epoch, typed and raw reads, the clock default).
```

Pre-implementation review (F-2), 2026-12-01:

- Observed: on a server with `TimeZone` America/Los_Angeles,
  `issuedAt` (`timestamptz`) reads 8 h early through adapter-pg (A-4
  had to measure A2 in SQL).
- Violated contract: a `DateTime` read back equals the stored
  instant, whatever the session time zone.
- Layer: adapter-pg's result conversion, the side that discards the
  offset (upstream 7.10.1 code, unchanged in the fork). Not the
  session (forcing `TimeZone=UTC` on connect would hide the bug and
  change raw-query and `AT TIME ZONE` behaviour for users).
- Rejected: setting the session time zone in the adapter; converting
  in client-engine-runtime (it already handles offsets correctly).
- Validation: unit tests fail before (offset replaced) and pass
  after; db-clock A2 also checks the client-side values; the
  functional test forces a non-UTC session so it does not depend on
  the server's configuration.
- Subproblem found during implementation (write path): the functional
  test stored `2026-07-01T12:34:56.789Z` 7 h late (PDT): parameters
  carried no offset. Same layer (adapter-pg `mapArg`); PostgreSQL
  ignores an offset in a literal cast to `timestamp`, verified in a
  Los Angeles session (`timestamp` keeps 12:34:56.789, `timestamptz`
  gets the instant). Rejected: per-`dbType` handling (raw-query
  parameters carry no `dbType`). The three existing `mapArg` datetime
  tests asserted the offset-less format and are updated. Siblings
  adapter-neon and adapter-ppg carry the same code; not published by
  the fork, reported only.

Post-implementation review (F-2), 2026-12-01 (approved by the user
2026-12-01):

- Reads: `normalize_timestamptz` keeps `+HH:MM` (pads `+HH`), converts
  seconds offsets to UTC keeping the fraction, keeps arrays. Writes:
  `formatDateTime` appends `+00:00`.
- Red before: 5 of 6 read tests and the 3 parameter tests failed; the
  functional test stored the instant 7 h late and read it shifted.
- Evidence: adapter-pg 77/77; functional F-2 in db-clock (Los Angeles
  session: `SHOW TimeZone`, write and typed read round trip, stored
  epoch, `issuedAt` default equal to the database epoch, raw read)
  passes.

### [DONE] Tasklet F-3: Join strategy, nested orderBy \_count

```
In the join strategy, a nested to-many read ordered by
{ relation: { _count } } directly (no intermediate hop) fails with
"column t3.id does not exist": order_by_selection selects the
linking fields of the first intermediary hop, which is empty, so the
key the count joins on is not projected by the inner select. Use the
first hop of the full path (the aggregated relation itself when
there is no intermediate hop). Tests: query-compiler snapshot
nested-count-orderby-join (projects t2.id); the nested-pagination
suite stops skipping _count under the join strategy.
```

Pre-implementation review (F-3), 2026-12-01:

- Observed: snapshot of `Employee.managed` ordered by `managed._count`
  under `relationLoadStrategy: join`: the middle select joins the
  count `ON ("t3"."id" = ...)` but the inner select projects only the
  JSON object.
- Violated contract: the inner select carries every column the middle
  select's ordering joins on (the comment on `order_by_selection`).
- Layer: `sql-query-builder::select::order_by_selection` (upstream
  code). With `take` it worked only because B's primary-key tiebreak
  projects the key.
- Rejected: projecting the primary key always (hides the wrong
  selection for other linking fields).
- Validation: the snapshot fails before (no `"t2"."id"` in the inner
  select) and passes after; the functional matrix covers `_count`
  under both strategies.

Post-implementation review (F-3), 2026-12-01 (approved by the user
2026-12-01):

- `order_by_selection` uses `first_hop_linking_fields(&x.path)` for
  to-many aggregations; no other snapshot changes.
- Red on `.3`: functional F-3 under join fails with "The column `t3.id`
  does not exist" (query strategy passes); the suite's two join
  `_count` skips are removed.
- Evidence: snapshot `nested-count-orderby-join` projects `"t2"."id"`;
  nested-pagination 701/701 (adds the join `_count` cases of the B and
  C matrices and F-3 under both strategies) on the dev wasm.

Engine release 4 and validation (F-1 to F-3), 2026-12-01:

- User approval of F-1 to F-3 (2026-12-01), with the CTE column named
  `statement_timestamp`. Engine commits `d2f483af901` (F-1) and
  `59eaecc0650` (F-3), pushed.
- Release 4 built from `59eaecc0650` (`GIT_HASH` pinned, both package
  checks pass, every wasm file embeds the commit), tested through the
  local override before publishing (`nested-pagination` 701/701,
  `db-clock` 12/12 on PostgreSQL and 1/1 on SQLite), published by the
  user from those tarballs: `@prisma-lossless/query-compiler-wasm@
7.10.1-lossless.4` (shasum `db410422...`) and `@prisma-lossless/
prisma-schema-wasm@7.10.1-lossless.4` (`0f9f4885...`), dist-tags
  `latest` and `lossless`. The CDN served the tarball some minutes
  after the metadata; the pin was retried until it installed.
- Pin: manifests, `minimumReleaseAgeExclude` and the lockfile move to
  `.4` (only the two packages change, published integrity hashes);
  CLI `Version` names `7.10.1-lossless.4 (59eaecc0650...)`. The fork
  packages stay `7.10.1-lossless.2`, not yet published.
- Gate on the pinned tree: `pnpm build` 44/44; runtime wasm equal to
  the release (`97d4f22b...`); functional suites as above; root
  `pnpm test` and each later package: only the recorded exceptions
  (adapter-better-sqlite3 upstream test, internals 2 mysql, migrate
  33 identical, integration-tests mysql and mariadb files); client
  716 / 1 skipped, cli 267, adapter-pg 77; publish dry run of all 15
  packages exits 0; no test database left behind.

Fork release 7.10.1-lossless.2 (2026-12-01):

- Published by the user with `pnpm publish-lossless-public` from
  `5514a8da54` (features A-E, F-1 to F-3, engine wasm `.4`, schema
  engine `.2`): all 15 packages on `lossless` and `latest`; `client`
  and `dev` became visible about 3 minutes after the others.
- Registry smoke test (fresh install of client, adapter-pg and cli
  at `.2`, no database): `prisma-lossless --version` reports PSL
  `7.10.1-lossless.4 (59eaecc0650...)` and schema engine
  `03842a04...`; `generate` succeeds; the installed client's
  PostgreSQL query compiler is byte-identical to the tested release
  (`97d4f22b...`); no stock `@prisma/*` package installed.

Open points to settle during the relevant tasklet reviews:

- SAVEPOINT/RELEASE inside a kept BEGIN ... COMMIT block (D-1).
- Whether join-strategy cursor can avoid the whole-query fallback
  (B-2).
- Engine test harness availability for PostgreSQL in prisma-engines
  (D-2, A-2).
