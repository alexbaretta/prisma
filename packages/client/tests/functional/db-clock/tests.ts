import { PrismaPg } from '@prisma-lossless/adapter-pg'

import { Providers } from '../_utils/providers'
import { NewPrismaClient } from '../_utils/types'
import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace
declare const newPrismaClient: NewPrismaClient<PrismaClient, typeof PrismaClient>

// Prisma Lossless fork, feature A: `Prisma.dbClock()` is the database server's clock when the
// statement runs (`clock_timestamp()` on PostgreSQL), never a time computed in the client.
// `expiresAt` is a `timestamptz` column and `seenAt` Prisma's default `timestamp(3)`.

type QueryEvent = { query: string; params: string }

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/

/** The SQL and parameters of every query a client runs. */
function captureQueries(client: PrismaClient): QueryEvent[] {
  const events: QueryEvent[] = []
  // @ts-expect-error: the event type depends on the client's log options.
  client.$on('query', (event: QueryEvent) => events.push(event))
  return events
}

function expectClockSql(events: QueryEvent[]) {
  const clockQueries = events.filter((event) => event.query.includes('clock_timestamp()'))
  expect(clockQueries.length).toBeGreaterThan(0)
  for (const event of clockQueries) {
    expect(event.params).not.toMatch(ISO_TIMESTAMP)
  }
}

function seconds(later: Date, earlier: Date): number {
  return (later.getTime() - earlier.getTime()) / 1000
}

testMatrix.setupTestSuite(
  ({ provider }, _suiteMeta, _clientMeta, _cliMeta, info) => {
    const doc = {}

    beforeEach(async () => {
      await prisma.token.deleteMany()
    })

    describeIf(provider === Providers.POSTGRESQL)('PostgreSQL', () => {
      let logged: PrismaClient
      let events: QueryEvent[]

      beforeAll(() => {
        logged = newPrismaClient({ log: [{ emit: 'event', level: 'query' }] })
        events = captureQueries(logged)
      })

      afterAll(async () => {
        await logged.$disconnect()
      })

      beforeEach(() => {
        events.length = 0
      })

      async function seedThree() {
        for (const offset of [-60, 60, 3600]) {
          await logged.token.create({
            data: {
              expiresAt: Prisma.dbClock().plusSeconds(offset),
              seenAt: Prisma.dbClock().plusSeconds(offset),
              doc,
            },
          })
        }
      }

      test('A1: filters compare with the clock, on timestamptz and timestamp columns', async () => {
        await seedThree()

        const byExpiry = await logged.token.findMany({ where: { expiresAt: { gt: Prisma.dbClock() } } })
        const bySeen = await logged.token.findMany({ where: { seenAt: { gt: Prisma.dbClock() } } })

        expect(byExpiry).toHaveLength(2)
        expect(bySeen).toHaveLength(2)
        expectClockSql(events)
      })

      test('A2: data stamps with the clock plus an offset', async () => {
        const token = await logged.token.create({
          data: {
            expiresAt: Prisma.dbClock().plusSeconds(900),
            seenAt: Prisma.dbClock().plusSeconds(900),
            doc,
          },
        })

        expect(seconds(token.expiresAt, token.issuedAt)).toBeGreaterThanOrEqual(899.9)
        expect(seconds(token.expiresAt, token.issuedAt)).toBeLessThanOrEqual(900.1)
        expectClockSql(events)

        // The stored values, measured in the database: independent of how the driver adapter reads
        // timestamps back (adapter-pg reads timestamptz correctly only in UTC sessions). `seenAt` is
        // `timestamp(3)`: UTC wall-clock time, rounded to milliseconds like a column DEFAULT.
        const [stored] = await prisma.$queryRawUnsafe<{ expires: number; seen: number }[]>(
          `SELECT EXTRACT(EPOCH FROM ("expiresAt" - "issuedAt"))::float8 AS "expires",
                  EXTRACT(EPOCH FROM ("seenAt" - ("issuedAt" AT TIME ZONE 'UTC')))::float8 AS "seen"
           FROM "Token" WHERE "id" = $1`,
          token.id,
        )
        expect(stored.expires).toBeGreaterThanOrEqual(899.9)
        expect(stored.expires).toBeLessThanOrEqual(900.1)
        expect(stored.seen).toBeGreaterThanOrEqual(899.9)
        expect(stored.seen).toBeLessThanOrEqual(900.1)
      })

      test('A3: updateMany touches only expired rows', async () => {
        await seedThree()

        const expired = await prisma.token.updateMany({
          where: { expiresAt: { lte: Prisma.dbClock() } },
          data: { expiresAt: Prisma.dbClock(), seenAt: Prisma.dbClock() },
        })
        const seenExpired = await prisma.token.updateMany({
          where: { seenAt: { lte: Prisma.dbClock() } },
          data: { seenAt: Prisma.dbClock() },
        })

        expect(expired.count).toBe(1)
        expect(seenExpired.count).toBe(1)
        expect(await prisma.token.count({ where: { expiresAt: { gt: Prisma.dbClock() } } })).toBe(2)
      })

      test('A4: a JSON path is read as text, cast to timestamptz and compared with the clock', async () => {
        const at = (offsetSeconds: number) => new Date(Date.now() + offsetSeconds * 1000).toISOString()
        await prisma.token.create({ data: { expiresAt: new Date(), doc: { grant: { until: at(-60) } } } })
        const future = await prisma.token.create({
          data: { expiresAt: new Date(), doc: { grant: { until: at(60) } } },
        })

        const found = await prisma.token.findMany({
          // @ts-test-if: provider === Providers.POSTGRESQL
          where: { doc: { path: ['grant', 'until'], gt: Prisma.dbClock() } },
        })
        expect(found.map((token) => token.id)).toEqual([future.id])

        await prisma.token.create({ data: { expiresAt: new Date(), doc: { grant: { until: 5 } } } })
        await expect(
          prisma.token.findMany({
            // @ts-test-if: provider === Providers.POSTGRESQL
            where: { doc: { path: ['grant', 'until'], gt: Prisma.dbClock() } },
          }),
        ).rejects.toThrow(/invalid input syntax for type timestamp with time zone/)
      })

      test('A5: a row committed by another transaction is never in the future', async () => {
        await prisma.$transaction(
          async (tx) => {
            expect(await tx.token.count()).toBe(0) // takes the snapshot
            await prisma.token.create({ data: { expiresAt: Prisma.dbClock(), doc } }) // other connection
            expect(await tx.token.count({ where: { issuedAt: { gt: Prisma.dbClock() } } })).toBe(0)
            expect(await tx.token.count()).toBe(0) // the new row is not visible to this snapshot
          },
          {
            // @ts-test-if: provider === Providers.POSTGRESQL
            isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          },
        )

        expect(await prisma.token.count()).toBe(1)
        expect(await prisma.token.count({ where: { issuedAt: { gt: Prisma.dbClock() } } })).toBe(0)
      })

      test('A7: the clock is read when each statement runs, not at transaction start', async () => {
        const counts = await prisma.$transaction(async (tx) => {
          await tx.token.create({ data: { expiresAt: Prisma.dbClock(), seenAt: Prisma.dbClock(), doc } })
          await tx.$executeRawUnsafe('SELECT pg_sleep(0.2)')
          return [
            await tx.token.count({ where: { expiresAt: { lt: Prisma.dbClock() } } }),
            await tx.token.count({ where: { seenAt: { lt: Prisma.dbClock() } } }),
          ]
        })

        // With now() (the transaction start) both counts would be 0.
        expect(counts).toEqual([1, 1])
      })

      test('F-2: a session outside UTC reads and writes timestamptz instants unchanged', async () => {
        const losAngeles = newPrismaClient({
          adapter: new PrismaPg({ connectionString: info.databaseUrl, options: '-c TimeZone=America/Los_Angeles' }),
        })
        try {
          const [session] = await losAngeles.$queryRawUnsafe<{ TimeZone: string }[]>('SHOW TimeZone')
          expect(session.TimeZone).toBe('America/Los_Angeles')

          const written = new Date('2026-07-01T12:34:56.789Z')
          const token = await losAngeles.token.create({ data: { expiresAt: written, doc } })
          expect(token.expiresAt.toISOString()).toBe(written.toISOString())

          // The stored instant and the clock default, measured in the database.
          const [stored] = await prisma.$queryRawUnsafe<{ expires: number; issued: number }[]>(
            `SELECT (EXTRACT(EPOCH FROM "expiresAt") * 1000)::float8 AS "expires",
                    (EXTRACT(EPOCH FROM "issuedAt") * 1000)::float8 AS "issued"
             FROM "Token" WHERE "id" = $1`,
            token.id,
          )
          expect(stored.expires).toBe(written.getTime())
          expect(Math.abs(token.issuedAt.getTime() - stored.issued)).toBeLessThan(1)

          const [raw] = await losAngeles.$queryRawUnsafe<{ expiresAt: Date }[]>(
            'SELECT "expiresAt" FROM "Token" WHERE "id" = $1',
            token.id,
          )
          expect(raw.expiresAt.toISOString()).toBe(written.toISOString())
        } finally {
          await losAngeles.$disconnect()
        }
      })

      test('the clock survives the argument copy made for query extensions', async () => {
        const extended = prisma.$extends({
          query: { token: { findMany: ({ args, query }) => query(args) } },
        })
        await prisma.token.create({ data: { expiresAt: Prisma.dbClock().plusSeconds(60), doc } })
        await prisma.token.create({ data: { expiresAt: Prisma.dbClock().minusSeconds(60), doc } })

        expect(await extended.token.findMany({ where: { expiresAt: { gt: Prisma.dbClock() } } })).toHaveLength(1)
      })

      test('A6: the engine refuses the clock outside DateTime positions', async () => {
        await expect(
          // @ts-expect-error: `id` is a BigInt.
          prisma.token.findMany({ where: { id: { gt: Prisma.dbClock() } } }),
        ).rejects.toThrow(/Invalid value for argument|Invalid argument type|Argument `gt`/)
        await expect(
          // @ts-expect-error: a Json field value cannot be the clock.
          prisma.token.create({ data: { expiresAt: Prisma.dbClock(), doc: Prisma.dbClock() } }),
        ).rejects.toThrow()
        await expect(
          // @ts-expect-error: `in` takes values, not the clock.
          prisma.token.findMany({ where: { expiresAt: { in: [Prisma.dbClock()] } } }),
        ).rejects.toThrow()
        expect(await prisma.token.count()).toBe(0)
      })
    })

    describeIf(provider === Providers.SQLITE)('SQLite', () => {
      test('the clock is refused at query build time', async () => {
        await expect(prisma.token.findMany({ where: { expiresAt: { gt: Prisma.dbClock() } } })).rejects.toThrow(
          'supported only on PostgreSQL',
        )
      })
    })
  },
  {
    optOut: {
      from: ['mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: `
        Feature A renders the clock only on PostgreSQL; SQLite covers the
        rejection, and the engine tests cover the other connectors.
      `,
    },
  },
)
