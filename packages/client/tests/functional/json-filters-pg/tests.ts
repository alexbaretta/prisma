import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace

// Prisma Lossless fork (H-2: object_contains, has_key, has_no_key; H-6: array_element_contains).

const docs = [
  { id: 1, meta: { kind: 'a', grant: { role: 'admin', until: 1 }, tags: ['Alpha', 'beta'] } },
  { id: 2, meta: { kind: 'b', grant: { role: 'user' }, tags: ['gamma'] } },
  { id: 3, meta: { kind: 'a', tags: [] } },
  { id: 4, meta: ['kind', 'grant'] },
  { id: 5, meta: 'kind' },
]

const ids = (rows: { id: number }[]) => rows.map((row) => row.id).sort((a, b) => a - b)

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.doc.createMany({ data: docs })
      // A JSON null and an SQL NULL: no filter here matches them, and none fails on them.
      await prisma.doc.createMany({
        data: [
          { id: 6, meta: Prisma.JsonNull },
          { id: 7, meta: Prisma.DbNull },
        ],
      })
    })

    test('object_contains matches objects containing the given object', async () => {
      expect(ids(await prisma.doc.findMany({ where: { meta: { object_contains: { kind: 'a' } } } }))).toEqual([1, 3])
      expect(
        ids(await prisma.doc.findMany({ where: { meta: { path: ['grant'], object_contains: { role: 'admin' } } } })),
      ).toEqual([1])
      // An array or a string is never an object, even if it "contains" the value.
      expect(ids(await prisma.doc.findMany({ where: { NOT: { meta: { object_contains: { kind: 'a' } } } } }))).toEqual([
        2,
      ])
    })

    test('has_key and has_no_key test object keys, never array elements', async () => {
      expect(ids(await prisma.doc.findMany({ where: { meta: { has_key: 'grant' } } }))).toEqual([1, 2])
      expect(ids(await prisma.doc.findMany({ where: { meta: { has_no_key: 'grant' } } }))).toEqual([3])
      expect(ids(await prisma.doc.findMany({ where: { meta: { path: ['grant'], has_key: 'until' } } }))).toEqual([1])
      expect(ids(await prisma.doc.findMany({ where: { NOT: { meta: { has_key: 'grant' } } } }))).toEqual([3])
    })

    test('array_element_contains matches a substring of an array element', async () => {
      expect(
        ids(await prisma.doc.findMany({ where: { meta: { path: ['tags'], array_element_contains: 'lph' } } })),
      ).toEqual([1])
      expect(
        ids(await prisma.doc.findMany({ where: { meta: { path: ['tags'], array_element_contains: 'ALPH' } } })),
      ).toEqual([])
      expect(
        ids(
          await prisma.doc.findMany({
            where: { meta: { path: ['tags'], array_element_contains: 'ALPH', mode: 'insensitive' } },
          }),
        ),
      ).toEqual([1])
      // Top-level array: element text, not keys or quotes.
      expect(ids(await prisma.doc.findMany({ where: { meta: { array_element_contains: 'ran' } } }))).toEqual([4])
      expect(ids(await prisma.doc.findMany({ where: { meta: { array_element_contains: '"' } } }))).toEqual([])
    })

    test('array_element_contains never fails on a target that is not an array', async () => {
      // Objects, a string, a JSON null and an SQL NULL sit beside the arrays: under NOT
      // the element scan meets them (PostgreSQL does not order it after the type guard).
      expect(ids(await prisma.doc.findMany({ where: { NOT: { meta: { array_element_contains: 'zzz' } } } }))).toEqual([
        4,
      ])
      expect(
        ids(await prisma.doc.findMany({ where: { NOT: { meta: { path: ['tags'], array_element_contains: 'lph' } } } })),
      ).toEqual([2, 3])
      expect(ids(await prisma.doc.findMany({ where: { meta: { array_element_contains: 'kind' } } }))).toEqual([4])
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'The H-2 and H-6 Json filters are PostgreSQL jsonb operators.',
    },
  },
)
