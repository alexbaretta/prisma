import type { BinaryTarget } from '@prisma-lossless/get-platform'
import fs from 'fs'
import path from 'path'

/**
 * The npm package that ships the schema-engine binary for each Prisma binary
 * target the fork supports. The packages are `optionalDependencies` of this
 * package and are built from alexbaretta/prisma-engines; npm and pnpm install
 * only the one whose `os`/`cpu`/`libc` match the installing machine.
 */
export const SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET = {
  'darwin-arm64': '@prisma-lossless/schema-engine-darwin-arm64',
  'debian-openssl-3.0.x': '@prisma-lossless/schema-engine-linux-x64-openssl-3.0.x',
  'rhel-openssl-3.0.x': '@prisma-lossless/schema-engine-linux-x64-openssl-3.0.x',
  'linux-arm64-openssl-3.0.x': '@prisma-lossless/schema-engine-linux-arm64-openssl-3.0.x',
} as const satisfies Partial<Record<BinaryTarget, string>>

export type SchemaEngineBinaryTarget = keyof typeof SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET

export type SchemaEnginePackageName = (typeof SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET)[SchemaEngineBinaryTarget]

/** File name of the binary inside every schema-engine platform package. */
export const SCHEMA_ENGINE_PACKAGE_BINARY_FILE = 'schema-engine'

/** Resolves a module specifier such as `<package>/package.json` to an absolute path; throws if not installed. */
export type ResolveModulePath = (specifier: string) => string

export type SchemaEngineUnavailableReason = 'unsupported-binary-target' | 'package-not-installed' | 'binary-missing'

/** Thrown when the schema engine is invoked but no fork schema-engine binary is available on this machine. */
export class SchemaEngineUnavailableError extends Error {
  readonly reason: SchemaEngineUnavailableReason
  readonly binaryTarget: BinaryTarget

  constructor(reason: SchemaEngineUnavailableReason, binaryTarget: BinaryTarget, detail: string) {
    super(
      `${detail}\n` +
        `Detected Prisma binary target: ${binaryTarget}. ` +
        `Supported binary targets: ${Object.keys(SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET).join(', ')}.\n` +
        'To use a schema-engine binary built from alexbaretta/prisma-engines in another location, ' +
        'set PRISMA_SCHEMA_ENGINE_BINARY to its path.',
    )
    this.name = 'SchemaEngineUnavailableError'
    this.reason = reason
    this.binaryTarget = binaryTarget
  }
}

export function isSchemaEngineBinaryTarget(binaryTarget: BinaryTarget): binaryTarget is SchemaEngineBinaryTarget {
  return Object.prototype.hasOwnProperty.call(SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET, binaryTarget)
}

function resolveFromThisPackage(specifier: string): string {
  return require.resolve(specifier)
}

/**
 * Returns the path of the schema-engine binary from the platform package for
 * `binaryTarget`. Resolution starts from this package, which declares the
 * platform packages as optional dependencies. There is no download and no
 * fallback to any other location.
 */
export function resolveSchemaEnginePath(
  binaryTarget: BinaryTarget,
  resolveModulePath: ResolveModulePath = resolveFromThisPackage,
): string {
  if (!isSchemaEngineBinaryTarget(binaryTarget)) {
    throw new SchemaEngineUnavailableError(
      'unsupported-binary-target',
      binaryTarget,
      'The Prisma Lossless schema engine is not available for this platform.',
    )
  }

  const packageName = SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET[binaryTarget]
  let packageJsonPath: string
  try {
    packageJsonPath = resolveModulePath(`${packageName}/package.json`)
  } catch {
    throw new SchemaEngineUnavailableError(
      'package-not-installed',
      binaryTarget,
      `The schema-engine package ${packageName} is not installed. ` +
        'Package managers skip optional dependencies built for another platform, for example when node_modules ' +
        'was installed on another operating system or architecture; reinstall dependencies on this machine.',
    )
  }

  const binaryPath = path.join(path.dirname(packageJsonPath), SCHEMA_ENGINE_PACKAGE_BINARY_FILE)
  if (!fs.existsSync(binaryPath)) {
    throw new SchemaEngineUnavailableError(
      'binary-missing',
      binaryTarget,
      `The schema-engine package ${packageName} is installed at ${path.dirname(packageJsonPath)} ` +
        `but does not contain ${SCHEMA_ENGINE_PACKAGE_BINARY_FILE}.`,
    )
  }

  return binaryPath
}
