import { PrismaPg } from '@prisma-lossless/adapter-pg'

import { NewPrismaClient } from '../_utils/types'
import { CountedQuery, countingAdapterFactory } from '../nested-pagination/_counting-adapter'
import testMatrix from './_matrix'
// @ts-ignore
import type { PrismaClient } from './generated/prisma/client'

declare const newPrismaClient: NewPrismaClient<PrismaClient, typeof PrismaClient>

// Prisma Lossless fork (feature G): `relationLoadStrategy = "query"` in the client generator keeps
// unspecified queries on the query strategy while an explicit `relationLoadStrategy: 'join'` runs a
// read as one SQL statement; with `strictRelationLoadStrategy` such a join never falls back.

const ONE_STATEMENT = /cannot run as one SQL statement/

const byId = { orderBy: { id: 'asc' } } as const
const deep = {
  posts: {
    ...byId,
    include: { comments: { ...byId, include: { votes: byId } } },
  },
} as const

testMatrix.setupTestSuite(
  ({ strict }, _suiteMeta, _clientMeta, _cliMeta, info) => {
    const log: CountedQuery[] = []
    let client: PrismaClient

    beforeAll(async () => {
      client = newPrismaClient({
        adapter: countingAdapterFactory(new PrismaPg({ connectionString: info.databaseUrl }), log),
      })

      await client.author.createMany({
        data: [
          { id: 1, name: 'Ada' },
          { id: 2, name: 'Bo' },
        ],
      })
      await client.tag.createMany({
        data: [
          { id: 1, name: 'x' },
          { id: 2, name: 'x' },
          { id: 3, name: 'y' },
        ],
      })
      for (const id of [1, 2, 3, 4]) {
        await client.post.create({
          data: {
            id,
            title: id % 2 === 0 ? 'even' : 'odd',
            meta: { kind: id % 2 },
            authorId: id <= 2 ? 1 : 2,
            tags: { connect: [{ id: 1 }, { id: 2 }, { id: 3 }] },
          },
        })
        for (const c of [1, 2]) {
          const commentId = id * 10 + c
          await client.comment.create({ data: { id: commentId, body: `c${commentId}`, postId: id } })
          await client.vote.createMany({
            data: [
              { id: commentId * 10 + 1, up: true, commentId },
              { id: commentId * 10 + 2, up: false, commentId },
            ],
          })
        }
      }
    })

    afterAll(async () => {
      await client.$disconnect()
    })

    beforeEach(() => {
      log.length = 0
    })

    test('a query without a strategy uses the generator default (query)', async () => {
      const author = await client.author.findUnique({ where: { id: 1 }, include: deep })

      expect(author?.posts.flatMap((p) => p.comments.flatMap((c) => c.votes))).toHaveLength(8)
      expect(log).toHaveLength(4)
      expect(log.some((q) => q.sql.includes('LATERAL'))).toBe(false)
    })

    test('an explicit join runs findUnique and findFirst four levels deep as one statement', async () => {
      const viaQueries = await client.author.findUnique({ where: { id: 1 }, include: deep })
      log.length = 0

      const viaJoin = await client.author.findUnique({
        where: { id: 1 },
        include: deep,
        relationLoadStrategy: 'join',
      })
      expect(log).toHaveLength(1)
      expect(viaJoin).toEqual(viaQueries)

      log.length = 0
      const first = await client.author.findFirst({
        where: { name: 'Bo' },
        include: deep,
        relationLoadStrategy: 'join',
      })
      expect(log).toHaveLength(1)
      expect(first?.posts.map((p) => p.id)).toEqual([3, 4])
    })

    test('the negative-take reversal and a native distinct stay one statement', async () => {
      const last = await client.post.findMany({
        ...byId,
        take: -2,
        include: { comments: byId },
        relationLoadStrategy: 'join',
      })
      expect(last.map((p) => p.id)).toEqual([3, 4])
      expect(log).toHaveLength(1)

      log.length = 0
      const authors = await client.author.findMany({
        ...byId,
        include: { posts: { distinct: ['title'], orderBy: [{ title: 'asc' }, { id: 'asc' }] } },
        relationLoadStrategy: 'join',
      })
      expect(authors.map((a) => a.posts.map((p) => p.id))).toEqual([
        [2, 1],
        [4, 3],
      ])
      expect(log).toHaveLength(1)
    })

    test('a json distinct without orderBy is de-duplicated, not a database error', async () => {
      if (strict === 'true') {
        await expect(client.post.findMany({ distinct: ['meta'], relationLoadStrategy: 'join' })).rejects.toThrow(
          /`@db.Json` or `@db.Xml` field cannot be compared in SQL/,
        )
        expect(log).toHaveLength(0)
      } else {
        const posts = await client.post.findMany({ distinct: ['meta'], relationLoadStrategy: 'join' })
        expect(posts).toHaveLength(2)
      }
    })

    const cases = [
      {
        name: 'a top-level cursor',
        run: (c: PrismaClient) =>
          c.post.findMany({
            ...byId,
            cursor: { id: 2 },
            take: 2,
            include: { comments: byId },
            relationLoadStrategy: 'join',
          }),
        reason: /a `cursor` on the query needs the `query` strategy/,
        expected: (r: unknown) => expect((r as { id: number }[]).map((p) => p.id)).toEqual([2, 3]),
      },
      {
        name: 'a nested cursor',
        run: (c: PrismaClient) =>
          c.author.findUnique({
            where: { id: 1 },
            include: { posts: { ...byId, include: { comments: { ...byId, cursor: { id: 12 } } } } },
            relationLoadStrategy: 'join',
          }),
        reason: /a `cursor` on `posts.comments` needs the `query` strategy/,
        expected: (r: unknown) =>
          expect(
            (r as { posts: { comments: { id: number }[] }[] }).posts.map((p) => p.comments.map((c) => c.id)),
          ).toEqual([[12], []]),
      },
      {
        name: 'a distinct whose orderBy does not start with its fields',
        run: (c: PrismaClient) =>
          c.author.findMany({
            ...byId,
            include: { posts: { distinct: ['title'], ...byId } },
            relationLoadStrategy: 'join',
          }),
        reason: /`orderBy` does not start with the `distinct` fields/,
        expected: (r: unknown) =>
          expect((r as { posts: { id: number }[] }[]).map((a) => a.posts.map((p) => p.id))).toEqual([
            [1, 2],
            [3, 4],
          ]),
      },
      {
        name: 'a many-to-many distinct',
        run: (c: PrismaClient) =>
          c.post.findUnique({
            where: { id: 1 },
            include: { tags: { distinct: ['name'], ...byId } },
            relationLoadStrategy: 'join',
          }),
        reason: /the `distinct` on `tags` cannot be a `DISTINCT ON` \(a many-to-many relation/,
        expected: (r: unknown) => expect((r as { tags: { id: number }[] }).tags.map((t) => t.id)).toEqual([1, 3]),
      },
    ]

    for (const c of cases) {
      test(`${c.name}: ${strict === 'true' ? 'refused before any statement' : 'falls back as before'}`, async () => {
        if (strict === 'true') {
          await expect(c.run(client)).rejects.toThrow(ONE_STATEMENT)
          await expect(c.run(client)).rejects.toThrow(c.reason)
          expect(log).toHaveLength(0)
        } else {
          c.expected(await c.run(client))
        }
      })
    }

    test('strict mode never refuses a query without an explicit join', async () => {
      const page = await client.post.findMany({ ...byId, cursor: { id: 2 }, take: 2 })
      expect(page.map((p) => p.id)).toEqual([2, 3])
    })
  },
  {
    optOut: {
      from: ['sqlite', 'mysql', 'mongodb', 'cockroachdb', 'sqlserver'],
      reason: `
        Feature G is exercised on PostgreSQL; the engine tests cover the
        other connectors' strategy defaults.
      `,
    },
  },
)
