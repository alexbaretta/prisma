// The generated client is resolved only when a suite runs, so lint sees its types as `any`.
/* eslint-disable @typescript-eslint/no-redundant-type-constituents */
import { expectTypeOf } from 'expect-type'

import { NewPrismaClient } from '../_utils/types'
import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare const newPrismaClient: NewPrismaClient<PrismaClient, typeof PrismaClient>

// Prisma Lossless fork (H-12 P3): an OR paged by a coalesced timestamp, each branch on its own
// partial index (UNION ALL of index-ordered branches), with a typed keyset cursor.

type Sort = 'asc' | 'desc'
type QueryEvent = { query: string; params: string }

const base = Date.UTC(2026, 0, 1)
// 40 rows in scope 's': every fifth has only bAt, the others only aAt; several share a timestamp
// (ties broken by id) and neighbours differ by one millisecond.
const rows = Array.from({ length: 40 }, (_, i) => {
  const at = new Date(base + Math.floor(i / 3))
  const onlyB = i % 5 === 0
  return { id: `a${String(i).padStart(2, '0')}`, scopeId: 's', aAt: onlyB ? null : at, bAt: onlyB ? at : null, n: i }
})
const others = [
  { id: 'z00', scopeId: 't', aAt: new Date(base), bAt: null, n: 100 },
  // Neither timestamp: excluded by the OR and by the _coalesce ordering.
  { id: 'z01', scopeId: 's', aAt: null, bAt: null, n: 101 },
]

const where = { scopeId: 's', OR: [{ aAt: { not: null } }, { aAt: null, bAt: { not: null } }] }

function expected(sort: Sort): string[] {
  const key = (row: (typeof rows)[number]) => [(row.aAt ?? row.bAt)!.getTime(), row.id] as const
  const sign = sort === 'asc' ? 1 : -1
  return [...rows]
    .sort((x, y) => {
      const [xt, xi] = key(x)
      const [yt, yi] = key(y)
      return sign * (xt - yt || (xi < yi ? -1 : xi > yi ? 1 : 0))
    })
    .map((row) => row.id)
}

async function pages(sort: Sort, union: boolean, take = 7): Promise<string[]> {
  const seen: string[] = []
  let after: [Date, string] | undefined
  for (;;) {
    const page = await prisma.attempt.findMany({
      where,
      orderBy: [{ _coalesce: { fields: ['aAt', 'bAt'], sort } }, { id: sort }],
      ...(after === undefined ? {} : { keysetAfter: after }),
      ...(union
        ? {
            orStrategy: {
              union: [{ orderBy: [{ aAt: sort }, { id: sort }] }, { orderBy: [{ bAt: sort }, { id: sort }] }],
            },
          }
        : {}),
      take,
    })
    if (page.length === 0) break
    seen.push(...page.map((row) => row.id))
    const last = page[page.length - 1]
    after = [(last.aAt ?? last.bAt)!, last.id]
  }
  return seen
}

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.attempt.createMany({ data: [...rows, ...others] })
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "Attempt" ADD CONSTRAINT one_timestamp CHECK (num_nonnulls(a_at, b_at) <= 1)`,
      )
      await prisma.$executeRawUnsafe(
        `CREATE INDEX attempt_a ON "Attempt" (scope_id, a_at, attempt_id) WHERE a_at IS NOT NULL`,
      )
      await prisma.$executeRawUnsafe(
        `CREATE INDEX attempt_b ON "Attempt" (scope_id, b_at, attempt_id) WHERE b_at IS NOT NULL`,
      )
    })

    test.each(['asc', 'desc'] as const)('%s: paging the union returns exactly the plain OR, in order', async (sort) => {
      expect(await pages(sort, false)).toEqual(expected(sort))
      expect(await pages(sort, true)).toEqual(expected(sort))
      expect(await pages(sort, true, 1)).toEqual(expected(sort))
    })

    test('the keyset tuple is typed from orderBy', async () => {
      const first = await prisma.attempt.findMany({
        where,
        orderBy: [{ _coalesce: { fields: ['aAt', 'bAt'], sort: 'asc' } }, { id: 'asc' }],
        keysetAfter: [new Date(base), 'a00'],
        take: 2,
      })
      expectTypeOf(first[0].id).toEqualTypeOf<string>()
      expect(first.map((row) => row.id)).toEqual(expected('asc').slice(1, 3))

      await expect(
        prisma.attempt.findMany({
          where,
          orderBy: [{ _coalesce: { fields: ['aAt', 'bAt'], sort: 'asc' } }, { id: 'asc' }],
          // @ts-expect-error: the keys are (Date, string), in that order.
          keysetAfter: ['a00', new Date(base)],
          take: 2,
        }),
      ).rejects.toThrow('`keysetAfter[0]` does not match the type of `aAt` (DateTime).')
    })

    // H-17: a function forwarding a declared findMany args value (keysetAfter optional, orderBy
    // not a literal) must compile, also under exactOptionalPropertyTypes; only a concrete
    // keysetAfter tuple is checked against the call's orderBy.
    test('forwarding typed findMany args compiles', async () => {
      const forward = (args: PrismaNamespace.AttemptFindManyArgs) => prisma.attempt.findMany(args)
      const forwardKeyset = (args: PrismaNamespace.AttemptFindManyArgs & { keysetAfter: string[] }) =>
        prisma.attempt.findMany(args)

      await prisma.attempt.create({ data: { id: 'f1', scopeId: 'h17', n: 1, fineAt: new Date(base) } })
      expect(await forward({ where: { id: 'f1' }, orderBy: [{ id: 'asc' }] })).toHaveLength(1)
      expect(
        await forwardKeyset({ where: { scopeId: 'h17' }, orderBy: [{ id: 'asc' }], keysetAfter: ['f0'] }),
      ).toHaveLength(1)
    })

    test('unknown argument keys stay type errors on findMany (H-20)', () => {
      // The keyset check must not absorb the call's arguments: excess keys keep failing to compile.
      const unknownNested = () =>
        // @ts-expect-error `asd` is not a field of Attempt
        prisma.attempt.findMany({ where: { OR: [{ asd: true }] }, orderBy: [{ id: 'asc' }] })
      const unknownTopLevel = () =>
        // @ts-expect-error `asd` is not a findMany argument
        prisma.attempt.findMany({ orderBy: [{ id: 'asc' }], keysetAfter: ['f0'], asd: true })
      expect(typeof unknownNested).toBe('function')
      expect(typeof unknownTopLevel).toBe('function')
    })

    test('a row two branches return appears once', async () => {
      const overlap = {
        where: { scopeId: 's', OR: [{ n: { gte: 5 } }, { n: { lte: 7 } }] },
        orderBy: [{ n: 'asc' }, { id: 'asc' }] as const,
        take: 100,
      }
      const plain = await prisma.attempt.findMany(overlap)
      const union = await prisma.attempt.findMany({
        ...overlap,
        orStrategy: { union: [{ orderBy: [{ n: 'asc' }, { id: 'asc' }] }, { orderBy: [{ n: 'asc' }, { id: 'asc' }] }] },
      })
      expect(union.map((row) => row.id)).toEqual(plain.map((row) => row.id))
      expect(new Set(union.map((row) => row.id)).size).toBe(union.length)
    })

    test('compound primary keys', async () => {
      await prisma.pair.createMany({
        data: [
          { a: 1, b: 1, aAt: new Date(base + 2) },
          { a: 1, b: 2, bAt: new Date(base + 1) },
          { a: 2, b: 1, aAt: new Date(base + 1) },
          { a: 2, b: 2 },
        ],
      })
      const pairs = await prisma.pair.findMany({
        where: { OR: [{ aAt: { not: null } }, { aAt: null, bAt: { not: null } }] },
        orderBy: [{ _coalesce: { fields: ['aAt', 'bAt'], sort: 'asc' } }, { a: 'asc' }, { b: 'asc' }],
        orStrategy: {
          union: [
            { orderBy: [{ aAt: 'asc' }, { a: 'asc' }, { b: 'asc' }] },
            { orderBy: [{ bAt: 'asc' }, { a: 'asc' }, { b: 'asc' }] },
          ],
        },
        take: 10,
      })
      expect(pairs.map((pair) => [pair.a, pair.b])).toEqual([
        [1, 2],
        [2, 1],
        [1, 1],
      ])
    })

    test('each branch uses its partial index', async () => {
      const logged = newPrismaClient({ log: [{ emit: 'event', level: 'query' }] })
      const events: QueryEvent[] = []
      // @ts-expect-error: the event type depends on the client's log options.
      logged.$on('query', (event: QueryEvent) => events.push(event))
      await logged.attempt.findMany({
        where,
        orderBy: [{ _coalesce: { fields: ['aAt', 'bAt'], sort: 'asc' } }, { id: 'asc' }],
        keysetAfter: [new Date(base), 'a00'],
        orStrategy: {
          union: [{ orderBy: [{ aAt: 'asc' }, { id: 'asc' }] }, { orderBy: [{ bAt: 'asc' }, { id: 'asc' }] }],
        },
        take: 5,
      })
      const sql = events.map((event) => event.query).find((query) => query.includes('UNION ALL'))
      expect(sql).toBeDefined()
      const plan = await logged.$transaction(async (tx) => {
        // The table is tiny: without this the planner prefers a sequential scan.
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')
        return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (GENERIC_PLAN) ${sql}`)
      })
      const text = plan.map((line) => line['QUERY PLAN']).join('\n')
      expect(text).toContain('attempt_a')
      expect(text).toContain('attempt_b')
      await logged.$disconnect()
    })

    test('refusals', async () => {
      await expect(
        prisma.attempt.findMany({ orderBy: [{ fineAt: 'asc' }], keysetAfter: [new Date(base)] }),
      ).rejects.toThrow('holds more than millisecond precision, which a Date cannot carry.')
      await expect(
        prisma.attempt.findMany({
          where,
          orderBy: [{ id: 'asc' }],
          orStrategy: { union: [{ orderBy: [{ id: 'asc' }] }] },
          take: 1,
        }),
      ).rejects.toThrow('`orStrategy.union` holds 1 branches for the 2 branches of the root `OR`.')
      await expect(
        prisma.attempt.findMany({
          where,
          orderBy: [{ id: 'asc' }],
          orStrategy: { union: [{ orderBy: [{ id: 'asc' }] }, { orderBy: [{ id: 'asc' }] }] },
        }),
      ).rejects.toThrow('`orStrategy` needs a positive `take`.')
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: '_coalesce, keysetAfter and orStrategy are PostgreSQL only.',
    },
  },
)
