import testMatrix from '../_matrix'

// Prisma Lossless fork (H-5): orderBy and cursor on a JSON path.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Item {
  id   Int   @id
  meta Json?
}

// Raw SQL sweep (I-3): JSON text order and keysetAfter.
model Doc {
  id   Int  @id
  meta Json
}
`
})
