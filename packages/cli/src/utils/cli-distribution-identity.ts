/**
 * The Prisma Lossless fork ships exactly one CLI distribution: the
 * `@prisma-lossless/cli` package, whose executable is `prisma-lossless`.
 * Every CLI-owned surface (help, init, completion, version, install
 * guidance) renders these names through this module.
 */
export type CliDistributionIdentity = 'prisma-lossless'
export type CliDistributionPackageName = '@prisma-lossless/cli'

export const CLI_DISTRIBUTION_IDENTITY: CliDistributionIdentity = 'prisma-lossless'
export const CLI_DISTRIBUTION_PACKAGE_NAME: CliDistributionPackageName = '@prisma-lossless/cli'

/** Returns the CLI distribution identity. The fork has a single distribution. */
export function getCliDistributionIdentity(): CliDistributionIdentity {
  return CLI_DISTRIBUTION_IDENTITY
}

export function getCliDistributionPackageName(_identity: CliDistributionIdentity): CliDistributionPackageName {
  return CLI_DISTRIBUTION_PACKAGE_NAME
}

export function getCliDistributionConfigPackageName(
  identity: CliDistributionIdentity,
): `${CliDistributionPackageName}/config` {
  return `${getCliDistributionPackageName(identity)}/config`
}
