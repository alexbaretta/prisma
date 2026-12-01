# Feature E: Full Transaction Mode in One `BEGIN` (Read-back)

Status: APPROVED 2026-11-30 by the user (as the requester preferred). Requested by the PAAPI
session (peer message 2026-11-30, SPEC.md "Feature E (2026-11-30)");
peer messages are inputs, not approval.

Branch: `target-7.10.1-lossless` (prisma only; no prisma-engines change).

## 1. Requirement restated

An interactive or batch transaction states isolation level, access mode
and deferrability; on PostgreSQL the adapter sends them in the single
`BEGIN` that starts the transaction, with no `SET TRANSACTION` and no
extra round trip.

- API: `$transaction(fn, { isolationLevel?, accessMode?, deferrable?,
maxWait?, timeout? })`, and the same options for
  `$transaction([...], options)`.
- `accessMode`: `'ReadWrite'` (default) or `'ReadOnly'`. `deferrable`:
  boolean, default `false`, allowed only with `Serializable` +
  `ReadOnly`; any other combination is rejected when the transaction is
  requested, before any statement is sent.
- PostgreSQL (`@prisma-lossless/adapter-pg`): exactly one statement, e.g.
  `BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE`; no options
  sends plain `BEGIN`.
- Adapters that cannot honor `accessMode` or `deferrable` reject them
  clearly instead of ignoring them.

## 2. Verified current state

- `adapter-pg/src/pg.ts:207-235`: `startTransaction(isolationLevel?)`
  sends `BEGIN`, then `SET TRANSACTION ISOLATION LEVEL ...` (two round
  trips).
- `driver-adapter-utils/src/types.ts:268`: `startTransaction(
isolationLevel?: IsolationLevel): Promise<Transaction>`; ten adapters
  implement it (pg, neon, ppg, planetscale, mariadb, mssql, libsql, d1
  http and worker, better-sqlite3).
- `client-engine-runtime/src/transaction-manager/transaction-manager.ts`:
  `#validateOptions` (maxWait, timeout, isolation level) and
  `startTransaction(options.isolationLevel)` at line 216.
- Client types: `isolationLevel`/`maxWait`/`timeout` in
  `client/src/runtime/core/types/exported/Extensions.ts:301,305`,
  `ExtensionsInternalArgs.ts`, `QueryEngine.ts`, `Transaction.ts`,
  `Engine.ts`, `PrismaPromise.ts`; `getPrismaClient.ts:492,790,841`
  pass `isolationLevel` and the constructor default
  `transactionOptions.isolationLevel`.
- Accelerate path: `RemoteExecutor.startTransaction` forwards options to
  the remote service.
- Rust: none. The query compiler never sees transaction options and the
  schema engine is not involved. Confirmed.

## 3. Points to settle (user decisions marked U)

1. (UE1) Adapter scope. The interface change reaches all ten adapters.
   Proposed: `adapter-pg` implements the full mode in one `BEGIN`; the
   other PostgreSQL adapters (`adapter-neon`, `adapter-ppg`) and all
   non-PostgreSQL adapters keep their current isolation behavior and
   reject `accessMode: 'ReadOnly'` or `deferrable: true` with a clear
   error. Alternative: implement the single `BEGIN` in neon and ppg too.
2. (UE2) Constructor defaults. `new PrismaClient({ transactionOptions:
{ isolationLevel } })` sets a default today. Proposed: also accept
   `accessMode` and `deferrable` there, with the same validation, so the
   options behave like `isolationLevel`. Alternative: per-call only.
3. Validation layer: the combination rule (`deferrable` only with
   explicit `Serializable` + `ReadOnly`) lives in the transaction
   manager's `#validateOptions`, so it runs before any connection is
   acquired (E4). An unspecified isolation level with `deferrable` is
   rejected (the database default is not Serializable).
4. Accelerate (`RemoteExecutor`): rejects `accessMode`/`deferrable`
   clearly (the remote service is stock).
5. Typings: `accessMode?: 'ReadWrite' | 'ReadOnly'` and `deferrable?:
boolean` in every options type above, plus a
   `Prisma.TransactionAccessMode` constant mirroring
   `Prisma.TransactionIsolationLevel`.
6. Adapter interface: `startTransaction(options?: {
isolationLevel?, accessMode?, deferrable? })` (one options object, as
   requested). This is a breaking change for any out-of-repo adapter
   written against the stock interface; the fork publishes only
   `adapter-pg` and `driver-adapter-utils`, so it is accepted.
7. (UE3) E1 statement logging. Enabling `log_statement` on the user's
   local server would change server configuration. Proposed: run E1-E5
   against a throwaway `postgres:18-alpine` container started with
   `-c log_statement=all` (as for the D-2 engine tests), asserting on
   its log; E2-E5 also run in the normal local functional suite.
8. Ordering (UE4). The consumer needs E before A-D. E is TypeScript only,
   so it needs no engine release. Proposed: finish the in-flight D work
   (release 2 publish, switch, commits), then E, then a fork release
   (the Z steps) containing T0, D and E, then A, B, C.

User decisions (2026-11-30): UE1 adapter-pg only (others reject
`accessMode: 'ReadOnly'` and `deferrable: true`); UE2 no constructor
defaults (per-call options only; `transactionOptions` unchanged); UE3
E1-E5 in a throwaway `postgres:18-alpine` container with
`log_statement=all`; UE4 order: finish D, then E, then a fork release
with T0, D and E, then A, B, C.

## 4. Tasklets (APPROVED)

### [DONE] Tasklet E-1: Transaction mode through the adapter interface

```
Change SqlDriverAdapter.startTransaction to take one options object
{ isolationLevel?, accessMode?, deferrable? }. adapter-pg builds one
BEGIN [ISOLATION LEVEL x] [READ ONLY|READ WRITE] [DEFERRABLE] and drops
the separate SET TRANSACTION; no options sends plain BEGIN. Other
adapters keep their isolation handling and reject accessMode ReadOnly
or deferrable true (per UE1). Unit tests: the exact BEGIN for every
combination, plain BEGIN, and rejection in each other adapter.
```

Pre-implementation review (E-1), 2026-11-30:

- Code facts: `SqlDriverAdapter.startTransaction(isolationLevel?)` is
  implemented by ten adapters (`adapter-neon` has two classes) and
  wrapped by `driver-adapter-utils` `binder.ts` (error capture) and
  `mock.ts`; callers are the client runtime's transaction manager and
  `query-plan-executor` (`logic/adapter.ts:138`, a public package whose
  own server API accepts transaction options).
- Problem: adapter-pg starts a transaction with two statements (`BEGIN`,
  then `SET TRANSACTION ISOLATION LEVEL ...`) and cannot express access
  mode or deferrability at all.
- Contract: `startTransaction(options?: TransactionStartOptions)` with
  `{ isolationLevel?, accessMode?: 'READ WRITE' | 'READ ONLY',
deferrable?: boolean }` (adapter-level spellings, like
  `IsolationLevel`); adapter-pg sends exactly one `BEGIN` carrying the
  given parts in PostgreSQL order (isolation, access mode,
  deferrability) and plain `BEGIN` without options; every other adapter
  honors `isolationLevel` exactly as today and throws a typed
  `UnsupportedTransactionMode` driver-adapter error for `accessMode:
'READ ONLY'` or `deferrable: true` before touching the connection.
- Layer: `driver-adapter-utils` (interface, shared options type, error
  kind and a shared guard used by the non-supporting adapters, so the
  rejection is not duplicated ten times); `adapter-pg` (the `BEGIN`
  rendering); the other adapters only change signature and call the
  guard. `query-plan-executor` passes `{ isolationLevel }` (its server
  API is unchanged: E is not about the remote executor).
- Rejected: keeping a second `SET TRANSACTION` for the new parts (the
  requirement is one statement); silently ignoring `READ ONLY` in other
  adapters (a write would succeed where the caller asked for read
  only); a positional `startTransaction(isolation, accessMode,
deferrable)` (the requester asked for one options object).
- Validation: adapter-pg unit tests asserting the single statement for
  every isolation level x access mode x deferrability combination
  allowed at this layer and plain `BEGIN`; guard unit tests; each other
  adapter rejects READ ONLY and deferrable (unit level, no database);
  `pnpm build`; adapter and client unit suites.

Post-implementation review and evidence (E-1), 2026-12-01:

- Done as reviewed: `TransactionStartOptions` and
  `TransactionAccessMode` in `driver-adapter-utils`; new error kind
  `UnsupportedTransactionMode { mode }` mapped to P2023 in
  `client-engine-runtime`'s user-facing errors (the only exhaustive
  switch on kinds); `assertIsolationLevelOnlyTransactionMode` and
  `nonDefaultTransactionModeParts` shared by the nine isolation-only
  adapters, each calling the guard first; adapter-pg's
  `renderBeginStatement` gives the single `BEGIN`; the transaction
  manager passes `{ isolationLevel }` (E-2 adds the rest);
  `query-plan-executor` passes the options through, server API
  unchanged. The parameter is `startOptions` because several adapters
  already declare a local `options` (phantom-query settings).
- Product path: every transaction still starts through
  `SqlDriverAdapter.startTransaction`; nothing is duplicated (one
  renderer, one guard); no silent fallback (unsupported modes throw a
  typed driver error before touching the connection).
- Evidence: `pnpm build` 44/44; adapter-pg 68/68 (new `begin.test.ts`:
  every isolation x access mode x deferrable combination, the E1 modes,
  plain `BEGIN`, and exactly one statement sent by `startTransaction`
  through a mocked connection); `driver-adapter-utils` 14/14 (new test
  script); adapter-libsql 30/30 (rejects `READ ONLY` and `DEFERRABLE`
  in-memory, accepts explicit `READ WRITE`); static check
  `scripts/adapter-transaction-mode.test.ts` 19/19 (each isolation-only
  adapter's `startTransaction` starts with the guard; adapter-pg has no
  `SET TRANSACTION`); neon 8/8, ppg 41/41, mariadb 44/44, mssql 90/90,
  planetscale 4/4, d1 4/4; better-sqlite3 10/11 (the known
  `UniqueConstraintViolation` `table` baseline failure from upstream);
  `client-engine-runtime` 247/247; `query-plan-executor` 115/115;
  client 697 passed / 1 skipped; eslint 0 errors.

### [DONE] Tasklet E-2: Client options, validation and typings

```
Add accessMode and deferrable to $transaction (interactive and batch)
options (not the constructor transactionOptions, per UE2), the internal
option types and the transaction manager; validate the combination in
#validateOptions before any connection is acquired; reject them on the
Accelerate path; generator typings and Prisma.TransactionAccessMode.
Unit tests for validation (success and every rejected combination)
and type tests.
```

Pre-implementation review (E-2), 2026-12-01:

- Code facts: user options flow `getPrismaClient` (`_transactionWith
Callback`, batch `_transactionWithArray`) -> `Tx.Options` (client
  core types, user spellings such as `Serializable`) -> `ClientEngine.
transaction('start')` and its batch path, which convert the isolation
  level to adapter spelling -> executor -> `client-engine-runtime`
  `TransactionManager` (`#validateOptions`, then the adapter);
  `RemoteExecutor` (Accelerate) forwards options to a remote service.
  Generated typings come from `client-generator-ts` and `-js`
  (`PrismaClient.ts` batch and interactive option types, gated on the
  DMMF enum `TransactionIsolationLevel`) and from the runtime's
  `Extensions.ts`.
- Contract: `$transaction(fn | [...], { accessMode?: 'ReadWrite' |
'ReadOnly', deferrable?: boolean, ... })` reaches the adapter as
  `READ WRITE`/`READ ONLY` and `deferrable`; `deferrable: true` is
  accepted only with an explicit `Serializable` + `ReadOnly` and is
  otherwise rejected with a clear `TransactionManagerError` before any
  connection is acquired; no constructor default (UE2); the Accelerate
  path rejects both options; `Prisma.TransactionAccessMode` exists in
  the generated namespace where `TransactionIsolationLevel` does.
- Layer: validation in the transaction manager (owns option
  validation, runs before `#startTransactionImpl`); spelling conversion
  in `ClientEngine` next to the isolation-level conversion; typings in
  both generators (the constant rendered by the existing `Enum` renderer
  from a fixed definition, since the DMMF has no such enum).
- Rejected: validating in the client facade only (the
  `query-plan-executor` path and future callers would bypass it);
  defaulting `accessMode` to `ReadWrite` when unset (adapter-pg would
  then always send `READ WRITE`, changing E5's plain `BEGIN`).
- Validation: transaction-manager unit tests (accepted combinations
  reach the adapter with the right options; every rejected combination
  throws before `startTransaction` is called); ClientEngine conversion
  test; RemoteExecutor rejection test; generator snapshot updates;
  type tests for the new options; `pnpm build`.

Post-implementation review and evidence (E-2), 2026-12-01:

- Done as reviewed, plus three gaps closed so nothing is silently
  ignored: a compacted batch (one query, normally no transaction) gets
  its own transaction when `accessMode` or `deferrable` is set; a nested
  interactive transaction (which reuses the outer one) refuses both; the
  constructor's `transactionOptions` refuses both (UE2: per call only).
  `ClientEngine` passes only timing and isolation as client-wide
  defaults. `Prisma.TransactionAccessMode` comes from both generators'
  `DMMFHelper.schema` (`withTransactionAccessMode` adds the enum where
  `TransactionIsolationLevel` exists), so every place that renders the
  Prisma-namespace enums emits it.
- Evidence: `pnpm build` 44/44; `client-engine-runtime` 259/259
  (transaction manager: 7 accepted modes reach the adapter as given, 5
  invalid `deferrable` combinations rejected before the adapter is
  called); client 703 passed / 1 skipped (new: `RemoteExecutor` rejects
  without a request, constructor rejects `accessMode`/`deferrable`);
  `client-generator-ts` 50/50; `client-generator-js` 21/21;
  `query-plan-executor` 115/115; eslint 0 errors. The first rerun showed
  26 client and 5 js-generator failures caused only by a test-file type
  error that broke the client build; fixed, then all green.

### [DONE] Tasklet E-2a: One-query batch honours the transaction mode

```
Found by E-3: a batch $transaction of one query bypasses
requestBatch, so accessMode/deferrable are ignored and invalid
combinations are not rejected. Route such a request through the batch
loader in RequestHandler; share the "states a mode" predicate with
ClientEngine's compacted-batch path. RequestHandler unit tests for the
routed and the unrouted cases. Fixes an E-2 contract; not new scope.
```

Pre-implementation review (E-2a), 2026-12-01:

- Observed: on the local server, a one-query batch `$transaction`
  with Serializable, ReadOnly and deferrable ran at `read committed`,
  read-write, not deferrable; the four invalid `deferrable`
  combinations resolved instead of failing with P2028. Interactive
  transactions and E3 pass.
- Root cause: `DataLoader.dispatchBatches` hands a batch of one request
  to `singleLoader`, and `RequestHandler`'s `singleLoader` forwards only
  an interactive transaction, so the query runs with no transaction and
  the batch options never reach `ClientEngine.requestBatch` (which would
  open the transaction and the transaction manager would validate it).
  Upstream drops `isolationLevel` the same way for a one-query batch.
- Violated contract: E-2's "a batch transaction honours `accessMode` /
  `deferrable`; invalid combinations are rejected, never ignored".
- Layer: `RequestHandler`, which maps a `PrismaPromise` transaction to
  engine options and is where the batch transaction is dropped.
  `singleLoader` routes a request whose batch transaction states an
  access mode or deferrability through the same extension-wrapped batch
  loader as a multi-request batch, so `requestBatch` opens (and
  validates) the transaction. The predicate "states a mode" is factored
  into one helper in `Transaction.ts`, used here and by `ClientEngine`'s
  compacted-batch path, which applies the same rule.
- Rejected: making the test batch two queries (hides the bug); teaching
  the generic `DataLoader` about transactions (wrong layer); letting
  `ClientEngine.request` open a transaction for batch options
  (duplicates `requestBatch`'s transaction handling); routing every
  one-query batch, `isolationLevel`-only included, through the batch
  path (changes upstream behaviour beyond feature E).
- Validation: a `RequestHandler` unit test (a one-request batch
  transaction with `accessMode` / `deferrable` reaches `requestBatch`
  with its options; without them it still uses `request`) that fails
  before the fix; the functional batch E2/E1/E4 checks pass after it.

Post-implementation review and evidence (E-2a), 2026-12-01:

- Done as reviewed. `RequestHandler` hoists its extension-wrapped
  batch loader into a `const` (whitespace-only re-indent; `git diff -w`
  is +17/-3) and `singleLoader` sends a request whose batch transaction
  `statesTransactionMode` through it, throwing the per-query error the
  batch reports. `statesTransactionMode` lives in the client's
  `Transaction.ts`; `ClientEngine`'s compacted path uses it instead of
  its inline test. A one-query batch with only `isolationLevel` still
  runs without a transaction, as upstream does (pinned by a test).
- Review: no new mechanism (the batch loader and `requestBatch` already
  own batch transactions); no bypass of extensions (the same wrapped
  loader); nothing moved across a trust boundary; errors surface.
- Evidence: `RequestHandler.test.ts` 6 failed / 3 passed before the
  fix (exactly the routed cases), 9/9 after; client jest 712 passed / 1
  skipped; repo-root `pnpm build` 44/44; eslint 0 errors (warnings are
  pre-existing `no-unsafe-argument` on untouched lines); functional
  js_pg: lossless-json, batch-transaction-isolation-level, batching,
  find-unique-or-throw-batching, interactive-transactions, issues 12862
  and 18276 pass (67 tests).

### [DONE] Tasklet E-3: Functional tests E1-E5

```
Functional tests on PostgreSQL with adapter-pg: E1 one BEGIN carrying
the mode and no SET TRANSACTION for Serializable/ReadWrite,
Serializable/ReadOnly, ReadCommitted/ReadWrite, RepeatableRead/
ReadOnly, Serializable/ReadOnly/deferrable (statement log per UE3); E2
SHOW transaction_isolation / transaction_read_only /
transaction_deferrable inside each; E3 a write in ReadOnly fails with
25006; E4 deferrable with ReadWrite or ReadCommitted rejected before
any statement; E5 no options sends plain BEGIN. Batch $transaction
covered for at least one mode.
```

Pre-implementation review (E-3), 2026-12-01:

- Problem: E1-E5 must prove, on a real PostgreSQL, that one `BEGIN`
  carries the mode and that the mode is in effect.
- Contract: as in the E-3 tasklet text; E1's statement check reads the
  server's own statement log, not client-side events (driver adapters
  do not emit `BEGIN` as a query event).
- Layer: a new functional suite `client/tests/functional/
transaction-mode` (PostgreSQL, adapter-pg). E1 reads the log through
  SQL (`pg_read_file`) when `TEST_FUNCTIONAL_PG_STATEMENT_LOG` names the
  server's log file; the throwaway `postgres:18-alpine` container runs
  with `logging_collector=on`, `log_statement=all` and a fixed log file
  (UE3). Each transaction runs a unique marker query; the test takes
  the last `BEGIN` before the marker and asserts it is the expected
  statement and that no `SET TRANSACTION` follows it. E2-E5 need no log
  and run in every PostgreSQL functional run.
- Rejected: asserting on client query events (they do not include the
  adapter's `BEGIN`); changing the local server's logging configuration
  (UE3); shelling out to `docker logs` from the test (ties the suite to
  Docker).
- Validation: the suite on the local server (E1 log checks skipped,
  visibly) and in the logging container (all checks), plus the
  lossless-json suite as a regression check.

Post-implementation review and evidence (E-3), 2026-12-01:

- Suite: interactive E2/E5 and E1/E5 for the five modes and for no
  options; batch E2 and E1 (Serializable/ReadOnly/deferrable, one
  query); E3 for an interactive write and a one-query batch write
  (25006, nothing written); E4 for four invalid `deferrable`
  combinations, interactive, batch and compacted batch (two
  `findUnique`), all P2028, and with the log: no statement between a
  start and an end marker around the rejected attempts. `showSql` is
  one line because PostgreSQL logs continuation lines without the
  process-id prefix.
- Found the E-2a bug (one-query batch ignored the mode); fixed there.
- Evidence: local server 13 passed (11 E1 log checks skipped, visibly);
  throwaway `postgres:18-alpine` (18.6, `log_statement=all`,
  `log_line_prefix='%p '`, log read with `pg_read_file`) 24/24. The
  server log holds exactly one `BEGIN` per transaction, each carrying
  the full mode, for example
  `BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE`; plain
  `BEGIN` for no options; no `SET TRANSACTION`; and no `BEGIN` for any
  rejected E4 attempt.

## 5. Repo-root `pnpm test` (plan completion gate), 2026-12-01

First run, tree `6d0c5b4a77`: no failure from feature E, but
fetch-engine failed 7 download tests (the fork engine commit is not
hosted on `binaries.prisma.sh`; a consequence of T0d). Resolved by
plan 010 tasklet T0e (`cfc058226f`), which removed the unused download
path.

Rerun, tree `cfc058226f`. `pnpm test` stops at the first failing
package, so after it stopped at `adapter-better-sqlite3` each
remaining package's `test` script ran individually in the same order
and environment (as in plan 000, Tasklet 5).

- Pass: every package before `adapter-better-sqlite3`, fetch-engine
  14/14 included; all adapters after it; engines, config,
  generator-helper, sqlcommenter-\*, client-engine-runtime 259,
  query-plan-executor 115, client-common, ts-builders,
  client-generator-js 21, client-generator-ts 50,
  client-generator-registry, client 712 passed / 1 skipped,
  type-benchmark-tests, cli 267.
- Recorded exceptions, unchanged: `adapter-better-sqlite3` (upstream
  `table` field); internals 2 mysql `createDatabase` (no MySQL
  server); migrate 33 (the same 33 tests as the release-2 run);
  integration-tests 260 (mysql and mariadb files only; postgresql and
  sqlite pass).
- Gate: passed with only the recorded exceptions. Plan 020 complete.

Each tasklet follows the plan workflow (pre/post-implementation review
here, build, tests, commit `[target 7.10.1] <title>`).
