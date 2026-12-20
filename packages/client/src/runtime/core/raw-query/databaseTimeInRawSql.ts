import {
  type DatabaseTime,
  isDatabaseTime,
  PrismaClientValidationError,
  raw,
  Sql,
} from '@prisma-lossless/client-runtime-utils'

/**
 * Prisma Lossless fork (H-13): database times (`Prisma.transactionTime()`,
 * `Prisma.statementTime()`) as values of a `Prisma.sql` / `$queryRaw` / `$executeRaw` template.
 *
 * They are SQL, not values: each one is rendered into the statement text (only its offset is
 * bound), so the database takes the time, never the client. The raw text is opaque to the query
 * compiler, so the statement clock is reproduced here with the same CTE and read as the compiler's
 * SQL builder (quaint's `DB_CLOCK_CTE` and `DB_CLOCK_READ`), so an ORM query and a raw statement
 * read the statement time the same way.
 */
const STATEMENT_TIME_CTE_NAME = '__prisma_clock'
const STATEMENT_TIME_CTE = `"${STATEMENT_TIME_CTE_NAME}" AS (SELECT clock_timestamp() AS "statement_timestamp")`
const STATEMENT_TIME_READ = `(SELECT "${STATEMENT_TIME_CTE_NAME}"."statement_timestamp" FROM "${STATEMENT_TIME_CTE_NAME}")`
const TRANSACTION_TIME_READ = 'now()'

/** A leading `WITH` or `WITH RECURSIVE` (not a CTE named `recursive`). */
const LEADING_WITH = /^\s*with\s+(?:recursive\s+(?!as\b|\())?/i
/** Statements that take a `WITH` prefix. */
const WITH_PREFIXABLE = /^\s*(?:(?:select|insert|update|delete|merge|values)\b|\()/i

type RawQueryForm = 'template' | 'unsafe' | 'typed'

/**
 * Renders the database times among `query`'s values into its text for PostgreSQL, giving the
 * statement the statement-time CTE when it reads the statement time. Returns `query` itself when it
 * has no database time; never mutates it. Fails when the CTE cannot be placed safely.
 */
export function renderDatabaseTimes(query: Sql, clientMethod: string, clientVersion: string): Sql {
  if (!query.values.some(isDatabaseTime)) {
    assertNoNestedDatabaseTime(query.values, clientMethod, clientVersion)
    return query
  }

  let readsStatementTime = false
  const values = query.values.map((value) => {
    if (!isDatabaseTime(value)) {
      return value
    }
    readsStatementTime ||= value.instant === 'statement'
    return databaseTimeSql(value)
  })
  const rendered = new Sql(query.strings, values)
  assertNoNestedDatabaseTime(rendered.values, clientMethod, clientVersion)

  return readsStatementTime ? withStatementTimeCte(query, rendered, clientMethod, clientVersion) : rendered
}

/**
 * Refuses database times where they cannot be rendered: the unsafe and typed raw forms (whose
 * placeholders the caller wrote) and providers other than PostgreSQL.
 */
export function refuseDatabaseTimes(
  values: readonly unknown[],
  clientMethod: string,
  clientVersion: string,
  reason: { form: RawQueryForm } | { provider: string },
): void {
  const time = findDatabaseTime(values)
  if (time === undefined) {
    return
  }
  const message =
    'provider' in reason
      ? `\`${String(time)}\` is supported only on PostgreSQL, not on ${reason.provider}.`
      : `\`${String(time)}\` cannot be a value of \`${clientMethod}\`${
          reason.form === 'typed' ? ' with typed SQL' : ''
        }: the database time is rendered into the SQL text, which only a tagged template can do. Use the tagged template \`$queryRaw\` / \`$executeRaw\` or \`Prisma.sql\`.`
  throw new PrismaClientValidationError(message, { clientVersion })
}

function databaseTimeSql(time: DatabaseTime): Sql {
  const read = time.instant === 'transaction' ? TRANSACTION_TIME_READ : STATEMENT_TIME_READ
  // Raw SQL sweep (I-2): months first, then seconds, as the query compiler renders them.
  let rendered = raw(read)
  if (time.offsetMonths !== undefined) {
    rendered = new Sql(['(', ' + make_interval(months => ', '))'], [rendered, time.offsetMonths])
  }
  if (time.offsetSeconds !== undefined) {
    rendered = new Sql(['(', ' + make_interval(secs => ', '))'], [rendered, time.offsetSeconds])
  }
  return rendered
}

function withStatementTimeCte(original: Sql, rendered: Sql, clientMethod: string, clientVersion: string): Sql {
  if (original.strings.some((chunk) => chunk.includes(STATEMENT_TIME_CTE_NAME))) {
    throw new PrismaClientValidationError(
      `\`${clientMethod}\` with \`Prisma.statementTime()\`: the name \`${STATEMENT_TIME_CTE_NAME}\` is reserved for the statement time and cannot appear in the SQL.`,
      { clientVersion },
    )
  }

  const [first, ...rest] = rendered.strings
  const withClause = LEADING_WITH.exec(first)
  let head: string
  if (withClause !== null) {
    head = `${withClause[0]}${STATEMENT_TIME_CTE}, ${first.slice(withClause[0].length)}`
  } else if (WITH_PREFIXABLE.test(first)) {
    head = `WITH ${STATEMENT_TIME_CTE} ${first}`
  } else {
    throw new PrismaClientValidationError(
      `\`${clientMethod}\` with \`Prisma.statementTime()\`: the statement must start with SELECT, INSERT, UPDATE, DELETE, MERGE, VALUES, \`(\` or WITH (no leading comment), so the statement time can be defined in its WITH clause.`,
      { clientVersion },
    )
  }
  return new Sql([head, ...rest], rendered.values)
}

function assertNoNestedDatabaseTime(values: readonly unknown[], clientMethod: string, clientVersion: string): void {
  const nested = values.find((value) => !isDatabaseTime(value) && findDatabaseTime([value]) !== undefined)
  if (nested !== undefined) {
    throw new PrismaClientValidationError(
      `\`${clientMethod}\`: a database time inside an array or object value cannot be rendered into the SQL text. Pass it as a value of its own.`,
      { clientVersion },
    )
  }
}

function findDatabaseTime(values: readonly unknown[]): DatabaseTime | undefined {
  for (const value of values) {
    if (isDatabaseTime(value)) {
      return value
    }
    if (Array.isArray(value)) {
      const inner = findDatabaseTime(value)
      if (inner !== undefined) {
        return inner
      }
    } else if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const inner = findDatabaseTime(Object.values(value))
      if (inner !== undefined) {
        return inner
      }
    }
  }
  return undefined
}
