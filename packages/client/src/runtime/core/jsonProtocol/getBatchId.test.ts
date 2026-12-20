import { getBatchId } from './getBatchId'

test('getBatchId for findMany', () => {
  expect(
    getBatchId({
      modelName: 'User',
      action: 'findMany',
      query: {
        arguments: {
          where: {
            id: '123',
          },
        },
        selection: {
          $composites: true,
          $scalars: true,
        },
      },
    }),
  ).toBeUndefined()
})

test('getBatchId for findUnique', () => {
  expect(
    getBatchId({
      modelName: 'User',
      action: 'findUnique',
      query: {
        arguments: {
          where: {
            id: '123',
          },
        },
        selection: {
          $composites: true,
          $scalars: true,
        },
      },
    }),
  ).toMatchInlineSnapshot(`"User((where (id)))($composites $scalars)"`)
})

// Prisma Lossless fork (raw SQL sweep, I-L): each locking findUnique runs alone, in its call's order.
test('getBatchId for a findUnique with a row lock', () => {
  for (const action of ['findUnique', 'findUniqueOrThrow'] as const) {
    expect(
      getBatchId({
        modelName: 'User',
        action,
        query: {
          arguments: { where: { id: '123' }, rowLock: 'update' },
          selection: { $scalars: true },
        },
      }),
    ).toBeUndefined()
  }
})

test('getBatchId for findUniqueOrThrow', () => {
  expect(
    getBatchId({
      modelName: 'User',
      action: 'findUniqueOrThrow',
      query: {
        arguments: {
          where: {
            id: '123',
          },
        },
        selection: {
          $composites: true,
          $scalars: true,
        },
      },
    }),
  ).toMatchInlineSnapshot(`"User((where (id)))($composites $scalars)"`)
})
