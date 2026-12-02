import testMatrix from '../_matrix'

// Prisma Lossless fork (H-4, H-7): aggregates over and grouping by JSON array elements.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Order {
  id    Int    @id
  kind  String
  lines Json?
  tags  Json?
}
`
})
