import { describe, expect, test } from 'vitest'

import * as fetchEngine from '../index'

// Prisma Lossless fork: the fork never downloads engines (plan 010, T0c/T0d/T0e), so fetch-engine
// exports only what other packages use: the binary types, the engine environment-variable helpers
// and the proxy agent.
describe('fetch-engine exports', () => {
  test('are the binary types, the engine environment-variable helpers and the proxy agent', () => {
    expect(Object.keys(fetchEngine).sort()).toEqual([
      'BinaryType',
      'deprecatedEnvVarMap',
      'engineEnvVarMap',
      'getBinaryEnvVarPath',
      'getProxyAgent',
    ])
  })
})
