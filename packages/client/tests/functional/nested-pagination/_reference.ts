/**
 * Prisma Lossless fork (features B and C): a reference for nested to-many reads, computed in
 * JavaScript from the seed. It reproduces Prisma's in-memory semantics per parent (order, then the
 * cursor's position, skip, take, negative take) with the primary key as the final tiebreak, which
 * the SQL window always appends.
 */

export type SortOrder = 'asc' | 'desc'
export type Row = Record<string, unknown>

/** One ordering key: a value extractor and its direction (PostgreSQL places NULLs last for asc). */
export type SortKey = { value: (row: Row) => unknown; order: SortOrder }

export type Pagination = {
  take?: number
  skip?: number
  cursor?: (row: Row) => boolean
  /** Feature C: the distinct key; the first row per key, in query order, is kept before paging. */
  distinct?: (row: Row) => string
}

export function compareValues(a: unknown, b: unknown, order: SortOrder): number {
  // PostgreSQL default: NULLS LAST for ascending, NULLS FIRST for descending.
  if (a === null || a === undefined || b === null || b === undefined) {
    const aNull = a === null || a === undefined
    const bNull = b === null || b === undefined
    if (aNull && bNull) return 0
    const nullsLast = aNull ? 1 : -1
    return order === 'asc' ? nullsLast : -nullsLast
  }
  const direction = order === 'asc' ? 1 : -1
  if (a instanceof Date && b instanceof Date) return direction * (a.getTime() - b.getTime())
  if (typeof a === 'bigint' && typeof b === 'bigint') return direction * (a < b ? -1 : a > b ? 1 : 0)
  if (typeof a === 'number' && typeof b === 'number') return direction * (a - b)
  // Text: the test database uses a deterministic ASCII ordering for these values (C-collation safe).
  const sa = String(a)
  const sb = String(b)
  return direction * (sa < sb ? -1 : sa > sb ? 1 : 0)
}

/** Sorts by `keys`, then by the primary key (`tiebreak`) in the direction of travel. */
export function sortRows(rows: Row[], keys: SortKey[], tiebreak: SortKey[]): Row[] {
  const all = [...keys, ...tiebreak]
  return [...rows].sort((a, b) => {
    for (const key of all) {
      const c = compareValues(key.value(a), key.value(b), key.order)
      if (c !== 0) return c
    }
    return 0
  })
}

/**
 * One parent's children after ordering and pagination, as Prisma returns them: the cursor condition
 * (in SQL: rows the query's own ordering puts before the cursor row are gone, its ties and NULLs
 * stay), then
 * the first row per distinct key, then the cursor row's position (no rows when it is gone), skip
 * and take. Without `orderBy` Prisma orders a cursor read by the primary key (`tiebreak`).
 */
export function paginate(children: Row[], keys: SortKey[], tiebreak: SortKey[], p: Pagination): Row[] {
  const reversed = p.take !== undefined && p.take < 0
  const flip = (k: SortKey): SortKey => ({ ...k, order: k.order === 'asc' ? 'desc' : 'asc' })
  const travel = reversed ? keys.map(flip) : keys
  const travelTiebreak = reversed ? tiebreak.map(flip) : tiebreak
  let rows = sortRows(children, travel, travelTiebreak)

  if (p.cursor) {
    const cursorRow = rows.find(p.cursor)
    if (cursorRow === undefined) return []
    const conditionKeys = travel.length > 0 ? travel : travelTiebreak
    // Prisma's condition on a nullable ordering field also keeps every row where the row's or the
    // cursor row's value is NULL (`cursor_condition.rs`).
    const hasNull = (row: Row) => conditionKeys.some((key) => key.value(row) === null || key.value(row) === undefined)
    const cursorHasNull = hasNull(cursorRow)
    rows = rows.filter((row) => cursorHasNull || hasNull(row) || compareRows(row, cursorRow, conditionKeys) >= 0)
  }
  if (p.distinct) rows = firstPerKey(rows, p.distinct)
  if (p.cursor) {
    const start = rows.findIndex(p.cursor)
    if (start === -1) return []
    rows = rows.slice(start)
  }

  const from = p.skip ?? 0
  const to = p.take === undefined ? rows.length : from + Math.abs(p.take)
  const page = rows.slice(from, to)

  return reversed ? page.reverse() : page
}

function compareRows(a: Row, b: Row, keys: SortKey[]): number {
  for (const key of keys) {
    const c = compareValues(key.value(a), key.value(b), key.order)
    if (c !== 0) return c
  }
  return 0
}

function firstPerKey(rows: Row[], key: (row: Row) => string): Row[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    const k = key(row)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
