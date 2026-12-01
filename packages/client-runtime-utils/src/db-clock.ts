import { Decimal } from 'decimal.js'

/**
 * Prisma Lossless fork (feature A): the database server's clock when the statement runs
 * (`clock_timestamp()` on PostgreSQL), optionally shifted by a number of seconds.
 *
 * It is never evaluated in the client: the query compiler renders it as SQL. Create it with
 * `Prisma.dbClock()`; `plusSeconds` and `minusSeconds` return new values. It is accepted where a
 * single `DateTime` value is (filters `equals`, `not`, `lt`, `lte`, `gt`, `gte` and write data,
 * except identifier fields) and in `lt`/`lte`/`gt`/`gte` Json filters with a `path`.
 */
export class DbClock {
  /** Signed offset in seconds; `undefined` for the clock itself (not a zero offset). */
  readonly offsetSeconds: Decimal | undefined

  private constructor(offsetSeconds: Decimal | undefined) {
    this.offsetSeconds = offsetSeconds
    Object.freeze(this)
  }

  /** @internal Use `Prisma.dbClock()`. */
  static create(): DbClock {
    return new DbClock(undefined)
  }

  /** The clock moved `seconds` into the future (a finite number or a `Decimal`). */
  plusSeconds(seconds: number | Decimal): DbClock {
    return new DbClock((this.offsetSeconds ?? new Decimal(0)).plus(toFiniteSeconds(seconds, 'plusSeconds')))
  }

  /** The clock moved `seconds` into the past (a finite number or a `Decimal`). */
  minusSeconds(seconds: number | Decimal): DbClock {
    return new DbClock((this.offsetSeconds ?? new Decimal(0)).minus(toFiniteSeconds(seconds, 'minusSeconds')))
  }

  toString(): string {
    if (this.offsetSeconds === undefined) {
      return 'DbClock()'
    }
    const offset = this.offsetSeconds
    return `DbClock(${offset.isNegative() ? '-' : '+'} ${offset.abs().toFixed()}s)`
  }
}

/** The database server's clock when the statement runs. */
export function dbClock(): DbClock {
  return DbClock.create()
}

export function isDbClock(value: unknown): value is DbClock {
  return value instanceof DbClock
}

function toFiniteSeconds(seconds: number | Decimal, method: string): Decimal {
  const value = typeof seconds === 'number' ? new Decimal(seconds) : seconds
  if (!Decimal.isDecimal(value) || !value.isFinite()) {
    throw new TypeError(`DbClock.${method}() expects a finite number of seconds, got ${String(seconds)}`)
  }
  return value
}
