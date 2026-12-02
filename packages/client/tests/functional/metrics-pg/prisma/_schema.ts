import testMatrix from '../_matrix'

// Prisma Lossless fork (H-12 P1): aggregate `metrics` and the `arraySome` Json filter.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Owner {
  id       Int       @id
  name     String
  attempts Attempt[]
}

model Attempt {
  id      Int     @id
  qty     Int
  amount  Decimal
  ratio   Float
  doc     Json
  ownerId Int?
  owner   Owner?  @relation(fields: [ownerId], references: [id])
}
`
})
