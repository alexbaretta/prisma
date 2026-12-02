import testMatrix from '../_matrix'

// Prisma Lossless fork (H-12 P2): groupBy over the strings at a JSON path.
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Owner {
  id     Int      @id
  name   String
  tagged Tagged[]
}

model Tagged {
  id      Int    @id
  kind    String
  doc     Json
  ownerId Int?
  owner   Owner? @relation(fields: [ownerId], references: [id])
  notes   Note[]
}

model Note {
  id       Int    @id
  meta     Json
  taggedId Int
  tagged   Tagged @relation(fields: [taggedId], references: [id])
}
`
})
