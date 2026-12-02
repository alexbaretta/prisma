import { expectTypeOf } from 'expect-type'

import testMatrix from './_matrix'
// @ts-ignore
import type { PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient

// Prisma Lossless fork (H-12 P2): `unnest: { doc: { path, where? } }` groups by the strings of the JSON
// array at `path`, filters them with `startsWith` and `gt` and sorts them in byte order ("C"), so a
// `gt` cursor pages through them without skipping or repeating one.

// Distinct strings of the 'ok' rows, in byte order: upper case before lower case, 'é' (UTF-8) last.
const ordered = ['A', 'B', 'a1', 'b', 'c', 'é']

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.owner.createMany({
        data: [
          { id: 1, name: 'x' },
          { id: 2, name: 'y' },
        ],
      })
      await prisma.tagged.createMany({
        data: [
          { id: 1, kind: 'ok', doc: { flag: 'on', tags: ['b', 'A', 'é', 'a1'] }, ownerId: 1 },
          { id: 2, kind: 'ok', doc: { flag: 'off', tags: ['a1', 'B', 'c'] }, ownerId: 2 },
          // Not an array, absent, JSON null: no elements.
          { id: 3, kind: 'ok', doc: { tags: 'not an array' } },
          { id: 4, kind: 'ok', doc: {} },
          { id: 5, kind: 'ok', doc: { tags: null } },
          // Corrupt: a number and a JSON null element.
          { id: 6, kind: 'number', doc: { tags: ['x', 5] } },
          { id: 7, kind: 'null', doc: { tags: [null] } },
        ],
      })
      await prisma.note.create({ data: { id: 1, taggedId: 2, meta: { hidden: true } } })
    })

    const strings = (where: object, element?: { startsWith?: string; gt?: string }, take?: number) =>
      prisma.tagged.groupBy({
        by: ['doc'],
        unnest: { doc: { path: ['tags'], where: element } },
        where: { kind: 'ok', ...where },
        orderBy: { doc: 'asc' },
        take,
      })

    test('distinct strings at the path, in byte order, typed string', async () => {
      const rows = await strings({})
      expectTypeOf(rows[0].doc).toEqualTypeOf<string>()
      expect(rows.map((row) => row.doc)).toEqual(ordered)
    })

    test('paging with gt and take returns every string once, in order', async () => {
      const seen: string[] = []
      let cursor: string | undefined
      for (;;) {
        const page = await strings({}, cursor === undefined ? undefined : { gt: cursor }, 2)
        if (page.length === 0) break
        seen.push(...page.map((row) => row.doc))
        cursor = page[page.length - 1].doc
      }
      expect(seen).toEqual(ordered)
    })

    test('startsWith and counts per string', async () => {
      const rows = await prisma.tagged.groupBy({
        by: ['doc'],
        unnest: { doc: { path: ['tags'], where: { startsWith: 'a' } } },
        where: { kind: 'ok' },
        _count: { _all: true },
        orderBy: { doc: 'asc' },
      })
      expect(rows).toEqual([{ doc: 'a1', _count: { _all: 2 } }])
    })

    test('row filters: to-one relation, JSON path equals, to-many none with a JSON path filter', async () => {
      const docs = async (where: object) => (await strings(where)).map((row) => row.doc)
      expect(await docs({ owner: { is: { name: 'x' } } })).toEqual(['A', 'a1', 'b', 'é'])
      expect(await docs({ doc: { path: ['flag'], equals: 'off' } })).toEqual(['B', 'a1', 'c'])
      expect(await docs({ notes: { none: { meta: { path: ['hidden'], equals: true } } } })).toEqual([
        'A',
        'a1',
        'b',
        'é',
      ])
    })

    test('a non-string element fails the statement, naming it', async () => {
      await expect(
        prisma.tagged.groupBy({ by: ['doc'], unnest: { doc: { path: ['tags'] } }, where: { kind: 'number' } }),
      ).rejects.toThrow('unnest: an element of `doc` at path ["tags"] is not a JSON string: 5')
      await expect(
        prisma.tagged.groupBy({ by: ['doc'], unnest: { doc: { path: ['tags'] } }, where: { kind: 'null' } }),
      ).rejects.toThrow('unnest: an element of `doc` at path ["tags"] is not a JSON string: null')
    })

    test('descending order is refused', async () => {
      await expect(
        prisma.tagged.groupBy({ by: ['doc'], unnest: { doc: { path: ['tags'] } }, orderBy: { doc: 'desc' } }),
      ).rejects.toThrow('`orderBy`: the strings unnested from `doc` sort ascending only (byte order).')
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'unnest is a PostgreSQL jsonb feature.',
    },
  },
)
