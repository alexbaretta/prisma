import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

// Prisma Lossless fork (feature E): every driver adapter except adapter-pg supports only
// the isolation level, so it must reject `READ ONLY` and `deferrable` before touching the
// connection rather than ignore them.

const packagesDir = path.resolve(__dirname, '..', 'packages')

const ISOLATION_ONLY_ADAPTERS = [
  'adapter-neon/src/neon.ts',
  'adapter-ppg/src/ppg.ts',
  'adapter-mariadb/src/mariadb.ts',
  'adapter-mssql/src/mssql.ts',
  'adapter-planetscale/src/planetscale.ts',
  'adapter-libsql/src/libsql.ts',
  'adapter-better-sqlite3/src/better-sqlite3.ts',
  'adapter-d1/src/d1-http.ts',
  'adapter-d1/src/d1-worker.ts',
] as const

/** The body of every `startTransaction(...)` method that takes options, up to its first statements. */
function startTransactionBodies(source: string): string[] {
  return Array.from(
    source.matchAll(/async startTransaction\((\w+)\?: TransactionStartOptions\)[^{]*\{\n([^]*?)\n {2}\}\n/g),
  ).map((match) => `${match[1]}|${match[2]}`)
}

describe.each(ISOLATION_ONLY_ADAPTERS)('%s', (file) => {
  const source = fs.readFileSync(path.join(packagesDir, file), 'utf-8')

  test('every startTransaction with options rejects unsupported modes first', () => {
    const bodies = startTransactionBodies(source)
    expect(bodies.length).toBeGreaterThan(0)
    for (const body of bodies) {
      const [parameter, statements] = body.split('|')
      const firstStatement = statements
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith('//'))
      expect(firstStatement).toBe(`assertIsolationLevelOnlyTransactionMode(${parameter})`)
    }
  })

  test('has no startTransaction taking a bare isolation level', () => {
    expect(source).not.toMatch(/startTransaction\(\w+\?: IsolationLevel\)/)
  })
})

test('adapter-pg renders the whole mode in one BEGIN instead of SET TRANSACTION', () => {
  const source = fs.readFileSync(path.join(packagesDir, 'adapter-pg/src/pg.ts'), 'utf-8')
  expect(source).toContain('renderBeginStatement(startOptions)')
  expect(source).not.toMatch(/sql: `SET TRANSACTION/)
})
