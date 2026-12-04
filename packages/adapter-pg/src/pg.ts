/* eslint-disable @typescript-eslint/require-await */

import type {
  ColumnType,
  ConnectionInfo,
  SqlDriverAdapter,
  SqlMigrationAwareDriverAdapterFactory,
  SqlQuery,
  SqlQueryable,
  SqlResultSet,
  Transaction,
  TransactionOptions,
  TransactionStartOptions,
} from '@prisma-lossless/driver-adapter-utils'
import { Debug, DriverAdapterError } from '@prisma-lossless/driver-adapter-utils'
// @ts-ignore: this is used to avoid the `Module '"<path>/node_modules/@types/pg/index"' has no default export.` error.
import pg from 'pg'

import { name as packageName } from '../package.json'
import { renderBeginStatement } from './begin'
import { FIRST_NORMAL_OBJECT_ID } from './constants'
import { customParsers, fieldToColumnType, mapArg, UnsupportedNativeDataType } from './conversion'
import { convertDriverError } from './errors'

const types = pg.types

const debug = Debug('prisma:driver-adapter:pg')

type StdClient = pg.Pool
type TransactionClient = pg.PoolClient

/**
 * Prisma Lossless fork (H-19): whether a pg client has lost its connection. pg emits `error` on a client
 * only when its connection fails, and then fails the client's queries with errors that carry no code
 * ("Connection terminated unexpectedly", "Client has encountered a connection error and is not
 * queryable"). The event is emitted before the pending query is failed, so `lost` is set by the time
 * the query's rejection is handled.
 */
class ConnectionLossWatch {
  #lost = false
  readonly #onError = () => {
    this.#lost = true
  }

  constructor(private readonly client: Pick<pg.PoolClient, 'on' | 'removeListener'>) {
    client.on('error', this.#onError)
  }

  get lost(): boolean {
    return this.#lost
  }

  stop(): void {
    this.client.removeListener('error', this.#onError)
  }
}

abstract class PgQueryable<ClientT extends StdClient | TransactionClient> implements SqlQueryable {
  readonly provider = 'postgres'
  readonly adapterName = packageName

  constructor(
    protected readonly client: ClientT,
    protected readonly pgOptions?: PrismaPgOptions,
  ) {}

  /**
   * Execute a query given as SQL, interpolating the given parameters.
   */
  async queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    const tag = '[js::query_raw]'
    debug(`${tag} %O`, query)

    const { fields, rows } = await this.performIO(query)

    const columnNames = fields.map((field) => field.name)
    let columnTypes: ColumnType[] = []

    try {
      columnTypes = fields.map((field) => fieldToColumnType(field.dataTypeID))
    } catch (e) {
      if (e instanceof UnsupportedNativeDataType) {
        throw new DriverAdapterError({
          kind: 'UnsupportedNativeDataType',
          type: e.type,
        })
      }
      throw e
    }

    const udtParser = this.pgOptions?.userDefinedTypeParser
    if (udtParser) {
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i]
        if (field.dataTypeID >= FIRST_NORMAL_OBJECT_ID && !Object.hasOwn(customParsers, field.dataTypeID)) {
          for (let j = 0; j < rows.length; j++) {
            rows[j][i] = await udtParser(field.dataTypeID, rows[j][i], this)
          }
        }
      }
    }

    return {
      columnNames,
      columnTypes,
      rows,
    }
  }

  /**
   * Execute a query given as SQL, interpolating the given parameters and
   * returning the number of affected rows.
   * Note: Queryable expects a u64, but napi.rs only supports u32.
   */
  async executeRaw(query: SqlQuery): Promise<number> {
    const tag = '[js::execute_raw]'
    debug(`${tag} %O`, query)

    // Note: `rowsAffected` can sometimes be null (e.g., when executing `"BEGIN"`)
    return (await this.performIO(query)).rowCount ?? 0
  }

  /**
   * Run a query against the database, returning the result set.
   * Should the query fail due to a connection error, the connection is
   * marked as unhealthy.
   */
  private async performIO(query: SqlQuery): Promise<pg.QueryArrayResult<any>> {
    const { sql, args } = query
    const values = args.map((arg, i) => mapArg(arg, query.argTypes[i]))

    return this.runQuery({
      name: this.pgOptions?.statementNameGenerator?.(query),
      text: sql,
      values,
      rowMode: 'array',
      types: {
        getTypeParser: (oid: number, format?) => {
          if (format === 'text' && customParsers[oid]) {
            return customParsers[oid]
          }

          return types.getTypeParser(oid, format)
        },
      },
    })
  }

  /**
   * Prisma Lossless fork (H-19): runs one query on a client watched for connection loss, converting
   * its failure with `onError`.
   */
  protected abstract runQuery(config: pg.QueryArrayConfig): Promise<pg.QueryArrayResult<any>>

  /**
   * Converts a failure to a DriverAdapterError. `connectionLost` (H-19) tells whether the client the
   * failure came from had lost its connection.
   */
  protected onError(error: unknown, connectionLost = false): never {
    debug('Error in performIO: %O', error)
    throw new DriverAdapterError(convertDriverError(error, connectionLost))
  }
}

class PgTransaction extends PgQueryable<TransactionClient> implements Transaction {
  constructor(
    client: pg.PoolClient,
    readonly options: TransactionOptions,
    readonly pgOptions: PrismaPgOptions | undefined,
    readonly cleanup: () => void,
    private readonly connectionLoss: ConnectionLossWatch,
  ) {
    super(client, pgOptions)
  }

  protected async runQuery(config: pg.QueryArrayConfig): Promise<pg.QueryArrayResult<any>> {
    try {
      return await this.client.query(config)
    } catch (error) {
      this.onError(error, this.connectionLoss.lost)
    }
  }

  async commit(): Promise<void> {
    debug(`[js::commit]`)

    this.cleanup()
    this.client.release()
  }

  async rollback(): Promise<void> {
    debug(`[js::rollback]`)

    this.cleanup()
    this.client.release()
  }

  async createSavepoint(name: string): Promise<void> {
    await this.executeRaw({ sql: `SAVEPOINT ${name}`, args: [], argTypes: [] })
  }

  async rollbackToSavepoint(name: string): Promise<void> {
    await this.executeRaw({ sql: `ROLLBACK TO SAVEPOINT ${name}`, args: [], argTypes: [] })
  }

  async releaseSavepoint(name: string): Promise<void> {
    await this.executeRaw({ sql: `RELEASE SAVEPOINT ${name}`, args: [], argTypes: [] })
  }
}

export type PrismaPgOptions = {
  /** The name of the schema to use in generated queries */
  schema?: string
  /**
   * Whether to call `pool.end()` on an externally provided pool when the adapter is disposed.
   * Defaults to `false`.
   */
  disposeExternalPool?: boolean
  /** Callback attached to the pool's 'error' events. */
  onPoolError?: (err: Error) => void
  /** Callback attached to connection's 'error' events. */
  onConnectionError?: (err: Error) => void
  /**
   * Optional parser for user-defined types. Called with the type's OID, the value to parse, and
   * a queryable for performing additional queries if necessary.
   */
  userDefinedTypeParser?: UserDefinedTypeParser
  /**
   * Optional function to generate names for prepared statements. The generated strings are passed
   * as the `name` property in the query to `pg.Client#query()`, which uses them to cache the
   * underlying statements. If not provided, prepared statements are not cached.
   */
  statementNameGenerator?: StatementNameGenerator
}

export type UserDefinedTypeParser = (oid: number, value: unknown, adapter: SqlQueryable) => Promise<unknown>
export type StatementNameGenerator = (query: SqlQuery) => string

export class PrismaPgAdapter extends PgQueryable<StdClient> implements SqlDriverAdapter {
  constructor(
    client: StdClient,
    protected readonly pgOptions?: PrismaPgOptions,
    private readonly release?: () => Promise<void>,
  ) {
    super(client)
  }

  async startTransaction(startOptions?: TransactionStartOptions): Promise<Transaction> {
    const options: TransactionOptions = {
      usePhantomQuery: false,
    }

    const tag = '[js::startTransaction]'
    debug('%s options: %O', tag, options)

    const conn = await this.client.connect().catch((error) => this.onError(error))
    const onError = (err: Error) => {
      debug(`Error from pool connection: ${err.message} %O`, err)
      this.pgOptions?.onConnectionError?.(err)
    }
    conn.on('error', onError)
    const connectionLoss = new ConnectionLossWatch(conn)

    const cleanup = () => {
      conn.removeListener('error', onError)
      connectionLoss.stop()
    }

    try {
      const tx = new PgTransaction(conn, options, this.pgOptions, cleanup, connectionLoss)
      // One statement carries the whole transaction mode: no separate SET TRANSACTION.
      await tx.executeRaw({ sql: renderBeginStatement(startOptions), args: [], argTypes: [] })
      return tx
    } catch (error) {
      cleanup()
      conn.release(error)
      this.onError(error)
    }
  }

  async executeScript(script: string): Promise<void> {
    // FIXME: there's no guarantee that the semicolon is between statements
    // and not inside one.
    const statements = script
      .split(';')
      .map((stmt) => stmt.trim())
      .filter((stmt) => stmt.length > 0)

    for (const stmt of statements) {
      await this.runQuery({ text: stmt, rowMode: 'array' })
    }
  }

  /**
   * Prisma Lossless fork (H-19): checks a client out of the pool for one query, as `pool.query` does,
   * so that the query's failure can be attributed to a lost connection. As with `pool.query`, a
   * failed query's client is released with the error, which makes the pool discard it.
   */
  protected async runQuery(config: pg.QueryArrayConfig): Promise<pg.QueryArrayResult<any>> {
    const conn = await this.client.connect().catch((error) => this.onError(error))
    const connectionLoss = new ConnectionLossWatch(conn)
    try {
      const result = await conn.query(config)
      conn.release()
      return result
    } catch (error) {
      conn.release(error instanceof Error ? error : true)
      this.onError(error, connectionLoss.lost)
    } finally {
      connectionLoss.stop()
    }
  }

  getConnectionInfo(): ConnectionInfo {
    return {
      schemaName: this.pgOptions?.schema,
      supportsRelationJoins: true,
    }
  }

  async dispose(): Promise<void> {
    return this.release?.()
  }

  underlyingDriver(): pg.Pool {
    return this.client
  }
}

export class PrismaPgAdapterFactory implements SqlMigrationAwareDriverAdapterFactory {
  readonly provider = 'postgres'
  readonly adapterName = packageName
  private readonly config: pg.PoolConfig
  private externalPool: pg.Pool | null

  constructor(
    poolOrConfig: pg.Pool | pg.PoolConfig | string,
    private readonly options?: PrismaPgOptions,
  ) {
    if (poolOrConfig instanceof pg.Pool) {
      this.externalPool = poolOrConfig
      this.config = poolOrConfig.options
    } else if (typeof poolOrConfig === 'string') {
      this.externalPool = null
      this.config = { connectionString: poolOrConfig }
    } else {
      this.externalPool = null
      this.config = poolOrConfig
    }
  }

  async connect(): Promise<PrismaPgAdapter> {
    const client = this.externalPool ?? new pg.Pool(this.config)

    const onIdleClientError = (err: Error) => {
      debug(`Error from idle pool client: ${err.message} %O`, err)
      this.options?.onPoolError?.(err)
    }
    client.on('error', onIdleClientError)

    return new PrismaPgAdapter(client, this.options, async () => {
      if (this.externalPool) {
        if (this.options?.disposeExternalPool) {
          await this.externalPool.end()
          this.externalPool = null
        } else {
          this.externalPool.removeListener('error', onIdleClientError)
        }
      } else {
        await client.end()
      }
    })
  }

  async connectToShadowDb(): Promise<PrismaPgAdapter> {
    const conn = await this.connect()
    const database = `prisma_migrate_shadow_db_${globalThis.crypto.randomUUID()}`
    await conn.executeScript(`CREATE DATABASE "${database}"`)

    const client = new pg.Pool({ ...this.config, database })
    return new PrismaPgAdapter(client, undefined, async () => {
      await conn.executeScript(`DROP DATABASE "${database}"`)
      await client.end()
    })
  }
}
