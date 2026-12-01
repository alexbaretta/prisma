import { defaultTestConfig } from '@prisma-lossless/config'
import { resolveSchemaEnginePath } from '@prisma-lossless/engines'
import { download } from '@prisma-lossless/fetch-engine'
import { jestConsoleContext, jestContext } from '@prisma-lossless/get-platform'

import { CLI } from '../../CLI'
import { Validate } from '../../Validate'

jest.mock('@prisma-lossless/engines', () => ({
  ...jest.requireActual('@prisma-lossless/engines'),
  resolveSchemaEnginePath: jest.fn(() => {
    throw new Error('schema engine must not be resolved')
  }),
}))

jest.mock('@prisma-lossless/fetch-engine', () => ({
  ...jest.requireActual('@prisma-lossless/fetch-engine'),
  download: jest.fn(() => {
    throw new Error('engines must not be downloaded')
  }),
}))

const ctx = jestContext.new().add(jestConsoleContext()).assemble()

function createCLI() {
  return CLI.new(
    {
      // init: Init.new('prisma'),
      // migrate: MigrateCommand.new({
      //   diff: MigrateDiff.new(),
      //   dev: MigrateDev.new(),
      //   status: MigrateStatus.new('prisma'),
      //   resolve: MigrateResolve.new(),
      //   reset: MigrateReset.new(),
      //   deploy: MigrateDeploy.new(),
      // }),
      // db: DbCommand.new({
      //   pull: DbPull.new(),
      //   push: DbPush.new(),
      //   // drop: DbDrop.new('prisma'),
      //   seed: DbSeed.new(),
      // }),
      // dev: Dev.new(),
      // generate: Generate.new('prisma'),
      // version: Version.new(),
      validate: Validate.new('prisma-lossless'),
      // format: Format.new('prisma'),
      // telemetry: Telemetry.new(),
    },
    'prisma-lossless',
  )
}

describe('CLI', () => {
  let cliInstance: CLI

  beforeEach(() => {
    cliInstance = createCLI()
    jest.mocked(resolveSchemaEnginePath).mockClear()
    jest.mocked(download).mockClear()
  })

  describe('schema engine', () => {
    it('validate neither downloads nor resolves the schema engine', async () => {
      ctx.fixture('ensure-needed-binaries-exist')

      const result = await cliInstance.parse(
        ['validate', '--schema', './using-query-compiler.prisma'],
        defaultTestConfig(),
      )

      expect(result).not.toBeInstanceOf(Error)
      expect(download).not.toHaveBeenCalled()
      expect(resolveSchemaEnginePath).not.toHaveBeenCalled()
    })
  })

  it('no params should return help', async () => {
    const spy = jest.spyOn(cliInstance, 'help').mockImplementation(() => 'Help Me')

    await cliInstance.parse([], defaultTestConfig())
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('wrong flag', async () => {
    const spy = jest.spyOn(cliInstance, 'help').mockImplementation(() => 'Help Me')

    await cliInstance.parse(['--something'], defaultTestConfig())
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('help flag', async () => {
    const spy = jest.spyOn(cliInstance, 'help').mockImplementation(() => 'Help Me')

    await cliInstance.parse(['--help'], defaultTestConfig())
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('unknown command', async () => {
    await expect(cliInstance.parse(['doesnotexist'], defaultTestConfig())).resolves.toThrow()
  })
})
