import { isSchemaEngineBinaryTarget, SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET } from '@prisma-lossless/engines'
import type { BinaryPaths } from '@prisma-lossless/generator'
import type { BinaryTarget } from '@prisma-lossless/get-platform'

import { resolveBinary } from '../../resolveBinary'
import { parseAWSNodejsRuntimeEnvVarVersion } from '../../utils/parseAWSNodejsRuntimeEnvVarVersion'
import type { GetBinaryPathsByVersionInput } from '../getGenerators'
import { engineTypeToBinaryType } from '../utils/engineTypeToBinaryType'

/**
 * Prisma Lossless fork: throws unless the schema engine of this machine, whose
 * binary target is `current`, also serves `requested` (both resolve to the same
 * platform package, e.g. `debian-openssl-3.0.x` and `rhel-openssl-3.0.x`).
 */
export function assertTargetServedByThisMachine(requested: BinaryTarget, current: BinaryTarget): void {
  if (requested === current) return
  if (
    isSchemaEngineBinaryTarget(requested) &&
    isSchemaEngineBinaryTarget(current) &&
    SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET[requested] === SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET[current]
  ) {
    return
  }
  throw new Error(
    `A generator requested the schema engine for binary target "${requested}", but Prisma Lossless does not ` +
      `download engines: it can only provide the schema engine of this machine (binary target "${current}"). ` +
      `Remove "${requested}" from the generator's binaryTargets, or run generate on a "${requested}" machine.`,
  )
}

export async function getBinaryPathsByVersion({
  neededVersions,
  detectBinaryTarget,
  binaryPathsOverride,
}: GetBinaryPathsByVersionInput): Promise<{
  binaryPathsByVersion: Record<string, BinaryPaths>
  binaryTarget: BinaryTarget
}> {
  const binaryPathsByVersion: Record<string, BinaryPaths> = Object.create(null)

  if (Object.entries(neededVersions).length === 0) {
    const UNUSED_BINARY_TARGET = 'native' satisfies BinaryTarget
    return { binaryPathsByVersion, binaryTarget: UNUSED_BINARY_TARGET }
  }

  const binaryTarget = await detectBinaryTarget()

  // make sure, that at least the current platform is being fetched
  for (const currentVersion in neededVersions) {
    binaryPathsByVersion[currentVersion] = {}

    // ensure binaryTargets are set correctly
    const neededVersion = neededVersions[currentVersion]

    if (neededVersion.binaryTargets.length === 0) {
      neededVersion.binaryTargets = [{ fromEnvVar: null, value: binaryTarget }]
    }

    if (process.env.NETLIFY) {
      const isNodeMajor20OrUp = parseInt(process.versions.node.split('.')[0]) >= 20

      // Netlify reads and changes the runtime version based on this env var
      // https://docs.netlify.com/configure-builds/environment-variables/#netlify-configuration-variables
      const awsRuntimeVersion = parseAWSNodejsRuntimeEnvVarVersion()
      const isRuntimeEnvVar20OrUp = awsRuntimeVersion && awsRuntimeVersion >= 20
      const isRuntimeEnvVar18OrDown = awsRuntimeVersion && awsRuntimeVersion <= 18

      const isRhelBinaryTarget1xInNeededVersions = neededVersion.binaryTargets.find(
        (object) => object.value === 'rhel-openssl-1.0.x',
      )
      const isRhelBinaryTarget3xInNeededVersions = neededVersion.binaryTargets.find(
        (object) => object.value === 'rhel-openssl-3.0.x',
      )

      // Only add 3.0.x if
      // - it's not already added
      // - current Node.js version is 20+ or env var is 20+
      // - env var must not be 18-
      if (
        !isRhelBinaryTarget3xInNeededVersions &&
        (isNodeMajor20OrUp || isRuntimeEnvVar20OrUp) &&
        !isRuntimeEnvVar18OrDown
      ) {
        neededVersion.binaryTargets.push({
          fromEnvVar: null,
          value: 'rhel-openssl-3.0.x',
        })
      } else if (!isRhelBinaryTarget1xInNeededVersions) {
        neededVersion.binaryTargets.push({
          fromEnvVar: null,
          value: 'rhel-openssl-1.0.x',
        })
      }
    }

    // Prisma Lossless fork: nothing is downloaded. Each requested engine is the
    // fork schema engine resolved for the current machine, which can serve
    // only the binary targets its platform package serves.
    for (const engine of neededVersion.engines) {
      // engines covered by `binaryPathsOverride` are set below
      if (binaryPathsOverride?.[engine]) continue

      const enginePaths: Partial<Record<BinaryTarget, string>> = {}
      for (const { value } of neededVersion.binaryTargets) {
        const requested = value === 'native' ? binaryTarget : (value as BinaryTarget)
        assertTargetServedByThisMachine(requested, binaryTarget)
        enginePaths[requested] = await resolveBinary(engineTypeToBinaryType(engine))
      }
      binaryPathsByVersion[currentVersion][engine] = enginePaths as Record<BinaryTarget, string>
    }

    if (binaryPathsOverride) {
      const overrideEngines = Object.keys(binaryPathsOverride)
      const enginesCoveredByOverride = neededVersion.engines.filter((engine) => overrideEngines.includes(engine))
      if (enginesCoveredByOverride.length > 0) {
        for (const engine of enginesCoveredByOverride) {
          const enginePath = binaryPathsOverride[engine]!
          binaryPathsByVersion[currentVersion][engine] = {
            [binaryTarget]: enginePath,
          }
        }
      }
    }
  }

  return { binaryPathsByVersion, binaryTarget }
}
