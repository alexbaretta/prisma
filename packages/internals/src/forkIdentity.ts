/**
 * Identity reported by the engines of the Prisma Lossless fork (built from
 * alexbaretta/prisma-engines). Stock Prisma engines report no identity, so a
 * fork-only feature checks it before relying on engine behavior that stock
 * engines lack.
 */

/** Name reported by every engine built from the Prisma Lossless fork. */
export const LOSSLESS_FORK_NAME = 'prisma-lossless'

/** The fork engines that report an identity. */
export type ForkEngineName = 'schema-engine' | 'query-compiler' | 'prisma-schema-wasm'

/** Fork-only engine features, named `<engine area>.<feature>`. */
export type ForkEngineCapability = 'applyMigrations.singleTransaction'

/** What a fork engine reports about itself. */
export type ForkIdentity = {
  fork: typeof LOSSLESS_FORK_NAME
  engine: ForkEngineName
  /** The prisma-engines commit the engine was built from. */
  commit: string
  /** Fork-only features the engine supports. */
  capabilities: readonly string[]
}

/** The engine is not a Prisma Lossless build, or its identity is malformed. */
export class ForkEngineIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ForkEngineIdentityError'
  }
}

/** The fork engine is too old to support a capability. */
export class ForkEngineCapabilityError extends Error {
  constructor(
    message: string,
    readonly capability: ForkEngineCapability,
  ) {
    super(message)
    this.name = 'ForkEngineCapabilityError'
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/**
 * Validates an identity reported by `engine` (an object, or its JSON text) and
 * throws `ForkEngineIdentityError` unless it is a well-formed Prisma Lossless
 * identity of that engine. `source` names the engine for error messages.
 */
export function parseForkIdentity(value: unknown, engine: ForkEngineName, source: string): ForkIdentity {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new ForkEngineIdentityError(`${source} reported an identity that is not valid JSON: ${value}`)
    }
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new ForkEngineIdentityError(`${source} reported an identity that is not an object: ${JSON.stringify(parsed)}`)
  }

  const record = parsed as Record<string, unknown>
  if (record.fork !== LOSSLESS_FORK_NAME) {
    throw new ForkEngineIdentityError(
      `${source} is not a Prisma Lossless build: it reports fork ${JSON.stringify(record.fork)}.`,
    )
  }
  if (record.engine !== engine) {
    throw new ForkEngineIdentityError(
      `${source} reports engine ${JSON.stringify(record.engine)}, expected ${JSON.stringify(engine)}.`,
    )
  }
  if (typeof record.commit !== 'string' || record.commit.length === 0 || !isStringArray(record.capabilities)) {
    throw new ForkEngineIdentityError(`${source} reported a malformed identity: ${JSON.stringify(parsed)}`)
  }

  return {
    fork: LOSSLESS_FORK_NAME,
    engine,
    commit: record.commit,
    capabilities: record.capabilities,
  }
}

/** Throws `ForkEngineCapabilityError` unless `identity` lists `capability`. */
export function assertForkCapability(identity: ForkIdentity, capability: ForkEngineCapability, source: string): void {
  if (!identity.capabilities.includes(capability)) {
    throw new ForkEngineCapabilityError(
      `${source} (prisma-engines ${identity.commit}) does not support \`${capability}\`. ` +
        'Install a newer Prisma Lossless engine.',
      capability,
    )
  }
}

/** Name of the export through which fork wasm modules report their identity. */
export const FORK_IDENTITY_WASM_EXPORT = 'forkIdentity'

/**
 * Throws `ForkEngineIdentityError` unless the wasm module `wasm` exports the
 * fork identity function. Stock Prisma wasm engines do not export it. This
 * checks the module without instantiating it, e.g. at build time.
 */
export function assertForkWasmModule(wasm: BufferSource, source: string): void {
  const exported = WebAssembly.Module.exports(new WebAssembly.Module(wasm))
  if (!exported.some((entry) => entry.name === FORK_IDENTITY_WASM_EXPORT && entry.kind === 'function')) {
    throw new ForkEngineIdentityError(
      `${source} is not a Prisma Lossless build: it does not export \`${FORK_IDENTITY_WASM_EXPORT}\`.`,
    )
  }
}
