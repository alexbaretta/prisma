import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

const repoRoot = path.resolve(__dirname, '..')
const packagesDir = path.join(repoRoot, 'packages')

/**
 * Engine artifacts the fork builds from alexbaretta/prisma-engines and
 * publishes itself. No workspace package may consume the stock builds.
 */
const FORK_ENGINE_PACKAGES = {
  '@prisma/query-compiler-wasm': '@prisma-lossless/query-compiler-wasm',
  '@prisma/prisma-schema-wasm': '@prisma-lossless/prisma-schema-wasm',
} as const

type StockEnginePackageName = keyof typeof FORK_ENGINE_PACKAGES

const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

type PackageManifest = {
  name: string
} & Partial<Record<(typeof DEPENDENCY_SECTIONS)[number], Record<string, string>>>

/** Directories, relative to a workspace package, whose files are build or runtime inputs. */
const SOURCE_DIRS = ['src', 'helpers'] as const

const SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]s|tsx)$/

const STOCK_ENGINE_PACKAGE_NAMES = Object.keys(FORK_ENGINE_PACKAGES) as StockEnginePackageName[]

/** Returns every stock engine package specifier in `text`, in order of appearance. */
function findStockEngineSpecifiers(text: string): StockEnginePackageName[] {
  return Array.from(text.matchAll(/@prisma\/(?:query-compiler-wasm|prisma-schema-wasm)(?![a-z0-9-])/g)).map(
    (match) => match[0] as StockEnginePackageName,
  )
}

function readWorkspaceManifests(): { dir: string; manifest: PackageManifest }[] {
  return fs
    .readdirSync(packagesDir)
    .map((entry) => path.join(packagesDir, entry))
    .filter((dir) => fs.existsSync(path.join(dir, 'package.json')))
    .map((dir) => ({
      dir,
      manifest: JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')) as PackageManifest,
    }))
}

function listSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return []
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : listSourceFiles(entryPath)
    }
    return SOURCE_FILE_PATTERN.test(entry.name) ? [entryPath] : []
  })
}

describe('findStockEngineSpecifiers', () => {
  test('reports stock engine specifiers, including subpaths', () => {
    expect(
      findStockEngineSpecifiers(
        `import x from '@prisma/prisma-schema-wasm'; require.resolve('@prisma/query-compiler-wasm/sqlite/x.wasm')`,
      ),
    ).toEqual(['@prisma/prisma-schema-wasm', '@prisma/query-compiler-wasm'])
  })

  test('ignores fork specifiers, other stock packages and longer names', () => {
    expect(
      findStockEngineSpecifiers(
        `"@prisma-lossless/prisma-schema-wasm" "@prisma/schema-engine-wasm" "@prisma/query-compiler-wasm-extra"`,
      ),
    ).toEqual([])
  })
})

describe('fork engine packages', () => {
  const workspace = readWorkspaceManifests()

  test('no workspace manifest depends on a stock engine package', () => {
    const offenders = workspace.flatMap(({ manifest }) =>
      DEPENDENCY_SECTIONS.flatMap((section) =>
        Object.keys(manifest[section] ?? {})
          .filter((dependency) => STOCK_ENGINE_PACKAGE_NAMES.includes(dependency as StockEnginePackageName))
          .map((dependency) => `${manifest.name} ${section} ${dependency}`),
      ),
    )

    expect(offenders).toEqual([])
  })

  test('no workspace source or build helper resolves a stock engine package', () => {
    const offenders = workspace.flatMap(({ dir }) =>
      SOURCE_DIRS.flatMap((sourceDir) => listSourceFiles(path.join(dir, sourceDir)))
        .map((file) => ({
          file: path.relative(repoRoot, file),
          specifiers: findStockEngineSpecifiers(fs.readFileSync(file, 'utf-8')),
        }))
        .filter(({ specifiers }) => specifiers.length > 0),
    )

    expect(offenders).toEqual([])
  })

  test.each(Object.values(FORK_ENGINE_PACKAGES))('every consumer pins the same version of %s', (forkName) => {
    const specifiers = new Set(
      workspace.flatMap(({ manifest }) =>
        DEPENDENCY_SECTIONS.map((section) => manifest[section]?.[forkName]).filter(
          (specifier): specifier is string => specifier !== undefined,
        ),
      ),
    )

    expect(specifiers.size).toBe(1)
    expect(Array.from(specifiers)[0]).toMatch(/^\d+\.\d+\.\d+-lossless\.\d+$/)
  })
})
