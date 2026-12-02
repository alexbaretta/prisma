import testMatrix from './_matrix'
// @ts-ignore
import type { PrismaClient } from './generated/prisma/client'

declare let prisma: PrismaClient

// Prisma Lossless fork (H-8): a NULLS NOT DISTINCT unique holds at most one row per value,
// NULL included, so findUnique, upsert, update and delete accept a null member.

testMatrix.setupTestSuite(
  () => {
    beforeEach(async () => {
      await prisma.slot.deleteMany()
      await prisma.slot.createMany({
        data: [
          { tenant: 1, key: null, code: null, label: 'tenant 1, no key' },
          { tenant: 1, key: 'a', code: 'x', label: 'tenant 1, key a' },
          { tenant: 2, key: null, code: 'y', label: 'tenant 2, no key' },
        ],
      })
    })

    test('the database refuses a second row with the same null member', async () => {
      await expect(prisma.slot.create({ data: { tenant: 1, key: null, label: 'duplicate' } })).rejects.toMatchObject({
        code: 'P2002',
      })
    })

    test('findUnique matches a null member', async () => {
      const slot = await prisma.slot.findUnique({ where: { tenant_key: { tenant: 1, key: null } } })
      expect(slot?.label).toBe('tenant 1, no key')

      expect((await prisma.slot.findUnique({ where: { tenant_key: { tenant: 1, key: 'a' } } }))?.label).toBe(
        'tenant 1, key a',
      )
      expect(await prisma.slot.findUnique({ where: { tenant_key: { tenant: 3, key: null } } })).toBeNull()
      expect((await prisma.slot.findUnique({ where: { code: null } }))?.label).toBe('tenant 1, no key')
    })

    test('batched findUnique calls with null members each get their own row', async () => {
      // Promise.all batches the findUnique calls; null members are not compacted into one findMany.
      const [noKey1, keyA, noKey2, byCode] = await Promise.all([
        prisma.slot.findUnique({ where: { tenant_key: { tenant: 1, key: null } } }),
        prisma.slot.findUnique({ where: { tenant_key: { tenant: 1, key: 'a' } } }),
        prisma.slot.findUnique({ where: { tenant_key: { tenant: 2, key: null } } }),
        prisma.slot.findUnique({ where: { code: null } }),
      ])
      expect([noKey1?.label, keyA?.label, noKey2?.label, byCode?.label]).toEqual([
        'tenant 1, no key',
        'tenant 1, key a',
        'tenant 2, no key',
        'tenant 1, no key',
      ])
    })

    test('a cursor with a null member starts the page at its row', async () => {
      const labels = (rows: { label: string }[]) => rows.map((row) => row.label)

      const fromCompound = await prisma.slot.findMany({
        cursor: { tenant_key: { tenant: 2, key: null } },
        orderBy: { id: 'desc' },
        take: 2,
      })
      expect(labels(fromCompound)).toEqual(['tenant 2, no key', 'tenant 1, key a'])

      const fromSingle = await prisma.slot.findMany({ cursor: { code: null }, orderBy: { id: 'asc' }, take: 2 })
      expect(labels(fromSingle)).toEqual(['tenant 1, no key', 'tenant 1, key a'])
    })

    test('upsert, update and delete address the row with a null member', async () => {
      await prisma.slot.upsert({
        where: { tenant_key: { tenant: 2, key: null } },
        update: { label: 'updated' },
        create: { tenant: 2, key: null, code: 'z2', label: 'created' },
      })
      await prisma.slot.upsert({
        where: { tenant_key: { tenant: 3, key: null } },
        update: { label: 'updated' },
        // `code` is unique with NULLS NOT DISTINCT too, and row 1 already holds its NULL.
        create: { tenant: 3, key: null, code: 'z3', label: 'created' },
      })
      expect((await prisma.slot.findUnique({ where: { tenant_key: { tenant: 2, key: null } } }))?.label).toBe('updated')
      expect((await prisma.slot.findUnique({ where: { tenant_key: { tenant: 3, key: null } } }))?.label).toBe('created')

      await prisma.slot.update({ where: { tenant_key: { tenant: 1, key: null } }, data: { label: 'renamed' } })
      expect((await prisma.slot.findUnique({ where: { code: null } }))?.label).toBe('renamed')

      await prisma.slot.delete({ where: { tenant_key: { tenant: 1, key: null } } })
      expect(await prisma.slot.findUnique({ where: { tenant_key: { tenant: 1, key: null } } })).toBeNull()
      expect(await prisma.slot.count()).toBe(3)
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: 'NULLS NOT DISTINCT is a PostgreSQL 15 unique index option.',
    },
  },
)
