import type { DMMF } from '@prisma-lossless/dmmf'
import { describe, expect, test } from 'vitest'

import { runCompilerHooks } from '../compiler-hooks/runCompilerHooks'

// Prisma Lossless fork (H-18): the compiler hook runner, ported from 7.8.0-lossless.

const schemaFiles: readonly (readonly [string, string])[] = [['schema.prisma', 'model User { id Int @id }']]
const dmmf = { datamodel: { models: [] } } as unknown as DMMF.Document

/** Runs the given hooks (typed loosely, to exercise malformed ones) and returns the thrown message. */
function failureOf(compilerHooks: readonly unknown[]): string {
  try {
    runCompilerHooks({ compilerHooks: compilerHooks as never, schemaFiles, dmmf })
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('expected runCompilerHooks to throw')
}

describe('runCompilerHooks', () => {
  test('returns when there are no hooks', () => {
    expect(() => runCompilerHooks({ compilerHooks: [], schemaFiles, dmmf })).not.toThrow()
  })

  test('returns when every hook returns no diagnostics, passing a frozen input', () => {
    const seen: unknown[] = []
    const check = (input: unknown) => {
      seen.push(input)
      return []
    }
    runCompilerHooks({ compilerHooks: [{ name: 'a', check }], schemaFiles, dmmf })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toEqual({ schemaFiles, dmmf })
    expect(Object.isFrozen(seen[0])).toBe(true)
  })

  test('reports every diagnostic of every hook, in order, with its location', () => {
    expect(
      failureOf([
        {
          name: 'naming',
          check: () => [
            { code: 'N1', message: 'no file' },
            { code: 'N2', message: 'a file', fileName: 'schema.prisma' },
            { code: 'N3', message: 'a span', fileName: 'schema.prisma', start: 0, end: 5 },
          ],
        },
        { name: 'clean', check: () => [] },
        { name: 'other', check: () => [{ code: 'O1', message: 'second hook' }] },
      ]),
    ).toMatchInlineSnapshot(`
      "Compiler hook validation failed:
      - [compiler hook "naming"] N1: no file
      - [compiler hook "naming"] N2 schema.prisma: a file
      - [compiler hook "naming"] N3 schema.prisma:0-5: a span
      - [compiler hook "other"] O1: second hook"
    `)
  })

  test('reports malformed and duplicated hooks, throwing and asynchronous checks, and non-array results', () => {
    expect(
      failureOf([
        { name: '', check: () => [] },
        { name: 'extra', check: () => [], severity: 'error' },
        { name: 'dup', check: () => [] },
        { name: 'dup', check: () => [] },
        {
          name: 'throws',
          check: () => {
            throw new Error('boom')
          },
        },
        {
          name: 'throws-string',
          check: () => {
            throw 'plain'
          },
        },
        { name: 'async', check: () => Promise.resolve([]) },
        { name: 'object', check: () => ({ code: 'X', message: 'not in an array' }) },
      ]),
    ).toMatchInlineSnapshot(`
      "Compiler hook validation failed:
      - [unnamed compiler hook] Invalid hook configuration.
      - [unnamed compiler hook] Invalid hook configuration.
      - [compiler hook "dup"] Hook names must be unique.
      - [compiler hook "throws"] boom
      - [compiler hook "throws-string"] plain
      - [compiler hook "async"] Hooks must return synchronously.
      - [compiler hook "object"] Hook result must be an array of diagnostics."
    `)
  })

  test.each([
    { case: 'not an object', diagnostic: 'N1: message' },
    { case: 'an array', diagnostic: ['N1', 'message'] },
    { case: 'an unknown key', diagnostic: { code: 'N1', message: 'm', severity: 'error' } },
    { case: 'an empty code', diagnostic: { code: '', message: 'm' } },
    { case: 'an empty message', diagnostic: { code: 'N1', message: '' } },
    { case: 'a position without a file', diagnostic: { code: 'N1', message: 'm', start: 0, end: 1 } },
    { case: 'an empty file name', diagnostic: { code: 'N1', message: 'm', fileName: '' } },
    { case: 'only a start', diagnostic: { code: 'N1', message: 'm', fileName: 'f', start: 0 } },
    { case: 'a fractional start', diagnostic: { code: 'N1', message: 'm', fileName: 'f', start: 0.5, end: 1 } },
    { case: 'a negative start', diagnostic: { code: 'N1', message: 'm', fileName: 'f', start: -1, end: 1 } },
    { case: 'an end before the start', diagnostic: { code: 'N1', message: 'm', fileName: 'f', start: 3, end: 2 } },
  ])('refuses a diagnostic with $case', ({ diagnostic }) => {
    expect(failureOf([{ name: 'h', check: () => [diagnostic] }])).toBe(
      'Compiler hook validation failed:\n- [compiler hook "h"] Hook returned an invalid diagnostic.',
    )
  })
})
