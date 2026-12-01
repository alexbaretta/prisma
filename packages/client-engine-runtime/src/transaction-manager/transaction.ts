import type { IsolationLevel, TransactionAccessMode } from '@prisma-lossless/driver-adapter-utils'

export type Options = {
  /// Timeout for starting the transaction [ms]
  maxWait?: number

  /// Timeout for the transaction body [ms]
  timeout?: number

  /// Transaction isolation level
  isolationLevel?: IsolationLevel

  /// Access mode; `READ WRITE` when unset (Prisma Lossless fork)
  accessMode?: TransactionAccessMode

  /// Deferrable; allowed only with `SERIALIZABLE` and `READ ONLY` (Prisma Lossless fork)
  deferrable?: boolean
  newTxId?: string
}

export type TransactionInfo = {
  id: string
}
