import fs from 'node:fs'

import { describe, expect, test } from 'vitest'

import {
  assertForkCapability,
  assertForkWasmModule,
  ForkEngineCapabilityError,
  ForkEngineIdentityError,
  type ForkIdentity,
  parseForkIdentity,
} from '../forkIdentity'
import { getPrismaSchemaWasmForkIdentity } from '../wasm'

const SOURCE = 'The test engine'

const schemaEngineIdentity = {
  fork: 'prisma-lossless',
  engine: 'schema-engine',
  commit: '03842a04c01d7d467637d41aa3c26a76d0af90fb',
  capabilities: ['applyMigrations.singleTransaction'],
}

describe('parseForkIdentity', () => {
  test('accepts an identity object or its JSON text', () => {
    const expected: ForkIdentity = {
      fork: 'prisma-lossless',
      engine: 'schema-engine',
      commit: '03842a04c01d7d467637d41aa3c26a76d0af90fb',
      capabilities: ['applyMigrations.singleTransaction'],
    }
    expect(parseForkIdentity(schemaEngineIdentity, 'schema-engine', SOURCE)).toEqual(expected)
    expect(parseForkIdentity(JSON.stringify(schemaEngineIdentity), 'schema-engine', SOURCE)).toEqual(expected)
  })

  test.each([
    ['invalid JSON', 'not json', /reported an identity that is not valid JSON/],
    ['a non-object', '42', /reported an identity that is not an object/],
    [
      'another fork',
      { ...schemaEngineIdentity, fork: 'prisma' },
      /is not a Prisma Lossless build: it reports fork "prisma"/,
    ],
    ['no fork', { engine: 'schema-engine' }, /is not a Prisma Lossless build: it reports fork undefined/],
    [
      'another engine',
      { ...schemaEngineIdentity, engine: 'query-compiler' },
      /reports engine "query-compiler", expected "schema-engine"/,
    ],
    ['an empty commit', { ...schemaEngineIdentity, commit: '' }, /reported a malformed identity/],
    ['bad capabilities', { ...schemaEngineIdentity, capabilities: [1] }, /reported a malformed identity/],
  ])('rejects %s', (_, value, message) => {
    expect(() => parseForkIdentity(value, 'schema-engine', SOURCE)).toThrow(ForkEngineIdentityError)
    expect(() => parseForkIdentity(value, 'schema-engine', SOURCE)).toThrow(message)
  })
})

describe('assertForkCapability', () => {
  const identity = parseForkIdentity(schemaEngineIdentity, 'schema-engine', SOURCE)

  test('passes when the capability is reported', () => {
    expect(() => assertForkCapability(identity, 'applyMigrations.singleTransaction', SOURCE)).not.toThrow()
  })

  test('fails with the engine commit when the capability is missing', () => {
    const old = { ...identity, capabilities: [] }
    expect(() => assertForkCapability(old, 'applyMigrations.singleTransaction', SOURCE)).toThrow(
      new ForkEngineCapabilityError(
        'The test engine (prisma-engines 03842a04c01d7d467637d41aa3c26a76d0af90fb) does not support ' +
          '`applyMigrations.singleTransaction`. Install a newer Prisma Lossless engine.',
        'applyMigrations.singleTransaction',
      ),
    )
  })
})

describe('assertForkWasmModule', () => {
  test('accepts the installed prisma-schema-wasm, which exports forkIdentity', () => {
    const wasmPath = require.resolve('@prisma-lossless/prisma-schema-wasm/src/prisma_schema_build_bg.wasm')
    expect(() => assertForkWasmModule(fs.readFileSync(wasmPath), wasmPath)).not.toThrow()
  })

  test('rejects a module without the export', () => {
    // The smallest valid wasm module: magic number and version, no exports.
    const emptyModule = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
    expect(() => assertForkWasmModule(emptyModule, 'stock.wasm')).toThrow(
      'stock.wasm is not a Prisma Lossless build: it does not export `forkIdentity`.',
    )
  })
})

describe('getPrismaSchemaWasmForkIdentity', () => {
  test('reports the prisma-schema-wasm identity', () => {
    const identity = getPrismaSchemaWasmForkIdentity()
    expect(identity.fork).toBe('prisma-lossless')
    expect(identity.engine).toBe('prisma-schema-wasm')
    expect(identity.commit).toMatch(/^[0-9a-f]{40}$/)
  })
})
