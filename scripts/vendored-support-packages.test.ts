import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

const repoRoot = path.resolve(__dirname, '..')
const packagesDir = path.join(repoRoot, 'packages')

/** Support packages copied from upstream npm tarballs and rewritten to the fork's package namespace. */
const VENDORED_SUPPORT_PACKAGES = ['dev', 'studio-core', 'streams-local', 'engines-version'] as const

const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

type PackageManifest = {
  name: string
  version: string
} & Partial<Record<(typeof DEPENDENCY_SECTIONS)[number], Record<string, string>>>

function readManifest(packageDir: string): PackageManifest {
  return JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')) as PackageManifest
}

/** Unscoped names of every workspace package the fork publishes as `@prisma-lossless/<name>`. */
function getForkOwnedPackageNames(): string[] {
  return fs
    .readdirSync(packagesDir)
    .map((entry) => path.join(packagesDir, entry, 'package.json'))
    .filter((manifestPath) => fs.existsSync(manifestPath))
    .map((manifestPath) => (JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as PackageManifest).name)
    .filter((name) => name.startsWith('@prisma-lossless/'))
    .map((name) => name.slice('@prisma-lossless/'.length))
}

/** Returns every stock `@prisma/<name>` reference whose `<name>` is a fork-owned package. */
function findStockOwnedSpecifiers(text: string, ownedNames: readonly string[]): string[] {
  const owned = new Set(ownedNames)
  return Array.from(text.matchAll(/@prisma\/([a-z0-9-]+)/g))
    .map((match) => match[1])
    .filter((name) => owned.has(name))
    .map((name) => `@prisma/${name}`)
}

function listShippedFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : listShippedFiles(entryPath)
    }
    return entry.name.endsWith('.md') ? [] : [entryPath]
  })
}

describe('findStockOwnedSpecifiers', () => {
  const owned = ['dev', 'studio-core', 'client']

  test('reports stock specifiers of fork-owned packages', () => {
    expect(findStockOwnedSpecifiers(`import "@prisma/dev/internal/state"; require('@prisma/client')`, owned)).toEqual([
      '@prisma/dev',
      '@prisma/client',
    ])
  })

  test('ignores externally owned and longer stock package names', () => {
    expect(
      findStockOwnedSpecifiers(
        `"@prisma/studio-core-licensed" "@prisma/prisma-schema-wasm" "@prisma/client-runtime-utils"`,
        owned,
      ),
    ).toEqual([])
  })

  test('ignores fork-owned specifiers', () => {
    expect(findStockOwnedSpecifiers(`"@prisma-lossless/dev" "@prisma-lossless/studio-core"`, owned)).toEqual([])
  })
})

describe.each(VENDORED_SUPPORT_PACKAGES)('vendored support package %s', (packageName) => {
  const packageDir = path.join(packagesDir, packageName)
  const ownedNames = getForkOwnedPackageNames()

  test('uses the fork package identity and release version', () => {
    const manifest = readManifest(packageDir)
    const cliManifest = readManifest(path.join(packagesDir, 'cli'))

    expect(manifest.name).toBe(`@prisma-lossless/${packageName}`)
    expect(manifest.version).toBe(cliManifest.version)
  })

  test('depends on fork-owned packages only through pinned fork specifiers', () => {
    const manifest = readManifest(packageDir)

    for (const section of DEPENDENCY_SECTIONS) {
      for (const [dependency, specifier] of Object.entries(manifest[section] ?? {})) {
        expect(findStockOwnedSpecifiers(dependency, ownedNames)).toEqual([])
        expect(dependency).not.toBe('prisma')
        if (dependency.startsWith('@prisma-lossless/')) {
          expect(specifier).toBe(manifest.version)
        }
      }
    }
  })

  test('ships no stock specifier of a fork-owned package', () => {
    const offenders = listShippedFiles(packageDir)
      .map((file) => ({
        file: path.relative(repoRoot, file),
        specifiers: findStockOwnedSpecifiers(fs.readFileSync(file, 'latin1'), ownedNames),
      }))
      .filter(({ specifiers }) => specifiers.length > 0)

    expect(offenders).toEqual([])
  })
})
