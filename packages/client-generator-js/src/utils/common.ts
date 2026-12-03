import type * as DMMF from '@prisma-lossless/dmmf'

export const needNamespace = {
  Json: 'JsonValue',
  Decimal: 'Decimal',
  Bytes: 'Bytes',
}

export function needsNamespace(field: DMMF.Field): boolean {
  if (field.kind === 'object') {
    return true
  }

  if (field.kind === 'scalar') {
    return field.type === 'Json' || field.type === 'Decimal' || field.type === 'Bytes'
  }
  return false
}

export const GraphQLScalarToJSTypeTable = {
  String: 'string',
  Int: 'number',
  Float: 'number',
  Boolean: 'boolean',
  Long: 'number',
  DateTime: ['Date', 'string'],
  ID: 'string',
  UUID: 'string',
  Json: 'JsonValue',
  Bytes: 'Bytes',
  Decimal: ['Decimal', 'DecimalJsLike', 'number', 'string'],
  BigInt: ['bigint', 'number'],
  // Prisma Lossless fork (feature A, H-13): the query schema's database time.
  DatabaseTime: 'DatabaseTime',
}

export const JSOutputTypeToInputType = {
  JsonValue: 'InputJsonValue',
}

export const JSTypeToGraphQLType = {
  string: 'String',
  boolean: 'Boolean',
  object: 'Json',
  symbol: 'Symbol',
}
