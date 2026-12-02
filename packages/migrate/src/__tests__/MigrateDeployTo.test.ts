import path from 'node:path'

import { Client } from 'pg'

import { MigrateDeploy } from '../commands/MigrateDeploy'
import type { SetupParams } from '../utils/setupPostgres'
import { setupPostgres, tearDownPostgres } from '../utils/setupPostgres'
import { describeMatrix, postgresOnly } from './__helpers__/conditionalTests'
import { createDefaultTestContext } from './__helpers__/context'

// Prisma Lossless fork (H-11): `migrate deploy --to <name>` applies the pending migrations up to and
// including the named one.

const ctx = createDefaultTestContext()

const AUTHOR = '20240101000001_create_author'
const POST = '20240101000002_add_post'
const INDEX = '20240101000003_add_index'

function writeMigrations(): void {
  const write = (name: string, script: string) =>
    ctx.fs.write(path.join('prisma', 'migrations', name, 'migration.sql'), script)
  write(AUTHOR, 'CREATE TABLE "Author" ("id" SERIAL PRIMARY KEY, "name" TEXT NOT NULL);\n')
  write(
    POST,
    'CREATE TABLE "Post" ("id" SERIAL PRIMARY KEY, "authorId" INTEGER NOT NULL REFERENCES "Author" ("id"));\n',
  )
  write(INDEX, 'CREATE INDEX "Post_authorId_idx" ON "Post" ("authorId");\n')
}

async function deploy(...args: string[]): Promise<string | Error> {
  return MigrateDeploy.new('prisma').parse(args, await ctx.config(), ctx.configDir())
}

describeMatrix(postgresOnly, 'postgres', () => {
  const connectionString = process.env.TEST_POSTGRES_URI_MIGRATE!.replace('tests-migrate', 'tests-migrate-deploy-to')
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

  async function applied(): Promise<string[]> {
    const rows = await query<{ migration_name: string }>(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name',
    )
    return rows.map((row) => row.migration_name)
  }

  async function tables(): Promise<string[]> {
    const rows = await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    )
    return rows.map((row) => row.table_name)
  }

  beforeEach(async () => {
    await setupPostgres(setupParams).catch((e) => console.error(e))
    ctx.fixture('schema-only-postgresql')
    ctx.setDatasource({ url: connectionString })
    writeMigrations()
  })

  afterEach(async () => {
    await tearDownPostgres(setupParams).catch((e) => console.error(e))
  })

  it('applies the pending migrations up to the named one, then the rest', async () => {
    const first = await deploy('--to', POST)
    expect(first).toContain(AUTHOR)
    expect(first).toContain(POST)
    expect(first).not.toContain(INDEX)
    expect(await applied()).toEqual([AUTHOR, POST])

    await expect(deploy('--to', POST)).resolves.toContain('No pending migrations to apply.')

    await expect(deploy()).resolves.toContain(INDEX)
    expect(await applied()).toEqual([AUTHOR, POST, INDEX])
  })

  it('composes with --single-transaction', async () => {
    await expect(deploy('--single-transaction', '--to', AUTHOR)).resolves.toContain(AUTHOR)
    expect(await applied()).toEqual([AUTHOR])
    expect(await tables()).toEqual(['Author', '_prisma_migrations'])
  })

  it('refuses an unknown migration before touching the database', async () => {
    await expect(deploy('--to', '20240101000009_nope')).rejects.toThrow('No migration named `20240101000009_nope`')
    // Not even the history table was created.
    expect(await tables()).toEqual([])
  })
})
