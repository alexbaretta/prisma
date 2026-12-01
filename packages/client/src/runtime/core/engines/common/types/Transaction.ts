import { type IsolationLevel } from '@prisma-lossless/json-protocol'

export { type IsolationLevel }

/** Prisma Lossless fork: transaction access mode; `ReadWrite` when unset. */
export type AccessMode = 'ReadWrite' | 'ReadOnly'

export type Options = {
  /** Timeout for starting the transaction */
  maxWait?: number

  /** Timeout for the transaction body */
  timeout?: number

  /** Transaction isolation level */
  isolationLevel?: IsolationLevel

  /** Prisma Lossless fork: access mode (`ReadWrite` when unset) */
  accessMode?: AccessMode

  /** Prisma Lossless fork: deferrable; only with `Serializable` and `ReadOnly` */
  deferrable?: boolean

  /**
   * Used for nested interactive transactions. When provided, the engine may
   * re-use an existing open transaction instead of opening a new one.
   */
  newTxId?: string
}

/** Prisma Lossless fork: the options that only a transaction of their own can honour. */
export type ModeOptions = Pick<Options, 'accessMode' | 'deferrable'>

/**
 * Prisma Lossless fork: whether the options state an access mode or deferrability. A batch that
 * does runs in a transaction even where Prisma would otherwise run its query without one.
 */
export function statesTransactionMode(options: ModeOptions | undefined): boolean {
  return options?.accessMode !== undefined || options?.deferrable !== undefined
}

export type InteractiveTransactionInfo<Payload = unknown> = {
  /**
   * Transaction ID returned by the query engine.
   */
  id: string

  /**
   * Arbitrary payload the meaning of which depends on the `Engine` implementation.
   * It is currently not used in `LibraryEngine`.
   */
  payload: Payload
}

export type TransactionHeaders = {
  traceparent?: string
}
