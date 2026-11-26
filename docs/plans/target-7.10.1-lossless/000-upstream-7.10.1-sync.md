# Upstream 7.10.1 Sync Plan

Branch: `target-7.10.1-lossless`

Status: APPROVED (2026-11-23). Strategy Option 1 (merge) and all
tasklets approved by the user's go-ahead to begin implementation.

## Goal

Bring the Prisma Lossless fork (branch `target-7.8.0-lossless`, copied
to `target-7.10.1-lossless` at `9edeb2f1f3`) up to upstream tag
`7.10.1` (`97ea359250`). Every textual and semantic conflict between
the fork delta and the upstream delta must be resolved. The lossless
JSON contract and the `@prisma-lossless/*` package identity must stay
intact.

## Topology (measured)

- Merge base: `cda80a4488` (`7.9.0-dev.20`, main, 2026-07-10).
- Fork delta `cda80a4488..HEAD`: 70 linear commits with no merges.
  1573 files changed, +69166/-4728. Most of the size comes from
  vendored `dist` trees (`studio-core`, `dev`, `streams-local`,
  `management-api-sdk`) and plan docs.
- Upstream delta `cda80a4488..7.10.1`: 97 commits.
  415 files changed, +17388/-3533. `7.10.0` is an ancestor of
  `7.10.1`.
- Files changed on both sides: 196.
- Real lossless JSON source surface: about 15 files in
  `client-runtime-utils`, `client-engine-runtime`, `client/runtime`
  and the generators (commits `40be27e9a6`, `e2a3131535`,
  `82d0f6e46b`, `cb40307ce5`, `f98f2e0f42`).
- Fork rename commit `70665fb1c6` (commit 49 of 70) rewrote every
  `@prisma/*` import to `@prisma-lossless/*` in 918 source files.

## Textual Conflicts (git merge-tree dry run)

`git merge-tree --write-tree HEAD 7.10.1` reports 51 conflicts:
50 content conflicts and 1 modify/delete (`.npmrc`, which upstream
deleted and the fork modified).

After normalizing base and upstream through
`s#@prisma/#@prisma-lossless/#g` and re-running `git merge-file`:

| Class                 | Count | Files / handling                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rename-only           | 7     | `neon.test.ts`, `Generate.test.ts`, `introspectSql.ts`, `query-interpreter.ts`, `client-engine-runtime/utils.ts`, `TracingHelper.ts`, `standard.dockerfile`. Take upstream, then apply the rename.                                                                                                                                                                                               |
| package.json metadata | 19    | Fork name/version/repository vs upstream `prisma/orm` URL, engines and deps bumps. Keep fork identity fields, take upstream deps.                                                                                                                                                                                                                                                                |
| Regenerate            | 2     | `pnpm-lock.yaml` (17 hunks), `Init.vitest.ts.snap` (18 hunks). Do not hand-merge.                                                                                                                                                                                                                                                                                                                |
| Source, substantive   | 21    | CLI identity files (`CLI.ts`, `Init.ts`, `Generate.ts`, `Version.ts`, `SubCommand.ts`, `bin.ts`, `Bootstrap.ts`, `bootstrap/completion-output.ts`, `init/ppg-output.ts`, `postgres/link/*`, `nps/survey.ts`), CLI tests, `serializeRawParameters.ts` and its test, `data-mapper.ts`, `resolvePrismaClient.ts`, `scripts/ci/publish.ts`, `helpers/compile/build.ts`, `tsconfig.build.bundle.json` |
| modify/delete         | 1     | `.npmrc` (see S7).                                                                                                                                                                                                                                                                                                                                                                               |
| Docs                  | 1     | `AGENTS.md`. The fork replaced it; upstream edited it.                                                                                                                                                                                                                                                                                                                                           |

## Semantic Conflicts (no textual marker)

S1. New stock imports. The dry-run merged tree adds 241
`file:@prisma/<pkg>` references in 79 files that `HEAD` does not have.
Examples: the new `packages/migrate/src/commands/*-completion.ts`,
`packages/cli/src/completions/*`, `skills-offer.ts`,
`global-local-version-mismatch.ts`, and `packages/prisma7`. The
rename commit only rewrote files that existed at 7.8.0. A merge and a
rebase leave this same gap. Externally owned packages stay stock, per
the `HEAD` allowlist: `prisma-schema-wasm`, `schema-engine-wasm`,
`query-compiler-wasm`, `extension-*`, `ppg`, `studio-core-licensed`.

S2. CLI distribution identity. Upstream added
`packages/cli/src/utils/cli-distribution-identity.ts`, which
hard-codes identities `'prisma' | 'prisma7'` and packages
`'prisma' | '@prisma/prisma7'`, plus `<pkg>/config`. 23 CLI files use
it. The fork identity is package `@prisma-lossless/cli`, bin
`prisma-lossless`, config `@prisma-lossless/cli/config`. Most
substantive CLI conflicts come from this.

S3. New package `@prisma/prisma7`, a side-by-side Prisma 7 CLI
wrapper, plus `client/tests/e2e/prisma7-compatibility`. It depends on
`"prisma": "workspace:*"`, and no workspace package has that name in
the fork, so `pnpm install` cannot resolve it. Needs a decision (D2).

S4. Engines bump `7.8.0-6.3c6e19…` to `8.1.0-1.d1b3f377…`. The fork's
vendored `packages/engines-version` hard-codes
`prisma.enginesVersion = 3c6e192761c0…`. It must become
`d1b3f377ca83…`, or `fetch-engine` and `engines` download mismatched
binaries. Query-compiler plan shapes also change, together with
upstream `perf: purified plans` (`6ed5a1d098`).
Engines evidence (`~/git/github/prisma-engines`, `3c6e192761c0` to
`d1b3f377ca83`): 14 commits. The only query-compiler behavior change
is `9d90ce2c89d`, which stops wrapping single-statement plans in a
`Transaction` node. The runtime counterpart is `9513c6f6f2` (wrap
chunked statements). No change touches JSON value encoding, the JSON
protocol adapter's value handling, or `DataMap` / `Process` semantics.
Lossless risk from the engines bump is low. Validate it with the
Tasklet 3 tests.

S10. Versioned config discovery (`05c1b88706`). Automatic discovery
now prefers `prisma7.config.*` and `.config/prisma7.*`, then falls
back quietly to `prisma.config.*`. A discovered `prisma7.config.*` is
authoritative and does not fall through on errors. Both `init` paths
now generate `prisma7.config.ts`. This applies to the fork's
`prisma-lossless` CLI regardless of D2, and its config import becomes
`@prisma-lossless/cli/config` through the identity module. It is a
user-visible behavior change for fork consumers.

S5. Vendored support packages are stale. Upstream bumps
`@prisma/dev` 0.24.14 to 0.24.17 and `@prisma/studio-core` 0.27.3 to
0.33.0. The fork's `@prisma-lossless/{dev,studio-core,streams-local}`
copies were rewritten by hand in `8908e6719e`, and no script
regenerates them. `packages/cli/src/Studio.ts` auto-merges upstream
code written against studio-core 0.33.

S6. Raw parameter serialization. Upstream changed
`serializeRawParameters(parameters, clientVersion)`, retries the slow
path only on `TypeError`, and rejects invalid dates. The fork added
`LosslessNumber` and raw JSON object encoding through
`stringifyJsonFieldValue`. Both must be combined, and non-`TypeError`
codec failures must propagate. Upstream's `rawQueryArgsMapper.ts`
already passes `clientVersion` at every call site.

S7. pnpm 10 to pnpm 11. Upstream moved `.npmrc` settings into
`pnpm-workspace.yaml` (`allowBuilds`, `shellEmulator`,
`autoInstallPeers`, `savePrefix`) and deleted `.npmrc`. The fork's
`.npmrc` adds `link-workspace-packages=true`. Accepting the deletion
as-is would silently drop that setting. It must move to
`linkWorkspacePackages: true` in `pnpm-workspace.yaml`. The local
toolchain must use pnpm 11.13.1.

S8. Silent auto-merges in the fork's lossless code. I reviewed these
in the dry-run tree:

- `json-protocol.ts`: upstream's Bytes copy fix and the fork's
  `parseJsonFieldValue` / `normalizeJsonFieldText` both survive.
  Correct.
- Purified plans: the pure interpreter path still routes through
  `serializeSql`, `serializeRawSql`, `applyDataMap` and
  `processRecords`, the fork's patched read boundaries. No new
  `JSON.parse` or `JSON.stringify` was added upstream in the runtime or
  adapters. A regression test is still needed for the purified path,
  for example a single-impure-node plan returning a `Json` field.
- Generators (`generator.ts`, `TSClient/common.ts`), `ClientEngine.ts`,
  `getPrismaClient.ts`: auto-merged and need a diff review.

S9. Release identity. Every package is `7.8.0-lossless.16`, and the
root scripts `publish-lossless-public*` pin that version. A new
immutable identity is required (D1).

## Strategy Evaluation

### Option 1: merge `7.10.1` into `target-7.10.1-lossless`

- One resolution pass: 51 files, resolved against the final fork state,
  where the intent of each file is known.
- Fork history, including every commit that built or recorded
  published releases `7.8.0-lossless.1` through `.16`, keeps its SHAs.
  SHAs cited in `docs/plans/lossless-json/*.md` stay valid.
- The next upstream sync uses merge base `7.10.1`, so the same cost is
  not paid again.
- Cost: one large merge commit. This is mitigated by keeping the merge
  commit to the textual resolution plus whatever is needed to build,
  with the larger semantic work in separate tasklets.

### Option 2: rebase `target-7.10.1-lossless` onto `7.10.1`

- Empirical replay in a throwaway worktree: 11 stops with conflicts,
  51 conflicted-file resolutions. That is a lower bound. The simulation
  resolved each stop with the fork side, which drops upstream hunks and
  makes later stops cleaner than a faithful resolution would.
- The same files are resolved repeatedly. `pnpm-lock.yaml` is touched by
  10 fork commits; each `package.json` by 7 or 8; `scripts/ci/publish.ts`
  by 9. CLI files conflict at both `005c5f245d` (rename npm packages)
  and `70665fb1c6` (rename source packages).
- Conflicts must be resolved inside intermediate states that were later
  deleted, such as the private-registry and Verdaccio tooling removed in
  `f44565ba37`. That work is thrown away.
- 70 rewritten commits, none built or tested on the new base. Commits
  like "Release .9 identity" or "Publish public version 16" would claim
  releases that were never built from those trees. The provenance
  record becomes false.
- It does not reduce semantic work: S1 to S9 remain after the rebase,
  because the rename commit only covers files that existed at 7.8.0.
- Benefit: a linear series on top of upstream. That helps only if the
  lossless JSON patch is to be upstreamed, and the series is mostly
  release churn rather than a clean patch set. A curated extraction of
  the about five lossless JSON commits would be separate work.

### Recommendation

Use Option 1, merge. Rebase costs at least as many conflict
resolutions, repeats the work across release-churn commits, falsifies
release provenance, and removes none of the semantic conflicts that
dominate the risk.

## Open Decisions (user)

D1. APPROVED. New version identity: `7.10.1-lossless.1`.

D2. APPROVED (drop prisma7, as proposed below; this authorizes
deleting `packages/prisma7` and
`packages/client/tests/e2e/prisma7-compatibility`).
`@prisma/prisma7` (S3). Upstream history:

- `179ba0c56b` adds a thin wrapper package whose `prisma7` bin
  forwards to `prisma/build/index.js` through a `workspace:*` dependency
  on `prisma`. It copies no CLI code or engines.
- `3f13ec60f8` threads an explicit `CliDistributionIdentity` through
  every CLI-owned output: help, init, completion, version, mismatch,
  and install guidance. The identity comes from the `argv[1]` stem.
- `e847c53e2a` and `cf2bc1f4b2` make it publishable as
  `@prisma/prisma7`.
- `05c1b88706` gives it a versioned config filename (S10).

Purpose: during the Prisma 8 migration, a project can depend on
`prisma@8` while running the matching Prisma 7 CLI as `prisma7`
side by side, without the two binaries or config files colliding.

The fork already has a distinct executable (`prisma-lossless`) and
package (`@prisma-lossless/cli`), so it coexists with any stock
`prisma`. Its `preinstall` also rejects projects that declare stock
Prisma packages. The wrapper adds no capability to the fork, and as
written it cannot resolve: no `prisma` workspace package exists.
Proposal: delete `packages/prisma7` and
`client/tests/e2e/prisma7-compatibility`. Keep upstream's identity
plumbing, but redefine `cli-distribution-identity.ts` to the single
fork identity `prisma-lossless` with package `@prisma-lossless/cli`,
so the 23 call sites keep upstream's shape and future merges stay
small.

D3. APPROVED. Re-vendor `@prisma/dev@0.24.17`,
`@prisma/studio-core@0.33.0` and the matching `@prisma/streams-local`,
using the `8908e6719e` procedure, in Tasklet 2. If the build fails on
`Studio.ts` against the old vendored studio-core types, this folds
into Tasklet 1.

D4. APPROVED. Keep the fork `AGENTS.md` and port upstream's
`AGENTS.md` delta into `PRISMA_AGENTS.md`.

D5. ADOPTED AS PROPOSED under the user's go-ahead (2026-11-23).
User-visible: `prisma-lossless init` emits `prisma7.config.ts`.
Reversible on request. The `prisma7.config` filename is a version
literal in upstream, not derived from `CliDistributionIdentity`, so
D2's identity redefinition does not change it.
Versioned config discovery (S10). Proposal: keep
upstream behavior unchanged, meaning prefer `prisma7.config.*` with a
quiet fallback to `prisma.config.*`, and have init generate
`prisma7.config.ts`. This keeps the fork on upstream's v7-line
contract, and existing fork projects keep working through the
fallback. Alternative: revert to `prisma.config.*` only, which is a
permanent fork divergence in about 10 discovery and bootstrap files.

## Pre-Implementation Review

P1 (S1 stock imports)

- Problem: upstream-added files import stock `@prisma/*` workspace
  packages.
- Violated contract: fork source names must match release names
  (`028-rename-source-packages.md`).
- Owning layer: source import specifiers and package manifests.
- Solution: apply the rename to the merged tree, limited to fork-owned
  workspace package names. Keep the external allowlist.
- Rejected: pnpm `overrides` or aliases mapping `@prisma/*` to
  `@prisma-lossless/*`. This reintroduces the alias trust boundary the
  fork removed.
- Validation: a grep gate showing no non-allowlisted `@prisma/` specifier
  in the tree, plus `pnpm build`.

P2 (S2 and S3 CLI identity, prisma7)

- Problem: upstream's identity module hard-codes stock names.
- Violated contract: the CLI must report and install `@prisma-lossless/cli`
  and `@prisma-lossless/cli/config` only.
- Owning layer: `cli-distribution-identity.ts`, which is the single
  source.
- Solution: per D2, define the fork identity in that module, derived
  from `packages/cli/package.json`, and route all 23 users through it.
- Rejected: patching each call site's strings. That duplicates the
  existing mechanism.
- Validation: CLI vitest suites for Init, Version, Generate and
  Bootstrap, snapshots regenerated and reviewed, and a `preinstall`
  test.

P3 (S6 raw params)

- Problem: two independent edits to `encodeParameter` and its error
  flow.
- Violated contract: raw JSON params must serialize lossless, and
  invalid dates must raise a validation error.
- Owning layer: `serializeRawParameters.ts`.
- Solution: keep upstream's signature and TypeError-only retry. Insert
  the fork's lossless branches unchanged.
- Rejected: catching all errors to retry the slow path. That hides
  codec failures.
- Validation: the union of both test files, plus a new case for
  `LosslessNumber` alongside an invalid `Date`.

P4 (S4 engines, S8 purified plans)

- Problem: a new query compiler and plan purification could bypass the
  lossless read path.
- Owning layer: `client-engine-runtime` interpreter.
- Solution: bump the vendored `engines-version` hash and add a
  purified-plan JSON precision test.
- Rejected: forcing purification off. That diverges from upstream
  behavior.
- Validation: `client-engine-runtime` unit tests and
  `client test:functional:code lossless-json` on pg, sqlite and mysql.

P5 (S7 pnpm)

- Problem: `.npmrc` was deleted upstream, and fork settings would be
  lost.
- Owning layer: `pnpm-workspace.yaml`.
- Solution: move `link-workspace-packages` to `linkWorkspacePackages`.
- Rejected: keeping `.npmrc`. pnpm 11 config ownership moved to the
  workspace file.
- Validation: `pnpm install --frozen-lockfile` with pnpm 11.13.1, and
  workspace links verified with `pnpm why`.

## Tasklets

### [DONE] Tasklet 1: Merge 7.10.1

```
Run `git merge --no-ff --no-commit 7.10.1` on
target-7.10.1-lossless. Resolve the 51 textual conflicts by class:
rename-only files take upstream then apply the lossless rename;
package.json keeps fork name/version/repository/bugs/homepage and
takes upstream dependency and script changes with fork-owned
workspace deps renamed; pnpm-lock.yaml and Init snapshot are
regenerated, never hand-merged; substantive source conflicts are
resolved per P2/P3; AGENTS.md per D4; .npmrc per P5. Apply the S1
rename sweep across upstream-added files, apply D2, bump the vendored
engines-version hash to d1b3f377ca835d73fd50954a5e22128b9ebdd6b8.
Commit as one merge commit once `pnpm install` (pnpm 11.13.1) and
repo-root `pnpm build` pass.
```

#### Tasklet 1 subproblems (pre-implementation review)

T1-a. Stock bot-token gate in `scripts/ci/publish.ts`.

- Observed: upstream `05ce490140` requires `PRISMABOT_NPM_TOKEN` for
  any non-dry publish where `prisma` is not skipped; `e92bc46e8f`
  moves stable `prisma` publishes to the `prev` dist-tag.
- Violated contract: the fork publishes `@prisma-lossless/*` only and
  must not require stock Prisma credentials.
- Owning layer: `scripts/ci/publish.ts`.
- Solution: keep the fork's publish call (dry-run flag,
  skip-already-published) and drop the stock-only token gate,
  `validatePrismaBotNpmToken`, the `run` env override and the `prev`
  tag mapping.
- Rejected: setting a dummy `PRISMABOT_NPM_TOKEN` in fork tooling;
  that hides the contract mismatch.
- Validation: `scripts/ci/publish.test.ts` passes.

T1-b. CLI update check gated on `identity === 'prisma'`.

- Observed: upstream skips `runCheckpointClientCheck` for any non-stock
  identity, which would silently disable it for `prisma-lossless`.
- Owning layer: `packages/cli/src/CLI.ts`.
- Solution: restore the fork's unconditional check.
- Rejected: widening the identity type to keep the comparison.
- Validation: `CLI.test.ts` passes; build typechecks.

T1-c. Fork identity module (D2).

- `cli-distribution-identity.ts` now yields only `prisma-lossless`,
  `@prisma-lossless/cli` and `@prisma-lossless/cli/config`. The
  superseded `PRISMA_CLI_BIN_NAME`/`PRISMA_CLI_PACKAGE_NAME` constants
  in `Bootstrap.ts`, `completion-output.ts` and `resolvePrismaClient.ts`
  were removed where the identity now supplies them.
- Rejected: per-call-site string patches.
- Validation: new `cli-distribution-identity.test.ts` asserts the
  identity equals `packages/cli/package.json` `name`, sole `bin` key,
  and `./config` export.
- Side effect, user-visible: generated config comments now say
  `npm install --save-dev @prisma-lossless/cli dotenv`. The fork
  previously printed `prisma-lossless`, which is not a published
  package.

T1-d. Test call sites pass stock identities.

- 183 `'prisma'` identity literals in CLI tests became
  `'prisma-lossless'`. prisma7-only cases were converted to assert the
  fork identity (Bootstrap recovery text, Windows `.cmd` shim,
  Generate guidance, version-mismatch warning) or deleted where they
  only exercised the dropped wrapper (Init `prisma7` case,
  `resolvePathsPlugin` `@prisma/prisma7` cases).

T1-e. Renamed dependency pins.

- The rename normalization turned upstream `workspace:*`,
  `@prisma/dev` 0.24.17, `@prisma/studio-core` 0.33.0 and
  `@prisma/engines-version` 8.1.0-1 into `@prisma-lossless/*`
  specifiers. All `@prisma-lossless/*` dependencies are pinned to the
  fork release version, matching HEAD's convention.

#### Tasklet 1 post-implementation review and evidence

- Merge: `git merge --no-ff --no-commit 7.10.1`; 51 conflicts
  resolved. 8 resolved by rename-normalized `git merge-file`; 19
  `package.json` by taking upstream and restoring fork identity fields
  and pins; `pnpm-lock.yaml` regenerated from upstream's lockfile with
  pnpm 11.13.1; `Init.vitest.ts.snap` regenerated with vitest `-u`
  (diff vs HEAD: only `prisma7.config.ts` per D5 and the
  `@prisma-lossless/cli` install comment).
- `serializeRawParameters.ts`: upstream signature, invalid-date
  validation and TypeError-only retry, plus fork lossless branches
  (`isLosslessJsonNumber` first, raw JSON objects through
  `stringifyJsonFieldValue`).
- `data-mapper.ts`: upstream cross-realm `isDate`/`isUint8Array`
  helpers; `safeJsonStringify` dropped from the import because the
  fork serializes JSON through `stringifyJsonFieldValue`.
- `helpers/compile/build.ts`: fork's one-time output cleaning, then
  upstream's parallel build with type-emission cache.
- `tsconfig.build.bundle.json`: upstream `prisma`/`prisma/*` paths;
  fork `prisma-lossless` alias kept; prisma7 paths dropped.
- S1 rename sweep: 45 upstream-added or upstream-touched files.
  Remaining stock fork-owned names only in intentional files
  (`preinstall.test.ts`, `publish.ts`, `publish.test.ts`,
  `standard.dockerfile`, `v7-update-engines-version.yml`,
  `pnpm-workspace.yaml` `minimumReleaseAgeExclude`), plus Markdown and
  upstream `projects/` docs.
- S4: `packages/engines-version` `enginesVersion` set to
  `d1b3f377ca835d73fd50954a5e22128b9ebdd6b8`. Built CLI `--version`
  reports engines `d1b3f377...` and wasm `8.1.0-1.d1b3f377...`.
- S7: `.npmrc` deletion accepted; `linkWorkspacePackages: true` added
  to `pnpm-workspace.yaml`. pnpm 11 purged the pnpm 10
  `node_modules` tree on first install (`confirmModulesPurge=false`).
- Lossless codec references in `packages/*/src` unchanged in count vs
  HEAD (`parseJsonFieldValue` 15, `stringifyJsonFieldValue` 15,
  `normalizeJsonFieldText` 7, `isLosslessJsonNumber` 18,
  `LosslessNumber` 60).
- Validation: `pnpm install --frozen-lockfile` (pnpm 11.13.1) passes;
  repo-root `pnpm build` passes (44/44); built output contains no
  stock fork-owned `@prisma/*` import; focused tests pass:
  client `serializeRawParameters` (14), client-engine-runtime (243),
  client-runtime-utils (6), config (142), client-generator-js
  `resolvePrismaClient`, client-generator-registry, root
  `helpers/compile` and `scripts/ci/publish.test.ts` (34), CLI
  Init/Bootstrap/postgres/completions vitest, CLI Version,
  globalLocalVersionMismatch, preinstall, CLI, completion and identity
  jest suites.
- Known pre-existing, not caused by this merge (to be handled in
  Tasklet 5): `SubCommand.vitest.ts` expects `cliVersion` `0.0.0`
  (HEAD expects the same against fork version `7.8.0-lossless.16`);
  test-only type errors in `Studio.vitest.ts` (upstream) and
  `sortModels.test.ts` (unchanged from HEAD), which are outside the
  build's `tsconfig.build.json` scope.

### [DONE] Tasklet 2: Refresh vendored support packages

```
Re-vendor @prisma/dev 0.24.17, @prisma/studio-core 0.33.0 and the
streams-local version pinned by dev 0.24.17 into the existing
@prisma-lossless/{dev,studio-core,streams-local} packages using the
8908e6719e procedure. Review Studio.ts against the 0.33 API. Add
a test proving no stock @prisma/dev|studio-core|streams-local
specifier remains in their dist or manifests.
```

#### Tasklet 2 review and evidence

- Procedure recovered empirically: applying the fork-owned rename
  filter (`@prisma/<owned>` to `@prisma-lossless/<owned>`) to the
  pristine npm tarballs `@prisma/dev@0.24.14` and
  `@prisma/studio-core@0.27.3` reproduces the vendored trees from
  `8908e6719e` byte for byte, except `package.json`. The manifest
  transformation keeps upstream fields, sets the fork name and
  version, pins renamed owned deps to the fork version, restores fork
  `bugs`/`homepage`/`repository`, keeps fork-added deps (studio-core
  `react`/`react-dom`), and drops `devDependencies`, `scripts`,
  `packageManager`, `pnpm` and `engines.pnpm`.
- `@prisma/dev@0.24.17`: files are identical to 0.24.14 except the
  manifest (`find-my-way` 9.7.0, `valibot` 1.4.2). It still pins
  `@prisma/streams-local@0.1.11`, so streams-local is unchanged.
- `@prisma/studio-core@0.33.0`: 71-file tree replaces 0.27.3
  (16 new dist files force-added as in `8908e6719e`, because `dist` is
  gitignored; files removed upstream are removed). Upstream's new
  `repository` (`prisma/studio`) is replaced by the fork's.
- Pre-implementation review: the owning layer is the vendored package
  source; the rejected alternative is depending on stock
  `@prisma/studio-core` with a consumer override, which reintroduces
  the alias trust boundary removed in plan 030.
- Validation: `pnpm install` and repo-root `pnpm build` pass;
  `Studio.vitest.ts` and `studio-server.vitest.ts` pass (36);
  new `scripts/vendored-support-packages.test.ts` (15) asserts fork
  name and version, pinned `@prisma-lossless/*` deps and no stock
  fork-owned specifier in shipped non-Markdown files of `dev`,
  `studio-core`, `streams-local` and `engines-version`. The pristine
  tarballs contain 38 such stock references, so the scan would fail on
  an unrewritten copy. `streams-local/dist/README.md` keeps stock names
  as at HEAD; Markdown is excluded from the scan.

### [DONE] Tasklet 3a: Lossless unit tests on new runtime

```
Add a purified-plan regression test in client-engine-runtime that
returns a Json column with a >2^53 integer and a high-precision
decimal token through the single-impure-node path. Add the P3
serializeRawParameters combined case. Run client-engine-runtime,
client-runtime-utils and client unit tests.
```

Evidence:

- New `client-engine-runtime/src/interpreter/
purified-plan-lossless-json.test.ts` (4 tests): asserts
  `purifyQueryPlan` purifies both a `unique(dataMap(query))` model plan
  and a raw `query` plan; the model plan returns the Json column text
  token-for-token plus exact BigInt and 29-digit Decimal values; the
  raw plan decodes Json into `LosslessNumber` values that re-stringify
  to the original text; malformed raw Json text rejects. Mutation
  check: replacing `parseJsonFieldValue` with `JSON.parse` in
  `serialize-sql.ts` fails the raw test; restored afterwards.
- `client/src/__tests__/serializeRawParameters.test.ts` (+3): invalid
  `Date` next to a `LosslessNumber` raises
  `PrismaClientValidationError`; a root `BigInt` forcing the slow path
  keeps LosslessNumber JSON objects lossless; a `BigInt` inside a
  LosslessNumber JSON object follows the codec contract
  (`jsonFieldReplacer` stringifies it). Mutation check: removing the
  root `isLosslessJsonNumber` branch fails the root-parameter test;
  restored afterwards.
- Results: client-engine-runtime 247 passed; client-runtime-utils 6
  passed; client `serializeRawParameters` 17 passed.

### [DONE] Tasklet 3b: Lossless functional tests on databases

```
Run `pnpm --filter @prisma-lossless/client test:functional:code
--adapter <js_pg|js_better_sqlite3> lossless-json` against the local
PostgreSQL server (TEST_FUNCTIONAL_POSTGRES_URI=
postgres://alex@localhost:5432/PRISMA_DB_NAME) and SQLite.
```

The functional harness resets the test database through Prisma
Migrate, and `packages/migrate/src/utils/ai-safety.ts` refuses that
reset under Claude Code unless
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` carries the user's
literal consent. The user consented on 2026-11-26 ("Run the tests, but
give the throwaway databases intelligible names: e.g.
prisma_test_db-<pid>-<YYYYMMDD>-<hhmmss>...."); that text was passed
verbatim, for these runs only. The suite matrix
(`lossless-json/_matrix.ts`) covers PostgreSQL and SQLite only.

Evidence:

- `--adapter` runs are single-threaded and set `TEST_REUSE_DATABASE`,
  so every suite shares one database that is never dropped
  (`setupTestSuiteMatrix.ts`). Before Tasklet 3c that database was the
  fixed `test-0000-00000000`. Two js_pg runs on 2026-11-26 (5 passed,
  40 skipped) reset it before this was noticed, contrary to the user's
  naming condition. It was created on 2026-11-23 18:02:13 -08 by this
  session's own guard-blocked run (command at 02:02:10Z), so it held
  only test data. It and any `/tmp/test-0000-*` file are left in place
  (deletion not authorized).
- With Tasklet 3c, each run sets `TEST_REUSE_DATABASE_NAME` to a
  name minted as `prisma_test_db-$$-<YYYYMMDD>-<hhmmss>-<5 alnum>`
  and SQLite uses a scratchpad file URI:
  - js_pg: 5 passed, 40 skipped; log shows PostgreSQL database
    `prisma_test_db-12762-20261126-123855-lf4pn` reset; dropped by
    exact name afterwards.
  - js_better_sqlite3: 3 passed, 42 skipped; SQLite file
    `prisma_test_db-13154-20261126-123906-azw6t_BETTER_SQLITE3.db` in
    the session scratchpad.
- A non-adapter run (`--provider postgresql`) skips every suite
  locally: without `--adapter` the plan skips adapter suites and the
  local client engine needs an adapter.

### [DONE] Tasklet 3c: Intelligible functional test database names

```
User request (2026-11-26): name the throwaway databases the functional
harness creates prisma_test_db-<pid>-<YYYYMMDD>-<hhmmss>... New module
packages/client/tests/functional/_utils/testSuiteDbName.ts:
formatTestSuiteDbName(pid, now, suffix) returns
prisma_test_db-<pid>-<YYYYMMDD>-<hhmmss>-<suffix> in local time and
rejects a bad pid, invalid date, non-lowercase-alphanumeric suffix or
a name over 63 bytes; generateTestSuiteDbName() supplies process.pid,
new Date() and a 5-character random suffix and replaces
<5 alnum>-<pid>-<epoch ms> for per-suite databases.
resolveReusedTestSuiteDbName(env) returns TEST_REUSE_DATABASE_NAME
when set (validated: 1-63 chars of [A-Za-z0-9_-]) and otherwise the
upstream default test-0000-00000000, for the database shared by
single-threaded --adapter runs.
```

Pre-implementation review:

- Observed problem: functional-test databases on the user's shared
  local PostgreSQL server are named `aB3xZ-41234-1764170000000`
  (per-suite) or `test-0000-00000000` (reused), which cannot be
  recognised among the user's own databases.
- Contract: per-suite names must be unique (suites of one Jest worker
  share a pid and can start in the same second, and Jest gives each
  test file a fresh module registry, so a counter is not unique) and
  fit PostgreSQL's 63-byte identifier limit; the reused name must stay
  stable within a run and keep its upstream default, which
  `docker/docker-compose.yml` (Vitess `MYSQL_DATABASE`) and two Vitess
  snapshots depend on.
- Owning layer: the functional test harness, `setupTestSuiteDbURI` in
  `setupTestSuiteEnv.ts`, where both names are minted.
- Solution: a tested formatter with a random suffix for per-suite
  names (longest 15 + 7 + 1 + 8 + 1 + 6 + 1 + 5 = 44 bytes), and an
  opt-in validated override for the reused name. The caller mints the
  override and drops that exact database afterwards, because reuse
  mode never drops it.
- Rejected: changing the reused default or minting it per run by
  default; a per-run name would leak one never-dropped database per
  run and breaks the Vitess fixtures.
- Rejected: renaming the fixed `tests`, `tests-migrate` and
  `tests-migrate-shadowdb` databases of root `pnpm test` here; that
  decision belongs to Tasklet 5.
- Rejected: dropping the random suffix in favour of a counter; not
  unique across test files in one worker.

Post-implementation review and evidence:

- Only the harness mints names; no product path is touched. Default
  behaviour is unchanged when `TEST_REUSE_DATABASE_NAME` is unset;
  an invalid override fails fast rather than falling back.
- The per-suite path is only taken when `TEST_REUSE_DATABASE` is not
  set, i.e. not by local `--adapter` runs (see Tasklet 3b); the
  override is what made the local runs use `prisma_test_db-*` names.
- `testSuiteDbName.test.ts` (Vitest, 22 passed): format, zero padding,
  local-time fields, the length limit, rejection paths, uniqueness of
  50 names minted in one second, and the override's default, success
  and rejection paths. Both the functional and client Jest configs
  exclude `_utils`, so it runs only by explicit path:
  `pnpm exec vitest run
packages/client/tests/functional/_utils/testSuiteDbName.test.ts`.
- eslint and prettier clean; `tsc --noEmit -p packages/client` reports
  no error in the changed files; repo-root `pnpm build` passes (44/44).

### [DONE] Tasklet 4: Mint 7.10.1-lossless.1 identity

```
Set every fork package version and fork-owned dependency specifier to
the D1 version, update root publish-lossless-public* scripts and
release-identity fixtures, update MIGRATION_FROM_PRISMA.md. Run
scripts/ci/publish.test.ts and publish-lossless-public-dryrun (dry
run only; real publish is out of scope and user-owned).
```

Evidence:

- `7.8.0-lossless.16` replaced by `7.10.1-lossless.1` in 57 tracked
  files: every `packages/*/package.json` version and
  `@prisma-lossless/*` pin, root `publish-lossless-public*` scripts,
  `MIGRATION_FROM_PRISMA.md`, `scripts/ci/publish.test.ts`,
  `preinstall.test.ts` and `Version.test.ts`. A manifest audit finds no
  fork package or pin on another version. `pnpm-lock.yaml`
  regenerated by `pnpm install`.
- `pnpm build` passes; `node packages/cli/build/index.js --version`
  reports `@prisma-lossless/cli : 7.10.1-lossless.1`.
- `scripts/ci/publish.test.ts` and
  `scripts/vendored-support-packages.test.ts` pass (31); CLI
  `preinstall`, `Version` and identity jest suites pass (20).
- `pnpm publish-lossless-public-dryrun` exits 0:
  `assertLosslessPublicPackageMetadata` accepts the graph, 15 public
  packages run `pnpm publish --dry-run` on the `lossless` tag (pnpm
  reports "Skip publishing ... (dry run)"), and the `latest` dist-tag
  commands are printed as `(dry)` only. No registry write occurred.
  The real publish remains user-owned.
- `MIGRATION_FROM_PRISMA.md` now names `7.10.1-lossless.1`, which is
  not on npm until the user publishes it.

### [DONE] Tasklet 4b: Close rename and identity test gaps

```
Run the full CLI Jest and Vitest suites separately and update stale
identity and release-version expectations. Fix stock-name forms the
owned-name rename filter cannot match: the upstream eslint
no-restricted-imports glob and the bundle-size CLI entry path. Check
upstream bumps of every vendored package.
```

Evidence and review:

- CLI Jest (282 tests) failed 26, all expected merge outcomes: help
  text now renders `prisma-lossless <cmd>` through the identity module
  (`Format`, `Validate`, `Generate --sql`), and generator banners and
  error footers show the fork's real version instead of upstream's
  `0.0.0`. Updated with `jest -u`; the diff contains only those two
  substitutions. CLI Vitest `SubCommand.vitest.ts` `cliVersion`
  `0.0.0` updated to `7.10.1-lossless.1` (failed at HEAD as well).
  Full CLI Jest and Vitest now pass (282 and 267).
- internals `getDmmf.test.ts`/`validate.test.ts` carried a stale
  `Prisma CLI Version : 7.8.0-lossless.11` footer (7 snapshots);
  updated to `7.10.1-lossless.1`; 27 passed, 4 skipped.
  `client-generator-js/tests/generator.test.ts` `7.8.0-lossless.17`
  is a deliberate fake installed-client fixture and stays.
- `eslint.config.cjs`: upstream's deep-import guard matched only
  `@prisma/*/src/*`, so it never fired for fork packages. Now
  `@prisma-lossless/*/src/*` and `@prisma-lossless/*/src/**`; a probe
  import of `@prisma-lossless/internals/src/cli/completion-values`
  is rejected. No shipped source has such an import.
- `packages/bundle-size/create-gzip-files.ts`: upstream's pnpm 11 fix
  invokes `node_modules/prisma/build/index.js`; the fork's dependency
  is `@prisma-lossless/cli`, so the path is now
  `node_modules/@prisma-lossless/cli/build/index.js` (exists after
  install).
- Vendored package bumps upstream: only `@prisma/dev`,
  `@prisma/studio-core` and `@prisma/engines-version` changed, all
  handled; `management-api-sdk` (1.12.0) and `streams-local` (0.1.11)
  are unchanged.
- Client e2e `_steps.ts` files still call stock `pnpm exec prisma`;
  HEAD left the e2e suites on stock names, and they are unchanged here.

### [DONE] Tasklet 5: Full validation

```
Run repo-root `pnpm build` and `pnpm test`. Record results and any
upstream-preexisting failures with evidence in this plan.
```

Status: run and triaged on 2026-11-26 with the user's consent (Tasklet
3b text, passed verbatim to the AI-safety guard). No failure is caused
by the merge; the remaining failures are environment, naming or
upstream-preexisting, listed below.

Database naming (user decision 2026-11-26, "Prefix prisma_test_db-"):
the fixed base databases are `prisma_test_db-tests`,
`prisma_test_db-tests-migrate` and
`prisma_test_db-tests-migrate-shadowdb`; tests derive the rest by
string replacement (22 Postgres names, longest
`prisma_test_db-tests-migrate-db-pull-multischema-postgresql`,
59 bytes). Snapshots embedding the stock `tests-*` names are expected
to differ only in that name. Only PostgreSQL on 5432 is running;
MySQL, MariaDB, Mongo, MSSQL, CockroachDB and the extra Postgres
ports are closed. `TEST_SKIP_MSSQL`, `TEST_SKIP_COCKROACHDB` and
`TEST_SKIP_MONGODB` are set; MySQL has no skip switch.

#### T5-a: root test runner crashes on vendored packages

- Observed: the first root `pnpm test` run stops after
  `@prisma-lossless/dmmf` with `TypeError: Cannot read properties of
undefined (reading 'test')` at `testPackages`
  (`scripts/ci/publish.ts`). No database suite ran.
- Cause: the vendored tarball packages (`dev`, `engines-version`,
  `management-api-sdk`, `streams-local`, `studio-core`) have no
  `scripts` field, and `testPackages` reads
  `pkg.packageJson.scripts.test` unguarded. Pre-existing since
  `8908e6719e` (vendoring); upstream has none of these packages
  in-tree, so it never hits this.
- Violated contract: `testPackages` must test packages that declare a
  `test` script and skip the others (its existing else branch prints
  "Skipping ..., as it doesn't have tests").
- Owning layer: `scripts/ci/publish.ts`, the runner. Adding dummy
  `scripts` to vendored manifests is rejected: it alters the shipped
  tarball manifests and hides the runner bug.
- Fix: exported `hasTestScript(pkg)` returning true only for a
  non-empty string `scripts.test`, used by `testPackages`.
- Validation: `publish.test.ts` cases for a package with a test
  script, with scripts but no test, and with no scripts (the last
  throws under the old expression); rerun root `pnpm test`.

T5-a post-implementation review and evidence: the fix stays in the
runner, keeps the existing skip branch and changes no manifest. The
3 new `hasTestScript` tests fail without the fix (`hasTestScript is
not a function`) and pass with it; `publish.test.ts` 19 passed. The
rerun prints "Skipping @prisma-lossless/<vendored>, as it doesn't have
tests" for the five vendored packages.

#### T5-b: stale `Prisma CLI Version : 0.0.0` expectations

- Observed: `client-generator-js` and `client-generator-ts`
  `generator > denylist from engine validation`, migrate
  `MigrateDev` `common > invalid schema` / `provider array should
fail`, and `postgresql-multischema` `schemas=[]` expect upstream's
  in-repo `0.0.0`; the fork renders its real version. The 7.8.0 fork
  base already carried `0.0.0` here, so these were stale before the
  merge (same class as Tasklet 4b).
- Fix: those five inline expectations now read `7.10.1-lossless.1`
  (one-line diffs; generator ones via `vitest -u`, migrate ones by
  exact-line edit because `jest -u` would also rewrite the
  database-name snapshots). `DbPull/sqlserver.test.ts` has the same
  `0.0.0` but is skipped here (no MSSQL) and is left unchanged.
- Evidence: both generator packages pass (21, 50); MigrateDev
  `common` 6 passed; multischema P1012 1 passed.

#### Tasklet 5 results

`pnpm test` stops at the first failing package, so after it stopped at
`adapter-better-sqlite3` each remaining package's `test` script was run
individually in the same order and environment.

- Pass: every package before `adapter-better-sqlite3`; all adapters
  after it (d1, libsql, mariadb, pg, mssql, neon, ppg, planetscale);
  fetch-engine, config, generator-helper, sqlcommenter-\*,
  client-engine-runtime, engines, query-plan-executor, client-common,
  ts-builders, client-generator-registry, client (jest),
  type-benchmark-tests, cli; and, after T5-b, client-generator-js and
  client-generator-ts.
- Upstream-preexisting: `adapter-better-sqlite3`
  `errors.test.ts > should handle UniqueConstraintViolation`.
  `errors.ts` and `errors.test.ts` are identical to `7.10.1` apart from
  the package rename; upstream `3fa65ac134` added `table` to the
  result without updating this pure-function test. Not fixed here.
- Environment (no MySQL/MariaDB server): internals
  `schemaEngineCommands` mysql (2, P1001 `localhost:3306`); migrate
  mysql suites; integration-tests mysql and mariadb suites (260; the
  postgresql and sqlite suites pass).
- Naming (user-chosen `prisma_test_db-` prefix): 21 migrate snapshots
  differ only in the embedded database name
  (`tests-migrate-*` vs `prisma_test_db-tests-migrate-*`), and
  `rpc.test.ts` `createDatabase > should succeed - Schema -
postgresql` expects CI's pre-existing `tests` database (P1009) but
  the fresh `prisma_test_db-tests` was created. Snapshots are left on
  the stock names.
- Databases: 12 were left on the server after the run, all dropped by
  exact name from a before/after `pg_database` diff; the server's list
  matches the pre-run snapshot. Eleven were `prisma_test_db-*` shadow
  databases and `prisma_test_db-tests`; four derived shadow names
  exceed 63 bytes and PostgreSQL truncated them (e.g.
  `prisma_test_db-tests-migrate-db-pull-extensions-postgresql-shad`),
  with the affected tests still passing. One, `can-create-a-db`, is
  hard-coded in `internals/src/__tests__/schemaEngineCommands.test.ts`
  and ignores the prefix.
- Repo-root `pnpm build` passes (44/44) on the final tree.

## Acceptance Criteria

- `target-7.10.1-lossless` has `7.10.1` as an ancestor.
- No non-allowlisted stock `@prisma/*` specifier remains in source,
  manifests, or vendored packages.
- Lossless JSON functional tests pass on pg and sqlite (the suite's
  matrix), and the purified-plan path has unit coverage.
- Repo-root `pnpm build` and `pnpm test` pass. Status: build passes;
  `pnpm test` has no merge-caused failure, with the environment,
  naming and upstream-preexisting exceptions recorded in Tasklet 5.
- A publish dry run validates the D1 identity.

## Evidence Artifacts

Dry-run outputs from this evaluation were kept in the session
scratchpad and are not durable: conflict list, rename-normalized
counts, new stock-reference list, and rebase stop log. Re-derive them
with `git merge-tree --write-tree HEAD 7.10.1` (tree `d8870875f6`).
