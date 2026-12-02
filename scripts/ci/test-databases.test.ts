import { describe, expect, test } from 'vitest'

import {
  DEFAULT_REUSED_TEST_SUITE_DB_NAME,
  TEST_SUITE_DB_NAME_PREFIX,
} from '../../packages/client/tests/functional/_utils/testSuiteDbName'
import {
  databaseNameOf,
  DEFAULT_REUSED_FUNCTIONAL_TEST_DB_NAME,
  describeDropResult,
  FUNCTIONAL_TEST_DB_NAME_PREFIX,
  staleTestDatabases,
} from './test-databases'

const env = {
  TEST_POSTGRES_URI: 'postgres://u@localhost:5432/prisma_test_db-tests',
  TEST_POSTGRES_URI_MIGRATE: 'postgres://u@localhost:5432/prisma_test_db-tests-migrate',
  TEST_POSTGRES_SHADOWDB_URI_MIGRATE: 'postgres://u@localhost:5432/prisma_test_db-tests-migrate-shadowdb',
}

const alive = new Set([4242])
const isAlive = (pid: number) => alive.has(pid)

describe('stale test databases', () => {
  test('selects the databases the tests create and nothing else', () => {
    const existing = [
      'postgres',
      'alex',
      'gwe_local_dev_w1008',
      'tests-migrate-elsewhere',
      'prisma_test_db-tests',
      'prisma_test_db-tests-migrate-shadowdb',
      'prisma_test_db-tests-migrate-db-push',
      'prisma_test_db-tests-migrate-db-execute-shadowdb',
      'prisma_test_db-tests-migrate-deploy-1tx-shadowdb',
      'can-create-a-db',
      'test-0000-00000000',
      'prisma_test_db-97137-20261201-132524-4kgra',
      'prisma_test_db-4242-20261201-132524-root',
      'prisma_test_db-not-a-run',
    ]

    expect(staleTestDatabases(existing, env, isAlive)).toEqual([
      'prisma_test_db-tests',
      'prisma_test_db-tests-migrate-shadowdb',
      'prisma_test_db-tests-migrate-db-push',
      'prisma_test_db-tests-migrate-db-execute-shadowdb',
      'prisma_test_db-tests-migrate-deploy-1tx-shadowdb',
      'can-create-a-db',
      'test-0000-00000000',
      'prisma_test_db-97137-20261201-132524-4kgra',
    ])
  })

  test('the upstream names: tests, tests-migrate and their derived databases', () => {
    const upstream = {
      TEST_POSTGRES_URI: 'postgres://prisma:prisma@localhost:5432/tests',
      TEST_POSTGRES_URI_MIGRATE: 'postgres://prisma:prisma@localhost:5432/tests-migrate',
    }
    expect(
      staleTestDatabases(
        ['tests', 'tests-migrate', 'tests-migrate-db-pull-postgresql', 'testsuite', 'app'],
        upstream,
        isAlive,
      ),
    ).toEqual(['tests', 'tests-migrate', 'tests-migrate-db-pull-postgresql'])
  })

  test('without test database URLs only the fixed names are selected', () => {
    expect(staleTestDatabases(['tests', 'can-create-a-db', 'app'], {}, isAlive)).toEqual(['can-create-a-db'])
  })

  test('reads database names from URLs and refuses a URL without one', () => {
    expect(databaseNameOf('postgres://u:p@h:5432/a%20b?schema=x')).toBe('a b')
    expect(() => databaseNameOf('postgres://u:p@h:5432/')).toThrow('names no database')
  })

  test('mirrors the functional test harness names', () => {
    expect(FUNCTIONAL_TEST_DB_NAME_PREFIX).toBe(TEST_SUITE_DB_NAME_PREFIX)
    expect(DEFAULT_REUSED_FUNCTIONAL_TEST_DB_NAME).toBe(DEFAULT_REUSED_TEST_SUITE_DB_NAME)
  })

  test('reports dropped and kept databases', () => {
    expect(
      describeDropResult({ dropped: ['a', 'b'], kept: [{ name: 'c', reason: 'is being accessed by other users' }] }),
    ).toBe('Dropped 2 stale test database(s): a, b.\nKept c: is being accessed by other users')
  })
})
