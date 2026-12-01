import type { IsolationLevel, TransactionStartOptions } from '@prisma-lossless/driver-adapter-utils'
import { describe, expect, it, vi } from 'vitest'

import { renderBeginStatement } from '../begin'
import { PrismaPgAdapterFactory } from '../pg'

// Prisma Lossless fork (feature E): the whole transaction mode goes in one BEGIN.

describe('renderBeginStatement', () => {
  it.each<[TransactionStartOptions | undefined, string]>([
    [undefined, 'BEGIN'],
    [{}, 'BEGIN'],
    [{ deferrable: false }, 'BEGIN'],
    [{ isolationLevel: 'SERIALIZABLE', accessMode: 'READ WRITE' }, 'BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE'],
    [{ isolationLevel: 'SERIALIZABLE', accessMode: 'READ ONLY' }, 'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY'],
    [{ isolationLevel: 'READ COMMITTED', accessMode: 'READ WRITE' }, 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'],
    [{ isolationLevel: 'REPEATABLE READ', accessMode: 'READ ONLY' }, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'],
    [
      { isolationLevel: 'SERIALIZABLE', accessMode: 'READ ONLY', deferrable: true },
      'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE',
    ],
    [{ isolationLevel: 'READ UNCOMMITTED' }, 'BEGIN ISOLATION LEVEL READ UNCOMMITTED'],
    [{ accessMode: 'READ ONLY' }, 'BEGIN READ ONLY'],
  ])('renders %j as %s', (options, expected) => {
    expect(renderBeginStatement(options)).toBe(expected)
  })

  it('orders isolation level, access mode and deferrability for every combination', () => {
    const levels: (IsolationLevel | undefined)[] = [
      undefined,
      'READ UNCOMMITTED',
      'READ COMMITTED',
      'REPEATABLE READ',
      'SERIALIZABLE',
    ]
    for (const isolationLevel of levels) {
      for (const accessMode of [undefined, 'READ WRITE', 'READ ONLY'] as const) {
        for (const deferrable of [undefined, false, true]) {
          const expected = [
            'BEGIN',
            isolationLevel && `ISOLATION LEVEL ${isolationLevel}`,
            accessMode,
            deferrable && 'DEFERRABLE',
          ]
            .filter(Boolean)
            .join(' ')
          expect(renderBeginStatement({ isolationLevel, accessMode, deferrable })).toBe(expected)
        }
      }
    }
  })
})

describe('PrismaPgAdapter.startTransaction', () => {
  async function startWith(options?: TransactionStartOptions): Promise<string[]> {
    const factory = new PrismaPgAdapterFactory('postgresql://test:test@localhost:5432/test')
    const adapter = await factory.connect()
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0, fields: [] })
    adapter['client'].connect = vi.fn().mockResolvedValue({
      on: vi.fn(),
      removeListener: vi.fn(),
      query,
      release: vi.fn(),
    })

    await adapter.startTransaction(options)
    await adapter.dispose()
    return query.mock.calls.map(([arg]) => (typeof arg === 'string' ? arg : (arg as { text: string }).text))
  }

  it('sends one statement carrying the whole mode, with no SET TRANSACTION', async () => {
    expect(await startWith({ isolationLevel: 'SERIALIZABLE', accessMode: 'READ ONLY', deferrable: true })).toEqual([
      'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE',
    ])
    expect(await startWith({ isolationLevel: 'READ COMMITTED' })).toEqual(['BEGIN ISOLATION LEVEL READ COMMITTED'])
  })

  it('sends plain BEGIN without options', async () => {
    expect(await startWith()).toEqual(['BEGIN'])
  })
})
