import { describe, expect, it } from 'vitest'

import { customParsers, mapArg } from '../conversion'

// Prisma Lossless fork (F-2): PostgreSQL sends `timestamptz` in the session's `TimeZone`, with that
// zone's UTC offset. The value must keep the instant whatever the session's time zone is.
const TIMESTAMPTZ = 1184
const TIMESTAMPTZ_ARRAY = 1185
const parse = customParsers[TIMESTAMPTZ] as (value: string) => string
const parseArray = customParsers[TIMESTAMPTZ_ARRAY] as (value: string) => string[]

describe('timestamptz', () => {
  it.each([
    ['2026-12-01 13:00:00.123456-08', '2026-12-01T13:00:00.123456-08:00', '2026-12-01T21:00:00.123Z'],
    ['2026-12-01 13:00:00+00', '2026-12-01T13:00:00+00:00', '2026-12-01T13:00:00.000Z'],
    ['2026-12-01 18:30:00.5+05:30', '2026-12-01T18:30:00.5+05:30', '2026-12-01T13:00:00.500Z'],
    ['0099-06-01 00:00:00-03', '0099-06-01T00:00:00-03:00', '0099-06-01T03:00:00.000Z'],
  ])('keeps the offset of %s', (input, expected, instant) => {
    const value = parse(input)
    expect(value).toBe(expected)
    expect(new Date(value).toISOString()).toBe(instant)
  })

  it('converts an offset with seconds (local mean time) to UTC, keeping the fraction', () => {
    // Europe/Amsterdam before 1937: +00:19:32.
    const value = parse('1900-01-01 00:00:00.123456+00:19:32')
    expect(value).toBe('1899-12-31T23:40:28.123456+00:00')
    expect(new Date(value).toISOString()).toBe('1899-12-31T23:40:28.123Z')

    expect(parse('1880-01-01 00:00:00-04:56:02')).toBe('1880-01-01T04:56:02+00:00')
  })

  it('keeps the offsets in arrays', () => {
    expect(parseArray('{"2026-12-01 13:00:00-08","2026-12-01 13:00:00+05:30",NULL}')).toEqual([
      '2026-12-01T13:00:00-08:00',
      '2026-12-01T13:00:00+05:30',
      null,
    ])
  })

  // A DateTime parameter is an instant: without an offset PostgreSQL would read a `timestamptz`
  // parameter in the session's time zone. A `timestamp` column ignores the offset, keeping UTC
  // wall-clock time.
  it.each([['TIMESTAMPTZ'], ['TIMESTAMP'], [undefined]])('sends a %s parameter with its UTC offset', (dbType) => {
    const result = mapArg(new Date('2026-07-01T12:34:56.789Z'), { dbType, scalarType: 'datetime', arity: 'scalar' })
    expect(result).toBe('2026-07-01 12:34:56.789+00:00')
  })
})
