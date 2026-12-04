import { Decimal } from 'decimal.js'

/**
 * The instant a {@link DatabaseTime} reads:
 * - `'transaction'`: PostgreSQL `now()`, fixed when the transaction starts (the value of
 *   `@default(now())` and `@updatedAt`).
 * - `'statement'`: PostgreSQL `clock_timestamp()` read once when the statement executes, the same
 *   instant everywhere in the statement.
 */
export type DatabaseTimeInstant = 'transaction' | 'statement'

/**
 * Prisma Lossless fork (feature A, H-13): a time taken by the database server, optionally shifted
 * by a number of seconds. It is never evaluated in the client: the query compiler renders it as
 * SQL. Create it with `Prisma.transactionTime()` or `Prisma.statementTime()`; `plusSeconds` and
 * `minusSeconds` return new values.
 *
 * It is accepted where a single `DateTime` value is (filters `equals`, `not`, `lt`, `lte`, `gt`,
 * `gte` and write data, except identifier fields), in `lt`/`lte`/`gt`/`gte` Json filters with a
 * `path`, and as a value of a `Prisma.sql` / `$queryRaw` / `$executeRaw` template. PostgreSQL only.
 */
export class DatabaseTime {
  /** Which instant the database reads. */
  readonly instant: DatabaseTimeInstant
  /** Signed offset in seconds; `undefined` for the instant itself (not a zero offset). */
  readonly offsetSeconds: Decimal | undefined

  private constructor(instant: DatabaseTimeInstant, offsetSeconds: Decimal | undefined) {
    this.instant = instant
    this.offsetSeconds = offsetSeconds
    Object.freeze(this)
  }

  /** @internal Use `Prisma.transactionTime()` or `Prisma.statementTime()`. */
  static create(instant: DatabaseTimeInstant): DatabaseTime {
    return new DatabaseTime(instant, undefined)
  }

  /** The same instant moved `seconds` into the future (a finite number or a `Decimal`). */
  plusSeconds(seconds: number | Decimal): DatabaseTime {
    return new DatabaseTime(
      this.instant,
      (this.offsetSeconds ?? new Decimal(0)).plus(toFiniteSeconds(seconds, 'plusSeconds')),
    )
  }

  /** The same instant moved `seconds` into the past (a finite number or a `Decimal`). */
  minusSeconds(seconds: number | Decimal): DatabaseTime {
    return new DatabaseTime(
      this.instant,
      (this.offsetSeconds ?? new Decimal(0)).minus(toFiniteSeconds(seconds, 'minusSeconds')),
    )
  }

  /** The expression that creates this value, e.g. `Prisma.statementTime().plusSeconds(900)`. */
  toString(): string {
    const base = `Prisma.${databaseTimeFactoryName(this.instant)}()`
    if (this.offsetSeconds === undefined) {
      return base
    }
    const offset = this.offsetSeconds
    return `${base}.${offset.isNegative() ? 'minusSeconds' : 'plusSeconds'}(${offset.abs().toFixed()})`
  }
}

/**
 * The transaction's time: PostgreSQL `now()`, fixed when the transaction starts, so every statement
 * of the transaction reads the same instant. It is the time `@default(now())` and `@updatedAt`
 * write. PostgreSQL only.
 */
export function transactionTime(): DatabaseTime {
  return DatabaseTime.create('transaction')
}

/**
 * The statement's time: PostgreSQL `clock_timestamp()` read once when the statement executes, so
 * every row and every comparison of one statement sees the same instant. PostgreSQL only.
 *
 * It is not PostgreSQL's `statement_timestamp()`, which is the time the server received the
 * statement: a row committed after that can still be visible to the statement, and would then look
 * written after the statement's time. The time read when the statement executes is later than the
 * commit of every row the statement can see.
 */
export function statementTime(): DatabaseTime {
  return DatabaseTime.create('statement')
}

export function isDatabaseTime(value: unknown): value is DatabaseTime {
  return value instanceof DatabaseTime
}

/** The `Prisma` function that creates a time of `instant`. */
export function databaseTimeFactoryName(instant: DatabaseTimeInstant): 'transactionTime' | 'statementTime' {
  return instant === 'transaction' ? 'transactionTime' : 'statementTime'
}

function toFiniteSeconds(seconds: number | Decimal, method: string): Decimal {
  const value = typeof seconds === 'number' ? new Decimal(seconds) : seconds
  if (!Decimal.isDecimal(value) || !value.isFinite()) {
    throw new TypeError(`DatabaseTime.${method}() expects a finite number of seconds, got ${String(seconds)}`)
  }
  return value
}
