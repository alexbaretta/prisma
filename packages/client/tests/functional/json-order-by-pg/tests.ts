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

    // Raw SQL sweep (I-3): text order in bytes, a keyed array element, and keysetAfter across nulls.
    describe('JSON text order', () => {
      const docs = [
        // A stored field.
        { id: 1, meta: { name: 'b', custom: [{ key: 'tier', value: 'gold' }], tx: [{ id: 't1', status: 'paid' }] } },
        // Upper case sorts before lower case in bytes, and 'é' after 'z'.
        { id: 2, meta: { name: 'B', custom: [{ key: 'tier', value: 'bronze' }], tx: [{ id: 't1', status: 'due' }] } },
        { id: 3, meta: { name: 'é', custom: [{ key: 'other', value: 'x' }], tx: [{ id: 't2', status: 'paid' }] } },
        {
          id: 4,
          meta: {
            name: 'z',
            custom: [],
            tx: [
              { id: 't1', status: 'void' },
              { id: 't1', status: 'later' },
            ],
          },
        },
        // No name, no custom, no tx: every key is NULL.
        { id: 5, meta: {} },
      ]
      const byName = (sort: 'asc' | 'desc') =>
        [{ meta: { path: ['name'], sort, as: 'text', collation: 'bytes' } }, { id: sort }] as const

      beforeAll(async () => {
        await prisma.doc.createMany({ data: docs })
      })

      test('orders a stored string field in byte order, nulls last ascending and first descending', async () => {
        expect(ids(await prisma.doc.findMany({ orderBy: [...byName('asc')] }))).toEqual([2, 1, 4, 3, 5])
        expect(ids(await prisma.doc.findMany({ orderBy: [...byName('desc')] }))).toEqual([5, 3, 4, 1, 2])
      })

      test('orders by a customData key and a payment transaction field through elementWhere', async () => {
        const tier = await prisma.doc.findMany({
          orderBy: [
            {
              meta: {
                path: ['custom'],
                elementWhere: { key: 'key', equals: 'tier', path: ['value'] },
                sort: 'asc',
                as: 'text',
                collation: 'bytes',
              },
            },
            { id: 'asc' },
          ],
        })
        expect(ids(tier)).toEqual([2, 1, 3, 4, 5])

        // The first matching element wins (id 4 has two t1 elements).
        const status = await prisma.doc.findMany({
          orderBy: [
            {
              meta: {
                path: ['tx'],
                elementWhere: { key: 'id', equals: 't1', path: ['status'] },
                sort: 'desc',
                as: 'text',
                collation: 'bytes',
              },
            },
            { id: 'desc' },
          ],
        })
        expect(ids(status)).toEqual([5, 3, 4, 1, 2])
      })

      test('pages forward and backward with keysetAfter across nulls', async () => {
        const forward: number[] = []
        let after: [string | null, number] | undefined
        for (;;) {
          const page = await prisma.doc.findMany({
            orderBy: [...byName('asc')],
            take: 2,
            ...(after === undefined ? {} : { keysetAfter: after }),
          })
          if (page.length === 0) break
          forward.push(...ids(page))
          const last = page[page.length - 1]
          after = [((last.meta as { name?: string }).name ?? null) as string | null, last.id]
        }
        expect(forward).toEqual([2, 1, 4, 3, 5])

        const backward = await prisma.doc.findMany({ orderBy: [...byName('desc')], keysetAfter: [null, 5], take: 10 })
        expect(ids(backward)).toEqual([3, 4, 1, 2])
      })

      test('a page survives the deletion of its cursor row', async () => {
        await prisma.$transaction(async (tx) => {
          await tx.doc.delete({ where: { id: 1 } })
          const page = await tx.doc.findMany({ orderBy: [...byName('asc')], keysetAfter: ['b', 1], take: 10 })
          expect(ids(page)).toEqual([4, 3, 5])
          await tx.doc.create({ data: docs[0] })
        })
      })

      test('types: a text key takes a string or null', () => {
        // @ts-expect-error a text key's position is a string or null, not a number
        void prisma.doc.findMany({ orderBy: [...byName('asc')], keysetAfter: [7, 1] })
        // @ts-expect-error collation must be bytes
        void prisma.doc.findMany({ orderBy: { meta: { path: ['name'], sort: 'asc', as: 'text', collation: 'C' } } })
      })
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'The H-5 JSON path ordering is a PostgreSQL jsonb expression.',
    },
  },
)
