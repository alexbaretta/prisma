import testMatrix from '../_matrix'

// Prisma Lossless fork (H-2, H-6): PostgreSQL Json filters.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Doc {
  id   Int  @id
  meta Json?
}
`
})
