import type { PrismaConfigInternal } from '@prisma-lossless/config'
import Debug from '@prisma-lossless/debug'
import {
  arg,
  checkUnsupportedDataProxy,
  Command,
  createSchemaPathInput,
  format,
  getSchemaDatasourceProvider,
  HelpError,
  inferDirectoryConfig,
  isError,
  loadSchemaContext,
  MigrateTypes,
  validatePrismaConfigWithDatasource,
} from '@prisma-lossless/internals'
import { bold, dim, green, italic, red } from 'kleur/colors'

import { Migrate } from '../Migrate'
import { ensureDatabaseExists, parseDatasourceInfo } from '../utils/ensureDatabaseExists'
import { listMigrations } from '../utils/listMigrations'
import { migrationsUpTo } from '../utils/migrationsUpTo'
import { printDatasource } from '../utils/printDatasource'
import { printFilesFromMigrationIds } from '../utils/printFiles'

const debug = Debug('prisma:migrate:deploy')

function renderHelp(cliCommand: string): string {
  return format(`
Apply pending migrations to update the database schema in production/staging

${bold('Usage')}

  ${dim('$')} ${cliCommand} migrate deploy [options]

  The datasource URL configuration is read from the Prisma config file (e.g., ${italic('prisma7.config.ts')}).

${bold('Options')}

             -h, --help   Display this help message
               --config   Custom path to your Prisma config file
               --schema   Custom path to your Prisma schema
   --single-transaction   Apply all pending migrations and their history in one
                          transaction: all of them, or none (PostgreSQL only)
          --to <name>   Apply the pending migrations up to and including the
                          named one (e.g. 20240101000002_add_post)

${bold('Examples')}

  Deploy your pending migrations to your production/staging database
  ${dim('$')} ${cliCommand} migrate deploy

  Specify a schema
  ${dim('$')} ${cliCommand} migrate deploy --schema=./schema.prisma

  Apply all pending migrations atomically
  ${dim('$')} ${cliCommand} migrate deploy --single-transaction

  Apply the pending migrations up to a given one
  ${dim('$')} ${cliCommand} migrate deploy --to 20240101000002_add_post

${bold('Single transaction')}

  Without the flag, each migration statement commits on its own.
  With it, nothing is applied unless every pending migration succeeds.
  Scripts that control transactions or contain statements PostgreSQL cannot
  run in a transaction (e.g. CREATE INDEX CONCURRENTLY, VACUUM) are refused
  before anything runs; an exact BEGIN ... COMMIT wrapper is allowed.
  A value added to an existing enum with ALTER TYPE ... ADD VALUE cannot be
  used later in the same transaction. Locks are held until the end, so long deployments
  block other sessions. A concurrent deploy waits 10 seconds for the
  migration lock, then fails.

`)
}

export class MigrateDeploy implements Command {
  public static new(cliCommand: string): MigrateDeploy {
    return new MigrateDeploy(cliCommand)
  }

  private constructor(private readonly cliCommand: string) {}

  public async parse(argv: string[], config: PrismaConfigInternal, baseDir: string): Promise<string | Error> {
    const args = arg(
      argv,
      {
        '--help': Boolean,
        '-h': '--help',
        '--schema': String,
        '--config': String,
        '--single-transaction': Boolean,
        '--to': String,
        '--telemetry-information': String,
      },
      false,
    )

    if (isError(args)) {
      return this.help(args.message)
    }

    if (args['--help']) {
      return this.help()
    }

    const schemaContext = await loadSchemaContext({
      schemaPath: createSchemaPathInput({
        schemaPathFromArgs: args['--schema'],
        schemaPathFromConfig: config.schema,
        baseDir,
      }),
    })
    const { migrationsDirPath } = inferDirectoryConfig(schemaContext, config)

    // Prisma Lossless fork (H-11): an unknown `--to` migration fails before any database contact.
    const toMigration = args['--to']
    if (toMigration !== undefined) {
      migrationsUpTo(await listMigrations(migrationsDirPath, ''), toMigration)
    }

    const singleTransaction = args['--single-transaction'] === true
    if (singleTransaction) {
      const provider = getSchemaDatasourceProvider(schemaContext)
      if (provider !== 'postgresql') {
        throw new Error(
          `--single-transaction is supported only for PostgreSQL, not for \`${provider}\`. Nothing was applied.`,
        )
      }
    }

    const cmd = `${this.cliCommand} migrate deploy`
    const validatedConfig = validatePrismaConfigWithDatasource({ config, command: cmd })

    checkUnsupportedDataProxy({ command: cmd, validatedConfig })

    printDatasource({ datasourceInfo: parseDatasourceInfo(schemaContext.primaryDatasource, validatedConfig) })

    const schemaFilter: MigrateTypes.SchemaFilter = {
      externalTables: config.tables?.external ?? [],
      externalEnums: config.enums?.external ?? [],
    }

    const migrate = await Migrate.setup({
      schemaEngineConfig: config,
      baseDir,
      migrationsDirPath,
      schemaContext,
      schemaFilter,
      extensions: config['extensions'],
    })

    if (singleTransaction) {
      try {
        // Fail before any side effect if the engine cannot honor the flag.
        await migrate.assertSchemaEngineCapability('applyMigrations.singleTransaction')
      } catch (error) {
        await migrate.stop()
        throw error
      }
    }

    try {
      // Automatically create the database if it doesn't exist
      const successMessage = await ensureDatabaseExists(
        baseDir,
        getSchemaDatasourceProvider(schemaContext),
        validatedConfig,
      )
      if (successMessage) {
        process.stdout.write('\n' + successMessage + '\n')
      }
    } catch (e) {
      process.stdout.write('\n') // empty line
      throw e
    }

    const listMigrationDirectoriesResult = await migrate.listMigrationDirectories()
    debug({ listMigrationDirectoriesResult })

    process.stdout.write('\n') // empty line
    if (listMigrationDirectoriesResult.migrations.length > 0) {
      const migrations = listMigrationDirectoriesResult.migrations
      process.stdout.write(
        `${migrations.length} migration${migrations.length > 1 ? 's' : ''} found in prisma/migrations\n`,
      )
    } else {
      process.stdout.write(`No migration found in prisma/migrations\n`)
    }

    let migrationIds: string[]
    try {
      process.stdout.write('\n') // empty line
      const { appliedMigrationNames } = await migrate.applyMigrations({ singleTransaction, toMigration })
      migrationIds = appliedMigrationNames
    } finally {
      // Stop engine
      await migrate.stop()
    }

    process.stdout.write('\n') // empty line
    if (migrationIds.length === 0) {
      return green(`No pending migrations to apply.`)
    } else {
      return `The following migration(s) have been applied:\n\n${printFilesFromMigrationIds(
        'migrations',
        migrationIds,
        {
          'migration.sql': '',
        },
      )}

${green('All migrations have been successfully applied.')}`
    }
  }

  public help(error?: string): string | HelpError {
    if (error) {
      return new HelpError(`\n${bold(red(`!`))} ${error}\n${renderHelp(this.cliCommand)}`)
    }
    return renderHelp(this.cliCommand)
  }
}
