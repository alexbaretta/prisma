import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import packageJson from '../../package.json'
import {
  isSchemaEngineBinaryTarget,
  type ResolveModulePath,
  resolveSchemaEnginePath,
  SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET,
  SchemaEngineUnavailableError,
} from '../schemaEngine'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-engine-resolution-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** Simulates an installed platform package; `withBinary` controls whether it contains the binary. */
function installedPackage(packageName: string, withBinary: boolean): { resolve: ResolveModulePath; dir: string } {
  const dir = path.join(tmpDir, 'node_modules', packageName)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: packageName }))
  if (withBinary) {
    fs.writeFileSync(path.join(dir, 'schema-engine'), '')
  }
  const resolve: ResolveModulePath = (specifier) => {
    if (specifier !== `${packageName}/package.json`) {
      throw new Error(`Cannot find module '${specifier}'`)
    }
    return path.join(dir, 'package.json')
  }
  return { resolve, dir }
}

const notInstalled: ResolveModulePath = (specifier) => {
  throw new Error(`Cannot find module '${specifier}'`)
}

function captureError(run: () => unknown): SchemaEngineUnavailableError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaEngineUnavailableError)
    return error as SchemaEngineUnavailableError
  }
  throw new Error('expected SchemaEngineUnavailableError')
}

describe('SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET', () => {
  test('maps every supported binary target to its platform package', () => {
    expect(SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET).toEqual({
      'darwin-arm64': '@prisma-lossless/schema-engine-darwin-arm64',
      'debian-openssl-3.0.x': '@prisma-lossless/schema-engine-linux-x64-openssl-3.0.x',
      'rhel-openssl-3.0.x': '@prisma-lossless/schema-engine-linux-x64-openssl-3.0.x',
      'linux-arm64-openssl-3.0.x': '@prisma-lossless/schema-engine-linux-arm64-openssl-3.0.x',
    })
  })

  test('every platform package is an optional dependency pinned to one exact version, and nothing else is', () => {
    // Engine packages have their own version counter (decision U1), independent of this package's version.
    const packages = Array.from(new Set(Object.values(SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET))).sort()
    const optional: Record<string, string> = packageJson.optionalDependencies
    expect(Object.keys(optional).sort()).toEqual(packages)
    const versions = new Set(Object.values(optional))
    expect(versions.size).toBe(1)
    expect(Array.from(versions)[0]).toMatch(/^\d+\.\d+\.\d+-lossless\.\d+$/)
  })
})

describe('@prisma-lossless/engines manifest', () => {
  test('runs no install-time script, so installation downloads nothing', () => {
    const scripts: Record<string, string> = packageJson.scripts
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      expect(scripts[hook]).toBeUndefined()
    }
  })

  test('does not depend on the engine downloader', () => {
    expect(Object.keys(packageJson.dependencies)).not.toContain('@prisma-lossless/fetch-engine')
  })
})

describe('isSchemaEngineBinaryTarget', () => {
  test.each(['darwin-arm64', 'debian-openssl-3.0.x', 'rhel-openssl-3.0.x', 'linux-arm64-openssl-3.0.x'] as const)(
    'accepts %s',
    (binaryTarget) => {
      expect(isSchemaEngineBinaryTarget(binaryTarget)).toBe(true)
    },
  )

  test.each(['darwin', 'linux-musl-openssl-3.0.x', 'debian-openssl-1.1.x', 'windows', 'native'] as const)(
    'rejects %s',
    (binaryTarget) => {
      expect(isSchemaEngineBinaryTarget(binaryTarget)).toBe(false)
    },
  )
})

describe('resolveSchemaEnginePath', () => {
  test.each(Object.entries(SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET))(
    'resolves %s to the binary inside %s',
    (binaryTarget, packageName) => {
      const { resolve, dir } = installedPackage(packageName, true)

      expect(
        resolveSchemaEnginePath(binaryTarget as keyof typeof SCHEMA_ENGINE_PACKAGE_BY_BINARY_TARGET, resolve),
      ).toBe(path.join(dir, 'schema-engine'))
    },
  )

  test('fails for an unsupported binary target without looking for a package', () => {
    const error = captureError(() =>
      resolveSchemaEnginePath('linux-musl-openssl-3.0.x', () => {
        throw new Error('must not resolve')
      }),
    )

    expect(error.reason).toBe('unsupported-binary-target')
    expect(error.binaryTarget).toBe('linux-musl-openssl-3.0.x')
    expect(error.message).toContain('not available for this platform')
    expect(error.message).toContain('Detected Prisma binary target: linux-musl-openssl-3.0.x')
    expect(error.message).toContain(
      'Supported binary targets: darwin-arm64, debian-openssl-3.0.x, rhel-openssl-3.0.x, linux-arm64-openssl-3.0.x',
    )
    expect(error.message).toContain('PRISMA_SCHEMA_ENGINE_BINARY')
  })

  test('fails when the platform package is not installed, e.g. node_modules copied from another architecture', () => {
    const error = captureError(() => resolveSchemaEnginePath('linux-arm64-openssl-3.0.x', notInstalled))

    expect(error.reason).toBe('package-not-installed')
    expect(error.message).toContain(
      'The schema-engine package @prisma-lossless/schema-engine-linux-arm64-openssl-3.0.x is not installed',
    )
    expect(error.message).toContain('reinstall dependencies on this machine')
    expect(error.message).toContain('PRISMA_SCHEMA_ENGINE_BINARY')
  })

  test('fails when the installed platform package has no binary', () => {
    const { resolve, dir } = installedPackage('@prisma-lossless/schema-engine-darwin-arm64', false)

    const error = captureError(() => resolveSchemaEnginePath('darwin-arm64', resolve))

    expect(error.reason).toBe('binary-missing')
    expect(error.message).toContain(`is installed at ${dir} but does not contain schema-engine`)
  })

  test('resolves through module resolution by default', () => {
    // In this workspace only the package for the current machine can be installed; whichever
    // target is asked for, resolution either finds its package or reports it as not installed.
    try {
      expect(resolveSchemaEnginePath('darwin-arm64')).toMatch(/schema-engine-darwin-arm64[\\/]schema-engine$/)
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaEngineUnavailableError)
      expect((error as SchemaEngineUnavailableError).reason).toBe('package-not-installed')
    }
  })
})
