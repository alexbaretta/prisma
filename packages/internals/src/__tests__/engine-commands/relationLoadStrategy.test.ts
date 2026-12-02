import { describe, expect, test } from 'vitest'

import { getConfig, validate } from '../..'
import type { MultipleSchemas } from '../../utils/schemaFileInput'

// Prisma Lossless fork (feature G): `relationLoadStrategy` and `strictRelationLoadStrategy` in the
// client generator block are validated by the schema parser, so `prisma validate` and `generate`
// reject invalid settings before any client runs.

const schema = (settings: string): MultipleSchemas => [
  [
    'schema.prisma',
    `
generator client {
  provider = "prisma-client"
${settings}
}

datasource db {
  provider = "postgresql"
}

model User {
  id Int @id
}
`,
  ],
]

describe('relation load strategy settings', () => {
  test('valid settings pass and stay in the generator config', async () => {
    const schemas = schema(`  previewFeatures = ["relationJoins"]
  relationLoadStrategy = "query"
  strictRelationLoadStrategy = true`)

    expect(() => validate({ schemas })).not.toThrow()
    const config = await getConfig({ datamodel: schemas })
    expect(config.generators[0].config).toMatchObject({
      relationLoadStrategy: 'query',
      strictRelationLoadStrategy: 'true',
    })
  })

  test('an unknown strategy is a validation error', () => {
    const schemas = schema(`  previewFeatures = ["relationJoins"]
  relationLoadStrategy = "lateral"`)
    expect(() => validate({ schemas })).toThrow('`relationLoadStrategy` must be "query" or "join".')
  })

  test('the settings require the relationJoins preview feature', () => {
    expect(() => validate({ schemas: schema('  relationLoadStrategy = "query"') })).toThrow(
      '`relationLoadStrategy` requires the "relationJoins" preview feature in the same generator block.',
    )
    expect(() => validate({ schemas: schema('  strictRelationLoadStrategy = true') })).toThrow(
      '`strictRelationLoadStrategy` requires the "relationJoins" preview feature in the same generator block.',
    )
  })
})
