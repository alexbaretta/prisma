import { AdapterProviders } from '../_utils/providers'
import testMatrix from './_matrix'
// @ts-ignore
import type { PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient

// Prisma Lossless fork (H-19): when node-postgres loses a connection it fails the client's queries with
// uncoded errors ("Connection terminated unexpectedly", "Client has encountered a connection error and
// is not queryable"); adapter-pg maps them to ConnectionClosed (P1017) because the client emitted
// `error`, not by their message.

testMatrix.setupTestSuite(
  () => {
    /** Runs `afterLoss` in an interactive transaction after terminating the transaction's backend. */
    function afterTerminatedBackend(
      afterLoss: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<unknown>,
    ) {
      return prisma.$transaction(
        async (tx) => {
          const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
          // Wait (up to 5 s) until the backend is gone, then let the client receive the connection's end.
          await prisma.$queryRaw`SELECT pg_terminate_backend(${pid}::int, 5000)`
          await new Promise((resolve) => setTimeout(resolve, 250))
          return afterLoss(tx)
        },
        { timeout: 20_000 },
      )
    }

    test('a model query on a transaction whose backend was terminated fails with P1017', async () => {
      await expect(afterTerminatedBackend((tx) => tx.item.findMany())).rejects.toMatchObject({
        code: 'P1017',
        message: expect.stringContaining('Server has closed the connection.'),
      })
    })

    test('a raw query on a transaction whose backend was terminated carries ConnectionClosed', async () => {
      // Raw queries report every driver failure as P2010 and keep the driver adapter error.
      await expect(afterTerminatedBackend((tx) => tx.$queryRaw`SELECT 1`)).rejects.toMatchObject({
        code: 'P2010',
        meta: { driverAdapterError: { cause: { kind: 'ConnectionClosed' } } },
      })
    })

    test('the client keeps working after the lost connection', async () => {
      await expect(prisma.$queryRaw`SELECT 1 AS one`).resolves.toEqual([{ one: 1 }])
      await expect(prisma.item.count()).resolves.toBe(0)
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'The mapping is specific to adapter-pg.',
    },
    skipDriverAdapter: {
      from: [AdapterProviders.JS_NEON],
      reason: 'The mapping is specific to adapter-pg (node-postgres over TCP).',
    },
  },
)
