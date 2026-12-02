import testMatrix from '../_matrix'

// Prisma Lossless fork (H-3): groupBy over truncated DateTime fields.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Event {
  id     Int      @id
  at     DateTime
  atz    DateTime @db.Timestamptz(6)
  kind   String
  amount Decimal
}
`
})
