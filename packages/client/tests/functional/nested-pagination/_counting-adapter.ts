import type {
  SqlDriverAdapter,
  SqlDriverAdapterFactory,
  SqlQuery,
  SqlResultSet,
  Transaction,
} from '@prisma-lossless/driver-adapter-utils'

/** Every query a counting adapter ran, with the number of rows the database returned. */
export type CountedQuery = { sql: string; columns: string[]; rows: number }

/**
 * Wraps a driver adapter factory so that every `queryRaw`, on the connection or inside a
 * transaction, records the rows transferred from the database (features B and C bound them).
 */
export function countingAdapterFactory(inner: SqlDriverAdapterFactory, log: CountedQuery[]): SqlDriverAdapterFactory {
  const record = async (run: Promise<SqlResultSet>, query: SqlQuery) => {
    const result = await run
    log.push({ sql: query.sql, columns: result.columnNames, rows: result.rows.length })
    return result
  }

  const wrapTransaction = (tx: Transaction): Transaction =>
    new Proxy(tx, {
      get(target, property, receiver) {
        if (property === 'queryRaw') {
          return (query: SqlQuery) => record(target.queryRaw(query), query)
        }
        const value = Reflect.get(target, property, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

  const wrapAdapter = (adapter: SqlDriverAdapter): SqlDriverAdapter =>
    new Proxy(adapter, {
      get(target, property, receiver) {
        if (property === 'queryRaw') {
          return (query: SqlQuery) => record(target.queryRaw(query), query)
        }
        if (property === 'startTransaction') {
          return async (...args: Parameters<SqlDriverAdapter['startTransaction']>) =>
            wrapTransaction(await target.startTransaction(...args))
        }
        const value = Reflect.get(target, property, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

  return {
    provider: inner.provider,
    adapterName: inner.adapterName,
    connect: async () => wrapAdapter(await inner.connect()),
  }
}

/**
 * Rows transferred by the queries whose result has `column` (e.g. `slug` identifies the post
 * queries). Under the join strategy children arrive inside a JSON column, so no row has `column`.
 */
export function rowsWithColumn(log: CountedQuery[], column: string): number {
  return log.filter((query) => query.columns.includes(column)).reduce((sum, query) => sum + query.rows, 0)
}
