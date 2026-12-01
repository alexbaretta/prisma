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

### [ ] Tasklet T0d: Fork engine identity

```
Expose a fork marker from the schema engine (e.g. in --version and an
RPC capability) and from the query compiler, so TS can fail fast when
a stock engine is used with fork-only features (needed by D, point
28). Tests for match and mismatch.
```

### [ ] Tasklet D-1: Transaction-control scanner (Rust)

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

### [ ] Tasklet D-2: Single-transaction apply (Rust)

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

### [ ] Tasklet D-3: migrate deploy --single-transaction (TS)

```
Add --single-transaction to MigrateDeploy (args, help, completion),
pass it through Migrate.applyMigrations and EngineArgs types, reject
non-postgresql providers before calling the engine, and fail fast via
T0d if the engine lacks the capability. Functional tests D1-D9 in
packages/migrate against local PostgreSQL, D6 per the amendment, D7
also asserting the stored checksum equals the original file's.
Docs: lock timeout, ALTER TYPE ADD VALUE limit, long-lock warning.
```

### [ ] Tasklet A-1: DbClock value through the engine (Rust)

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

### [ ] Tasklet A-2: DbClock SQL rendering (Rust)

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

### [ ] Tasklet A-3: DbClock client API and typings (TS)

```
Add DbClock (immutable, plusSeconds/minusSeconds, finite number or
Decimal) and Prisma.dbClock() to the runtime; serialize only real
DbClock instances to the tag; add the json-protocol type; make the
parameterizer bind offsetSeconds. client-generator-ts and -js render
the DbClock input type from the DMMF (from A-1) without their own
accept list. Unit tests for serialization and spoofed tags; type tests
for A6.
```

### [ ] Tasklet A-4: DbClock functional tests

```
Functional suite on PostgreSQL with the spec schema plus seenAt
DateTime? (timestamp(3)): A1-A3 and A7 on timestamptz and timestamp
columns, A4, A5, and SQLite rejection. Assert from captured SQL that
no timestamp parameter is bound. Document rounding and JSON-string
time zone behavior.
```

### [ ] Tasklet B-1: Per-parent window for one-to-many (Rust)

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

### [ ] Tasklet B-2: Per-parent cursor (Rust)

```
Keep the cursor condition in the inner query and add
MAX(CASE WHEN pk = cursor THEN 1 END) OVER (PARTITION BY fk) to drop
parents without the cursor row; count rn from the cursor row. Join
strategy: route cursor queries through the B-1 path instead of the
whole-query fallback where possible; any remaining fallback must land
on the B-1/B-2 SQL path so no child row is discarded in memory. B-3
row-count bounds hold under both strategies. Tests.
```

### [ ] Tasklet B-3: Nested pagination functional tests

```
Add a row-counting wrapper around the pg driver adapter for tests.
Seed per spec; B1-B5 under query and join strategies with expected
results computed from the seed; transferred-row bounds; m2m unchanged
test; one-off comparison against stock 7.10.1 recorded as evidence.
```

### [ ] Tasklet C-1: Top-level DISTINCT ON in SQL (Rust)

```
On PostgreSQL drop the nativeDistinct gate. Emit DISTINCT ON
(distinct cols) ORDER BY distinct cols, user order, full pk in an
inner query and apply user orderBy, skip, take and cursor outside.
Cover scalar, relation and _count orderBy and distinct with cursor.
Any form that cannot be expressed is listed here before coding.
nativeDistinct becomes a no-op on PostgreSQL. Snapshots.
```

### [ ] Tasklet C-2: Nested distinct per parent (Rust)

```
For nested to-many distinct on PostgreSQL, add ROW_NUMBER() OVER
(PARTITION BY fk, distinct cols ORDER BY user order, full pk) = 1 in
an inner query before the B-1 window; remove in-memory distinct for
PostgreSQL in both strategies. Snapshots.
```

### [ ] Tasklet C-3: Distinct functional tests

```
C1-C3 with transferred-row bounds, plus one test per orderBy form
and distinct with cursor, under query and join strategies.
```

### [ ] Tasklet Z: Release validation

```
Rebuild fork engines with all changes, bump to the next fork version,
repo-root pnpm build and pnpm test (environment exceptions recorded),
engine test suites for touched crates, publish dry run of all fork
packages including the new engine packages.
```

Open points to settle during the relevant tasklet reviews:

- SAVEPOINT/RELEASE inside a kept BEGIN ... COMMIT block (D-1).
- Whether join-strategy cursor can avoid the whole-query fallback
  (B-2).
- Engine test harness availability for PostgreSQL in prisma-engines
  (D-2, A-2).
