# Feature G: Schema-Level Relation Load Strategy and Strict Joins

Status: APPROVED 2026-12-01 by the user. Requested by the PAAPI
changes review session (peer message 2026-12-01); the user put it in
scope ("Yes, it is in scope", 2026-12-01) and decided the open points
below. Peer messages are inputs, not approval.

Branch: `target-7.10.1-lossless` in `prisma` and `prisma-engines`.

## 1. Requirement restated

A downstream consumer needs a few reads (findUnique/findFirst with
nested includes three to four levels deep, PostgreSQL) to run as one
SQL statement, through Prisma rather than raw SQL, without switching
every other query in the application to the join strategy.

- (a) A schema-level default relation load strategy, so the default
  can stay `query` while the join strategy is available per query.
- (b) An opt-in strict mode in which an explicit
  `relationLoadStrategy: 'join'` that cannot run as one SQL statement,
  without an in-memory step, fails with an actionable error instead of
  silently falling back. Queries without an explicit strategy keep
  today's behaviour.
- (c) Whatever generator and type changes this needs.

Out of scope: other providers' behaviour beyond what the setting
already implies; changing stock fallback rules when strict mode is
off.

## 2. Verified current state

- prisma-engines `query-compiler/core/src/query_graph_builder/read/
utils.rs` `get_relation_load_strategy`: with join support, an explicit
  strategy is honoured unless `query_can_be_resolved_with_joins` is
  false (a cursor anywhere in the tree, or, since this fork's feature
  C, a `distinct` the join strategy would run in memory on PostgreSQL),
  in which case the query silently uses `Query`. Without an explicit
  strategy the default is `PRISMA_RELATION_LOAD_STRATEGY`, else `Join`.
- `PRISMA_RELATION_LOAD_STRATEGY` is read with `std::env::var` (always
  an error in the `wasm32-unknown-unknown` query compiler) or
  `option_env!` at build time (not set for the fork's releases). It has
  no effect in the published client; its only use is upstream's
  Makefile targets that run the engine test kit under one strategy.
- Join support needs the `relationJoins` preview feature
  (`schema/src/query_schema.rs`); only then does the query schema, and
  so the DMMF and the generated types, contain the
  `RelationLoadStrategy` enum and the per-query `relationLoadStrategy`
  argument (`build/enum_types.rs`, `output_types/query_type.rs`, and
  the create mutations). (c) therefore needs no type change.
- The generated client passes the full schema text, generator blocks
  included, to the query compiler (`inlineSchema` in `ClassFile.ts`
  and `TSClient.ts`, `ClientEngine.ts`), so the compiler sees generator
  configuration. The TypeScript generators read only the config keys
  they know and ignore others.
- The schema engine binary (still `7.10.1-lossless.2`, built from
  `03842a04`) also parses the schema. It rejects unknown datasource
  properties but accepts any generator config key.
- Under the join strategy a read is one statement plus possible
  in-memory steps decided in `query-compiler/src/translate/query/
read/in_memory_processing.rs`: distinct the database cannot do
  natively (on PostgreSQL after feature C only `@db.Json`/`@db.Xml`
  distinct fields and nested implicit many-to-many distinct with an
  incompatible `orderBy`), pagination after such a distinct, and the
  reversal for a negative `take` (no extra rows or statements).
- Writes with `include` run the write, then a read-back; the per-query
  argument exists on create mutations and governs the read-back.

## 3. Points to settle (user decisions marked U)

1. (UG1) Where the setting lives. Recommended: the client generator
   block (`prisma-client` / `prisma-client-js`), validated by psl (the
   shared schema parser in prisma-schema-wasm and the query compiler):
   no schema-engine change, because the old schema engine accepts any
   generator key. Alternative: the datasource block, which semantically
   fits but needs the schema-engine binaries rebuilt through CI and
   republished for all three platforms, since today's engine rejects
   the unknown property.
2. (UG2) Names and values. Recommended:
   `relationLoadStrategy = "query" | "join"` (absent: today's `join`
   default when the preview is on) and `strictRelationLoadStrategy =
true` (absent: false). Setting either without the `relationJoins`
   preview, or a value outside these, is a validation error at
   `prisma validate`/`generate`. Two client generators in one schema
   that disagree are a validation error.
3. (UG3) The env var. Recommended: keep it as the engine-test knob,
   ranked below the schema setting: per-query argument, then schema
   setting, then env var, then `join`. Alternative: remove it (breaks
   upstream's Makefile targets, which the fork does not use).
4. (UG4) Strict mode scope. Recommended: strictness applies to an
   explicit `relationLoadStrategy: 'join'` and covers the read
   statement: the whole operation for reads, the read-back for writes
   (the write itself is necessarily another statement). Errors when the
   read would fall back (cursor anywhere, non-native distinct) or need
   an in-memory distinct or pagination; the negative-`take` reversal is
   allowed (it adds no statement and transfers no extra row). The error
   names the reason and the relation path, e.g. "relationLoadStrategy
   'join' cannot be honoured: `cursor` on `posts.revisions` requires the
   query strategy".
5. (UG5) Releases. The change touches psl and the query compiler, so
   both wasm packages get engine release `7.10.1-lossless.5`
   (user-published), then fork release `7.10.1-lossless.3`.

Decided by the user (2026-12-01): UG1 the client generator block;
UG2 the recommended names; UG4 strict means one statement and no
in-memory step (reversal allowed; the read-back for writes). UG3: the
user asked whether the env var is upstream and conflicts; it is
upstream (prisma-engines #4746, a CI knob) and inert in the wasm
compiler, so it is kept, ranked below the schema setting (the user may
still ask for its removal). UG5 follows the release process.

## 4. Acceptance criteria

- With `relationLoadStrategy = "query"` in the generator block, a
  query without a strategy uses the query strategy; with
  `relationLoadStrategy: 'join'` it runs as one SQL statement
  (counting adapter), for findUnique and findFirst with includes four
  levels deep, on PostgreSQL.
- Without the setting, behaviour is unchanged (today's default and
  fallbacks).
- With `strictRelationLoadStrategy = true`, an explicit `'join'` with a
  cursor (top level or nested), a non-native distinct, or a
  `@db.Json` distinct fails with the actionable error and sends no
  statement; queries without an explicit strategy still fall back.
- Invalid values, the setting without `relationJoins`, and disagreeing
  client generators fail at `prisma validate` with a clear message.
- Engine unit tests, snapshots, pedantic; repo-root `pnpm build` and
  `pnpm test` with only the recorded environment exceptions; publish
  dry run.

## 5. Tasklets (DRAFT)

### [DONE] Tasklet G-1: Schema setting in psl and the compiler (Rust)

```
psl: parse and validate relationLoadStrategy ("query" | "join") and
strictRelationLoadStrategy (boolean) in prisma-client and
prisma-client-js generator blocks; errors for other values, for
either key without the relationJoins preview, and for disagreeing
client generators; expose the result on Configuration. Query schema:
carry the default and the strict flag. get_relation_load_strategy:
per-query argument, then the schema default, then the env var, then
join. Tests: psl validation tests, compiler tests with inline schemas
(default query, explicit join, unchanged default without setting).
```

Post-implementation review (G-1), 2026-12-01:

- psl: `configuration/relation_load.rs` parses and validates the two
  keys in `lift_generator` for client providers (`prisma-client`,
  `prisma-client-js`, `prisma-client-ts`); `Generator.relation_load`
  (not serialized; the keys stay in `config`, so `getConfig` output is
  unchanged); `Configuration::relation_load_settings` returns the
  agreed settings or an error, reported by `validate`,
  `validate_multi_file` and `error_tolerant_parse_configuration` once
  every file is loaded. Other generators' keys are not validated.
- Compiler: `QuerySchema` carries the settings
  (`default_relation_load_strategy`, `strict_relation_load_strategy`);
  `get_relation_load_strategy` ranks argument, generator default, env
  var, `join`. The wasm compiler parses without validation, so its
  constructor refuses disagreeing client generators itself.
- Review: one parser (psl) for `validate`, `generate` and the compiler;
  no TypeScript accept list; no behaviour change without the setting.
- Evidence: psl tests 8/8 (values, missing preview, disagreeing and
  agreeing generators, other generators ignored, getConfig keys kept);
  compiler tests 2/2 (`"query"` default: four statements, explicit
  `join`: one `LATERAL` statement; no setting and `"join"`: one;
  explicit `query` under a `"join"` default: four); `make test-unit`
  1789/0, `make pedantic` clean. Engine commit `ff47ff0877a`.

### [DONE] Tasklet G-2: Strict join (Rust)

```
With strictRelationLoadStrategy and an explicit 'join': core returns
an input error instead of falling back (cursor anywhere, distinct the
join strategy would run in memory), naming the reason and relation
path; the compiler refuses an in-memory distinct or pagination under
the join strategy (json/xml distinct, nested many-to-many distinct)
with the same kind of error. The negative-take reversal is allowed.
Unspecified strategies keep falling back. Tests: one per condition,
top level and nested, plus the allowed reversal.
```

Post-implementation review (G-2), 2026-12-01:

- `get_relation_load_strategy`: an explicit `join` with strict mode
  returns an input error from `strict_join_blocker` (cursor anywhere;
  `requires_inmemory_distinct(Join)` at any level, the predicate the
  compiler uses to plan in-memory steps), naming the reason and the
  relation path, e.g. "a `cursor` on `posts.comments` needs the
  `query` strategy". Under the join strategy every in-memory step but
  the negative-`take` reversal comes from that predicate, so the check
  lives in one place before translation. A write's read-back is built
  as a findUnique and so is covered.
- Subproblem found by the tests (bug, also in stock Prisma): a
  `distinct` on a `@db.Json`/`@db.Xml` field with no `orderBy` counted
  as a native `DISTINCT ON` under the join strategy (and under the
  query strategy with `nativeDistinct`), which PostgreSQL refuses
  ("could not identify an equality operator for type json", verified).
  Violated contract: `can_distinct_in_db` must mean the database can
  de-duplicate. Fixed in that layer (`distinct_fields_comparable`,
  shared with `distinct_by_window`); such a distinct stays in memory.
  Rejected: special-casing it in the strict check (the non-strict query
  would still fail at runtime). Test `a_json_distinct_is_never_a_
distinct_on` and the strict json case fail before, pass after.
- Evidence: compiler tests 8/8 (one statement for a four-level
  findUnique, negative take and a compatible distinct; errors for a
  top-level and a nested cursor, an incompatible distinct, a json
  distinct, a many-to-many distinct, a write's read-back; fallback
  without strict mode or without an explicit join); `make test-unit`
  1795/0, `make pedantic` clean. Engine commit `022826a79e8`.

### [DONE] Tasklet G-3: Engine release 5 and pin

```
Build query-compiler-wasm and prisma-schema-wasm 7.10.1-lossless.5
from the committed engines, test the tarballs through the local
override, user publishes, pin in prisma (manifests,
minimumReleaseAgeExclude, lockfile, CLI Version snapshot).
```

Release record (G-3), 2026-12-02:

- Built from `prisma-engines` `022826a79e8` (G-1, G-2; `GIT_HASH`
  pinned, both package checks pass, every wasm file embeds the commit),
  tested through the local override before publishing:
  `relation-load-strategy-default` 18/18, the upstream
  `relation-load-strategy` suites, `nested-pagination` 701/701,
  `db-clock` 12/12, internals validation 3/3.
- Published by the user from those tarballs with `--tag latest` only
  (the user dropped the `lossless` tag, see G-6):
  `@prisma-lossless/query-compiler-wasm@7.10.1-lossless.5` (shasum
  `4094dab4...`) and `@prisma-lossless/prisma-schema-wasm@
7.10.1-lossless.5` (`5f88d26b...`). A first attempt with `--tag
  lossless` did not complete.
- Pin: manifests, `minimumReleaseAgeExclude` and the lockfile move to
  `.5` (only the two packages change, published integrity hashes); CLI
  `Version` names `7.10.1-lossless.5 (022826a79e8...)`. Repo-root
  `pnpm build` 44/44; CLI `Version` 2/2.

### [DONE] Tasklet G-4: Functional tests and docs (TS)

```
Functional suite relation-load-strategy (PostgreSQL): generator
setting "query" with strict mode; counting adapter. Default query
strategy without an explicit argument; explicit 'join' with
findUnique and findFirst four levels deep is exactly one statement
with results equal to the query strategy's; strict errors for each
condition with no statement sent; a schema without the setting keeps
today's behaviour; prisma validate errors for invalid values and the
missing preview. A @db.Json distinct without orderBy under the join
strategy returns de-duplicated rows instead of a database error.
Document the settings in docs/lossless-json-fork.md.
```

Post-implementation review (G-4), 2026-12-02:

- Suite `relation-load-strategy-default` (PostgreSQL; matrix strict
  `true`/`false`; generator `relationLoadStrategy = "query"`; counting
  adapter): default query strategy (4 statements, no `LATERAL`);
  explicit join, findUnique and findFirst four levels deep, exactly 1
  statement with results equal to the query strategy's; negative take
  and a native distinct stay 1 statement; a `@db.Json` distinct without
  `orderBy` returns de-duplicated rows (non-strict) or is refused
  (strict); top-level cursor, nested cursor, incompatible distinct and
  many-to-many distinct are refused with no statement sent (strict) or
  return the fallback's results (non-strict); strict mode never
  refuses a query without an explicit join. 18/18, types pass.
- The suite was first written into the existing upstream
  `relation-load-strategy` directory, overwriting its committed
  `_matrix.ts` and `prisma/_schema.ts` (a name clash, found when its
  `supported-queries.ts` failed to load). Both were restored from git
  and the suite moved to its own directory; the upstream suites pass
  unchanged (33 and 15 tests).
- internals `relationLoadStrategy.test.ts`: `validate` accepts the
  settings and `getConfig` keeps them in the generator config; an
  unknown value and a missing `relationJoins` preview are refused, 3/3
  (prisma-schema-wasm `.5`).
- Docs: `docs/lossless-json-fork.md`, "Relation Load Strategy Default
  and Strict Joins".

### [DONE] Tasklet G-6: Publish lossless releases on latest

```
User decision (2026-12-02): "drop lossless, leave only latest". The
fork publish script publishes lossless public releases with --tag
latest (a --custom-dist-tag still overrides it) and no longer runs a
dist-tag add per package, halving the npm approvals. Engine wasm
packages are published with --tag latest. The lossless tag is no
longer maintained; its last values stay unless the user removes them.
```

Review (G-6), 2026-12-02: npm refuses a prerelease only when the tag is
implicit (`isDefaultTag` in npm 11's `publish.js`), so an explicit
`--tag latest` publishes `7.10.1-lossless.N` in one command. Removed
`getNpmDistTagAddCommand(s)` and the promotion step (otherwise dead
code); `getLosslessPublicDistTag` returns `latest` or the custom tag,
tested; root `scripts` tests 59/59.

### [DONE] Tasklet G-5: Fork release 3 validation

```
Bump the fork packages to 7.10.1-lossless.3, repo-root pnpm build and
pnpm test (recorded exceptions), publish dry run; the user publishes.
```

Evidence (G-5), 2026-12-02:

- Every fork package moves from `7.10.1-lossless.2` to `.3` (67 files;
  the lockfile changes only the 167 fork version lines). The three
  schema-engine platform pins and their `minimumReleaseAgeExclude`
  entries stay at `7.10.1-lossless.2` (feature G does not change the
  schema engine).
- Gate on that tree: `pnpm build` 44/44; runtime wasm equal to engine
  release 5 (`a9f81215...`); functional `nested-pagination` 701,
  `db-clock` 12 (PostgreSQL) and 1 (SQLite),
  `relation-load-strategy-default` 18, upstream
  `relation-load-strategy` 33 and `relation-load-strategy-unsupported`
  15; root `pnpm test` and each later package: only the recorded
  exceptions (adapter-better-sqlite3 upstream test, internals 2 mysql,
  migrate 33 identical, integration-tests mysql and mariadb files);
  client 716 / 1 skipped, cli 267, internals 179, adapter-pg 77;
  `pnpm publish-lossless-public-dryrun` publishes all 15 packages at
  `7.10.1-lossless.3` directly on `latest`; no test database left.
- Pending (user-owned): `pnpm publish-lossless-public`.

## 6. Pre-implementation review (G-1, G-2), 2026-12-01

- Problem: enabling `relationJoins` switches every unspecified query to
  the join strategy, and an explicit join can silently become several
  statements.
- Contract: the strategy a query runs with is decided from, in order,
  the query's argument, the schema, then the defaults; in strict mode
  an explicit join is a guarantee of one statement without in-memory
  steps, or an error before any statement.
- Layer: psl validates the setting (one parser for `prisma validate`,
  `generate` and the compiler); the query graph builder decides the
  strategy and the fallback; the compiler's translation, which decides
  in-memory steps, enforces the rest of strictness.
- Rejected: an env var or a client constructor option (not part of the
  schema, as requested; the env var does not reach the wasm compiler);
  validating in the TypeScript generators (a second accept list);
  making every explicit `'join'` strict (breaks stock callers that
  combine it with a cursor); a datasource property without rebuilding
  the schema engine (the published engine would reject the schema).
- Validation: as in section 4 and the tasklets.
