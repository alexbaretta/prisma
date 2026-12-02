import testMatrix from '../_matrix'

// Prisma Lossless fork (H-8): findUnique on a NULLS NOT DISTINCT unique.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Slot {
  id     Int     @id @default(autoincrement())
  tenant Int
  key    String?
  code   String?
  label  String

  @@unique([tenant, key], nullsNotDistinct: true)
  @@unique([code], nullsNotDistinct: true)
}
`
})
