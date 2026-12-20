import { JsonQuery } from '../engines'

/**
 * Prisma Lossless fork (raw SQL sweep, I-L): whether the query locks its rows (`rowLock`).
 */
export function hasRowLock(query: JsonQuery): boolean {
  const args = query.query.arguments
  return args !== undefined && 'rowLock' in args && args.rowLock !== undefined
}

export function getBatchId(query: JsonQuery): string | undefined {
  // Prisma Lossless fork (raw SQL sweep, I-L): a locking findUnique is never merged into a
  // findMany, so each lock is taken in its call's order.
  if ((query.action !== 'findUnique' && query.action !== 'findUniqueOrThrow') || hasRowLock(query)) {
    return undefined
  }
  const parts: string[] = []
  if (query.modelName) {
    parts.push(query.modelName)
  }

  if (query.query.arguments) {
    parts.push(buildKeysString(query.query.arguments))
  }
  parts.push(buildKeysString(query.query.selection))

  return parts.join('')
}

function buildKeysString(obj: object): string {
  const keysArray = Object.keys(obj)
    .sort()
    .map((key) => {
      const value = obj[key]
      if (typeof value === 'object' && value !== null) {
        return `(${key} ${buildKeysString(value)})`
      }
      return key
    })

  return `(${keysArray.join(' ')})`
}
