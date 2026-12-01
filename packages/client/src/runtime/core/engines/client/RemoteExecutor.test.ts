import { noopTracingHelper } from '@prisma-lossless/client-engine-runtime'

import type { LogEmitter } from '../common/types/Events'
import { RemoteExecutor, type RemoteExecutorOptions } from './RemoteExecutor'

// Prisma Lossless fork (feature E): the remote service is stock Prisma, which would
// ignore access mode and deferrability, so they are refused before any request.

function createExecutor(fetchSpy: jest.Mock) {
  global.fetch = fetchSpy as unknown as typeof fetch
  const options: RemoteExecutorOptions = {
    clientVersion: '0.0.0-test',
    accelerateUrl: 'prisma://localhost:1234/?api_key=test',
    logEmitter: { emit: jest.fn(), on: jest.fn() } as unknown as LogEmitter,
    logLevel: 'error',
    logQueries: false,
    tracingHelper: noopTracingHelper as unknown as RemoteExecutorOptions['tracingHelper'],
  }
  return new RemoteExecutor(options)
}

describe('RemoteExecutor.startTransaction', () => {
  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
  })

  test.each([[{ accessMode: 'READ ONLY' as const }], [{ deferrable: true }], [{ accessMode: 'READ WRITE' as const }]])(
    'rejects %j without sending a request',
    async (mode) => {
      const fetchSpy = jest.fn()
      const executor = createExecutor(fetchSpy)

      await expect(executor.startTransaction({ maxWait: 1000, timeout: 1000, ...mode })).rejects.toThrow(
        'accessMode and deferrable are not supported with Accelerate (accelerateUrl); use a driver adapter',
      )
      expect(fetchSpy).not.toHaveBeenCalled()
    },
  )
})
