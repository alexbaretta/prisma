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
 * by a number of calendar months and then by a number of seconds. It is never evaluated in the
 * client: the query compiler renders it as SQL. Create it with `Prisma.transactionTime()` or
 * `Prisma.statementTime()`; `plusSeconds`, `minusSeconds`, `plusMonths` and `minusMonths` return
 * new values.
 *
 * Months always apply before seconds, whatever order the methods are called in (raw SQL sweep,
 * I-2): each kind is summed, and the database adds the months (clamping to the month's last day as
 * PostgreSQL does) and then the seconds. So `minusSeconds(1).minusMonths(1)` equals
 * `minusMonths(1).minusSeconds(1)`.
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
  /** Signed offset in calendar months, applied before the seconds; `undefined` for none. */
  readonly offsetMonths: number | undefined

  private constructor(
    instant: DatabaseTimeInstant,
    offsetSeconds: Decimal | undefined,
    offsetMonths: number | undefined,
  ) {
    this.instant = instant
    this.offsetSeconds = offsetSeconds
    this.offsetMonths = offsetMonths
    Object.freeze(this)
  }

  /** @internal Use `Prisma.transactionTime()` or `Prisma.statementTime()`. */
  static create(instant: DatabaseTimeInstant): DatabaseTime {
    return new DatabaseTime(instant, undefined, undefined)
  }

  /** The same instant moved `months` calendar months into the future (a safe integer). */
  plusMonths(months: number): DatabaseTime {
    return this.#withMonths(toMonths(months, 'plusMonths'))
  }

  /** The same instant moved `months` calendar months into the past (a safe integer). */
  minusMonths(months: number): DatabaseTime {
    return this.#withMonths(-toMonths(months, 'minusMonths'))
  }

  #withMonths(months: number): DatabaseTime {
    const offsetMonths = (this.offsetMonths ?? 0) + months
    if (!Number.isSafeInteger(offsetMonths) || Math.abs(offsetMonths) > MAX_MONTHS) {
      throw new TypeError(`DatabaseTime months offset ${offsetMonths} is out of range (at most ${MAX_MONTHS} months)`)
    }
    return new DatabaseTime(this.instant, this.offsetSeconds, offsetMonths)
  }

  /** The same instant moved `seconds` into the future (a finite number or a `Decimal`). */
  plusSeconds(seconds: number | Decimal): DatabaseTime {
    return new DatabaseTime(
      this.instant,
      (this.offsetSeconds ?? new Decimal(0)).plus(toFiniteSeconds(seconds, 'plusSeconds')),
      this.offsetMonths,
    )
  }

  /** The same instant moved `seconds` into the past (a finite number or a `Decimal`). */
  minusSeconds(seconds: number | Decimal): DatabaseTime {
    return new DatabaseTime(
      this.instant,
      (this.offsetSeconds ?? new Decimal(0)).minus(toFiniteSeconds(seconds, 'minusSeconds')),
      this.offsetMonths,
    )
  }

  /**
   * The expression that creates this value, e.g. `Prisma.statementTime().minusMonths(3).plusSeconds(900)`
   * (months first, the order they apply in).
   */
  toString(): string {
    let expression = `Prisma.${databaseTimeFactoryName(this.instant)}()`
    const months = this.offsetMonths
    if (months !== undefined) {
      expression += `.${months < 0 ? 'minusMonths' : 'plusMonths'}(${Math.abs(months)})`
    }
    const seconds = this.offsetSeconds
    if (seconds !== undefined) {
      expression += `.${seconds.isNegative() ? 'minusSeconds' : 'plusSeconds'}(${seconds.abs().toFixed()})`
    }
    return expression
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

/** PostgreSQL's `make_interval` takes the months as a 32-bit `integer`. */
const MAX_MONTHS = 2_147_483_647

function toMonths(months: number, method: string): number {
  if (typeof months !== 'number' || !Number.isSafeInteger(months)) {
    throw new TypeError(`DatabaseTime.${method}() expects a safe integer number of months, got ${String(months)}`)
  }
  return months
}
