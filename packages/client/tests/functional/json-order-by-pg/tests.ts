import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace

// Prisma Lossless fork (H-5): orderBy and cursor paging on a JSON path value.

const items = [
  { id: 1, meta: { rank: 3, name: 'c', g: { lvl: 2 } } },
  { id: 2, meta: { rank: 1, name: 'a', g: { lvl: 1 } } },
  // 10 sorts after 3: the jsonb value is compared, not its text.
  { id: 3, meta: { rank: 10, name: 'b' } },
  // No rank: the path is NULL.
  { id: 4, meta: { name: 'd' } },
  { id: 5, meta: { rank: 1, name: 'e' } },
]

const ids = (rows: { id: number }[]) => rows.map((row) => row.id)

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.item.createMany({ data: items })
      await prisma.item.create({ data: { id: 6, meta: Prisma.DbNull } })
    })

    test('orders numbers numerically, with PostgreSQL null placement by default', async () => {
      const asc = await prisma.item.findMany({ orderBy: [{ meta: { path: ['rank'], sort: 'asc' } }, { id: 'asc' }] })
      expect(ids(asc)).toEqual([2, 5, 1, 3, 4, 6])

      const desc = await prisma.item.findMany({ orderBy: [{ meta: { path: ['rank'], sort: 'desc' } }, { id: 'asc' }] })
      expect(ids(desc)).toEqual([4, 6, 3, 1, 2, 5])
    })

    test('honours nulls first and last', async () => {
      const first = await prisma.item.findMany({
        orderBy: [{ meta: { path: ['rank'], sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      })
      expect(ids(first)).toEqual([4, 6, 2, 5, 1, 3])

      const last = await prisma.item.findMany({
        orderBy: [{ meta: { path: ['rank'], sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      })
      expect(ids(last)).toEqual([3, 1, 2, 5, 4, 6])
    })

    test('orders strings and nested paths', async () => {
      const names = await prisma.item.findMany({ orderBy: { meta: { path: ['name'], sort: 'desc', nulls: 'last' } } })
      expect(ids(names)).toEqual([5, 4, 1, 3, 2, 6])

      const nested = await prisma.item.findMany({
        orderBy: [{ meta: { path: ['g', 'lvl'], sort: 'asc' } }, { id: 'asc' }],
      })
      expect(ids(nested)).toEqual([2, 1, 3, 4, 5, 6])
    })

    test('pages with a cursor in the path order', async () => {
      const orderBy = [{ meta: { path: ['rank'], sort: 'asc' as const } }, { id: 'asc' as const }]

      expect(ids(await prisma.item.findMany({ orderBy, cursor: { id: 5 }, take: 3 }))).toEqual([5, 1, 3])
      // The page crosses from values into NULLs (sorted last).
      expect(ids(await prisma.item.findMany({ orderBy, cursor: { id: 1 }, take: 10 }))).toEqual([1, 3, 4, 6])
      // A cursor row whose path is NULL.
      expect(ids(await prisma.item.findMany({ orderBy, cursor: { id: 4 }, take: 10 }))).toEqual([4, 6])
      // Backwards from a cursor.
      expect(ids(await prisma.item.findMany({ orderBy, cursor: { id: 3 }, take: -3 }))).toEqual([5, 1, 3])
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'The H-5 JSON path ordering is a PostgreSQL jsonb expression.',
    },
  },
)
