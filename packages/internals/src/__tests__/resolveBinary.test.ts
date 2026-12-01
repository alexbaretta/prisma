import { resolveSchemaEnginePath, SchemaEngineUnavailableError } from '@prisma-lossless/engines'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { BinaryType, resolveBinary } from '../resolveBinary'

vi.mock('@prisma-lossless/engines', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisma-lossless/engines')>()
  return { ...actual, resolveSchemaEnginePath: vi.fn() }
})

vi.mock('@prisma-lossless/get-platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisma-lossless/get-platform')>()
  return { ...actual, getBinaryTargetForCurrentPlatform: vi.fn(() => Promise.resolve('debian-openssl-3.0.x')) }
})

const ENV_VAR = 'PRISMA_SCHEMA_ENGINE_BINARY'

let tmpDir: string
let savedEnv: string | undefined

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-binary-'))
  savedEnv = process.env[ENV_VAR]
  delete process.env[ENV_VAR]
  vi.mocked(resolveSchemaEnginePath).mockReset()
})

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env[ENV_VAR]
  } else {
    process.env[ENV_VAR] = savedEnv
  }
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function touch(name: string): string {
  const file = path.join(tmpDir, name)
  fs.writeFileSync(file, '')
  return file
}

describe('resolveBinary(schema-engine)', () => {
  test('uses an existing proposed path first', async () => {
    const proposed = touch('proposed-schema-engine')
    process.env[ENV_VAR] = touch('env-schema-engine')

    await expect(resolveBinary(BinaryType.SchemaEngineBinary, proposed)).resolves.toBe(proposed)
    expect(resolveSchemaEnginePath).not.toHaveBeenCalled()
  })

  test('PRISMA_SCHEMA_ENGINE_BINARY wins over the platform package', async () => {
    const fromEnv = touch('env-schema-engine')
    process.env[ENV_VAR] = fromEnv

    await expect(resolveBinary(BinaryType.SchemaEngineBinary)).resolves.toBe(fromEnv)
    expect(resolveSchemaEnginePath).not.toHaveBeenCalled()
  })

  test('PRISMA_SCHEMA_ENGINE_BINARY pointing at a missing file fails instead of falling back', async () => {
    process.env[ENV_VAR] = path.join(tmpDir, 'missing')

    await expect(resolveBinary(BinaryType.SchemaEngineBinary)).rejects.toThrow(ENV_VAR)
    expect(resolveSchemaEnginePath).not.toHaveBeenCalled()
  })

  test('otherwise resolves the platform package for the current binary target', async () => {
    const fromPackage = touch('schema-engine')
    vi.mocked(resolveSchemaEnginePath).mockReturnValue(fromPackage)

    await expect(resolveBinary(BinaryType.SchemaEngineBinary)).resolves.toBe(fromPackage)
    expect(resolveSchemaEnginePath).toHaveBeenCalledWith('debian-openssl-3.0.x')
  })

  test('propagates an unavailable platform package instead of searching other locations', async () => {
    const unavailable = new SchemaEngineUnavailableError('package-not-installed', 'debian-openssl-3.0.x', 'missing')
    vi.mocked(resolveSchemaEnginePath).mockImplementation(() => {
      throw unavailable
    })

    await expect(resolveBinary(BinaryType.SchemaEngineBinary)).rejects.toBe(unavailable)
    expect(resolveSchemaEnginePath).toHaveBeenCalledTimes(1)
  })
})
