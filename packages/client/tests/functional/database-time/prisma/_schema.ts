import { Providers } from '../../_utils/providers'
import testMatrix from '../_matrix'

export default testMatrix.setupSchema(({ provider }) => {
  // Prisma Lossless fork (feature A): the spec's Token model. `expiresAt` is `timestamptz`, `seenAt`
  // is Prisma's default `timestamp(3)` (UTC wall-clock time). SQLite only checks the rejection.
  const token =
    provider === Providers.POSTGRESQL
      ? `
model Token {
  id        BigInt    @id @default(autoincrement())
  issuedAt  DateTime  @default(dbgenerated("clock_timestamp()")) @db.Timestamptz(6)
  expiresAt DateTime  @db.Timestamptz(6)
  seenAt    DateTime?
  doc       Json
  holderId  BigInt?
  holder    Holder?   @relation(fields: [holderId], references: [id])

  @@index([expiresAt])
}

model Holder {
  id     BigInt  @id @default(autoincrement())
  name   String
  tokens Token[]
}

model Stamp {
  id        Int      @id @default(autoincrement())
  name      String
  createdAt DateTime @default(now()) @db.Timestamptz(6)
  seenAt    DateTime @default(now())
  updatedAt DateTime @updatedAt
}`
      : `
model Token {
  id        Int       @id @default(autoincrement())
  issuedAt  DateTime  @default(now())
  expiresAt DateTime
  seenAt    DateTime?
  doc       Json
}`

  return /* Prisma */ `
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["relationJoins"]
}

datasource db {
  provider = "${provider}"
}
${token}
`
})
