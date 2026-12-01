import { Decimal } from 'decimal.js'
import { describe, expect, test } from 'vitest'

import { DbClock, dbClock, isDbClock } from './db-clock'

describe('dbClock', () => {
  test('the bare clock has no offset (not a zero offset)', () => {
    const clock = dbClock()
    expect(isDbClock(clock)).toBe(true)
    expect(clock.offsetSeconds).toBeUndefined()
    expect(String(clock)).toBe('DbClock()')
  })

  test('plusSeconds and minusSeconds return new clocks and accumulate the offset', () => {
    const clock = dbClock()
    const later = clock.plusSeconds(900)
    const earlier = later.minusSeconds(new Decimal('900.5'))

    expect(clock.offsetSeconds).toBeUndefined()
    expect(later.offsetSeconds?.toFixed()).toBe('900')
    expect(earlier.offsetSeconds?.toFixed()).toBe('-0.5')
    expect(String(earlier)).toBe('DbClock(- 0.5s)')
    expect(dbClock().plusSeconds(0).offsetSeconds?.toFixed()).toBe('0')
  })

  test('keeps decimal offsets exact', () => {
    expect(dbClock().plusSeconds(0.1).plusSeconds(0.2).offsetSeconds?.toFixed()).toBe('0.3')
  })

  test.each([NaN, Infinity, -Infinity, new Decimal(NaN), new Decimal(Infinity)])('rejects %s', (seconds) => {
    expect(() => dbClock().plusSeconds(seconds)).toThrow('expects a finite number of seconds')
    expect(() => dbClock().minusSeconds(seconds)).toThrow('expects a finite number of seconds')
  })

  test('is immutable and cannot be imitated by a plain object', () => {
    const clock = dbClock().plusSeconds(1)
    expect(Object.isFrozen(clock)).toBe(true)
    expect(isDbClock({ offsetSeconds: new Decimal(1) })).toBe(false)
    expect(isDbClock({ $type: 'DbClock', value: {} })).toBe(false)
    expect(clock).toBeInstanceOf(DbClock)
  })
})
