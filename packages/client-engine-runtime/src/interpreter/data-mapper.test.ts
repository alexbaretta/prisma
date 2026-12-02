import { describe, expect, test } from 'vitest'

import type { ResultNode } from '../query-plan'
import { applyDataMap } from './data-mapper'

describe('applyDataMap', () => {
  test('preserves JSON numbers losslessly when mapping a string row envelope', () => {
    const result = applyDataMap(
      '[{"id":9007199254740993,"amount":0.12345678901234567890123456789,"payload":{"large":9007199254740995}}]',
      {
        type: 'object',
        serializedName: null,
        skipNulls: false,
        fields: {
          id: {
            type: 'field',
            dbName: 'id',
            fieldType: { type: 'bigint', arity: 'scalar' },
          },
          amount: {
            type: 'field',
            dbName: 'amount',
            fieldType: { type: 'decimal', arity: 'scalar' },
          },
          payload: {
            type: 'field',
            dbName: 'payload',
            fieldType: { type: 'json', arity: 'scalar' },
          },
        },
      } satisfies ResultNode,
      {},
    ) as Array<{ id: { value: unknown }; amount: { value: unknown }; payload: { value: string } }>

    expect(result[0].id.value).toBe('9007199254740993')
    expect(String(result[0].amount.value)).toBe('0.12345678901234567890123456789')
    expect(result[0].payload.value).toBe('{"large":9007199254740995}')
  })

  // Prisma Lossless fork (H-12 P1): `_metrics` maps each element by its own type.
  const metricsNode = {
    type: 'object',
    serializedName: null,
    skipNulls: false,
    fields: {
      _metrics: {
        type: 'tuple',
        elements: [
          { type: 'field', dbName: '_metrics$0', fieldType: { type: 'bigint', arity: 'scalar' } },
          { type: 'field', dbName: '_metrics$1', fieldType: { type: 'decimal', arity: 'scalar' } },
          { type: 'field', dbName: '_metrics$2', fieldType: { type: 'decimal', arity: 'scalar' } },
        ],
      },
    },
  } satisfies ResultNode

  test('maps a tuple element by element from the same row', () => {
    const result = applyDataMap(
      [{ _metrics$0: '9007199254740993', _metrics$1: '12345678901234567890.123456789', _metrics$2: null }],
      metricsNode,
      {},
    ) as Array<{ _metrics: unknown[] }>

    expect(result[0]._metrics).toEqual([
      { $type: 'BigInt', value: '9007199254740993' },
      { $type: 'Decimal', value: '12345678901234567890.123456789' },
      null,
    ])
  })

  test('refuses a tuple whose column is missing, and a tuple at the root', () => {
    expect(() => applyDataMap([{ _metrics$0: '1', _metrics$1: '2' }], metricsNode, {})).toThrow(
      "Missing data field (Value): '_metrics$2'",
    )
    expect(() => applyDataMap([], { type: 'tuple', elements: [] }, {})).toThrow(
      "Unexpected 'Tuple' node at the root of a data mapping",
    )
  })
})
