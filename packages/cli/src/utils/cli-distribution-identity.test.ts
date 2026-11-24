import packageJson from '../../package.json'
import {
  CLI_DISTRIBUTION_IDENTITY,
  CLI_DISTRIBUTION_PACKAGE_NAME,
  getCliDistributionConfigPackageName,
  getCliDistributionIdentity,
  getCliDistributionPackageName,
} from './cli-distribution-identity'

describe('cli distribution identity', () => {
  test('matches the published CLI package name', () => {
    expect(CLI_DISTRIBUTION_PACKAGE_NAME).toBe(packageJson.name)
    expect(getCliDistributionPackageName(getCliDistributionIdentity())).toBe('@prisma-lossless/cli')
  })

  test('matches the only executable declared by the CLI package', () => {
    expect(Object.keys(packageJson.bin)).toEqual([CLI_DISTRIBUTION_IDENTITY])
    expect(getCliDistributionIdentity()).toBe('prisma-lossless')
  })

  test('derives the config entrypoint from the CLI package name', () => {
    expect(getCliDistributionConfigPackageName(getCliDistributionIdentity())).toBe('@prisma-lossless/cli/config')
    expect(Object.keys(packageJson.exports)).toContain('./config')
  })

  test('never yields a stock Prisma distribution name', () => {
    const identity = getCliDistributionIdentity()

    expect([identity, getCliDistributionPackageName(identity), getCliDistributionConfigPackageName(identity)]).toEqual(
      expect.not.arrayContaining(['prisma', 'prisma7', '@prisma/prisma7', 'prisma/config', '@prisma/prisma7/config']),
    )
  })
})
