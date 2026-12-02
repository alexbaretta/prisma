import { pathToFileURL } from 'node:url'

import pg from 'pg'

/**
 * Prisma Lossless fork: drops the PostgreSQL databases the repository's tests create, so local
 * runs do not accumulate them (upstream CI runs on throwaway containers). Only names the tests
 * demonstrably create are considered:
 *
 * - the databases of `TEST_POSTGRES_URI`, `TEST_POSTGRES_URI_MIGRATE` and
 *   `TEST_POSTGRES_SHADOWDB_URI_MIGRATE`;
 * - `<migrate database>-<suffix>`, which the migrate tests derive from `TEST_POSTGRES_URI_MIGRATE`
 *   (e.g. `tests-migrate-db-push`, `tests-migrate-db-execute-shadowdb`);
 * - `can-create-a-db` (internals `createDatabase` tests);
 * - functional-test databases `prisma_test_db-<pid>-<date>-<time>-<suffix>` whose creating process
 *   is gone, so a concurrent run's databases are never touched, and the default reused database.
 *
 * A database still in use is not forced: `DROP DATABASE` fails and the name is reported as kept.
 */

export type TestDatabaseEnv = {
  TEST_POSTGRES_URI?: string
  TEST_POSTGRES_URI_MIGRATE?: string
  TEST_POSTGRES_SHADOWDB_URI_MIGRATE?: string
}

/** `TEST_SUITE_DB_NAME_PREFIX` of `packages/client/tests/functional/_utils/testSuiteDbName.ts`. */
export const FUNCTIONAL_TEST_DB_NAME_PREFIX = 'prisma_test_db'
/** `DEFAULT_REUSED_TEST_SUITE_DB_NAME` of the same module. */
export const DEFAULT_REUSED_FUNCTIONAL_TEST_DB_NAME = 'test-0000-00000000'
export const CREATE_DATABASE_TEST_DB_NAME = 'can-create-a-db'

const FUNCTIONAL_TEST_DB_NAME = new RegExp(`^${FUNCTIONAL_TEST_DB_NAME_PREFIX}-(\\d+)-\\d{8}-\\d{6}-[a-z0-9]+$`)

/** The database name of a PostgreSQL connection URL. */
export function databaseNameOf(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''))
  if (name === '') {
    throw new Error(`The test database URL ${new URL(url).origin} names no database`)
  }
  return name
}

/** The names among `existing` that the tests created and that can be dropped. */
export function staleTestDatabases(
  existing: readonly string[],
  env: TestDatabaseEnv,
  isProcessAlive: (pid: number) => boolean,
): string[] {
  const named = [env.TEST_POSTGRES_URI, env.TEST_POSTGRES_URI_MIGRATE, env.TEST_POSTGRES_SHADOWDB_URI_MIGRATE]
    .filter((url): url is string => url !== undefined && url !== '')
    .map(databaseNameOf)
  const migrate = env.TEST_POSTGRES_URI_MIGRATE ? databaseNameOf(env.TEST_POSTGRES_URI_MIGRATE) : undefined

  return existing.filter((name) => {
    if (named.includes(name) || name === CREATE_DATABASE_TEST_DB_NAME) return true
    if (name === DEFAULT_REUSED_FUNCTIONAL_TEST_DB_NAME) return true
    if (migrate !== undefined && name.startsWith(`${migrate}-`)) return true
    const functional = FUNCTIONAL_TEST_DB_NAME.exec(name)
    return functional !== null && !isProcessAlive(Number(functional[1]))
  })
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export type DropResult = { dropped: string[]; kept: { name: string; reason: string }[] }

/** Drops the stale test databases on the server of `TEST_POSTGRES_URI`; skips without it. */
export async function dropStaleTestDatabases(env: TestDatabaseEnv): Promise<DropResult> {
  const result: DropResult = { dropped: [], kept: [] }
  if (!env.TEST_POSTGRES_URI) {
    return result
  }

  const admin = new URL(env.TEST_POSTGRES_URI)
  admin.pathname = '/postgres'
  const client = new pg.Client({ connectionString: admin.toString() })
  await client.connect()
  try {
    const { rows } = await client.query<{ datname: string }>('SELECT datname FROM pg_database WHERE NOT datistemplate')
    for (const name of staleTestDatabases(
      rows.map((row) => row.datname),
      env,
      isProcessAlive,
    )) {
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name.replaceAll('"', '""')}"`)
        result.dropped.push(name)
      } catch (error) {
        result.kept.push({ name, reason: (error as Error).message })
      }
    }
  } finally {
    await client.end()
  }
  return result
}

export function describeDropResult({ dropped, kept }: DropResult): string {
  const lines = [`Dropped ${dropped.length} stale test database(s)${dropped.length ? `: ${dropped.join(', ')}` : ''}.`]
  for (const { name, reason } of kept) {
    lines.push(`Kept ${name}: ${reason}`)
  }
  return lines.join('\n')
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  dropStaleTestDatabases(process.env)
    .then((result) => console.log(describeDropResult(result)))
    .catch((error: unknown) => {
      console.error(error)
      process.exit(1)
    })
}
