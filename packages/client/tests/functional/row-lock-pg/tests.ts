import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace

// Prisma Lossless fork (raw SQL sweep, I-L): `rowLock` on the root finds locks the queried
// model's rows with FOR UPDATE, FOR NO KEY UPDATE or FOR SHARE, in a transaction only.

type Probe = 'UPDATE' | 'NO KEY UPDATE' | 'SHARE' | 'KEY SHARE'

testMatrix.setupTestSuite(
  () => {
    beforeAll(async () => {
      await prisma.owner.create({ data: { id: 1 } })
      await prisma.cycle.createMany({
        data: [
          { id: 1, state: 'open', ownerId: 1 },
          { id: 2, state: 'open', ownerId: 1 },
          { id: 3, state: 'closed', ownerId: 1 },
        ],
      })
      await prisma.line.createMany({ data: [{ id: 1, cycleId: 1 }] })
    })

    // Takes `probe` on one row from another transaction without waiting: true if it got the lock.
    async function lockable(table: 'Owner' | 'Cycle' | 'Line', id: number, probe: Probe): Promise<boolean> {
      try {
        await prisma.$transaction((tx) =>
          tx.$queryRawUnsafe(`SELECT 1 FROM "${table}" WHERE "id" = $1 FOR ${probe} NOWAIT`, id),
        )
        return true
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          /55P03|could not obtain lock/.test(error.message)
        ) {
          return false
        }
        throw error
      }
    }

    test.each([
      ['update', 'KEY SHARE', null],
      ['noKeyUpdate', 'SHARE', 'KEY SHARE'],
      ['share', 'NO KEY UPDATE', 'SHARE'],
    ] as const)('%s blocks a conflicting lock and not a compatible one', async (rowLock, conflicting, compatible) => {
      await prisma.$transaction(async (tx) => {
        const cycle = await tx.cycle.findUnique({ where: { id: 1 }, rowLock })
        expect(cycle?.id).toBe(1)
        expect(await lockable('Cycle', 1, conflicting)).toBe(false)
        if (compatible !== null) {
          expect(await lockable('Cycle', 1, compatible)).toBe(true)
        }
        expect(await lockable('Cycle', 2, 'UPDATE')).toBe(true)
      })
      expect(await lockable('Cycle', 1, 'UPDATE')).toBe(true)
    })

    test('every find takes the lock', async () => {
      const finds = [
        (tx: PrismaNamespace.TransactionClient) => tx.cycle.findUniqueOrThrow({ where: { id: 1 }, rowLock: 'update' }),
        (tx: PrismaNamespace.TransactionClient) => tx.cycle.findFirst({ where: { id: 1 }, rowLock: 'update' }),
        (tx: PrismaNamespace.TransactionClient) => tx.cycle.findFirstOrThrow({ where: { id: 1 }, rowLock: 'update' }),
      ]
      for (const find of finds) {
        await prisma.$transaction(async (tx) => {
          await find(tx)
          expect(await lockable('Cycle', 1, 'KEY SHARE')).toBe(false)
        })
      }
    })

    test('an ordered findMany locks the matching rows only', async () => {
      await prisma.$transaction(async (tx) => {
        const cycles = await tx.cycle.findMany({ where: { state: 'open' }, orderBy: { id: 'asc' }, rowLock: 'update' })
        expect(cycles.map((cycle) => cycle.id)).toEqual([1, 2])
        expect(await lockable('Cycle', 1, 'KEY SHARE')).toBe(false)
        expect(await lockable('Cycle', 2, 'KEY SHARE')).toBe(false)
        expect(await lockable('Cycle', 3, 'UPDATE')).toBe(true)
      })
    })

    test('findUniques in one transaction each take their lock', async () => {
      await prisma.$transaction(async (tx) => {
        const [first, second] = await Promise.all([
          tx.cycle.findUnique({ where: { id: 1 }, rowLock: 'update' }),
          tx.cycle.findUnique({ where: { id: 2 }, rowLock: 'update' }),
        ])
        expect([first?.id, second?.id]).toEqual([1, 2])
        expect(await lockable('Cycle', 1, 'KEY SHARE')).toBe(false)
        expect(await lockable('Cycle', 2, 'KEY SHARE')).toBe(false)
      })
    })

    test('a batch transaction of one locking query runs', async () => {
      const [cycle] = await prisma.$transaction([prisma.cycle.findUnique({ where: { id: 1 }, rowLock: 'share' })])
      expect(cycle?.id).toBe(1)
    })

    test.each(['join', 'query'] as const)(
      'an include (%s strategy) and a relation filter stay unlocked',
      async (relationLoadStrategy) => {
        await prisma.$transaction(async (tx) => {
          const cycle = await tx.cycle.findFirst({
            where: { owner: { is: { id: 1 } }, lines: { some: { id: 1 } } },
            orderBy: { id: 'asc' },
            include: { lines: true, owner: true },
            relationLoadStrategy,
            rowLock: 'update',
          })
          expect(cycle?.lines.map((line) => line.id)).toEqual([1])
          expect(await lockable('Cycle', 1, 'KEY SHARE')).toBe(false)
          expect(await lockable('Line', 1, 'UPDATE')).toBe(true)
          expect(await lockable('Owner', 1, 'UPDATE')).toBe(true)
        })
      },
    )

    test('outside a transaction the client refuses the lock', async () => {
      await expect(prisma.cycle.findUnique({ where: { id: 1 }, rowLock: 'update' })).rejects.toThrow(
        '`cycle.findUnique()` with `rowLock` must run in a transaction',
      )
      await expect(prisma.cycle.findMany({ orderBy: { id: 'asc' }, rowLock: 'share' })).rejects.toThrow(
        'with `rowLock` must run in a transaction',
      )
    })

    test.each([
      [{ where: { state: 'open' } }, '`rowLock` on `findMany` needs an `orderBy`'],
      [{ orderBy: { id: 'asc' }, take: -1 }, '`rowLock` cannot be combined with a negative `take`'],
      [{ orderBy: { id: 'asc' }, distinct: ['state'] }, '`rowLock` cannot be combined with `distinct`'],
    ] as const)('the engine refuses %j', async (args, message) => {
      await expect(
        prisma.$transaction((tx) =>
          tx.cycle.findMany({ ...(args as PrismaNamespace.CycleFindManyArgs), rowLock: 'update' }),
        ),
      ).rejects.toThrow(message)
    })

    test('count takes no row lock', async () => {
      await expect(
        prisma.$transaction((tx) =>
          tx.cycle.count({
            // @ts-expect-error count's arguments exclude rowLock
            rowLock: 'update',
          }),
        ),
      ).rejects.toThrow('rowLock')
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: "`rowLock` is PostgreSQL's FOR UPDATE, FOR NO KEY UPDATE and FOR SHARE.",
    },
  },
)
