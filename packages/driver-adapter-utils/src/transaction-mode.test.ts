import { describe, expect, test } from 'vitest'

import { isDriverAdapterError } from './error'
import { assertIsolationLevelOnlyTransactionMode, nonDefaultTransactionModeParts } from './transaction-mode'
import type { TransactionStartOptions } from './types'

describe('nonDefaultTransactionModeParts', () => {
  test.each<[TransactionStartOptions | undefined, string[]]>([
    [undefined, []],
    [{ isolationLevel: 'SERIALIZABLE' }, []],
    [{ accessMode: 'READ WRITE', deferrable: false }, []],
    [{ accessMode: 'READ ONLY' }, ['READ ONLY']],
    [{ deferrable: true }, ['DEFERRABLE']],
    [{ isolationLevel: 'SERIALIZABLE', accessMode: 'READ ONLY', deferrable: true }, ['READ ONLY', 'DEFERRABLE']],
  ])('%j -> %j', (options, parts) => {
    expect(nonDefaultTransactionModeParts(options)).toEqual(parts)
  })
})

describe('assertIsolationLevelOnlyTransactionMode', () => {
  test.each<TransactionStartOptions | undefined>([
    undefined,
    {},
    { isolationLevel: 'READ COMMITTED' },
    { accessMode: 'READ WRITE' },
    { deferrable: false },
  ])('accepts %j', (options) => {
    expect(() => assertIsolationLevelOnlyTransactionMode(options)).not.toThrow()
  })

  test.each<[TransactionStartOptions, string]>([
    [{ accessMode: 'READ ONLY' }, 'READ ONLY'],
    [{ deferrable: true }, 'DEFERRABLE'],
    [{ isolationLevel: 'SERIALIZABLE', accessMode: 'READ ONLY', deferrable: true }, 'READ ONLY DEFERRABLE'],
  ])('rejects %j as UnsupportedTransactionMode %s', (options, mode) => {
    let caught: unknown
    try {
      assertIsolationLevelOnlyTransactionMode(options)
    } catch (error) {
      caught = error
    }
    expect(isDriverAdapterError(caught)).toBe(true)
    expect((caught as { cause: unknown }).cause).toEqual({ kind: 'UnsupportedTransactionMode', mode })
  })
})
