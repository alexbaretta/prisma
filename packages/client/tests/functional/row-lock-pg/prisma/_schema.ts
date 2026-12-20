import testMatrix from '../_matrix'

// Prisma Lossless fork (raw SQL sweep, I-L): a root find's row lock.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["relationJoins"]
}

datasource db {
  provider = "${provider}"
}

model Owner {
  id     Int     @id
  cycles Cycle[]
}

model Cycle {
  id      Int    @id
  state   String
  ownerId Int
  owner   Owner  @relation(fields: [ownerId], references: [id])
  lines   Line[]
}

model Line {
  id      Int   @id
  cycleId Int
  cycle   Cycle @relation(fields: [cycleId], references: [id])
}
`
})
