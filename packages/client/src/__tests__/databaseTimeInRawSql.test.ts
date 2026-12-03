import { Decimal, join, sql, statementTime, transactionTime } from '@prisma-lossless/client-runtime-utils'

import { refuseDatabaseTimes, renderDatabaseTimes } from '../runtime/core/raw-query/databaseTimeInRawSql'
import { rawQueryArgsMapper } from '../runtime/core/raw-query/rawQueryArgsMapper'

const CTE = `"__prisma_clock" AS (SELECT clock_timestamp() AS "statement_timestamp")`
const READ = `(SELECT "__prisma_clock"."statement_timestamp" FROM "__prisma_clock")`

const render = (query: ReturnType<typeof sql>) => renderDatabaseTimes(query, '$queryRaw', '0.0.0')

describe('renderDatabaseTimes', () => {
  test('returns the query itself when it has no database time', () => {
    const query = sql`SELECT * FROM "t" WHERE "id" = ${1}`
    expect(render(query)).toBe(query)
  })

  test('renders the transaction time as now(), without a CTE', () => {
    const rendered = render(sql`SELECT * FROM "t" WHERE "at" <= ${transactionTime()} AND "id" = ${7}`)
    expect(rendered.text).toBe('SELECT * FROM "t" WHERE "at" <= now() AND "id" = $1')
    expect(rendered.values).toEqual([7])
  })

  test('binds the offset and renumbers the placeholders', () => {
    const rendered = render(
      sql`UPDATE "t" SET "until" = ${transactionTime().plusSeconds(900)} WHERE "id" = ${7} AND "at" > ${transactionTime().minusSeconds(new Decimal('0.5'))}`,
    )
    expect(rendered.text).toBe(
      'UPDATE "t" SET "until" = (now() + make_interval(secs => $1)) WHERE "id" = $2 AND "at" > (now() + make_interval(secs => $3))',
    )
    expect(rendered.values.map(String)).toEqual(['900', '7', '-0.5'])
  })

  test('gives a statement reading the statement time the CTE, read at every occurrence', () => {
    const rendered = render(
      sql`SELECT ${statementTime()} AS "a", pg_sleep(${0.2}), ${statementTime().plusSeconds(60)} AS "b"`,
    )
    expect(rendered.text).toBe(
      `WITH ${CTE} SELECT ${READ} AS "a", pg_sleep($1), (${READ} + make_interval(secs => $2)) AS "b"`,
    )
    expect(rendered.values.map(String)).toEqual(['0.2', '60'])
  })

  test.each([
    ['INSERT INTO "t" ("at") VALUES (', ')'],
    ['  update "t" SET "at" = ', ''],
    ['DELETE FROM "t" WHERE "at" < ', ''],
    ['MERGE INTO "t" USING "s" ON "t"."at" < ', ' WHEN MATCHED THEN DELETE'],
    ['VALUES (', ')'],
    ['(SELECT ', ') UNION ALL (SELECT now())'],
  ])('prefixes the CTE to %j', (head, tail) => {
    const rendered = render(sql([head, tail], statementTime()))
    expect(rendered.text).toBe(`WITH ${CTE} ${head}${READ}${tail}`)
  })

  test('inserts the CTE first in a leading WITH and WITH RECURSIVE', () => {
    expect(render(sql`WITH "r" AS (SELECT 1) SELECT ${statementTime()} FROM "r"`).text).toBe(
      `WITH ${CTE}, "r" AS (SELECT 1) SELECT ${READ} FROM "r"`,
    )
    expect(render(sql`with recursive "r" AS (SELECT 1) SELECT ${statementTime()} FROM "r"`).text).toBe(
      `with recursive ${CTE}, "r" AS (SELECT 1) SELECT ${READ} FROM "r"`,
    )
    // A CTE named `recursive` is not the RECURSIVE keyword.
    expect(render(sql`WITH recursive AS (SELECT 1) SELECT ${statementTime()} FROM recursive`).text).toBe(
      `WITH ${CTE}, recursive AS (SELECT 1) SELECT ${READ} FROM recursive`,
    )
  })

  test('renders database times inside nested fragments', () => {
    const condition = sql`"at" > ${statementTime()}`
    const rendered = render(sql`SELECT * FROM "t" WHERE ${condition} AND "id" IN (${join([1, 2])})`)
    expect(rendered.text).toBe(`WITH ${CTE} SELECT * FROM "t" WHERE "at" > ${READ} AND "id" IN ($1,$2)`)
  })

  test('does not mutate the caller query', () => {
    const query = sql`SELECT ${statementTime()}`
    const before = { strings: [...query.strings], values: [...query.values] }
    render(query)
    expect({ strings: [...query.strings], values: [...query.values] }).toEqual(before)
  })

  test.each([
    ['EXPLAIN SELECT ', ''],
    ['-- comment\nSELECT ', ''],
    ['/* c */ SELECT ', ''],
    ['CREATE TABLE "t" AS SELECT ', ''],
  ])('refuses statement time when the CTE cannot be placed: %j', (head, tail) => {
    expect(() => render(sql([head, tail], statementTime()))).toThrow('the statement must start with SELECT')
  })

  test('the transaction time needs no CTE, so it is accepted in any statement', () => {
    expect(render(sql`EXPLAIN SELECT ${transactionTime()}`).text).toBe('EXPLAIN SELECT now()')
  })

  test('refuses statement time when the SQL uses the reserved CTE name', () => {
    expect(() => render(sql`SELECT * FROM "__prisma_clock" WHERE ${statementTime()} > ${1}`)).toThrow(
      'the name `__prisma_clock` is reserved',
    )
  })

  test('refuses a database time inside an array or object value', () => {
    expect(() => render(sql`SELECT ${[transactionTime()]}`)).toThrow('inside an array or object value')
    expect(() => render(sql`SELECT ${{ at: statementTime() }}`)).toThrow('inside an array or object value')
  })
})

describe('refuseDatabaseTimes', () => {
  test('accepts values without a database time', () => {
    expect(() => refuseDatabaseTimes([1, 'a', [2]], '$queryRawUnsafe', '0.0.0', { form: 'unsafe' })).not.toThrow()
  })

  test('names the time and the raw form', () => {
    expect(() =>
      refuseDatabaseTimes([1, statementTime().plusSeconds(5)], '$queryRawUnsafe', '0.0.0', { form: 'unsafe' }),
    ).toThrow('`Prisma.statementTime().plusSeconds(5)` cannot be a value of `$queryRawUnsafe`')
    expect(() => refuseDatabaseTimes([transactionTime()], '$queryRawTyped', '0.0.0', { form: 'typed' })).toThrow(
      'cannot be a value of `$queryRawTyped` with typed SQL',
    )
    expect(() => refuseDatabaseTimes([transactionTime()], '$queryRaw', '0.0.0', { provider: 'mysql' })).toThrow(
      '`Prisma.transactionTime()` is supported only on PostgreSQL, not on mysql.',
    )
  })
})

describe('rawQueryArgsMapper with database times', () => {
  const map = (activeProvider: string, clientMethod = '$queryRaw') =>
    rawQueryArgsMapper({ clientMethod, activeProvider, clientVersion: '0.0.0' })

  test('renders them on PostgreSQL', () => {
    const { query } = map('postgresql')(sql`SELECT ${transactionTime()} AS "t", ${1} AS "n"`)
    expect(query).toBe('SELECT now() AS "t", $1 AS "n"')
  })

  test.each(['mysql', 'sqlite', 'sqlserver', 'cockroachdb'])('refuses them on %s', (provider) => {
    expect(() => map(provider)(sql`SELECT ${statementTime()}`)).toThrow('is supported only on PostgreSQL')
  })

  test('refuses them in the unsafe form', () => {
    expect(() => map('postgresql', '$executeRawUnsafe')(['SELECT $1', transactionTime()] as never)).toThrow(
      'cannot be a value of `$executeRawUnsafe`',
    )
  })
})
