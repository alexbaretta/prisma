import { EventEmitter } from 'node:events'

import { getLogs } from '@prisma-lossless/debug'
import { DriverAdapterError, type SqlQuery } from '@prisma-lossless/driver-adapter-utils'
import pg, { DatabaseError } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { PrismaPgAdapterFactory } from '../pg'

/** A pg client double: an EventEmitter with mocked `query` and `release`. */
class FakeClient extends EventEmitter {
  query = vi.fn()
  release = vi.fn()

  /** The next query fails as pg fails it on a lost connection: `error` is emitted, then the query rejects. */
  loseConnectionOnNextQuery(error: Error): void {
    this.query.mockImplementationOnce(() => {
      this.emit('error', error)
      return Promise.reject(error)
    })
  }
}

async function adapterWithClient(client: FakeClient) {
  const factory = new PrismaPgAdapterFactory('postgresql://test:test@localhost/test')
  const adapter = await factory.connect()
  adapter['client'].connect = vi.fn().mockResolvedValue(client)
  return adapter
}

const selectOne: SqlQuery = { sql: 'SELECT 1', args: [], argTypes: [] }

// Prisma Lossless fork (H-19): pg's uncoded connection-loss errors map to ConnectionClosed.
describe('connection loss', () => {
  it('maps a pool query that fails on a lost connection to ConnectionClosed and discards the client', async () => {
    const client = new FakeClient()
    const terminated = new Error('Connection terminated unexpectedly')
    client.loseConnectionOnNextQuery(terminated)
    const adapter = await adapterWithClient(client)

    const failure = await adapter.queryRaw(selectOne).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(DriverAdapterError)
    expect((failure as DriverAdapterError).cause).toEqual({ kind: 'ConnectionClosed' })
    expect(client.release).toHaveBeenCalledWith(terminated)
    expect(client.listenerCount('error')).toBe(0)

    await adapter.dispose()
  })

  it('rethrows an uncoded pool query error when the connection is intact, still discarding the client', async () => {
    const client = new FakeClient()
    const failure = new Error('not a connection problem')
    client.query.mockRejectedValueOnce(failure)
    const adapter = await adapterWithClient(client)

    await expect(adapter.queryRaw(selectOne)).rejects.toBe(failure)
    expect(client.release).toHaveBeenCalledWith(failure)
    expect(client.listenerCount('error')).toBe(0)

    await adapter.dispose()
  })

  it('returns the client to the pool after a successful query', async () => {
    const client = new FakeClient()
    client.query.mockResolvedValueOnce({ rows: [[1]], fields: [{ name: 'one', dataTypeID: 23 }], rowCount: 1 })
    const adapter = await adapterWithClient(client)

    await expect(adapter.queryRaw(selectOne)).resolves.toMatchObject({ columnNames: ['one'], rows: [[1]] })
    expect(client.release).toHaveBeenCalledWith()
    expect(client.listenerCount('error')).toBe(0)

    await adapter.dispose()
  })

  it('maps executeScript statements that fail on a lost connection to ConnectionClosed', async () => {
    const client = new FakeClient()
    client.loseConnectionOnNextQuery(new Error('Connection terminated unexpectedly'))
    const adapter = await adapterWithClient(client)

    const failure = await adapter.executeScript('SELECT 1').catch((error: unknown) => error)
    expect((failure as DriverAdapterError).cause).toEqual({ kind: 'ConnectionClosed' })

    await adapter.dispose()
  })

  it('maps every later query of a transaction whose connection was lost to ConnectionClosed', async () => {
    const client = new FakeClient()
    client.query.mockResolvedValueOnce({ rows: [], fields: [], rowCount: 0 }) // BEGIN
    client.loseConnectionOnNextQuery(new Error('Connection terminated unexpectedly'))
    client.query.mockRejectedValueOnce(new Error('Client has encountered a connection error and is not queryable'))
    const onConnectionError = vi.fn()
    const factory = new PrismaPgAdapterFactory('postgresql://test:test@localhost/test', { onConnectionError })
    const adapter = await factory.connect()
    adapter['client'].connect = vi.fn().mockResolvedValue(client)

    const transaction = await adapter.startTransaction()
    for (let i = 0; i < 2; i++) {
      const failure = await transaction.queryRaw(selectOne).catch((error: unknown) => error)
      expect((failure as DriverAdapterError).cause).toEqual({ kind: 'ConnectionClosed' })
    }
    expect(onConnectionError).toHaveBeenCalledTimes(1)

    await transaction.rollback()
    expect(client.listenerCount('error')).toBe(0)

    await adapter.dispose()
  })

  it('rethrows an uncoded transaction query error when the connection is intact', async () => {
    const client = new FakeClient()
    client.query.mockResolvedValueOnce({ rows: [], fields: [], rowCount: 0 }) // BEGIN
    const failure = new Error('not a connection problem')
    client.query.mockRejectedValueOnce(failure)
    const adapter = await adapterWithClient(client)

    const transaction = await adapter.startTransaction()
    await expect(transaction.queryRaw(selectOne)).rejects.toBe(failure)

    await transaction.rollback()
    await adapter.dispose()
  })
})

describe('PrismaPgAdapterFactory', () => {
  it('should subscribe to pool error events', async () => {
    const config: pg.PoolConfig = { user: 'test', password: 'test', database: 'test', port: 5432, host: 'localhost' }
    const factory = new PrismaPgAdapterFactory(config)
    const adapter = await factory.connect()

    const shutdownError = new DatabaseError('terminating connection due to administrator command', 116, 'error')
    shutdownError.severity = 'FATAL'
    shutdownError.code = '57P01'
    shutdownError.routine = 'ProcessInterrupts'
    shutdownError.line = '3197'
    shutdownError.file = 'postgres.c'

    adapter['client'].emit('error', shutdownError)
    await adapter.dispose()
    const debug = getLogs()
    expect(debug).toContain('terminating connection due to administrator command')
  })

  it('should call onPoolError when supplied', async () => {
    const config: pg.PoolConfig = { user: 'test', password: 'test', database: 'test', port: 5432, host: 'localhost' }
    const onPoolError = vi.fn()
    const factory = new PrismaPgAdapterFactory(config, { onPoolError })
    const adapter = await factory.connect()
    const error = new Error('Pool error')
    adapter['client'].emit('error', error)
    expect(onPoolError).toHaveBeenCalledWith(error)
    await adapter.dispose()
  })

  it('should accept a connection string URL', async () => {
    const connectionString = 'postgresql://test:test@localhost:5432/test'
    const factory = new PrismaPgAdapterFactory(connectionString)

    expect((factory as any).config).toEqual({ connectionString })

    const adapter = await factory.connect()
    expect(adapter.underlyingDriver().options.connectionString).toBe(connectionString)
    await adapter.dispose()
  })

  it('should add and remove error event listener when using an external Pool', async () => {
    const pool = new pg.Pool({ user: 'test', password: 'test', database: 'test', port: 5432, host: 'localhost' })
    pool.on('error', () => {})
    const factory = new PrismaPgAdapterFactory(pool)
    const adapter = await factory.connect()
    expect(adapter).toBeDefined()
    expect(adapter.adapterName).toBeDefined()
    expect(pool.listenerCount('error')).toEqual(2)
    await adapter.dispose()
    expect(pool.listenerCount('error')).toEqual(1)
    await pool.end()
  })

  it('should remove connection error listener after transaction commit', async () => {
    const config: pg.PoolConfig = { user: 'test', password: 'test', database: 'test', port: 5432, host: 'localhost' }
    const factory = new PrismaPgAdapterFactory(config)
    const adapter = await factory.connect()

    const mockConnection = {
      on: vi.fn(),
      removeListener: vi.fn(),
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      release: vi.fn(),
      listenerCount: vi.fn().mockReturnValue(1),
    }

    adapter['client'].connect = vi.fn().mockResolvedValue(mockConnection)

    const transaction = await adapter.startTransaction()
    expect(mockConnection.listenerCount('error')).toEqual(1)

    mockConnection.listenerCount.mockReturnValue(0)
    await transaction.commit()
    expect(mockConnection.removeListener).toHaveBeenCalledWith('error', expect.any(Function))
    expect(mockConnection.listenerCount('error')).toEqual(0)

    await adapter.dispose()
  })

  it('should remove connection error listener after transaction rollback', async () => {
    const config: pg.PoolConfig = { user: 'test', password: 'test', database: 'test', port: 5432, host: 'localhost' }
    const factory = new PrismaPgAdapterFactory(config)
    const adapter = await factory.connect()

    const mockConnection = {
      on: vi.fn(),
      removeListener: vi.fn(),
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      release: vi.fn(),
      listenerCount: vi.fn().mockReturnValue(1),
    }

    adapter['client'].connect = vi.fn().mockResolvedValue(mockConnection)

    const transaction = await adapter.startTransaction()
    expect(mockConnection.listenerCount('error')).toEqual(1)

    mockConnection.listenerCount.mockReturnValue(0)
    await transaction.rollback()
    expect(mockConnection.removeListener).toHaveBeenCalledWith('error', expect.any(Function))
    expect(mockConnection.listenerCount('error')).toEqual(0)

    await adapter.dispose()
  })

  it('should pass generated name when statement name generator is provided', async () => {
    const mockGenerator = vi.fn(() => 'test-name')
    const factory = new PrismaPgAdapterFactory('postgresql://test:test@localhost/test', {
      statementNameGenerator: mockGenerator,
    })
    const adapter = await factory.connect()

    const mockQuery = vi.fn().mockResolvedValue({
      rows: [],
      fields: [],
      rowCount: 0,
    })
    adapter['client'].connect = vi.fn().mockResolvedValue(Object.assign(new FakeClient(), { query: mockQuery }))

    const query: SqlQuery = { sql: 'SELECT 1', args: [], argTypes: [] }
    await adapter.queryRaw(query)

    expect(mockGenerator).toHaveBeenCalledWith(query)
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({ name: 'test-name' }))

    await adapter.dispose()
  })

  it('should not pass name when statement name generator is not provided', async () => {
    const factory = new PrismaPgAdapterFactory('postgresql://test:test@localhost/test')
    const adapter = await factory.connect()

    const mockQuery = vi.fn().mockResolvedValue({
      rows: [],
      fields: [],
      rowCount: 0,
    })
    adapter['client'].connect = vi.fn().mockResolvedValue(Object.assign(new FakeClient(), { query: mockQuery }))

    const query: SqlQuery = { sql: 'SELECT 1', args: [], argTypes: [] }
    await adapter.queryRaw(query)

    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({ name: undefined }))

    await adapter.dispose()
  })
})
