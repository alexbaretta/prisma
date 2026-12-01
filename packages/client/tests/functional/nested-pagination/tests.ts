import { PrismaPg } from '@prisma-lossless/adapter-pg'

import { NewPrismaClient } from '../_utils/types'
import { CountedQuery, countingAdapterFactory, rowsWithColumn } from './_counting-adapter'
import testMatrix from './_matrix'
import { paginate, Pagination, Row, SortKey } from './_reference'
// @ts-ignore
import type { Prisma as PrismaNamespace, PrismaClient } from './generated/prisma/client'

declare let Prisma: typeof PrismaNamespace
declare const newPrismaClient: NewPrismaClient<PrismaClient, typeof PrismaClient>

// Prisma Lossless fork, feature B: nested take/skip/cursor on to-many reads are applied per parent
// in SQL, so the client never receives child rows it discards; results equal Prisma's in-memory
// semantics (reference in `_reference.ts`) with the primary key as the final tiebreak.

const STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const
const STRATEGIES = ['query', 'join'] as const
const ID: SortKey[] = [{ value: (row) => row.id, order: 'asc' }]

type OrderCase = { name: string; orderBy: unknown; keys: SortKey[]; ties: boolean }
type PageCase = { name: string; args: Record<string, unknown>; pagination: Pagination }

testMatrix.setupTestSuite(
  (_suiteConfig, _suiteMeta, _clientMeta, _cliMeta, info) => {
    const log: CountedQuery[] = []
    let client: PrismaClient
    let authors: Row[]
    let posts: Row[]
    let authorName: Map<bigint, string>

    beforeAll(async () => {
      client = newPrismaClient({
        adapter: countingAdapterFactory(new PrismaPg({ connectionString: info.databaseUrl }), log),
      })

      await client.author.createMany({ data: [{ name: 'Ada' }, { name: 'Bo' }, { name: 'Cy' }] })
      authors = await client.author.findMany({ orderBy: { id: 'asc' } })
      authorName = new Map(authors.map((a) => [a.id as bigint, a.name as string]))

      // Author 1 has 1,000 posts, author 2 has 5, author 3 none; createdAt values are distinct.
      const base = Date.UTC(2026, 0, 1)
      const data: Record<string, unknown>[] = []
      let i = 0
      for (const [author, count] of [
        [authors[0], 1000],
        [authors[1], 5],
      ] as const) {
        for (let k = 0; k < count; k++, i++) {
          data.push({
            authorId: author.id,
            title: `T${i % 13}`,
            slug: `p${i}`,
            createdAt: new Date(base + i * 1000),
            rank: i % 11 === 0 ? null : i % 7,
            score: new Prisma.Decimal(`${i}.25`),
            status: STATUSES[i % 3],
            labels: [STATUSES[i % 3], STATUSES[(i + 1) % 3]],
            meta: { i },
            blob: Buffer.from([i % 256, 7]),
            rawJson: { k: i % 3 },
            xml: `<a>${i % 4}</a>`,
          })
        }
      }
      await client.post.createMany({ data: data as never })
      posts = await client.post.findMany({ orderBy: { id: 'asc' } })

      const revisions = posts.flatMap((post) =>
        Array.from({ length: 50 }, (_, n) => ({ postId: post.id, number: n + 1, body: `r${n + 1}` })),
      )
      for (let start = 0; start < revisions.length; start += 5000) {
        await client.revision.createMany({ data: revisions.slice(start, start + 5000) as never })
      }

      const tags = await Promise.all(['red', 'green', 'blue'].map((name) => client.tag.create({ data: { name } })))
      for (const [n, post] of posts.filter((p) => p.authorId === authors[1].id).entries()) {
        await client.post.update({
          where: { id: post.id as bigint },
          data: { tags: { connect: [{ id: tags[n % 3].id }, { id: tags[(n + 1) % 3].id }] } },
        })
      }
    }, 300_000)

    afterAll(async () => {
      await client.$disconnect()
    })

    beforeEach(() => {
      log.length = 0
    })

    const childrenOf = (authorId: unknown) => posts.filter((post) => post.authorId === authorId)
    const authorOf = (row: Row) => authorName.get(row.authorId as bigint)
    const tenthNewestOfFirst = () => [...childrenOf(authors[0].id)].sort((a, b) => +b.createdAt! - +a.createdAt!)[9]
    const secondPostOfSecond = () => childrenOf(authors[1].id)[1]

    const orders: OrderCase[] = [
      {
        name: 'createdAt desc',
        orderBy: { createdAt: 'desc' },
        keys: [{ value: (r) => r.createdAt, order: 'desc' }],
        ties: false,
      },
      {
        name: 'title asc, createdAt desc',
        orderBy: [{ title: 'asc' }, { createdAt: 'desc' }],
        keys: [
          { value: (r) => r.title, order: 'asc' },
          { value: (r) => r.createdAt, order: 'desc' },
        ],
        ties: false,
      },
      { name: 'default (id)', orderBy: undefined, keys: [], ties: false },
      {
        name: 'title asc (ties)',
        orderBy: { title: 'asc' },
        keys: [{ value: (r) => r.title, order: 'asc' }],
        ties: true,
      },
      {
        name: 'rank asc (nullable ties)',
        orderBy: { rank: 'asc' },
        keys: [{ value: (r) => r.rank, order: 'asc' }],
        ties: true,
      },
      {
        name: 'relation: author name',
        orderBy: { author: { name: 'asc' } },
        keys: [{ value: authorOf, order: 'asc' }],
        ties: true,
      },
      {
        name: '_count of revisions',
        orderBy: { revisions: { _count: 'desc' } },
        keys: [{ value: () => 50, order: 'desc' }],
        ties: true,
      },
    ]

    const pages = (): PageCase[] => {
      const cursorRow = tenthNewestOfFirst()
      const otherCursor = secondPostOfSecond()
      const byId = (row: Row) => (r: Row) => r.id === row.id
      return [
        { name: 'take 1', args: { take: 1 }, pagination: { take: 1 } },
        { name: 'take 3', args: { take: 3 }, pagination: { take: 3 } },
        { name: 'skip 2 take 3', args: { skip: 2, take: 3 }, pagination: { skip: 2, take: 3 } },
        { name: 'take -2', args: { take: -2 }, pagination: { take: -2 } },
        { name: 'skip 1 take -3', args: { skip: 1, take: -3 }, pagination: { skip: 1, take: -3 } },
        { name: 'skip past the end', args: { skip: 2000, take: 3 }, pagination: { skip: 2000, take: 3 } },
        { name: 'skip only', args: { skip: 4 }, pagination: { skip: 4 } },
        {
          name: 'cursor id take 5',
          args: { cursor: { id: cursorRow.id }, take: 5 },
          pagination: { cursor: byId(cursorRow), take: 5 },
        },
        {
          name: 'cursor id skip 1 take 5',
          args: { cursor: { id: cursorRow.id }, skip: 1, take: 5 },
          pagination: { cursor: byId(cursorRow), skip: 1, take: 5 },
        },
        {
          name: 'cursor slug take 3',
          args: { cursor: { slug: cursorRow.slug }, take: 3 },
          pagination: { cursor: byId(cursorRow), take: 3 },
        },
        {
          name: "cursor in another parent's children",
          args: { cursor: { id: otherCursor.id }, take: 2 },
          pagination: { cursor: byId(otherCursor), take: 2 },
        },
        {
          name: 'cursor take -2',
          args: { cursor: { id: cursorRow.id }, take: -2 },
          pagination: { cursor: byId(cursorRow), take: -2 },
        },
        { name: 'cursor only', args: { cursor: { id: cursorRow.id } }, pagination: { cursor: byId(cursorRow) } },
      ]
    }

    for (const strategy of STRATEGIES) {
      describe(`relationLoadStrategy ${strategy}`, () => {
        for (const order of orders) {
          describe(order.name, () => {
            // Page cases are built after the seed, so they are resolved inside each test.
            for (const pageName of [
              'take 1',
              'take 3',
              'skip 2 take 3',
              'take -2',
              'skip 1 take -3',
              'skip past the end',
              'skip only',
              'cursor id take 5',
              'cursor id skip 1 take 5',
              'cursor slug take 3',
              "cursor in another parent's children",
              'cursor take -2',
              'cursor only',
            ]) {
              test(pageName, async () => {
                const page = pages().find((p) => p.name === pageName)!
                const result = await client.author.findMany({
                  orderBy: { id: 'asc' },
                  relationLoadStrategy: strategy,
                  include: { posts: { ...(order.orderBy ? { orderBy: order.orderBy } : {}), ...page.args } as never },
                })

                const expected = authors.map((author) => ({
                  id: author.id,
                  posts: paginate(childrenOf(author.id), order.keys, ID, page.pagination).map((p) => p.id),
                }))
                expect(result.map((a) => ({ id: a.id, posts: a.posts.map((p) => p.id) }))).toEqual(expected)

                // Feature B: no child row is transferred that the result does not contain.
                const returned = expected.reduce((sum, a) => sum + a.posts.length, 0)
                expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(returned)
              })
            }
          })
        }
      })
    }

    test.each(STRATEGIES)('B4: depth 2 limits posts and revisions per parent (%s)', async (strategy) => {
      const result = await client.author.findMany({
        orderBy: { id: 'asc' },
        relationLoadStrategy: strategy,
        include: {
          posts: {
            orderBy: { createdAt: 'desc' },
            take: 2,
            include: { revisions: { orderBy: { number: 'desc' }, take: 1 } },
          },
        },
      })

      for (const author of result) {
        const expected = paginate(childrenOf(author.id), [{ value: (r) => r.createdAt, order: 'desc' }], ID, {
          take: 2,
        })
        expect(author.posts.map((p) => p.id)).toEqual(expected.map((p) => p.id))
        for (const post of author.posts) {
          expect(post.revisions.map((r) => r.number)).toEqual([50])
        }
      }
      expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(3 * 2)
      expect(rowsWithColumn(log, 'body')).toBeLessThanOrEqual(6 * 1)
    })

    test.each(STRATEGIES)('B5: findFirst and findUnique parents still limit in SQL (%s)', async (strategy) => {
      const args = { where: { id: authors[0].id }, relationLoadStrategy: strategy, include: { posts: { take: 1 } } }
      const first = await client.author.findFirst(args)
      const unique = await client.author.findUnique(args)

      expect(first!.posts).toHaveLength(1)
      expect(unique!.posts).toHaveLength(1)
      expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(2)
    })

    // Feature C: distinct in SQL. The reference keeps the first row per key in query order (reversed
    // for a negative take), then pages, as Prisma's in-memory step does.
    type DistinctCase = { name: string; fields: string[]; key: (row: Row) => string }
    const distincts: DistinctCase[] = [
      { name: 'title', fields: ['title'], key: (r) => String(r.title) },
      { name: 'status', fields: ['status'], key: (r) => String(r.status) },
      { name: 'authorId, status', fields: ['authorId', 'status'], key: (r) => `${r.authorId}|${r.status}` },
    ]
    /**
     * The ordering Prisma applies. Under the join strategy a distinct without `orderBy` and without
     * pagination is a native `DISTINCT ON`, ordered by the distinct fields (enums in declaration
     * order), the primary key breaking ties. With `take`, `skip` or `cursor` Prisma orders by the
     * primary key, which the native form cannot combine with the distinct, so the read falls back to
     * the query strategy and its window.
     */
    function distinctOrder(strategy: string, order: OrderCase, d: DistinctCase, paginated: boolean): SortKey[] {
      if (strategy !== 'join' || order.orderBy !== undefined || paginated) return order.keys
      return d.fields.map((f) => ({
        value: (r: Row) => (f === 'status' ? STATUSES.indexOf(r.status as (typeof STATUSES)[number]) : r[f]),
        order: 'asc' as const,
      }))
    }

    const DISTINCT_PAGES = ['none', 'take 3', 'skip 1 take 2', 'take -2', 'cursor representative', 'cursor other row']

    /** The page arguments and the reference pagination of one distinct page case over `children`. */
    function distinctPage(name: string, children: Row[], order: OrderCase, d: DistinctCase) {
      const all = paginate(children, order.keys, ID, { distinct: d.key })
      const representatives = new Set(all.map((r) => r.id))
      const representative = all[Math.min(1, all.length - 1)]
      const other = children.find((r) => !representatives.has(r.id))!
      const byId = (row: Row) => (r: Row) => r.id === row.id
      switch (name) {
        case 'none':
          return { args: {}, pagination: {} }
        case 'take 3':
          return { args: { take: 3 }, pagination: { take: 3 } }
        case 'skip 1 take 2':
          return { args: { skip: 1, take: 2 }, pagination: { skip: 1, take: 2 } }
        case 'take -2':
          return { args: { take: -2 }, pagination: { take: -2 } }
        case 'cursor representative':
          return {
            args: { cursor: { id: representative.id }, take: 2 },
            pagination: { cursor: byId(representative), take: 2 },
          }
        case 'cursor other row':
          return { args: { cursor: { id: other.id }, take: 2 }, pagination: { cursor: byId(other), take: 2 } }
        default:
          throw new Error(name)
      }
    }

    for (const strategy of STRATEGIES) {
      describe(`distinct, relationLoadStrategy ${strategy}`, () => {
        for (const order of orders) {
          for (const d of distincts) {
            for (const pageName of DISTINCT_PAGES) {
              test(`nested: ${d.name}, ${order.name}, ${pageName}`, async () => {
                const page = distinctPage(pageName, childrenOf(authors[0].id), order, d)
                const result = await client.author.findMany({
                  orderBy: { id: 'asc' },
                  relationLoadStrategy: strategy,
                  include: {
                    posts: {
                      distinct: d.fields,
                      ...(order.orderBy ? { orderBy: order.orderBy } : {}),
                      ...page.args,
                    } as never,
                  },
                })

                const keys = distinctOrder(strategy, order, d, Object.keys(page.args).length > 0)
                const expected = authors.map((author) => ({
                  id: author.id,
                  posts: paginate(childrenOf(author.id), keys, ID, { ...page.pagination, distinct: d.key }).map(
                    (p) => p.id,
                  ),
                }))
                expect(result.map((a) => ({ id: a.id, posts: a.posts.map((p) => p.id) }))).toEqual(expected)
                const returned = expected.reduce((sum, a) => sum + a.posts.length, 0)
                expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(returned)
              })

              test(`top level: ${d.name}, ${order.name}, ${pageName}`, async () => {
                const page = distinctPage(pageName, posts, order, d)
                const result = await client.post.findMany({
                  relationLoadStrategy: strategy,
                  distinct: d.fields,
                  ...(order.orderBy ? { orderBy: order.orderBy } : {}),
                  ...page.args,
                } as never)

                const keys = distinctOrder(strategy, order, d, Object.keys(page.args).length > 0)
                const expected = paginate(posts, keys, ID, { ...page.pagination, distinct: d.key }).map((p) => p.id)
                expect(result.map((p) => p.id)).toEqual(expected)
                expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(expected.length)
              })
            }
          }
        }
      })
    }

    // F-3: the join strategy did not project the key a nested `_count` ordering joins on ("The column
    // `t3.id` does not exist"); pagination hid it (the primary-key tiebreak projects the key). Every
    // post has 50 revisions, so the order among them is not checked.
    test.each(STRATEGIES)('F-3: nested orderBy _count without pagination (%s)', async (strategy) => {
      const result = await client.author.findMany({
        orderBy: { id: 'asc' },
        relationLoadStrategy: strategy,
        include: { posts: { orderBy: { revisions: { _count: 'desc' } } } },
      })

      const sorted = (ids: unknown[]) => [...ids].sort((a, b) => ((a as bigint) < (b as bigint) ? -1 : 1))
      expect(result.map((a) => sorted(a.posts.map((p) => p.id)))).toEqual(
        authors.map((author) => sorted(childrenOf(author.id).map((p) => p.id))),
      )
    })

    test('C1: distinct authorId, newest first, in SQL with DISTINCT ON', async () => {
      const result = await client.post.findMany({ distinct: ['authorId'], orderBy: { createdAt: 'desc' } })

      const newest = (authorId: unknown) =>
        [...childrenOf(authorId)].sort((a, b) => +b.createdAt! - +a.createdAt!)[0].id
      expect(result.map((p) => p.id)).toEqual([newest(authors[1].id), newest(authors[0].id)])
      expect(log.some((q) => q.sql.includes('DISTINCT ON'))).toBe(true)
      expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(2)
    })

    test('C2: distinct authorId ordered by title, take 1', async () => {
      const result = await client.post.findMany({ distinct: ['authorId'], orderBy: { title: 'asc' }, take: 1 })

      const expected = paginate(posts, [{ value: (r) => r.title, order: 'asc' }], ID, {
        distinct: (r) => String(r.authorId),
        take: 1,
      })
      expect(result.map((p) => p.id)).toEqual(expected.map((p) => p.id))
    })

    test('C3: nested distinct title, take 3', async () => {
      const result = await client.author.findMany({
        orderBy: { id: 'asc' },
        include: { posts: { distinct: ['title'], take: 3 } },
      })

      for (const author of result) {
        const expected = paginate(childrenOf(author.id), [], ID, { distinct: (r) => String(r.title), take: 3 })
        expect(author.posts.map((p) => p.id)).toEqual(expected.map((p) => p.id))
      }
      expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(3 * 3)
    })

    test.each([
      ['rawJson (json)', 'rawJson', (r: Row) => JSON.stringify(r.rawJson)],
      ['xml', 'xml', (r: Row) => String(r.xml)],
    ] as const)('distinct on a %s column', async (_, field, key) => {
      const result = await client.post.findMany({ distinct: [field], orderBy: { createdAt: 'desc' } } as never)

      const expected = paginate(posts, [{ value: (r) => r.createdAt, order: 'desc' }], ID, { distinct: key })
      expect((result as Row[]).map((p) => p.id)).toEqual(expected.map((p) => p.id))
    })

    // A unique parent pages in SQL with LIMIT, except with an unstable (tie) ordering and a cursor,
    // where the cursor row's position must be found among its ties: the SQL window does that.
    test.each(STRATEGIES)('a unique parent with a cursor on a tie ordering (%s)', async (strategy) => {
      const cursorRow = tenthNewestOfFirst()
      const author = await client.author.findUnique({
        where: { id: authors[0].id },
        relationLoadStrategy: strategy,
        include: { posts: { orderBy: { title: 'asc' }, cursor: { id: cursorRow.id }, take: 4 } },
      })

      const expected = paginate(childrenOf(authors[0].id), [{ value: (r) => r.title, order: 'asc' }], ID, {
        cursor: (r) => r.id === cursorRow.id,
        take: 4,
      })
      expect(author!.posts.map((p) => p.id)).toEqual(expected.map((p) => p.id))
      expect(rowsWithColumn(log, 'slug')).toBeLessThanOrEqual(4)
    })

    // The window is built by the query strategy. (Under the join strategy children arrive as JSON,
    // whose timestamptz values carry their offset, while adapter-pg reads timestamptz correctly only
    // in UTC sessions; this test database's server runs in a local time zone.)
    test('the SQL window keeps every value type intact', async () => {
      const result = await client.author.findMany({
        orderBy: { id: 'asc' },
        relationLoadStrategy: 'query',
        include: { posts: { orderBy: { createdAt: 'desc' }, take: 2 } },
      })

      for (const author of result) {
        const expected = paginate(childrenOf(author.id), [{ value: (r) => r.createdAt, order: 'desc' }], ID, {
          take: 2,
        })
        expect(author.posts).toEqual(expected)
      }
    })

    test('implicit many-to-many keeps returning the same results', async () => {
      const result = await client.post.findMany({
        where: { authorId: authors[1].id },
        orderBy: { id: 'asc' },
        include: { tags: { orderBy: { name: 'asc' }, take: 1 } },
      })

      expect(result.map((post) => post.tags.map((t) => t.name))).toEqual([
        ['green'],
        ['blue'],
        ['blue'],
        ['green'],
        ['blue'],
      ])
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: `
        Features B and C move nested pagination and distinct into SQL on
        PostgreSQL only; other providers keep in-memory processing.
      `,
    },
  },
)
