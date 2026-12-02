import testMatrix from '../_matrix'

// Prisma Lossless fork (feature G): four levels of to-many relations, a `@db.Json` field and an
// implicit many-to-many relation.
export default testMatrix.setupSchema(({ provider, strict }) => {
  return /* Prisma */ `
generator client {
  provider                   = "prisma-client-js"
  previewFeatures            = ["relationJoins"]
  relationLoadStrategy       = "query"
  strictRelationLoadStrategy = ${strict}
}

datasource db {
  provider = "${provider}"
}

model Author {
  id    Int    @id
  name  String
  posts Post[]
}

model Post {
  id       Int       @id
  title    String
  meta     Json?     @db.Json
  authorId Int
  author   Author    @relation(fields: [authorId], references: [id])
  comments Comment[]
  tags     Tag[]
}

model Comment {
  id     Int    @id
  body   String
  postId Int
  post   Post   @relation(fields: [postId], references: [id])
  votes  Vote[]
}

model Vote {
  id        Int     @id
  up        Boolean
  commentId Int
  comment   Comment @relation(fields: [commentId], references: [id])
}

model Tag {
  id    Int    @id
  name  String
  posts Post[]
}
`
})
