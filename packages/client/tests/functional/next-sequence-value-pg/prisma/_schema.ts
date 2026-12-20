import { Providers } from '../../_utils/providers'
import testMatrix from '../_matrix'

// Prisma Lossless fork (raw SQL sweep, I-5): a serial column's next sequence value.
export default testMatrix.setupSchema(({ provider }) => {
  const id =
    provider === Providers.POSTGRESQL ? 'BigInt @id @default(autoincrement())' : 'Int @id @default(autoincrement())'
  return /* Prisma */ `
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${provider}"
}

model Credential {
  id   ${id}
  note String
}

// 62 characters: PostgreSQL truncates the derived sequence name "<table>_id_seq" to 63.
model LongName {
  id   ${id}
  note String

  @@map("a_table_name_long_enough_that_its_serial_sequence_name_truncat")
}
`
})
