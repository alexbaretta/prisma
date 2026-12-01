import { DriverAdapterError } from './error'
import type { TransactionStartOptions } from './types'

/**
 * Prisma Lossless fork: the parts of `options` beyond the isolation level that
 * change the transaction, in SQL spelling (`READ ONLY`, `DEFERRABLE`).
 * `READ WRITE` and `deferrable: false` are the defaults and are not listed.
 */
export function nonDefaultTransactionModeParts(options: TransactionStartOptions | undefined): string[] {
  const parts: string[] = []
  if (options?.accessMode === 'READ ONLY') parts.push('READ ONLY')
  if (options?.deferrable === true) parts.push('DEFERRABLE')
  return parts
}

/**
 * Prisma Lossless fork: for adapters that support only an isolation level.
 * Throws an `UnsupportedTransactionMode` driver adapter error if `options`
 * asks for a read-only or deferrable transaction, so it is never ignored.
 */
export function assertIsolationLevelOnlyTransactionMode(options: TransactionStartOptions | undefined): void {
  const parts = nonDefaultTransactionModeParts(options)
  if (parts.length > 0) {
    throw new DriverAdapterError({ kind: 'UnsupportedTransactionMode', mode: parts.join(' ') })
  }
}
