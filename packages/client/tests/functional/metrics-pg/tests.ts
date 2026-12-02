// The generated client is not resolved at lint time: its types are `any` there.
/* eslint-disable @typescript-eslint/no-redundant-type-constituents */
import { expectTypeOf } from 'expect-type'

import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient

// Prisma Lossless fork (H-12 P1): `metrics` computes several filtered aggregates in one SELECT and
// returns them as the `_metrics` tuple; `arraySome` filters rows by a value inside JSON array elements.

const line = (quantity: number, itemId?: string) =>
  itemId === undefined ? `{"quantity": ${quantity}}` : `{"quantity": ${quantity}, "source": {"item_id": "${itemId}"}}`

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.owner.createMany({
        data: [
          { id: 1, name: 'x' },
          { id: 2, name: 'y' },
        ],
      })
      // As SQL: a JSON number this large is not exact in JavaScript.
      await prisma.$executeRawUnsafe(`INSERT INTO "Attempt" (id, qty, amount, ratio, doc, "ownerId") VALUES
        (1, 1, 1.10, 0.5, '{"state": "paid", "total": 12345678901234567890.123456789, "lines": [${line(2, 'a')}, ${line(3, 'b')}, ${line(5, 'c')}]}', 1),
        (2, 2, 2.20, 0.5, '{"state": "open", "total": 0.1, "lines": [${line(7, 'a')}, ${line(11)}]}', 2),
        (3, 3, 3.30, 0.5, '{"state": "paid", "lines": "not an array"}', NULL),
        (4, 0, 4.40, 0.5, '{"state": "paid", "total": 1000, "lines": [${line(100, 'a')}]}', NULL)`)
    })

    test('metrics: counts, exact JSON-path and element sums, column sums and relation conditions in one call', async () => {
      const result = await prisma.attempt.aggregate({
        where: { qty: { gt: 0 } },
        metrics: [
          { count: true },
          { count: true, where: { doc: { path: ['state'], equals: 'paid' } } },
          { sum: { field: 'doc', path: ['total'] } },
          {
            elementSum: {
              field: 'doc',
              arrayPath: ['lines'],
              valuePath: ['quantity'],
              elementWhere: { valuePath: ['source', 'item_id'], in: ['a', 'b'] },
            },
          },
          { sum: { field: 'amount' } },
          { count: true, where: { owner: { is: { name: 'x' } } } },
        ],
        _metrics: true,
      })

      expectTypeOf(result._metrics).toEqualTypeOf<
        [
          bigint,
          bigint,
          PrismaNamespace.Decimal | null,
          PrismaNamespace.Decimal | null,
          PrismaNamespace.Decimal | null,
          bigint,
        ]
      >()
      const [all, paid, total, quantity, amount, ownedByX] = result._metrics
      expect(all).toBe(3n)
      expect(paid).toBe(2n)
      // Exact: beyond float8 precision.
      expect(total?.toFixed()).toBe('12345678901234567890.223456789')
      // Rows 1 and 2, elements whose source.item_id is a or b: 2 + 3 + 7.
      expect(quantity?.toFixed()).toBe('12')
      expect(amount?.toFixed()).toBe('6.6')
      expect(ownedByX).toBe(1n)
    })

    test('metrics: a count with no matching row is 0, a sum with none is null', async () => {
      const result = await prisma.attempt.aggregate({
        metrics: [
          { count: true, where: { qty: { gt: 100 } } },
          { sum: { field: 'amount' }, where: { qty: { gt: 100 } } },
          {
            elementSum: { field: 'doc', arrayPath: ['lines'], valuePath: ['quantity'] },
            where: { qty: { gt: 100 } },
          },
          {
            elementSum: {
              field: 'doc',
              arrayPath: ['lines'],
              valuePath: ['quantity'],
              elementWhere: { valuePath: ['source', 'item_id'], in: ['none'] },
            },
          },
        ],
        _metrics: true,
      })
      expect(result._metrics).toEqual([0n, null, null, null])
    })

    test('metrics: a non-numeric value fails the statement instead of being skipped', async () => {
      await expect(
        prisma.attempt.aggregate({
          metrics: [{ elementSum: { field: 'doc', arrayPath: ['lines'], valuePath: ['source'] } }],
          _metrics: true,
        }),
      ).rejects.toThrow(/invalid input syntax for type numeric/)
    })

    test('metrics: refusals', async () => {
      await expect(prisma.attempt.aggregate({ metrics: [{ count: true }], _metrics: true, take: 1 })).rejects.toThrow(
        '`metrics` cannot be combined with `take`, `skip`, `cursor` or `orderBy`.',
      )
      await expect(prisma.attempt.aggregate({ _metrics: true })).rejects.toThrow(
        '`_metrics` needs the `metrics` argument.',
      )
      await expect(prisma.attempt.aggregate({ metrics: [{ count: true }], _count: true })).rejects.toThrow(
        '`metrics` needs the `_metrics: true` selection.',
      )
      await expect(
        // @ts-expect-error: metrics is a non-empty tuple.
        prisma.attempt.aggregate({ metrics: [], _metrics: true }),
      ).rejects.toThrow('`metrics` must hold at least one metric.')
      await expect(
        // @ts-expect-error: a Float field is not summed (numeric only, never float8).
        prisma.attempt.aggregate({ metrics: [{ sum: { field: 'ratio' } }], _metrics: true }),
      ).rejects.toThrow('Invalid value for argument `field`. Expected AttemptMetricSumField.')
      await expect(prisma.attempt.aggregate({ metrics: [{ sum: { field: 'doc' } }], _metrics: true })).rejects.toThrow(
        '`metrics[0]`: `sum` over the Json field `doc` needs `path`.',
      )
    })

    test('arraySome: rows with some array element whose value at a path is in a list', async () => {
      const ids = async (where: PrismaNamespace.AttemptWhereInput) =>
        (await prisma.attempt.findMany({ where, select: { id: true }, orderBy: { id: 'asc' } })).map((a) => a.id)
      const some = (values: string[]) => ({
        arraySome: { arrayPath: ['lines'], valuePath: ['source', 'item_id'], in: values },
      })

      expect(await ids({ doc: some(['b']) })).toEqual([1])
      expect(await ids({ doc: some(['a', 'c']) })).toEqual([1, 2, 4])
      // Several combine with AND.
      expect(await ids({ AND: [{ doc: some(['a']) }, { doc: some(['c']) }] })).toEqual([1])
      // NOT: arrays without such an element; row 3 (not an array) matches neither.
      expect(await ids({ NOT: { doc: some(['c']) } })).toEqual([2, 4])

      // As a metric's FILTER and as the statement's where.
      const result = await prisma.attempt.aggregate({
        where: { doc: some(['a']) },
        metrics: [{ count: true }, { count: true, where: { doc: some(['b']) } }],
        _metrics: true,
      })
      expect(result._metrics).toEqual([3n, 1n])
    })

    test('arraySome: refusals', async () => {
      await expect(
        prisma.attempt.findMany({ where: { doc: { arraySome: { arrayPath: [], valuePath: [], in: [] } } } }),
      ).rejects.toThrow('`arraySome.in` must not be empty.')
      await expect(
        prisma.attempt.findMany({
          where: { doc: { path: ['lines'], arraySome: { arrayPath: [], valuePath: [], in: ['a'] } } },
        }),
      ).rejects.toThrow('`arraySome` takes its own `arrayPath` and cannot be combined with `path`.')
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'metrics and arraySome are PostgreSQL only',
    },
  },
)
