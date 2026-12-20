import { Operation } from '@prisma-lossless/client-common'
import type { Decimal } from '@prisma-lossless/client-runtime-utils'

import { JsonObject } from './Json'
import { OperationPayload } from './Payload'
import { Skip } from './Skip'
import { Compute, Equals, PatchFlat, Select } from './Utils'

export type Count<O> = { [K in keyof O]: Count<number> } & {}

// prettier-ignore
export type GetFindResult<P extends OperationPayload, A, GlobalOmitOptions> =
  Equals<A, any> extends 1 ? DefaultSelection<P, A, GlobalOmitOptions> :
  A extends
  | { select: infer S extends object } & Record<string, unknown>
  | { include: infer I extends object } & Record<string, unknown>
  ? {
      [K in keyof S | keyof I as (S & I)[K] extends false | undefined | Skip | null ? never : K]:
        (S & I)[K] extends object
        ? P extends SelectablePayloadFields<K, (infer O)[]>
          ? O extends OperationPayload ? GetFindResult<O, (S & I)[K], GlobalOmitOptions>[] : never
          : P extends SelectablePayloadFields<K, infer O | null>
            ? O extends OperationPayload ? GetFindResult<O, (S & I)[K], GlobalOmitOptions> | SelectField<P, K> & null : never
            : K extends '_count'
              ? Count<GetFindResult<P, (S & I)[K], GlobalOmitOptions>>
              : never
        : P extends SelectablePayloadFields<K, (infer O)[]>
          ? O extends OperationPayload ? DefaultSelection<O, {}, GlobalOmitOptions>[] : never
          : P extends SelectablePayloadFields<K, infer O | null>
            ? O extends OperationPayload ? DefaultSelection<O, {}, GlobalOmitOptions> | SelectField<P, K> & null : never
            : P extends { scalars: { [k in K]: infer O } }
              ? O
              : K extends '_count'
                ? Count<P['objects']>
                : never
    } & (
      A extends { include: any } & Record<string, unknown>
        // The `A & { omit: ['omit'] }` hack is necessary because otherwise, when we have nested `select` or `include`,
        // TypeScript at some point gives up remembering what keys `A` has exactly and discards the `omit` for whatever
        // reason. Splitting the top-level conditional type above into two separate branches and handling `select` and
        // `include` separately so we don't need to use `A extends { include: any } & Record<string, unknown>` above in
        // this branch here makes zero difference. Re-adding the `omit` key here makes TypeScript remember it.
        ? DefaultSelection<P, A & { omit: A['omit'] }, GlobalOmitOptions>
        : unknown
    )
  : DefaultSelection<P, A, GlobalOmitOptions>

// prettier-ignore
export type SelectablePayloadFields<K extends PropertyKey, O> =
  | { objects: { [k in K]: O } }
  | { composites: { [k in K]: O } }

// prettier-ignore
export type SelectField<P extends SelectablePayloadFields<any, any>, K extends PropertyKey> =
  P extends { objects: Record<K, any> }
  ? P['objects'][K]
  : P extends { composites: Record<K, any> }
    ? P['composites'][K]
    : never

// prettier-ignore
export type DefaultSelection<Payload extends OperationPayload, Args = {}, GlobalOmitOptions = {}> =
  Args extends { omit: infer LocalOmit }
    // Both local and global omit, local settings override globals
    ? ApplyOmit<UnwrapPayload<{ default: Payload }>['default'], PatchFlat<LocalOmit, ExtractGlobalOmit<GlobalOmitOptions, Uncapitalize<Payload['name']>>>>
    // global only
    : ApplyOmit<UnwrapPayload<{ default: Payload }>['default'], ExtractGlobalOmit<GlobalOmitOptions, Uncapitalize<Payload['name']>>>

// prettier-ignore
export type UnwrapPayload<P> = {} extends P ? unknown : {
  [K in keyof P]:
    P[K] extends { scalars: infer S, composites: infer C }[]
    ? Array<S & UnwrapPayload<C>>
    : P[K] extends { scalars: infer S, composites: infer C } | null
      ? S & UnwrapPayload<C> | Select<P[K], null>
      : never
};

export type ApplyOmit<T, OmitConfig> = Compute<{
  [K in keyof T as OmitValue<OmitConfig, K> extends true ? never : K]: T[K]
}>

export type OmitValue<Omit, Key> = Key extends keyof Omit ? Omit[Key] : false

export type GetCountResult<A> = A extends { select: infer S } ? (S extends true ? number : Count<S>) : number

// Prisma Lossless fork (H-4): `_elementCount` and `_elementSum` over JSON array elements (PostgreSQL).
// Prisma Lossless fork (H-12 P1): `_metrics`, aligned with the `metrics` argument (PostgreSQL).
export type Aggregate = '_count' | '_max' | '_min' | '_avg' | '_sum' | '_elementCount' | '_elementSum' | '_metrics'

/**
 * Prisma Lossless fork (H-12 P1): the `_metrics` tuple of an aggregate call, element by element from
 * its `metrics` tuple: `bigint` for a count (never null), `Decimal | null` for a sum.
 */
export type MetricsResult<M> = M extends readonly unknown[]
  ? // Keyed on the element's keys: an element inferred from a literal with a `where` does not
    // structurally satisfy `{ count: unknown }` in the generated client's inference.
    { -readonly [I in keyof M]: 'count' extends keyof M[I] ? bigint : Decimal | null }
  : never

// prettier-ignore
export type GetAggregateResult<P extends OperationPayload, A> = {
  [K in keyof A as K extends Aggregate ? K : never]:
    K extends '_count'
    ? A[K] extends true ? number : Count<A[K]>
    : K extends '_metrics'
    ? A extends { metrics: infer M } ? MetricsResult<M> : never
    : K extends '_elementCount'
    ? { [J in keyof A[K] & string]: number }
    : K extends '_elementSum'
    ? { [J in keyof A[K] & string]: Decimal | null }
    : { [J in keyof A[K] & string]: P['scalars'][J] | null }
}

export type GetBatchResult = { count: number }

/** Prisma Lossless fork (H-12 P3): a value of a `keysetAfter` tuple. */
export type KeysetValue = string | number | bigint | boolean | Date | Decimal

type FieldValue<S, K> = K extends keyof S ? NonNullable<S[K]> : never
type ElementOf<F> = F[Extract<number, keyof F>]

/**
 * Prisma Lossless fork (H-12 P3): the value type of one orderBy entry (a field or `_coalesce`). Read
 * through keys and indexed access: an entry inferred from a literal does not structurally satisfy
 * `{ _coalesce: { fields: .. } }` in the generated client's inference (as for `MetricsResult`).
 */
type KeysetKeyValue<S, E> = '_coalesce' extends keyof E
  ? CoalesceKeyValue<S, E[Extract<'_coalesce', keyof E>]>
  : { [K in keyof E]: 'as' extends keyof E[K] ? JsonTextKeyValue : FieldValue<S, K> }[keyof E]
/**
 * Prisma Lossless fork (raw SQL sweep, I-3): the position of a JSON text key (`{ path, as: 'text' }`):
 * its text, or null where the path is missing.
 */
type JsonTextKeyValue = string | null
type CoalesceKeyValue<S, C> = 'fields' extends keyof C ? FieldValue<S, ElementOf<C[Extract<'fields', keyof C>]>> : never

/** Prisma Lossless fork (H-12 P3): the `keysetAfter` tuple of an orderBy (one entry or a tuple). */
export type KeysetValues<S, O> = O extends readonly unknown[]
  ? { -readonly [I in keyof O]: KeysetKeyValue<S, O[I]> }
  : [KeysetKeyValue<S, O>]

/**
 * Prisma Lossless fork (H-12 P3, H-17): `{}` when the call's `keysetAfter` matches its orderBy keys,
 * else `{ keysetAfter: <expected tuple> }`, which the call's arguments then fail to satisfy.
 *
 * Only a concrete keyset is checked: a `keysetAfter` the call's arguments always carry, typed as a
 * fixed-length tuple. Arguments of a declared type (a function forwarding a `FindManyArgs` value,
 * whose `keysetAfter` is optional and whose `orderBy` is not a literal) and keysets of a
 * variable-length array type are left to the query compiler's runtime check.
 */
export type KeysetAfterCheck<T, P extends OperationPayload> = 'keysetAfter' extends keyof T
  ? 'orderBy' extends keyof T
    ? {} extends Pick<T, Extract<'keysetAfter', keyof T>>
      ? {}
      : IsFixedLengthTuple<NonNullable<KeysetArg<T, 'keysetAfter'>>> extends true
        ? NonNullable<KeysetArg<T, 'keysetAfter'>> extends KeysetValues<
            P['scalars'],
            NonNullable<KeysetArg<T, 'orderBy'>>
          >
          ? {}
          : { keysetAfter: KeysetValues<P['scalars'], NonNullable<KeysetArg<T, 'orderBy'>>> }
        : {}
    : {}
  : {}
/** Whether `A` is a tuple of a known length (not `X[]` or `[X, ...X[]]`). */
type IsFixedLengthTuple<A> = A extends readonly unknown[] ? (number extends A['length'] ? false : true) : false
/** Keyed access to the call's arguments (see `KeysetKeyValue`). */
type KeysetArg<T, K extends string> = T[Extract<K, keyof T>]

/**
 * Prisma Lossless fork (H-12 P2): a `by` field unnested with `{ path }` is the text of a JSON string
 * element: `string` instead of the field's Json type. Keyed on the entry's keys, as `MetricsResult`.
 */
export type UnnestedStringKeys<Row, A> = A extends { unnest: infer U }
  ? { [K in keyof Row]: K extends keyof U ? ('path' extends keyof U[K] ? string : Row[K]) : Row[K] }
  : Row

// prettier-ignore
export type GetGroupByResult<P extends OperationPayload, A> =
  A extends { by: string[] }
  ? Array<GetAggregateResult<P, A> & UnnestedStringKeys<{ [K in A['by'][number]]: P['scalars'][K] }, A>>
  : A extends { by: string }
    ? Array<GetAggregateResult<P, A> & UnnestedStringKeys<{ [K in A['by']]: P['scalars'][K]}, A>>
    : {}[]

// prettier-ignore
export type GetResult<Payload extends OperationPayload, Args, OperationName extends Operation = 'findUniqueOrThrow', GlobalOmitOptions = {}> = {
  findUnique: GetFindResult<Payload, Args, GlobalOmitOptions> | null,
  findUniqueOrThrow: GetFindResult<Payload, Args, GlobalOmitOptions>,
  findFirst: GetFindResult<Payload, Args, GlobalOmitOptions> | null,
  findFirstOrThrow: GetFindResult<Payload, Args, GlobalOmitOptions>,
  findMany: GetFindResult<Payload, Args, GlobalOmitOptions>[],
  create: GetFindResult<Payload, Args, GlobalOmitOptions>,
  createMany: GetBatchResult,
  createManyAndReturn: GetFindResult<Payload, Args, GlobalOmitOptions>[],
  update: GetFindResult<Payload, Args, GlobalOmitOptions>,
  updateMany: GetBatchResult,
  updateManyAndReturn: GetFindResult<Payload, Args, GlobalOmitOptions>[],
  upsert: GetFindResult<Payload, Args, GlobalOmitOptions>,
  delete: GetFindResult<Payload, Args, GlobalOmitOptions>,
  deleteMany: GetBatchResult,
  aggregate: GetAggregateResult<Payload, Args>,
  count: GetCountResult<Args>,
  groupBy: GetGroupByResult<Payload, Args>,
  $queryRaw: unknown,
  $queryRawTyped: unknown,
  $executeRaw: number,
  $queryRawUnsafe: unknown,
  $executeRawUnsafe: number,
  $runCommandRaw: JsonObject,
  findRaw: JsonObject,
  aggregateRaw: JsonObject,
}[OperationName]

// prettier-ignore
export type ExtractGlobalOmit<Options, ModelName extends string> =
  Options extends { omit: { [K in ModelName]: infer GlobalOmit } }
  ? GlobalOmit
  : {}
