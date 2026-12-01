import { describe, expect, test } from 'vitest'

import { assertTargetServedByThisMachine } from '../../get-generators/utils/getBinaryPathsByVersion'

describe('assertTargetServedByThisMachine', () => {
  test('serves the machine’s own binary target', () => {
    expect(() => assertTargetServedByThisMachine('darwin-arm64', 'darwin-arm64')).not.toThrow()
  })

  test('serves another target of the same platform package', () => {
    expect(() => assertTargetServedByThisMachine('rhel-openssl-3.0.x', 'debian-openssl-3.0.x')).not.toThrow()
    expect(() => assertTargetServedByThisMachine('debian-openssl-3.0.x', 'rhel-openssl-3.0.x')).not.toThrow()
  })

  test.each([
    ['darwin', 'darwin-arm64'],
    ['linux-arm64-openssl-3.0.x', 'debian-openssl-3.0.x'],
    ['debian-openssl-1.1.x', 'debian-openssl-3.0.x'],
    ['linux-musl-openssl-3.0.x', 'darwin-arm64'],
  ] as const)('refuses %s on a %s machine instead of downloading', (requested, current) => {
    expect(() => assertTargetServedByThisMachine(requested, current)).toThrow(
      `A generator requested the schema engine for binary target "${requested}", but Prisma Lossless does not ` +
        `download engines: it can only provide the schema engine of this machine (binary target "${current}").`,
    )
  })
})
