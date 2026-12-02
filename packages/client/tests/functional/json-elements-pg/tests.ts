import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace

// Prisma Lossless fork: H-7 `groupBy` with `unnest` (distinct elements of a JSON array across rows)
// and H-4 `_elementCount` / `_elementSum` (lossless sums over the elements).

const orders = [
  { id: 1, kind: 'a', lines: [{ amount: '0.10' }, { amount: 0.2 }], tags: ['x', 'y'] },
  // Row 2 (kind 'a', lines [{ amount: 12345678901234567890.123456789 }], tags ['x', 1]) is
  // inserted as SQL below: a JSON number this large is not exact in JavaScript.
  { id: 3, kind: 'b', lines: [{ qty: 1 }], tags: [] },
  // Not arrays: they contribute no elements.
  { id: 4, kind: 'b', lines: { amount: 5 }, tags: 'x' },
]

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.order.createMany({ data: orders })
      await prisma.$executeRawUnsafe(
        `INSERT INTO "Order" (id, kind, lines, tags) VALUES (2, 'a', '[{"amount": 12345678901234567890.123456789}]', '["x", 1]')`,
      )
      await prisma.order.create({ data: { id: 5, kind: 'b', lines: Prisma.DbNull, tags: Prisma.DbNull } })
    })

    test('H-7: groupBy unnest returns the distinct elements across rows with their counts', async () => {
      const groups = await prisma.order.groupBy({
        by: ['tags'],
        unnest: { tags: true },
        _count: { _all: true },
        orderBy: { tags: 'asc' },
      })
      // jsonb order: strings before numbers; JSON numbers are read losslessly.
      expect(groups).toEqual([
        { tags: 'x', _count: { _all: 2 } },
        { tags: 'y', _count: { _all: 1 } },
        { tags: new Prisma.LosslessNumber('1'), _count: { _all: 1 } },
      ])
    })

    test('H-7: unnest combines with other by fields and where', async () => {
      const groups = await prisma.order.groupBy({
        by: ['kind', 'tags'],
        unnest: { tags: true },
        where: { kind: 'a' },
        _count: { _all: true },
        orderBy: [{ kind: 'asc' }, { tags: 'asc' }],
      })
      expect(groups).toEqual([
        { kind: 'a', tags: 'x', _count: { _all: 2 } },
        { kind: 'a', tags: 'y', _count: { _all: 1 } },
        { kind: 'a', tags: new Prisma.LosslessNumber('1'), _count: { _all: 1 } },
      ])
    })

    test('H-4: aggregate counts and sums elements exactly, rows unchanged', async () => {
      const result = await prisma.order.aggregate({
        elementPath: { lines: ['amount'] },
        _count: { _all: true },
        _elementCount: { lines: true },
        _elementSum: { lines: true },
      })
      expect(result._count._all).toBe(5)
      expect(result._elementCount.lines).toBe(4)
      expect(result._elementSum.lines).toBeInstanceOf(Prisma.Decimal)
      expect(result._elementSum.lines?.toFixed()).toBe('12345678901234567890.423456789')
    })

    test('H-4: groupBy aggregates elements per group', async () => {
      const groups = await prisma.order.groupBy({
        by: ['kind'],
        elementPath: { lines: ['amount'] },
        _elementCount: { lines: true },
        _elementSum: { lines: true },
        orderBy: { kind: 'asc' },
      })
      expect(
        groups.map((group) => [group.kind, group._elementCount.lines, group._elementSum.lines?.toFixed()]),
      ).toEqual([
        ['a', 3, '12345678901234567890.423456789'],
        ['b', 1, undefined],
      ])
    })

    test('H-4: without elementPath the elements themselves are summed; bad elements fail', async () => {
      const result = await prisma.order.aggregate({ where: { id: 3 }, _elementSum: { tags: true } })
      expect(result._elementSum.tags).toBeNull()

      // `lines` elements are objects: not numbers.
      await expect(prisma.order.aggregate({ _elementSum: { lines: true } })).rejects.toThrow()
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'unnest and element aggregates are PostgreSQL jsonb features.',
    },
  },
)
