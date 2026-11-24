import type { CommandCompletion } from '@prisma-lossless/internals'
import { completionConfigPaths, completionSchemaPaths } from '@prisma-lossless/internals'

export const validateCompletion: CommandCompletion = {
  name: 'validate',
  description: 'Validate your Prisma schema',
  options: [
    { name: 'help', alias: 'h', description: 'Display this help message' },
    { name: 'schema', description: 'Custom path to your Prisma schema', values: completionSchemaPaths },
    { name: 'config', description: 'Custom path to your Prisma config file', values: completionConfigPaths },
  ],
}
