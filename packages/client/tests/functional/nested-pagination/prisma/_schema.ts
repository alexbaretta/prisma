import testMatrix from '../_matrix'

// Prisma Lossless fork (features B and C): the spec's Author/Post/Revision schema, plus columns
// that exercise ties (title, nullable rank), a non-primary unique cursor (slug), value types that
// must survive the SQL window (enum, enum list, Decimal, Json, Bytes) and an implicit m2m (Tag).
export default testMatrix.setupSchema(({ provider }) => {
  return /* Prisma */ `
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["relationJoins"]
}

datasource db {
  provider = "${provider}"
}

enum Status {
  DRAFT
  PUBLISHED
  ARCHIVED
}

model Author {
  id    BigInt @id @default(autoincrement())
  name  String
  posts Post[]
}

model Post {
  id        BigInt     @id @default(autoincrement())
  authorId  BigInt
  title     String
  slug      String     @unique
  createdAt DateTime   @db.Timestamptz(6)
  rank      Int?
  score     Decimal?   @db.Decimal(10, 2)
  status    Status
  labels    Status[]
  meta      Json?
  blob      Bytes?
  rawJson   Json?      @db.Json
  xml       String?    @db.Xml
  author    Author     @relation(fields: [authorId], references: [id])
  revisions Revision[]
  tags      Tag[]

  @@index([authorId, createdAt])
}

model Revision {
  postId BigInt
  number Int
  body   String
  post   Post   @relation(fields: [postId], references: [id])

  @@id([postId, number])
}

model Tag {
  id    BigInt @id @default(autoincrement())
  name  String
  posts Post[]
}
`
})
