import type { TransactionStartOptions } from '@prisma-lossless/driver-adapter-utils'

/**
 * Prisma Lossless fork: the single statement that starts a transaction with
 * the requested mode, e.g. `BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY
 * DEFERRABLE`. Without options it is plain `BEGIN`. The parts follow
 * PostgreSQL's order: isolation level, access mode, deferrability.
 */
export function renderBeginStatement(options?: TransactionStartOptions): string {
  const parts = ['BEGIN']
  if (options?.isolationLevel) parts.push(`ISOLATION LEVEL ${options.isolationLevel}`)
  if (options?.accessMode) parts.push(options.accessMode)
  if (options?.deferrable) parts.push('DEFERRABLE')
  return parts.join(' ')
}
