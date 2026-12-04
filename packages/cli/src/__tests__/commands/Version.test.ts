import { enginesVersion } from '@prisma-lossless/engines'
import { jestConsoleContext, jestContext } from '@prisma-lossless/get-platform'
import { version as typeScriptVersion } from 'typescript'

import packageJson from '../../../package.json'

const ctx = jestContext.new().add(jestConsoleContext()).assemble()

describe('version', () => {
  test('does not download query-engine', async () => {
    ctx.fixture('version')
    const data = await ctx.cli('version')
    expect(data.exitCode).toBe(0)
    expect(cleanSnapshot(data.stdout)).toMatchInlineSnapshot(`
      "@prisma-lossless/cli    : 7.10.1-lossless.4
      @prisma-lossless/client : 7.10.1-lossless.4
      Operating System        : OS
      Architecture            : ARCHITECTURE
      Node.js                 : NODEJS_VERSION
      TypeScript              : TYPESCRIPT_VERSION
      Query Compiler          : enabled
      PSL                     : @prisma-lossless/prisma-schema-wasm 7.10.1-lossless.6 (4340318450b8a5e8acaa02085b5bf9416eb55f02)
      Schema Engine           : schema-engine-cli ENGINE_VERSION (at sanitized_path/schema-engine-PLATFORM_PACKAGE/schema-engine)
      Default Engines Hash    : ENGINE_VERSION
      Studio                  : STUDIO_VERSION
      Prisma CLI Path         : sanitized_path"
    `)
    expect(cleanSnapshot(data.stderr)).toMatchInlineSnapshot(`
      "Loaded Prisma config from prisma.config.ts.

      Prisma schema loaded from schema.prisma."
    `)
  })

  test('includes Prisma CLI package path in JSON output', async () => {
    ctx.fixture('version')
    const data = await ctx.cli('version', '--json')
    expect(data.exitCode).toBe(0)

    const json = JSON.parse(data.stdout) as Record<string, string>
    expect(json['prisma-cli-path']).toEqual(expect.any(String))
    expect(json['prisma-cli-path']).not.toHaveLength(0)
  })
})

function cleanSnapshot(str: string, versionOverride?: string): string {
  // sanitize engine path
  // Schema Engine : schema-engine e996df5d66a2314d1da15d31047f9777fc2fbdd9 (at ../../home/runner/work/prisma/prisma/node_modules/.pnpm/@prisma+engines@3.11.0-41.e996df5d66a2314d1da15d31047f9777fc2fbdd9/node_modules/@prisma-lossless/engines/schema-engine-TEST_PLATFORM)
  // +
  // Schema Engine : schema-engine 5a2e5869b69a983e279380ec68596b71beae9eff (at ../../cli/src/__tests__/commands/version-test-engines/schema-engine-TEST_PLATFORM, resolved by PRISMA_SCHEMA_ENGINE_BINARY)
  // =>
  // Schema Engine : schema-engine e996df5d66a2314d1da15d31047f9777fc2fbdd9 (at sanitized_path/schema-engine-TEST_PLATFORM)
  //                                                                                    ^^^^^^^^^^^^^^^^^^^
  str = str.replace(/\(at (.*engines)(\/|\\)/g, '(at sanitized_path/')

  // sanitize the schema-engine platform package path, whose package name differs per platform
  // Schema Engine : schema-engine-cli <hash> (at ../../node_modules/.pnpm/.../node_modules/@prisma-lossless/schema-engine-darwin-arm64/schema-engine)
  // =>
  // Schema Engine : schema-engine-cli <hash> (at sanitized_path/schema-engine-PLATFORM_PACKAGE/schema-engine)
  str = str.replace(
    /\(at [^)]*[/\\]@prisma-lossless[/\\]schema-engine-[^/\\)]+[/\\]schema-engine\)/g,
    '(at sanitized_path/schema-engine-PLATFORM_PACKAGE/schema-engine)',
  )

  // Replace 'Loaded Prisma config from "/.../prisma.config.ts"'
  // with 'Loaded Prisma config from "sanitized prisma.config.ts path"'
  str = str.replace(
    /Loaded Prisma config from ".*(\/|\\)prisma\.config\.ts"/g,
    'Loaded Prisma config from "sanitized prisma.config.ts path"',
  )

  // TODO: replace '[a-z0-9]{40}' with 'ENGINE_VERSION'.
  // Currently, the engine version of @prisma-lossless/prisma-schema-wasm isn't necessarily the same as the enginesVersion
  str = str.replace(/([0-9]+\.[0-9]+\.[0-9]+-[0-9]+\.)([a-z0-9-]+)/g, 'CLI_VERSION.ENGINE_VERSION')

  // Replace locally built prisma-schema-wasm and schema-engine-wasm versions linked via package.json
  str = str.replace(/link:([A-Z]:)?(\/[\w-]+)+/g, 'CLI_VERSION.ENGINE_VERSION')

  // replace engine version hash
  const defaultEngineVersion = enginesVersion
  const currentEngineVersion = versionOverride ?? enginesVersion
  str = str.replace(new RegExp(currentEngineVersion, 'g'), 'ENGINE_VERSION')
  str = str.replace(new RegExp(defaultEngineVersion, 'g'), 'ENGINE_VERSION')
  str = str.replace(new RegExp('(Operating System\\s+:).*', 'g'), '$1 OS')
  str = str.replace(new RegExp('(Architecture\\s+:).*', 'g'), '$1 ARCHITECTURE')
  str = str.replace(new RegExp('workspace:\\*', 'g'), 'ENGINE_VERSION')
  str = str.replace(new RegExp(process.version, 'g'), 'NODEJS_VERSION')
  str = str.replace(new RegExp(`(TypeScript\\s+:) ${typeScriptVersion}`, 'g'), '$1 TYPESCRIPT_VERSION')

  // replace studio version
  const studioCoreVersion =
    packageJson.dependencies?.['@prisma-lossless/studio-core'] ??
    packageJson.devDependencies['@prisma-lossless/studio-core']
  str = str.replace(new RegExp(`(Studio\\s+:) ${escapeRegExp(studioCoreVersion)}`, 'g'), '$1 STUDIO_VERSION')

  // sanitize windows specific engine names
  str = str.replace(/\.exe/g, '')

  // replace Prisma CLI package path
  str = str.replace(/(Prisma CLI Path\s+: ).*/g, '$1sanitized_path')

  return str
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
