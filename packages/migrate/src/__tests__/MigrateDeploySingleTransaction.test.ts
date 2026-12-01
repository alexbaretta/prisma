import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { Client } from 'pg'

import { MigrateDeploy } from '../commands/MigrateDeploy'
import type { SetupParams } from '../utils/setupPostgres'
import { setupPostgres, tearDownPostgres } from '../utils/setupPostgres'
import { describeMatrix, postgresOnly, sqliteOnly } from './__helpers__/conditionalTests'
import { createDefaultTestContext } from './__helpers__/context'

// Prisma Lossless fork: `migrate deploy --single-transaction` (feature D).

const ctx = createDefaultTestContext()

const AUTHOR = '20240101000001_create_author'
const POST = '20240101000002_add_post'
const INDEX = '20240101000003_add_index'

const CREATE_AUTHOR = 'CREATE TABLE "Author" ("id" SERIAL PRIMARY KEY, "name" TEXT NOT NULL);\n'
const ADD_POST =
  'CREATE TABLE "Post" ("id" SERIAL PRIMARY KEY, "title" TEXT NOT NULL, ' +
  '"authorId" INTEGER NOT NULL REFERENCES "Author" ("id"));\n'
const ADD_INDEX = 'CREATE INDEX "Post_title_idx" ON "Post" ("title");\n'

function writeMigration(name: string, script: string): void {
  ctx.fs.write(path.join('prisma', 'migrations', name, 'migration.sql'), script)
}

function writeFixtureMigrations(overrides: Partial<Record<string, string>> = {}): void {
  writeMigration(AUTHOR, overrides[AUTHOR] ?? CREATE_AUTHOR)
  writeMigration(POST, overrides[POST] ?? ADD_POST)
  writeMigration(INDEX, overrides[INDEX] ?? ADD_INDEX)
}

async function deploy(...args: string[]): Promise<string | Error> {
  return MigrateDeploy.new('prisma').parse(args, await ctx.config(), ctx.configDir())
}

describeMatrix(sqliteOnly, 'SQLite', () => {
  it('refuses --single-transaction before touching the database', async () => {
    ctx.fixture('schema-only-sqlite')

    await expect(deploy('--single-transaction')).rejects.toThrow(
      '--single-transaction is supported only for PostgreSQL, not for `sqlite`. Nothing was applied.',
    )
    // The fixture's database `file:dev.db` would have been created by the deploy.
    expect(fs.existsSync(path.join(ctx.tmpDir, 'dev.db'))).toBe(false)
    expect(fs.existsSync(path.join(ctx.tmpDir, 'prisma', 'dev.db'))).toBe(false)
  })
})

describeMatrix(postgresOnly, 'postgres', () => {
  const connectionString = process.env.TEST_POSTGRES_URI_MIGRATE!.replace('tests-migrate', 'tests-migrate-deploy-1tx')
  const setupParams: SetupParams = { connectionString, dirname: '' }

  async function query<T>(sql: string): Promise<T[]> {
    const client = new Client({ connectionString })
    await client.connect()
    try {
      return (await client.query(sql)).rows as T[]
    } finally {
      await client.end()
    }
  }

  async function tables(): Promise<string[]> {
    const rows = await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    )
    return rows.map((row) => row.table_name)
  }

  type HistoryRow = { migration_name: string; finished: boolean; logs: string | null; checksum: string; tx: string }

  async function history(): Promise<HistoryRow[]> {
    return query<HistoryRow>(
      `SELECT migration_name, finished_at IS NOT NULL AS finished, logs, checksum, xmin::text AS tx
       FROM _prisma_migrations ORDER BY migration_name`,
    )
  }

  /** Transaction ids that created the given tables (their `pg_class` rows). */
  async function tableTransactions(names: string[]): Promise<string[]> {
    const list = names.map((name) => `'${name}'`).join(', ')
    const rows = await query<{ tx: string }>(
      `SELECT DISTINCT xmin::text AS tx FROM pg_class WHERE relname IN (${list}) AND relkind = 'r'`,
    )
    return rows.map((row) => row.tx)
  }

  function sha256(script: string): string {
    return crypto.createHash('sha256').update(script).digest('hex')
  }

  beforeEach(async () => {
    await setupPostgres(setupParams).catch((e) => console.error(e))
    ctx.fixture('schema-only-postgresql')
    ctx.setDatasource({ url: connectionString })
  })

  afterEach(async () => {
    await tearDownPostgres(setupParams).catch((e) => console.error(e))
  })

  it('D1: applies all pending migrations and their history in one transaction', async () => {
    writeFixtureMigrations()

    await expect(deploy('--single-transaction')).resolves.toContain('All migrations have been successfully applied.')

    expect(await tables()).toEqual(['Author', 'Post', '_prisma_migrations'])
    const rows = await history()
    expect(rows.map((row) => [row.migration_name, row.finished, row.logs])).toEqual([
      [AUTHOR, true, null],
      [POST, true, null],
      [INDEX, true, null],
    ])
    // One transaction: the history rows and the new tables share one transaction id.
    const transactions = new Set([...rows.map((row) => row.tx), ...(await tableTransactions(['Author', 'Post']))])
    expect(transactions.size).toBe(1)
  })

  it('D2: rolls everything back when a statement fails', async () => {
    writeFixtureMigrations({ [INDEX]: 'CREATE INDEX ON "NoSuchTable" ("x");\n' })

    const error = await deploy('--single-transaction').catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain('P3901')
    expect(message).toContain('nothing was applied')
    expect(message).toContain(`Migration name: ${INDEX}`)
    expect(message).toContain('Statement 1: CREATE INDEX ON "NoSuchTable" ("x")')
    expect(message).toContain('Database error code: 42P01')

    // No migration table either: this run created it inside the transaction.
    expect(await tables()).toEqual([])
  })

  it('D2 control: without the flag, earlier migrations stay applied and the failure is recorded', async () => {
    writeFixtureMigrations({ [INDEX]: 'CREATE INDEX ON "NoSuchTable" ("x");\n' })

    await expect(deploy()).rejects.toThrow('P3018')

    expect(await tables()).toEqual(['Author', 'Post', '_prisma_migrations'])
    const rows = await history()
    expect(rows.map((row) => [row.migration_name, row.finished])).toEqual([
      [AUTHOR, true],
      [POST, true],
      [INDEX, false],
    ])
    expect(rows[2].logs).toContain('NoSuchTable')
  })

  it('D3: applies only the pending migrations, together', async () => {
    writeMigration(AUTHOR, CREATE_AUTHOR)
    await expect(deploy()).resolves.toContain('All migrations have been successfully applied.')

    writeMigration(POST, ADD_POST)
    writeMigration(INDEX, ADD_INDEX)
    await expect(deploy('--single-transaction')).resolves.toContain(POST)

    const rows = await history()
    expect(rows.map((row) => [row.migration_name, row.finished])).toEqual([
      [AUTHOR, true],
      [POST, true],
      [INDEX, true],
    ])
    expect(rows[1].tx).toBe(rows[2].tx)
    expect(rows[0].tx).not.toBe(rows[1].tx)
    expect(await tableTransactions(['Post'])).toEqual([rows[1].tx])
  })

  it('D4: refuses a script PostgreSQL cannot run in a transaction, before any write', async () => {
    writeFixtureMigrations({ [INDEX]: 'CREATE INDEX CONCURRENTLY "Post_title_idx" ON "Post" ("title");\n' })

    const error = await deploy('--single-transaction').catch((e: Error) => e)
    expect((error as Error).message).toContain('P3902')
    expect((error as Error).message).toContain(
      `Migration \`${INDEX}\` cannot be applied in a single transaction: statement 1 ` +
        '(`CREATE INDEX CONCURRENTLY "Post_title_idx" ON "Post" ("title")`) was refused because PostgreSQL cannot ' +
        'run it inside a transaction block. Nothing was applied.',
    )
    expect(await tables()).toEqual([])
  })

  it('D5: an enum value added in the transaction cannot be used there, and nothing is applied', async () => {
    // `Kind` exists before the deploy. (Had this run created `Kind` too, PostgreSQL would allow
    // using the new value; see the next test.)
    writeMigration(
      AUTHOR,
      `CREATE TYPE "Kind" AS ENUM ('a');\nCREATE TABLE "Thing" ("id" SERIAL PRIMARY KEY, "kind" "Kind" NOT NULL);\n`,
    )
    await expect(deploy()).resolves.toContain('All migrations have been successfully applied.')

    writeMigration(POST, `ALTER TYPE "Kind" ADD VALUE 'b';\n`)
    writeMigration(INDEX, `INSERT INTO "Thing" ("kind") VALUES ('b');\n`)

    const error = await deploy('--single-transaction').catch((e: Error) => e)
    const message = (error as Error).message
    expect(message).toContain('P3901')
    expect(message).toContain('Database error code: 55P04')
    expect(message).toContain(`Migration name: ${INDEX}`)

    const rows = await history()
    expect(rows.map((row) => row.migration_name)).toEqual([AUTHOR])
    const labels = await query<{ enumlabel: string }>(
      `SELECT enumlabel FROM pg_enum JOIN pg_type ON pg_type.oid = enumtypid WHERE typname = 'Kind'`,
    )
    expect(labels.map((row) => row.enumlabel)).toEqual(['a'])
  })

  it('D5 variant: PostgreSQL allows the new value when the enum was created in the same transaction', async () => {
    writeMigration(
      AUTHOR,
      `CREATE TYPE "Kind" AS ENUM ('a');\nCREATE TABLE "Thing" ("id" SERIAL PRIMARY KEY, "kind" "Kind" NOT NULL);\n`,
    )
    writeMigration(POST, `ALTER TYPE "Kind" ADD VALUE 'b';\n`)
    writeMigration(INDEX, `INSERT INTO "Thing" ("kind") VALUES ('b');\n`)

    await expect(deploy('--single-transaction')).resolves.toContain('All migrations have been successfully applied.')
    expect(await query<{ kind: string }>(`SELECT kind::text FROM "Thing"`)).toEqual([{ kind: 'b' }])
  })

  it('D6: concurrent deploys apply everything once; the other finds nothing pending or times out on the lock', async () => {
    writeFixtureMigrations()

    const results = await Promise.allSettled([deploy('--single-transaction'), deploy('--single-transaction')])

    const applied = results.filter(
      (result) => result.status === 'fulfilled' && String(result.value).includes('successfully applied'),
    )
    expect(applied).toHaveLength(1)
    const other = results.find((result) => !applied.includes(result))!
    if (other.status === 'fulfilled') {
      expect(other.value).toContain('No pending migrations to apply.')
    } else {
      expect(String(other.reason)).toMatch(/advisory lock|timed out|P1002/i)
    }

    const rows = await history()
    expect(rows.map((row) => [row.migration_name, row.finished])).toEqual([
      [AUTHOR, true],
      [POST, true],
      [INDEX, true],
    ])
  })

  it('D7: applies a whole-file BEGIN/COMMIT wrapper and stores the checksum of the original file', async () => {
    const wrapped = `BEGIN;\n${CREATE_AUTHOR}COMMIT;\n`
    writeFixtureMigrations({ [AUTHOR]: wrapped })

    await expect(deploy('--single-transaction')).resolves.toContain('All migrations have been successfully applied.')

    const rows = await history()
    expect(rows[0].migration_name).toBe(AUTHOR)
    expect(rows[0].checksum).toBe(sha256(wrapped))
    expect(await tables()).toEqual(['Author', 'Post', '_prisma_migrations'])
  })

  it('D8: applies the enum migration block Prisma generates', async () => {
    writeMigration(
      AUTHOR,
      `CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN', 'GUEST');\n` +
        `CREATE TABLE "User" ("id" SERIAL PRIMARY KEY, "role" "Role" NOT NULL);\n`,
    )
    writeMigration(
      POST,
      [
        '-- AlterEnum',
        'BEGIN;',
        `CREATE TYPE "Role_new" AS ENUM ('USER', 'ADMIN');`,
        `ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role_new" USING ("role"::text::"Role_new");`,
        `ALTER TYPE "Role" RENAME TO "Role_old";`,
        `ALTER TYPE "Role_new" RENAME TO "Role";`,
        `DROP TYPE "public"."Role_old";`,
        'COMMIT;',
        '',
      ].join('\n'),
    )

    await expect(deploy('--single-transaction')).resolves.toContain('All migrations have been successfully applied.')

    const labels = await query<{ enumlabel: string }>(
      `SELECT enumlabel FROM pg_enum JOIN pg_type ON pg_type.oid = enumtypid
       WHERE typname = 'Role' ORDER BY enumsortorder`,
    )
    expect(labels.map((row) => row.enumlabel)).toEqual(['USER', 'ADMIN'])
  })

  it('D9: refuses a stray COMMIT', async () => {
    writeFixtureMigrations({ [POST]: `${ADD_POST}COMMIT;\n` })

    const error = await deploy('--single-transaction').catch((e: Error) => e)
    expect((error as Error).message).toContain('P3902')
    expect((error as Error).message).toContain('statement 2 (`COMMIT`)')
    expect((error as Error).message).toContain('without a matching `BEGIN`')
    expect(await tables()).toEqual([])
  })

  it('fails fast with a schema engine that is not a Prisma Lossless build', async () => {
    writeFixtureMigrations()
    // A stand-in for a stock engine: it answers every JSON-RPC request with "Method not found".
    const fakeEngine = path.join(ctx.tmpDir, 'stock-schema-engine')
    fs.writeFileSync(
      fakeEngine,
      [
        `#!${process.execPath}`,
        `require('readline').createInterface({ input: process.stdin }).on('line', (line) => {`,
        `  const { id } = JSON.parse(line)`,
        `  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id }) + '\\n')`,
        `})`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    )
    const previous = process.env.PRISMA_SCHEMA_ENGINE_BINARY
    process.env.PRISMA_SCHEMA_ENGINE_BINARY = fakeEngine
    try {
      await expect(deploy('--single-transaction')).rejects.toThrow(
        `The schema engine at ${fakeEngine} is not a Prisma Lossless build: it does not report a fork identity.`,
      )
    } finally {
      if (previous === undefined) {
        delete process.env.PRISMA_SCHEMA_ENGINE_BINARY
      } else {
        process.env.PRISMA_SCHEMA_ENGINE_BINARY = previous
      }
    }
    expect(await tables()).toEqual([])
  })
})
