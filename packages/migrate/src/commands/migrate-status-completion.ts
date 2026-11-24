import type { CommandCompletion } from '@prisma-lossless/internals'
import { completionConfigPaths, completionSchemaPaths } from '@prisma-lossless/internals'

export const migrateStatusCompletion: CommandCompletion = {
  name: 'migrate status',
  description: 'Check the status of your database migrations',
  options: [
    { name: 'help', alias: 'h', description: 'Display this help message' },
    { name: 'schema', description: 'Custom path to your Prisma schema', values: completionSchemaPaths },
    { name: 'config', description: 'Custom path to your Prisma config file', values: completionConfigPaths },
  ],
}
