import { randomUUID } from 'node:crypto'

import { waitFor } from '../_utils/tests/waitFor'
import testMatrix from './_matrix'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient
declare let Prisma: typeof PrismaNamespace

// Prisma Lossless fork, feature E: an interactive or batch transaction states its isolation
// level, access mode and deferrability, and PostgreSQL receives them in one BEGIN.
//
// E1 reads PostgreSQL's own statement log. It runs when TEST_FUNCTIONAL_PG_STATEMENT_LOG names
// the server's log file, readable with pg_read_file, written with log_statement=all and
// log_line_prefix='%p ' (process id). Without it the E1 checks are skipped; E2-E5 always run.
const statementLogPath = process.env.TEST_FUNCTIONAL_PG_STATEMENT_LOG
const testWithStatementLog = statementLogPath ? test : test.skip

type Mode = {
  name: string
  options: () => {
    isolationLevel?: PrismaNamespace.TransactionIsolationLevel
    accessMode?: PrismaNamespace.TransactionAccessMode
    deferrable?: boolean
  }
  begin: string
  show: { isolation: string; readOnly: 'on' | 'off'; deferrable: 'on' | 'off' }
}

const MODES: Mode[] = [
  {
    name: 'Serializable/ReadWrite',
    options: () => ({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      accessMode: Prisma.TransactionAccessMode.ReadWrite,
    }),
    begin: 'BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE',
    show: { isolation: 'serializable', readOnly: 'off', deferrable: 'off' },
  },
  {
    name: 'Serializable/ReadOnly',
    options: () => ({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      accessMode: Prisma.TransactionAccessMode.ReadOnly,
    }),
    begin: 'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY',
    show: { isolation: 'serializable', readOnly: 'on', deferrable: 'off' },
  },
  {
    name: 'ReadCommitted/ReadWrite',
    options: () => ({
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      accessMode: Prisma.TransactionAccessMode.ReadWrite,
    }),
    begin: 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE',
    show: { isolation: 'read committed', readOnly: 'off', deferrable: 'off' },
  },
  {
    name: 'RepeatableRead/ReadOnly',
    options: () => ({
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      accessMode: Prisma.TransactionAccessMode.ReadOnly,
    }),
    begin: 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    show: { isolation: 'repeatable read', readOnly: 'on', deferrable: 'off' },
  },
  {
    name: 'Serializable/ReadOnly/deferrable',
    options: () => ({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      accessMode: Prisma.TransactionAccessMode.ReadOnly,
      deferrable: true,
    }),
    begin: 'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE',
    show: { isolation: 'serializable', readOnly: 'on', deferrable: 'on' },
  },
]

const NO_OPTIONS: Mode = {
  name: 'no options',
  options: () => ({}),
  begin: 'BEGIN',
  show: { isolation: 'read committed', readOnly: 'off', deferrable: 'off' },
}

type Show = Mode['show']

type ShowQueryable = {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): PrismaNamespace.PrismaPromise<T>
}

/** The transaction's mode as PostgreSQL reports it, plus a unique marker statement for the log. */
async function showMode(tx: ShowQueryable, marker: string): Promise<Show> {
  const [{ isolation, readOnly, deferrable }] = await tx.$queryRawUnsafe<Array<Show>>(showSql(marker))
  return { isolation, readOnly, deferrable }
}

function lastIndexWhere<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (predicate(items[i])) return i
  }
  return -1
}

type LogStatement = { pid: string; text: string }

async function readStatementLog(): Promise<LogStatement[]> {
  const [{ log }] = await prisma.$queryRawUnsafe<Array<{ log: string }>>(
    'SELECT pg_read_file($1) AS "log"',
    statementLogPath,
  )
  return log
    .split('\n')
    .map((line) => /^(\d+) LOG:\s+(?:statement|execute [^:]*): (.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ pid: match[1], text: match[2].trim() }))
}

/** Statements of the transaction that ran `marker`: from its last BEGIN up to the marker. */
async function transactionStatements(marker: string): Promise<string[]> {
  let statements: string[] = []
  await waitFor(async () => {
    const log = await readStatementLog()
    const markerIndex = lastIndexWhere(log, (entry) => entry.text.includes(marker))
    expect(markerIndex).toBeGreaterThanOrEqual(0)
    const pid = log[markerIndex].pid
    const own = log.slice(0, markerIndex + 1).filter((entry) => entry.pid === pid)
    const beginIndex = lastIndexWhere(own, (entry) => /^BEGIN\b/i.test(entry.text))
    expect(beginIndex).toBeGreaterThanOrEqual(0)
    statements = own.slice(beginIndex).map((entry) => entry.text)
  })
  return statements
}

/** Every statement logged between two marker statements, from any connection. */
async function statementsBetween(start: string, end: string): Promise<string[]> {
  let statements: string[] = []
  await waitFor(async () => {
    const log = await readStatementLog()
    const startIndex = lastIndexWhere(log, (entry) => entry.text.includes(start))
    const endIndex = lastIndexWhere(log, (entry) => entry.text.includes(end))
    expect(startIndex).toBeGreaterThanOrEqual(0)
    expect(endIndex).toBeGreaterThan(startIndex)
    statements = log.slice(startIndex + 1, endIndex).map((entry) => entry.text)
  })
  return statements
}

function expectSingleBegin(statements: string[], begin: string) {
  expect(statements[0]).toBe(begin)
  expect(statements.filter((statement) => /^BEGIN\b/i.test(statement))).toHaveLength(1)
  expect(statements.some((statement) => /SET\s+TRANSACTION/i.test(statement))).toBe(false)
}

testMatrix.setupTestSuite(
  () => {
    beforeEach(async () => {
      await prisma.item.deleteMany()
    })

    describe.each([...MODES, NO_OPTIONS])('interactive $name', (mode) => {
      test('E2/E5: PostgreSQL reports the mode inside the transaction', async () => {
        const marker = `tx-mode-${randomUUID()}`
        const shown = await prisma.$transaction((tx) => showMode(tx, marker), mode.options())
        expect(shown).toEqual(mode.show)
      })

      testWithStatementLog('E1/E5: one BEGIN carries the mode, with no SET TRANSACTION', async () => {
        const marker = `tx-mode-${randomUUID()}`
        await prisma.$transaction((tx) => showMode(tx, marker), mode.options())
        expectSingleBegin(await transactionStatements(marker), mode.begin)
      })
    })

    describe('batch', () => {
      const mode = MODES[4] // Serializable/ReadOnly/deferrable

      test('E2: a batch transaction reports the mode', async () => {
        const marker = `tx-mode-${randomUUID()}`
        const [shown] = await prisma.$transaction(
          [prisma.$queryRawUnsafe<Array<Show>>(showSql(marker))],
          mode.options(),
        )
        expect(shown[0]).toMatchObject(mode.show)
      })

      testWithStatementLog('E1: a batch transaction sends one BEGIN carrying the mode', async () => {
        const marker = `tx-mode-${randomUUID()}`
        await prisma.$transaction([prisma.$queryRawUnsafe(showSql(marker))], mode.options())
        expectSingleBegin(await transactionStatements(marker), mode.begin)
      })
    })

    describe('E3: a write in a ReadOnly transaction fails with 25006', () => {
      const readOnly = () => ({
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        accessMode: Prisma.TransactionAccessMode.ReadOnly,
      })

      test('interactive', async () => {
        const result = prisma.$transaction((tx) => tx.item.create({ data: { name: 'x' } }), readOnly())

        await expect(result).rejects.toThrow('cannot execute INSERT in a read-only transaction')
        await expect(result).rejects.toMatchObject({
          meta: { driverAdapterError: { cause: { originalCode: '25006' } } },
        })
        expect(await prisma.item.count()).toBe(0)
      })

      test('batch of one query', async () => {
        const result = prisma.$transaction([prisma.item.create({ data: { name: 'x' } })], readOnly())

        await expect(result).rejects.toThrow('cannot execute INSERT in a read-only transaction')
        expect(await prisma.item.count()).toBe(0)
      })
    })

    describe.each([
      ['ReadWrite', { isolationLevel: 'Serializable', accessMode: 'ReadWrite', deferrable: true }],
      ['ReadCommitted', { isolationLevel: 'ReadCommitted', accessMode: 'ReadOnly', deferrable: true }],
      ['no isolation level', { accessMode: 'ReadOnly', deferrable: true }],
      ['no access mode', { isolationLevel: 'Serializable', deferrable: true }],
    ] as const)('E4: deferrable with %s', (_, options) => {
      test('is rejected', async () => {
        await expect(prisma.$transaction(async () => {}, options)).rejects.toMatchObject({
          code: 'P2028',
          message: expect.stringContaining(
            'Invalid transaction mode: deferrable requires isolation level SERIALIZABLE',
          ),
        })
        await expect(prisma.$transaction([prisma.item.count()], options)).rejects.toMatchObject({ code: 'P2028' })
        // Two findUnique calls compact into one query, which runs in a transaction of its own.
        await expect(
          prisma.$transaction(
            [prisma.item.findUnique({ where: { id: '1' } }), prisma.item.findUnique({ where: { id: '2' } })],
            options,
          ),
        ).rejects.toMatchObject({ code: 'P2028' })
      })

      testWithStatementLog('sends no statement', async () => {
        const id = randomUUID()
        await prisma.$queryRawUnsafe(`SELECT 'tx-mode-start-${id}'`)
        await expect(prisma.$transaction(async () => {}, options)).rejects.toMatchObject({ code: 'P2028' })
        await expect(prisma.$transaction([prisma.item.count()], options)).rejects.toMatchObject({ code: 'P2028' })
        await prisma.$queryRawUnsafe(`SELECT 'tx-mode-end-${id}'`)
        expect(await statementsBetween(`tx-mode-start-${id}`, `tx-mode-end-${id}`)).toEqual([])
      })
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: `
        Feature E (access mode and deferrability in one BEGIN) is implemented
        by adapter-pg only; the other adapters reject the options, which is
        covered by their unit tests.
      `,
    },
  },
)

/** One line: PostgreSQL logs continuation lines without the process-id prefix. */
function showSql(marker: string): string {
  return [
    `SELECT current_setting('transaction_isolation') AS "isolation"`,
    `current_setting('transaction_read_only') AS "readOnly"`,
    `current_setting('transaction_deferrable') AS "deferrable"`,
    `'${marker}' AS "marker"`,
  ].join(', ')
}
