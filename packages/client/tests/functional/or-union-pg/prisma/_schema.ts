import testMatrix from '../_matrix'

// Prisma Lossless fork (H-12 P3): _coalesce orderings, keysetAfter and orStrategy: { union }.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Attempt {
  id      String    @id @map("attempt_id")
  scopeId String    @map("scope_id")
  aAt     DateTime? @map("a_at") @db.Timestamptz(3)
  bAt     DateTime? @map("b_at") @db.Timestamptz(3)
  fineAt  DateTime? @map("fine_at") @db.Timestamptz(6)
  n       Int
}

model Pair {
  a   Int
  b   Int
  aAt DateTime?
  bAt DateTime?

  @@id([a, b])
}
`
})
