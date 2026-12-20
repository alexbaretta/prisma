import { Decimal } from 'decimal.js'
import { describe, expect, test } from 'vitest'

import { DatabaseTime, isDatabaseTime, statementTime, transactionTime } from './database-time'

describe.each([
  ['transactionTime', transactionTime, 'transaction'],
  ['statementTime', statementTime, 'statement'],
] as const)('%s', (name, create, instant) => {
  test('the bare time has its instant and no offset (not a zero offset)', () => {
    const time = create()
    expect(isDatabaseTime(time)).toBe(true)
    expect(time.instant).toBe(instant)
    expect(time.offsetSeconds).toBeUndefined()
    expect(String(time)).toBe(`Prisma.${name}()`)
  })

  test('plusSeconds and minusSeconds return new values of the same instant and accumulate the offset', () => {
    const time = create()
    const later = time.plusSeconds(900)
    const earlier = later.minusSeconds(new Decimal('900.5'))

    expect(time.offsetSeconds).toBeUndefined()
    expect(later.instant).toBe(instant)
    expect(earlier.instant).toBe(instant)
    expect(later.offsetSeconds?.toFixed()).toBe('900')
    expect(earlier.offsetSeconds?.toFixed()).toBe('-0.5')
    expect(String(later)).toBe(`Prisma.${name}().plusSeconds(900)`)
    expect(String(earlier)).toBe(`Prisma.${name}().minusSeconds(0.5)`)
    expect(create().plusSeconds(0).offsetSeconds?.toFixed()).toBe('0')
  })

  test('keeps decimal offsets exact', () => {
    expect(create().plusSeconds(0.1).plusSeconds(0.2).offsetSeconds?.toFixed()).toBe('0.3')
  })

  test.each([NaN, Infinity, -Infinity, new Decimal(NaN), new Decimal(Infinity)])('rejects %s', (seconds) => {
    expect(() => create().plusSeconds(seconds)).toThrow('expects a finite number of seconds')
    expect(() => create().minusSeconds(seconds)).toThrow('expects a finite number of seconds')
  })

  test('is immutable and cannot be imitated by a plain object', () => {
    const time = create().plusSeconds(1)
    expect(Object.isFrozen(time)).toBe(true)
    expect(isDatabaseTime({ instant, offsetSeconds: new Decimal(1) })).toBe(false)
    expect(isDatabaseTime({ $type: 'DatabaseTime', value: { instant } })).toBe(false)
    expect(time).toBeInstanceOf(DatabaseTime)
  })
})

test('the two instants are distinct values', () => {
  expect(transactionTime().instant).not.toBe(statementTime().instant)
})

// Raw SQL sweep (I-2): calendar-month offsets.
describe('months', () => {
  test('plusMonths and minusMonths sum into one months offset, shown before the seconds', () => {
    const time = statementTime().plusSeconds(30).minusMonths(3).plusMonths(1)
    expect(time.offsetMonths).toBe(-2)
    expect(time.offsetSeconds?.toFixed()).toBe('30')
    expect(String(time)).toBe('Prisma.statementTime().minusMonths(2).plusSeconds(30)')
    expect(statementTime().offsetMonths).toBeUndefined()
    expect(String(transactionTime().plusMonths(0))).toBe('Prisma.transactionTime().plusMonths(0)')
  })

  test('the order of the methods does not matter: months always apply first', () => {
    const a = transactionTime().minusSeconds(1).minusMonths(1)
    const b = transactionTime().minusMonths(1).minusSeconds(1)
    expect(String(a)).toBe(String(b))
    expect([a.offsetMonths, a.offsetSeconds?.toFixed()]).toEqual([b.offsetMonths, b.offsetSeconds?.toFixed()])
  })

  test.each([1.5, NaN, Infinity, 2 ** 53, '3'])('rejects %s months', (months) => {
    expect(() => transactionTime().plusMonths(months as number)).toThrow(
      'DatabaseTime.plusMonths() expects a safe integer number of months',
    )
    expect(() => transactionTime().minusMonths(months as number)).toThrow(
      'DatabaseTime.minusMonths() expects a safe integer number of months',
    )
  })

  test('rejects a months offset PostgreSQL cannot take', () => {
    expect(() => transactionTime().plusMonths(2 ** 31)).toThrow('out of range')
    expect(() =>
      transactionTime()
        .plusMonths(2 ** 31 - 1)
        .plusMonths(1),
    ).toThrow('out of range')
  })
})
