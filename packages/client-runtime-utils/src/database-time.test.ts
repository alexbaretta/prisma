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
