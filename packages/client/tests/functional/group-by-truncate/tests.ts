import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace

// Prisma Lossless fork (H-3): `groupBy` with `truncate` groups DateTime fields by their bucket
// (`date_trunc`, in UTC), returned under the field's own name.

const at = (iso: string) => new Date(iso)

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.event.createMany({
        data: [
          { id: 1, at: at('2026-01-01T01:00:00Z'), atz: at('2026-01-01T23:30:00Z'), kind: 'a', amount: '1.10' },
          { id: 2, at: at('2026-01-01T23:59:59Z'), atz: at('2026-01-02T00:30:00Z'), kind: 'a', amount: '2.20' },
          { id: 3, at: at('2026-01-02T00:00:00Z'), atz: at('2026-01-02T00:45:00Z'), kind: 'b', amount: '3.30' },
          { id: 4, at: at('2026-02-15T12:00:00Z'), atz: at('2026-02-15T12:00:00Z'), kind: 'a', amount: '4.40' },
        ],
      })
    })

    test('groups by UTC day and orders by the bucket', async () => {
      const days = await prisma.event.groupBy({
        by: ['at'],
        truncate: { at: 'day' },
        _count: { _all: true },
        _sum: { amount: true },
        orderBy: { at: 'desc' },
      })
      expect(days.map((d) => [d.at.toISOString(), d._count._all, d._sum.amount?.toFixed(2)])).toEqual([
        ['2026-02-15T00:00:00.000Z', 1, '4.40'],
        ['2026-01-02T00:00:00.000Z', 1, '3.30'],
        ['2026-01-01T00:00:00.000Z', 2, '3.30'],
      ])
    })

    test('combines buckets with other by fields; timestamptz buckets are UTC', async () => {
      const months = await prisma.event.groupBy({
        by: ['at', 'kind'],
        truncate: { at: 'month' },
        _count: { _all: true },
        orderBy: [{ at: 'asc' }, { kind: 'asc' }],
      })
      expect(months.map((m) => [m.at.toISOString(), m.kind, m._count._all])).toEqual([
        ['2026-01-01T00:00:00.000Z', 'a', 2],
        ['2026-01-01T00:00:00.000Z', 'b', 1],
        ['2026-02-01T00:00:00.000Z', 'a', 1],
      ])

      const hours = await prisma.event.groupBy({
        by: ['atz'],
        truncate: { atz: 'day' },
        _count: { _all: true },
        orderBy: { atz: 'asc' },
      })
      // UTC days, whatever the session's time zone.
      expect(hours.map((h) => [h.atz.toISOString(), h._count._all])).toEqual([
        ['2026-01-01T00:00:00.000Z', 1],
        ['2026-01-02T00:00:00.000Z', 2],
        ['2026-02-15T00:00:00.000Z', 1],
      ])
    })

    test('refuses having on a truncated field', async () => {
      await expect(
        prisma.event.groupBy({
          by: ['at'],
          truncate: { at: 'day' },
          having: { at: { gt: at('2026-01-01T00:00:00Z') } },
        }),
      ).rejects.toThrow('`having` cannot filter `at`, which is truncated')
      expect(Prisma).toBeDefined()
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'groupBy truncate is rendered with PostgreSQL date_trunc.',
    },
  },
)
