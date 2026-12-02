import { defineMatrix } from '../_utils/defineMatrix'
import { Providers } from '../_utils/providers'

// Prisma Lossless fork (feature G): the client generator sets `relationLoadStrategy = "query"`,
// with and without `strictRelationLoadStrategy`.
export default defineMatrix(() => [
  [
    {
      provider: Providers.POSTGRESQL,
    },
  ],
  [{ strict: 'true' }, { strict: 'false' }],
])
