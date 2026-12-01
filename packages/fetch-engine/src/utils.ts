import os from 'node:os'
import path from 'node:path'

import findCacheDir from 'find-cache-dir'
import { ensureDir } from 'fs-extra'

export async function getRootCacheDir(): Promise<string | null> {
  if (os.platform() === 'win32') {
    // `APPDATA` is a stable, user-level directory outside of any `node_modules` folder, so prefer it over
    // `find-cache-dir`, which resolves a cache dir relative to the nearest `package.json` from `process.cwd()`.
    // That makes it dependent on which package happens to trigger the download (e.g. `@prisma-lossless/engines`'s own
    // postinstall script vs. running the `prisma` CLI later), so it can create multiple, duplicate cache
    // directories nested inside `node_modules` that then get needlessly bundled into deployments.
    // See https://github.com/prisma/prisma/issues/22574, https://github.com/prisma/prisma/issues/6670,
    // https://github.com/prisma/prisma/issues/11577
    if (process.env.APPDATA) {
      return path.join(process.env.APPDATA, 'Prisma')
    }
    const cacheDir = findCacheDir({ name: 'prisma', create: true })
    if (cacheDir) {
      return cacheDir
    }
  }
  // if this is lambda, nope
  if (process.env.AWS_LAMBDA_FUNCTION_VERSION) {
    try {
      await ensureDir(`/tmp/prisma-download`)
      return `/tmp/prisma-download`
    } catch (e) {
      return null
    }
  }
  return process.env.XDG_CACHE_HOME
    ? path.join(process.env.XDG_CACHE_HOME, 'prisma')
    : path.join(os.homedir(), '.cache/prisma')
}
