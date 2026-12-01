# Fork Release 7.10.1-lossless.1 (T0, D, E)

Branch: `target-7.10.1-lossless` (both repositories).

Status: APPROVED 2026-12-01 (U1-U4 decided below). Order: R-1, R-4,
R-2, R-3.

## 1. Goal

Publish the first 7.10.1-based fork release to public npm, containing
plan 010's T0 (fork engines, T0a-T0e) and D (single-transaction
`migrate deploy`) and plan 020's E (transaction access mode and
deferrability), as UE4 orders: D, then E, then this release, then
A-C. The consumer (PAAPI, NestJS with adapter-pg) then upgrades from
`7.8.0-lossless.17`.

## 2. Verified current state (2026-12-01)

- Both repositories pushed; `prisma` at `aabebf18da`, working tree
  clean. `prisma-engines` at `791c6c9e679`; its only change since the
  engine build `03842a04c01d7d467637d41aa3c26a76d0af90fb` is the CI
  workflow, so no engine rebuild is needed.
- Engine packages on npm at `7.10.1-lossless.2` (built from
  `03842a04...`): `@prisma-lossless/query-compiler-wasm`,
  `prisma-schema-wasm`, `schema-engine-darwin-arm64`,
  `schema-engine-linux-x64-openssl-3.0.x`,
  `schema-engine-linux-arm64-openssl-3.0.x`. The source graph pins
  exactly these, and `pnpm-workspace.yaml` excludes them from the
  minimum release age.
- No 7.10.1 fork package is on npm: `@prisma-lossless/cli`, `client`
  and `adapter-pg` stop at `7.8.0-lossless.17`. Every source manifest
  is `7.10.1-lossless.1`, and the root scripts
  `publish-lossless-public-dryrun` / `publish-lossless-public` already
  name `7.10.1-lossless.1`.
- Release set: the 15 packages in `scripts/lossless-public-release.ts`
  (debug, driver-adapter-utils, get-platform, query-plan-executor,
  streams-local, dev, studio-core, engines-version, fetch-engine,
  engines, config, client-runtime-utils, adapter-pg, client, cli).
  Their `@prisma-lossless/*` runtime dependencies outside the set are
  only the three `schema-engine-*` optional dependencies of `engines`,
  all published. The two wasm engines are bundled (client:
  `query-compiler-wasm` dev dependency; cli: `prisma-schema-wasm` via
  internals).
- Publish path (`scripts/ci/publish.ts --lossless-public-release`):
  validates package metadata (fork names, repository URLs, no stock
  Prisma package-graph dependencies), runs an `npm publish --dry-run`
  pass, waits 5 s, publishes in dependency order under dist-tag
  `lossless`, skips versions already on npm, then
  `npm dist-tag add <pkg>@<version> latest` for all 15. The GitHub
  commit-info lookup tolerates the fork engine commit (empty fields);
  Slack is skipped without configuration.
- Known and accepted: the CLI bundles stock `@prisma/schema-engine-wasm`
  (T0b decision: `Migrate.setup` never uses it). The darwin-arm64
  schema engine is published but not notarized.
- Test gate: repo-root `pnpm build` and `pnpm test` passed on
  `cfc058226f` with only the recorded environment exceptions (plan
  020, section 5); `aabebf18da` changes a plan document only.

## 3. Decisions (U = user), decided 2026-12-01

- U1 Version: `7.10.1-lossless.1` (never published, so no bump).
  DECIDED.
- U2 Dist-tags: publish under `lossless`, then promote all 15 to
  `latest`, as the 7.8.0 releases did. Promoting moves `latest` from
  `7.8.0-lossless.17` to a new upstream minor (7.8 -> 7.10).
  DECIDED: promote to `latest`.
- U3 Who publishes: the user runs `pnpm run publish-lossless-public`
  in their own terminal (npm login and two-factor approval stay with
  the user). npm may ask for one browser approval per package (15),
  plus the dist-tag commands; a granular token is the user's choice.
  DECIDED: the user publishes.
- U4 User-facing documentation for D and E in
  `docs/lossless-json-fork.md` (`migrate deploy --single-transaction`;
  `$transaction` `accessMode` and `deferrable`, adapter-pg only):
  include in this release, or not. DECIDED: include (R-4).

## 4. Tasklets

### [DONE] Tasklet R-1: Release preflight

```
No registry mutation. Verify every release manifest and owned
dependency specifier is 7.10.1-lossless.1 and every engine pin is a
published 7.10.1-lossless.2; run scripts/ci/publish.test.ts, a fresh
repo-root pnpm build, then pnpm run publish-lossless-public-dryrun.
From the dry-run tarballs check: name, version, dependencies (no
stock @prisma/* runtime dependency), files; cli embeds the fork
prisma-schema-wasm (forkIdentity) and a real prismaCommit; client's
runtime embeds the fork query compiler; engines has no postinstall
(T0c) and its optionalDependencies are the three schema-engine
packages; fetch-engine has no download code (T0e). Record evidence.
```

Evidence (R-1), 2026-12-01, tree `aabebf18da` plus this plan:

- Manifests: all 15 at `7.10.1-lossless.1`; every owned dependency
  specifier matches; no stock `@prisma/*` runtime dependency. The five
  engine pins resolve on npm at `7.10.1-lossless.2`.
- `scripts/ci/publish.test.ts` 19/19; repo-root `pnpm build` 44/44.
- `pnpm run publish-lossless-public-dryrun`: exit 0; metadata
  validation passed; `pnpm publish --dry-run` for all 15 in dependency
  order on tag `lossless`; 15 dry `npm dist-tag add ... latest`.
- Tarballs (`pnpm pack` of each package, the bytes `pnpm publish`
  sends): no `workspace:` specifier, no stock dependency. `engines`:
  no lifecycle scripts; optional dependencies are the three
  `schema-engine-*@7.10.1-lossless.2`. `engines-version`:
  `enginesVersion` `03842a04...`. fetch-engine: `BinaryType`, `env`,
  `getProxyAgent` only; no download code or `binaries.prisma.sh`. cli:
  `preinstall` is the stock-install guard (Tasklet 033).
- Embedded engines are the fork builds (sha256 prefixes):
  `prisma_schema_build_bg.wasm` in the cli equals the fork package
  (`98162069ca7d1c7f`) and exports `forkIdentity`; the PostgreSQL
  query compiler in the cli build and the decoded base64 copy in the
  client runtime equal the fork package (`aa7179bb46a13f6a`).
- Known, not a blocker: the cli's `prisma.prismaCommit` stays the
  placeholder (the script fills it only for the stock name `prisma`);
  `7.8.0-lossless.17` shipped the same, and no source reads it.

### [DONE] Tasklet R-2: Publish (user)

```
The user runs pnpm run publish-lossless-public in their terminal.
Then verify with npm view: all 15 packages at 7.10.1-lossless.1,
dist-tags lossless and latest point at it, and the published
dependency specifiers match the dry run. A partial failure is resumed
by rerunning the same command (already-published versions are
skipped); never republish a version with different bytes.
```

Evidence (R-2), 2026-12-01: the user ran `pnpm run
publish-lossless-public` from `df5c3ba37f` (02:23-02:35, npm browser
approval per package and per dist-tag). The script's own dry run
passed, all 15 reported `Published package`, all 15 `+latest`. Registry
check: all 15 at `7.10.1-lossless.1`, `latest` and `lossless` both on
it. `client` (27 MB) and `studio-core` returned 404 for a few minutes
after publishing (registry propagation), then resolved.

### [DONE] Tasklet R-3: Registry smoke test

```
In a scratch project outside the repo, install @prisma-lossless/cli,
@prisma-lossless/client and @prisma-lossless/adapter-pg at
7.10.1-lossless.1 from npm only. Against a throwaway local PostgreSQL
database (prisma_test_db-<pid>-<date>-<time> naming): prisma-lossless
--version reports the fork engines; migrate deploy
--single-transaction applies two migrations in one transaction and
rolls both back when the second fails; generate a client; a
ReadOnly $transaction write fails with 25006; deferrable with
ReadWrite fails with P2028; lossless JSON round-trips. Drop the
database only with the user's OK.
```

### [DONE] Tasklet R-4: Consumer documentation (only if U4 = yes)

```
Add D and E to docs/lossless-json-fork.md: migrate deploy
--single-transaction (semantics, statements it refuses), and
$transaction accessMode / deferrable (adapter-pg only; other adapters
reject; no constructor default; deferrable needs Serializable +
ReadOnly). Lands before R-2 so the published README state matches.
```

Evidence (R-4), 2026-12-01: two sections appended to
`docs/lossless-json-fork.md`. Each claim checked against the source:
`MigrateDeploy` help and provider check; D-1's refusal list; the D5
correction (`55P04`; enum created in the same deploy is allowed);
`TransactionManager.#validateOptions` (P2028 text);
`assertIsolationLevelOnlyTransactionMode` (P2023, `READ WRITE` and
`deferrable: false` accepted); the nested-transaction and constructor
refusals; E-2a's batch rule. The guide is in no release tarball (R-1
extraction), so R-1's dry-run evidence stands; docs-only, so no build.

Evidence (R-3), 2026-12-01, scratch project outside the repository:

- `npm install` from `registry.npmjs.org` only of
  `@prisma-lossless/cli`, `client` and `adapter-pg` at
  `7.10.1-lossless.1` (the first attempt failed on a network timeout
  fetching `react-dom`; the retry passed).
  Installed: the fork packages at `.1`,
  `schema-engine-darwin-arm64@7.10.1-lossless.2`; no stock `@prisma/*`.
- Published bytes: the cli's `prisma_schema_build_bg.wasm` and
  PostgreSQL query compiler match the fork engine packages
  (`98162069ca7d1c7f`, `aa7179bb46a13f6a`).
- `prisma-lossless --version`: cli and client `7.10.1-lossless.1`; PSL
  `@prisma-lossless/prisma-schema-wasm 7.10.1-lossless.2`; schema
  engine `schema-engine-cli 03842a04...` from
  `@prisma-lossless/schema-engine-darwin-arm64`.
- Database `prisma_test_db-69551-20261201-101155-r3`:
  `migrate deploy --single-transaction` applied `001_init` and
  `002_add_note`; adding `003_extra` (valid) and `004_broken` (missing
  table) failed with P3901, rolled back (no `Extra` table, still two
  history rows); replacing 004 with `CREATE INDEX CONCURRENTLY` was
  refused with P3902 before anything ran.
- Generated client with `@prisma-lossless/adapter-pg`: lossless JSON
  round trip (`9007199254740993`); Serializable/ReadOnly/deferrable
  reports `serializable`/`on`/`on`; a write in a ReadOnly transaction
  fails with 25006, interactive and one-query batch; deferrable with
  ReadWrite fails with P2028; no stray rows.

## 5. Acceptance criteria

- npm serves all 15 packages at `7.10.1-lossless.1` with `latest` (if
  U2) and `lossless` pointing at it.
- A fresh npm-only install runs D and E end to end (R-3).
- Plan 010's T0/D and plan 020's E are released; A-C start from this
  published baseline.

## 6. Pre-implementation review (R-1)

- Problem: publish the T0+D+E tree without shipping a stock engine,
  a stale engine pin, a wrong version or a broken package graph;
  npm versions are immutable, so mistakes must be caught before R-2.
- Contract: "Fork engine or fail"; npm identity immutability; the
  release-set metadata rules in `scripts/lossless-public-release.ts`.
- Layer: the existing publish script and its dry run; R-1 only reads
  and checks, it changes no source unless a defect is found (then a
  new tasklet, per the plan workflow).
- Rejected: publishing engine packages again (already current);
  hand-running `npm publish` per package (bypasses the script's
  validation and ordering); bumping to `.2` without a reason (`.1` was
  never published).
- Validation: the checks listed in R-1, recorded here with the
  dry-run output.
