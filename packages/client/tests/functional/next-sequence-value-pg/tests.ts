import { Providers } from '../_utils/providers'
import testMatrix from './_matrix'
// @ts-ignore
import type { PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient

// Prisma Lossless fork (raw SQL sweep, I-5): `$nextSequenceValue` reads the next value of the
// sequence behind a serial column, the table and the column bound as parameters.

testMatrix.setupTestSuite(
  ({ provider }) => {
    describeIf(provider === Providers.POSTGRESQL)('PostgreSQL', () => {
      test('returns consecutive bigint values, and an insert continues after them', async () => {
        const first = await prisma.$nextSequenceValue({ table: '"Credential"', column: 'id' })
        const second = await prisma.$nextSequenceValue({ table: 'public."Credential"', column: 'id' })
        expect(typeof first).toBe('bigint')
        expect(second).toBe(first + 1n)
        const created = await prisma.credential.create({ data: { note: 'after' } })
        expect(created.id).toBe(second + 1n)
      })

      test('finds a sequence whose derived name PostgreSQL truncated', async () => {
        const table = 'a_table_name_long_enough_that_its_serial_sequence_name_truncat'
        const [{ sequence }] = await prisma.$queryRaw<{ sequence: string }[]>`
        SELECT pg_get_serial_sequence(${table}, 'id') AS "sequence"`
        expect(sequence.length).toBeLessThanOrEqual('public.'.length + 63)
        expect(sequence).not.toContain(`${table}_id_seq`)
        const value = await prisma.$nextSequenceValue({ table, column: 'id' })
        expect(value).toBeGreaterThan(0n)
      })

      test('works inside an interactive transaction and rolls nothing back', async () => {
        const before = await prisma.$nextSequenceValue({ table: '"Credential"', column: 'id' })
        await expect(
          prisma.$transaction(async (tx) => {
            const inside = await tx.$nextSequenceValue({ table: '"Credential"', column: 'id' })
            expect(inside).toBe(before + 1n)
            throw new Error('roll back')
          }),
        ).rejects.toThrow('roll back')
        // A sequence is not transactional: the value used inside stays used.
        expect(await prisma.$nextSequenceValue({ table: '"Credential"', column: 'id' })).toBe(before + 2n)
      })

      test('names the table and the column when there is no sequence', async () => {
        await expect(prisma.$nextSequenceValue({ table: '"Credential"', column: 'note' })).rejects.toThrow(
          'the column `note` of the table `"Credential"` does not exist or has no sequence',
        )
        await expect(prisma.$nextSequenceValue({ table: '"Missing"', column: 'id' })).rejects.toThrow(
          'the column `id` of the table `"Missing"` does not exist or has no sequence',
        )
        await expect(prisma.$nextSequenceValue({ table: '"Credential"', column: 'missing' })).rejects.toThrow(
          'does not exist or has no sequence',
        )
      })

      test('a name is never SQL: an injection attempt is just an unknown name', async () => {
        await expect(
          prisma.$nextSequenceValue({ table: `"Credential"'); DROP TABLE "Credential"; --`, column: 'id' }),
        ).rejects.toThrow()
        expect(await prisma.credential.count()).toBeGreaterThanOrEqual(0)
      })
    })

    describeIf(provider === Providers.SQLITE)('SQLite', () => {
      test('is refused', async () => {
        await expect(prisma.$nextSequenceValue({ table: 'Credential', column: 'id' })).rejects.toThrow(
          '`$nextSequenceValue()` is supported only on PostgreSQL, not on sqlite.',
        )
      })
    })
  },
  {
    optOut: {
      from: ['mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: "`$nextSequenceValue` is PostgreSQL's; SQLite stays in the matrix to prove the refusal.",
    },
  },
)
