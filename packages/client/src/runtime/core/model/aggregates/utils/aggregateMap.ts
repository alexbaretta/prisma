export const aggregateMap = {
  _avg: true,
  _count: true,
  _sum: true,
  _min: true,
  _max: true,
  // Prisma Lossless fork (H-4): aggregates over JSON array elements (PostgreSQL).
  _elementCount: true,
  _elementSum: true,
}

/**
 * Prisma Lossless fork (H-12 P1): aggregate selections that are scalar (`_metrics: true`): moved into
 * the selection as they are, not wrapped into a nested selection.
 */
export const scalarAggregateMap = {
  _metrics: true,
}
