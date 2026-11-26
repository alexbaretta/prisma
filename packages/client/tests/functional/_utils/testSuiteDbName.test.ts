import { describe, expect, test } from 'vitest'

import {
  DEFAULT_REUSED_TEST_SUITE_DB_NAME,
  formatTestSuiteDbName,
  generateTestSuiteDbName,
  MAX_TEST_SUITE_DB_NAME_LENGTH,
  resolveReusedTestSuiteDbName,
  TEST_SUITE_DB_NAME_PREFIX,
} from './testSuiteDbName'

describe('formatTestSuiteDbName', () => {
  test('formats prefix, pid, local date, local time and suffix', () => {
    const now = new Date(2026, 10, 26, 18, 30, 12)

    expect(formatTestSuiteDbName(41234, now, 'ab3xz')).toBe('prisma_test_db-41234-20261126-183012-ab3xz')
  })

  test('zero-pads month, day, hours, minutes and seconds', () => {
    const now = new Date(2027, 0, 2, 3, 4, 5)

    expect(formatTestSuiteDbName(7, now, '0a1b2')).toBe('prisma_test_db-7-20270102-030405-0a1b2')
  })

  test('stays within the PostgreSQL identifier limit for the largest pid', () => {
    const name = formatTestSuiteDbName(4_194_304, new Date(2026, 11, 31, 23, 59, 59), 'zzzzz')

    expect(name.length).toBeLessThanOrEqual(MAX_TEST_SUITE_DB_NAME_LENGTH)
  })

  test.each([0, -1, 1.5, Number.NaN])('rejects pid %s', (pid) => {
    expect(() => formatTestSuiteDbName(pid, new Date(), 'ab3xz')).toThrow(/positive integer pid/)
  })

  test('rejects an invalid date', () => {
    expect(() => formatTestSuiteDbName(1, new Date('invalid'), 'ab3xz')).toThrow(/valid date/)
  })

  test.each(['', 'AB3XZ', 'ab-3x', 'ab 3x'])('rejects suffix "%s"', (suffix) => {
    expect(() => formatTestSuiteDbName(1, new Date(), suffix)).toThrow(/lowercase alphanumeric/)
  })

  test('rejects a name longer than the PostgreSQL identifier limit', () => {
    expect(() => formatTestSuiteDbName(1, new Date(), 'a'.repeat(40))).toThrow(/exceeds 63 characters/)
  })
})

describe('generateTestSuiteDbName', () => {
  test('uses the current pid and a 5-character lowercase suffix', () => {
    expect(generateTestSuiteDbName()).toMatch(
      new RegExp(`^${TEST_SUITE_DB_NAME_PREFIX}-${process.pid}-\\d{8}-\\d{6}-[a-z0-9]{5}$`),
    )
  })

  test('mints distinct names within the same second', () => {
    const names = new Set(Array.from({ length: 50 }, () => generateTestSuiteDbName()))

    expect(names.size).toBe(50)
  })
})

describe('resolveReusedTestSuiteDbName', () => {
  test('defaults to the upstream reused database name', () => {
    expect(resolveReusedTestSuiteDbName({})).toBe(DEFAULT_REUSED_TEST_SUITE_DB_NAME)
  })

  test('uses the TEST_REUSE_DATABASE_NAME override', () => {
    const name = 'prisma_test_db-41234-20261126-183012-ab3xz'

    expect(resolveReusedTestSuiteDbName({ TEST_REUSE_DATABASE_NAME: name })).toBe(name)
  })

  test.each(['', 'has space', 'semi;colon', 'quote"', 'a'.repeat(64)])('rejects override "%s"', (override) => {
    expect(() => resolveReusedTestSuiteDbName({ TEST_REUSE_DATABASE_NAME: override })).toThrow(
      /TEST_REUSE_DATABASE_NAME must be/,
    )
  })
})
