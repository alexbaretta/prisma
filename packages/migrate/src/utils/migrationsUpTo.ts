import path from 'node:path'

import type { MigrateTypes } from '@prisma-lossless/internals'

/**
 * Prisma Lossless fork (feature H-11, `migrate deploy --to`): the migration list up to and
 * including the migration named `name`, in the list's (lexicographic) order. Throws when the
 * directory has no migration with that name, so nothing is applied.
 */
export function migrationsUpTo(list: MigrateTypes.MigrationList, name: string): MigrateTypes.MigrationList {
  const names = list.migrationDirectories.map((directory) => path.basename(directory.path))
  const index = names.indexOf(name)
  if (index === -1) {
    throw new Error(
      `No migration named \`${name}\` in ${list.baseDir}. Nothing was applied.` +
        (names.length > 0 ? `\nAvailable migrations: ${names.join(', ')}` : ''),
    )
  }
  return { ...list, migrationDirectories: list.migrationDirectories.slice(0, index + 1) }
}
