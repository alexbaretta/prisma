import { isLosslessJsonNumber, stringifyJsonFieldValue } from '@prisma-lossless/client-runtime-utils'
import { ColumnTypeEnum, type SqlResultSet } from '@prisma-lossless/driver-adapter-utils'
import { describe, expect, test, vi } from 'vitest'

import type { QueryPlanNode, ResultNode } from '../query-plan'
import { noopTracingHelper } from '../tracing'
import { purifyQueryPlan, QueryInterpreter, type QueryRuntimeOptions } from './query-interpreter'

const LARGE_INTEGER = '9007199254740995'
const PRECISE_DECIMAL = '0.12345678901234567890123456789'
const JSON_TEXT = `{"large":${LARGE_INTEGER},"precise":${PRECISE_DECIMAL},"nested":[${LARGE_INTEGER}]}`

const modelStructure: ResultNode = {
  type: 'object',
  serializedName: null,
  skipNulls: false,
  fields: {
    id: { type: 'field', dbName: 'id', fieldType: { type: 'bigint', arity: 'scalar' } },
    amount: { type: 'field', dbName: 'amount', fieldType: { type: 'decimal', arity: 'scalar' } },
    payload: { type: 'field', dbName: 'payload', fieldType: { type: 'json', arity: 'scalar' } },
  },
}

/** A `findUnique`-shaped plan: one impure `query` node under pure post-processing nodes. */
function modelPlan(): QueryPlanNode {
  return {
    type: 'unique',
    args: {
      type: 'dataMap',
      args: {
        expr: {
          type: 'query',
          args: {
            type: 'templateSql',
            fragments: [{ type: 'stringChunk', chunk: 'SELECT "id", "amount", "payload" FROM "Row" LIMIT 1' }],
            placeholderFormat: { prefix: '$', hasNumbering: true },
            args: [],
            argTypes: [],
            chunkable: false,
          },
        },
        structure: modelStructure,
        enums: {},
      },
    },
  }
}

function rawPlan(): QueryPlanNode {
  return {
    type: 'query',
    args: { type: 'rawSql', sql: 'SELECT "payload" FROM "Row"', args: [], argTypes: [] },
  }
}

function runWithResult(plan: QueryPlanNode, resultSet: SqlResultSet): Promise<unknown> {
  const queryable = {
    provider: 'postgres' as const,
    adapterName: 'mock',
    queryRaw: vi.fn().mockResolvedValue(resultSet),
    executeRaw: vi.fn(),
  }
  const options: QueryRuntimeOptions = { queryable, transactionManager: { enabled: false }, scope: {} }

  return QueryInterpreter.forSql({ tracingHelper: noopTracingHelper }).run(plan, options)
}

describe('lossless JSON through purified query plans', () => {
  test('model and raw plans take the single-impure-node purification path', () => {
    const evalNode = vi.fn().mockResolvedValue({ value: [] })

    expect(purifyQueryPlan(modelPlan(), evalNode)).toBeInstanceOf(Promise)
    expect(purifyQueryPlan(rawPlan(), evalNode)).toBeInstanceOf(Promise)
  })

  test('model query preserves Json tokens, BigInt and Decimal precision', async () => {
    const result = (await runWithResult(modelPlan(), {
      columnNames: ['id', 'amount', 'payload'],
      columnTypes: [ColumnTypeEnum.Int64, ColumnTypeEnum.Numeric, ColumnTypeEnum.Json],
      rows: [['9007199254740993', PRECISE_DECIMAL, JSON_TEXT]],
    })) as { id: { value: unknown }; amount: { value: unknown }; payload: { $type: string; value: unknown } }

    expect(result.id.value).toBe('9007199254740993')
    expect(String(result.amount.value)).toBe(PRECISE_DECIMAL)
    expect(result.payload).toEqual({ $type: 'Json', value: JSON_TEXT })
  })

  test('raw query decodes Json columns into lossless numbers', async () => {
    const result = (await runWithResult(rawPlan(), {
      columnNames: ['payload'],
      columnTypes: [ColumnTypeEnum.Json],
      rows: [[JSON_TEXT]],
    })) as { columns: string[]; types: string[]; rows: Array<[Record<string, unknown>]> }

    expect(result.columns).toEqual(['payload'])
    expect(result.types).toEqual(['json'])

    const payload = result.rows[0][0]
    expect(isLosslessJsonNumber(payload.large)).toBe(true)
    expect(String(payload.large)).toBe(LARGE_INTEGER)
    expect(isLosslessJsonNumber(payload.precise)).toBe(true)
    expect(String(payload.precise)).toBe(PRECISE_DECIMAL)
    expect(stringifyJsonFieldValue(payload)).toBe(JSON_TEXT)
  })

  test('raw query rejects malformed Json column text instead of returning a lossy value', async () => {
    await expect(
      runWithResult(rawPlan(), {
        columnNames: ['payload'],
        columnTypes: [ColumnTypeEnum.Json],
        rows: [['{"large":9007199254740995']],
      }),
    ).rejects.toThrow()
  })
})
