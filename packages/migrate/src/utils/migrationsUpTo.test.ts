import type { MigrateTypes } from '@prisma-lossless/internals'

import { migrationsUpTo } from './migrationsUpTo'

const directory = (name: string): MigrateTypes.MigrationDirectory => ({
  path: `./${name}`,
  migrationFile: { path: 'migration.sql', content: { tag: 'ok', value: '' } },
})

const list: MigrateTypes.MigrationList = {
  baseDir: '/app/prisma/migrations',
  lockfile: { path: 'migration_lock.toml', content: null },
  shadowDbInitScript: '',
  migrationDirectories: [directory('2024_a'), directory('2024_b'), directory('2024_c')],
}

describe('migrationsUpTo', () => {
  test('keeps the migrations up to and including the named one', () => {
    expect(migrationsUpTo(list, '2024_b').migrationDirectories.map((d) => d.path)).toEqual(['./2024_a', './2024_b'])
    expect(migrationsUpTo(list, '2024_c').migrationDirectories).toHaveLength(3)
    expect(migrationsUpTo(list, '2024_b').lockfile).toBe(list.lockfile)
  })

  test('refuses a name that is not in the directory', () => {
    expect(() => migrationsUpTo(list, '2024_x')).toThrow(
      'No migration named `2024_x` in /app/prisma/migrations. Nothing was applied.\nAvailable migrations: 2024_a, 2024_b, 2024_c',
    )
    expect(() => migrationsUpTo({ ...list, migrationDirectories: [] }, '2024_x')).toThrow(
      'No migration named `2024_x` in /app/prisma/migrations. Nothing was applied.',
    )
  })
})
