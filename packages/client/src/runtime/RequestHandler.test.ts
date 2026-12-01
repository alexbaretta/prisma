import type { Engine } from './core/engines/common/Engine'
import { MergedExtensionsList } from './core/extensions/MergedExtensionsList'
import type { PrismaPromiseBatchTransaction, PrismaPromiseTransaction } from './core/request/PrismaPromise'
import { disabledTracingHelper } from './core/tracing/TracingHelper'
import type { Client } from './getPrismaClient'
import { RequestHandler, type RequestParams } from './RequestHandler'

// Prisma Lossless fork (feature E): a batch transaction of one query still opens its transaction
// when it states an access mode or deferrability, so the mode is honoured and validated.

type BatchModeOptions = Pick<PrismaPromiseBatchTransaction, 'isolationLevel' | 'accessMode' | 'deferrable'>

const RESULT = { data: { findMany: [] } }

function createHandler() {
  const request = jest.fn<ReturnType<Engine['request']>, Parameters<Engine['request']>>(() => Promise.resolve(RESULT))
  const requestBatch = jest.fn<ReturnType<Engine['requestBatch']>, Parameters<Engine['requestBatch']>>((queries) =>
    Promise.resolve(queries.map(() => RESULT)),
  )
  // RequestHandler reads only these members of the client; the rest of Client is irrelevant here.
  const client = {
    _engine: { request, requestBatch },
    _tracingHelper: disabledTracingHelper,
    _errorFormat: 'colorless',
    _clientVersion: '0.0.0-test',
  } as unknown as Client
  return { handler: new RequestHandler(client), request, requestBatch }
}

function batchTransaction(options: BatchModeOptions): PrismaPromiseBatchTransaction {
  return { kind: 'batch', id: 1, index: 0, lock: Promise.resolve(), ...options }
}

function findMany(transaction?: PrismaPromiseTransaction): RequestParams {
  return {
    modelName: 'Item',
    action: 'findMany',
    protocolQuery: { modelName: 'Item', action: 'findMany', query: { selection: { $scalars: true } } },
    dataPath: [],
    clientMethod: 'item.findMany',
    transaction,
    extensions: MergedExtensionsList.empty(),
  }
}

describe('RequestHandler: one-query batch transaction', () => {
  test.each<[string, BatchModeOptions]>([
    ['an access mode', { isolationLevel: 'Serializable', accessMode: 'ReadOnly' }],
    ['deferrability', { isolationLevel: 'Serializable', accessMode: 'ReadOnly', deferrable: true }],
    ['an invalid deferrable combination', { accessMode: 'ReadWrite', deferrable: true }],
    ['only an access mode', { accessMode: 'ReadWrite' }],
  ])('with %s goes through requestBatch with its options', async (_, options) => {
    const { handler, request, requestBatch } = createHandler()
    const params = findMany(batchTransaction(options))

    await handler.request(params)

    expect(request).not.toHaveBeenCalled()
    expect(requestBatch).toHaveBeenCalledTimes(1)
    expect(requestBatch.mock.calls[0][0]).toEqual([params.protocolQuery])
    expect(requestBatch.mock.calls[0][1].transaction).toEqual({
      kind: 'batch',
      options: { ...options, maxWait: undefined, timeout: undefined },
    })
  })

  test('rejects with the error the batch reports for the query', async () => {
    const { handler, requestBatch } = createHandler()
    requestBatch.mockResolvedValueOnce([new Error('cannot execute INSERT in a read-only transaction')])

    await expect(
      handler.request(findMany(batchTransaction({ isolationLevel: 'Serializable', accessMode: 'ReadOnly' }))),
    ).rejects.toThrow('cannot execute INSERT in a read-only transaction')
  })

  test('rejects when the batch transaction cannot start', async () => {
    const { handler, requestBatch } = createHandler()
    requestBatch.mockRejectedValueOnce(new Error('Invalid transaction mode'))

    await expect(handler.request(findMany(batchTransaction({ deferrable: true })))).rejects.toThrow(
      'Invalid transaction mode',
    )
  })

  test.each<[string, PrismaPromiseTransaction | undefined]>([
    ['no transaction', undefined],
    ['a batch transaction without options', batchTransaction({})],
    ['a batch transaction with only an isolation level', batchTransaction({ isolationLevel: 'Serializable' })],
  ])('with %s still goes through request, as upstream does', async (_, transaction) => {
    const { handler, request, requestBatch } = createHandler()

    await handler.request(findMany(transaction))

    expect(requestBatch).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
  })
})
