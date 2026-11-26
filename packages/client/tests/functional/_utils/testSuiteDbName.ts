import { faker } from '@faker-js/faker'

/** Prefix identifying every per-suite database created by the functional test harness. */
export const TEST_SUITE_DB_NAME_PREFIX = 'prisma_test_db'

/** PostgreSQL silently truncates identifiers longer than this many bytes. */
export const MAX_TEST_SUITE_DB_NAME_LENGTH = 63

/** Database reused by every suite of a single-threaded (`--adapter`) run unless overridden. */
export const DEFAULT_REUSED_TEST_SUITE_DB_NAME = 'test-0000-00000000'

/** Optional override for the reused database name, e.g. a name minted by `formatTestSuiteDbName`. */
export const REUSED_TEST_SUITE_DB_NAME_ENV_VAR = 'TEST_REUSE_DATABASE_NAME'

const REUSED_TEST_SUITE_DB_NAME_PATTERN = /^[A-Za-z0-9_-]+$/

const TEST_SUITE_DB_NAME_SUFFIX_LENGTH = 5

const TEST_SUITE_DB_NAME_SUFFIX_PATTERN = /^[a-z0-9]+$/

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0')
}

/**
 * Formats `prisma_test_db-<pid>-<YYYYMMDD>-<hhmmss>-<suffix>` using the local
 * time of `now`. The random `suffix` keeps names unique when several suites of
 * one Jest worker start within the same second.
 */
export function formatTestSuiteDbName(pid: number, now: Date, suffix: string): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error(`Test suite database name requires a positive integer pid, got ${pid}`)
  }
  if (Number.isNaN(now.getTime())) {
    throw new Error('Test suite database name requires a valid date')
  }
  if (!TEST_SUITE_DB_NAME_SUFFIX_PATTERN.test(suffix)) {
    throw new Error(`Test suite database name suffix must be lowercase alphanumeric, got "${suffix}"`)
  }

  const date = `${now.getFullYear()}${pad(now.getMonth() + 1, 2)}${pad(now.getDate(), 2)}`
  const time = `${pad(now.getHours(), 2)}${pad(now.getMinutes(), 2)}${pad(now.getSeconds(), 2)}`
  const name = `${TEST_SUITE_DB_NAME_PREFIX}-${pid}-${date}-${time}-${suffix}`

  if (name.length > MAX_TEST_SUITE_DB_NAME_LENGTH) {
    throw new Error(`Test suite database name "${name}" exceeds ${MAX_TEST_SUITE_DB_NAME_LENGTH} characters`)
  }
  return name
}

/** Mints a fresh per-suite database name for the current process and time. */
export function generateTestSuiteDbName(): string {
  const suffix = faker.string.alphanumeric({ length: TEST_SUITE_DB_NAME_SUFFIX_LENGTH, casing: 'lower' })
  return formatTestSuiteDbName(process.pid, new Date(), suffix)
}

/**
 * Returns the database name shared by all suites when `TEST_REUSE_DATABASE` is
 * set: the `TEST_REUSE_DATABASE_NAME` override if present, otherwise the
 * upstream default. Vitess fixtures and snapshots depend on the default.
 */
export function resolveReusedTestSuiteDbName(env: NodeJS.ProcessEnv): string {
  const override = env[REUSED_TEST_SUITE_DB_NAME_ENV_VAR]
  if (override === undefined) {
    return DEFAULT_REUSED_TEST_SUITE_DB_NAME
  }
  if (!REUSED_TEST_SUITE_DB_NAME_PATTERN.test(override) || override.length > MAX_TEST_SUITE_DB_NAME_LENGTH) {
    throw new Error(
      `${REUSED_TEST_SUITE_DB_NAME_ENV_VAR} must be 1-${MAX_TEST_SUITE_DB_NAME_LENGTH} characters of [A-Za-z0-9_-], got "${override}"`,
    )
  }
  return override
}
