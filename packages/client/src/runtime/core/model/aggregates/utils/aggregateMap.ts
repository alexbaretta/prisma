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
