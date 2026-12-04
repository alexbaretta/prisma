// Types only: a value import would bundle the config loader (c12, giget) into every consumer of internals.
import type { PrismaCompilerHook, PrismaCompilerHookDiagnostic, PrismaCompilerHookInput } from '@prisma-lossless/config'

/** Prisma Lossless fork (H-18): what `runCompilerHooks` checks and hands to each hook. */
export type RunCompilerHooksInput = PrismaCompilerHookInput & {
  readonly compilerHooks: readonly PrismaCompilerHook[]
}

/**
 * Prisma Lossless fork (H-18), ported from 7.8.0-lossless: runs each configured compiler hook against
 * the compiled schema, in order, and throws one Error listing every problem (each diagnostic, and each
 * hook that is malformed, duplicated by name, throws, returns asynchronously or returns a malformed
 * result). Returns normally when every hook returns no diagnostics.
 */
export function runCompilerHooks({ compilerHooks, schemaFiles, dmmf }: RunCompilerHooksInput): void {
  const problems: string[] = []
  const names = new Set<string>()
  const input: PrismaCompilerHookInput = Object.freeze({ schemaFiles, dmmf })

  for (const hook of compilerHooks) {
    if (!isPrismaCompilerHook(hook)) {
      problems.push('[unnamed compiler hook] Invalid hook configuration.')
      continue
    }
    const label = `[compiler hook ${JSON.stringify(hook.name)}]`
    if (names.has(hook.name)) {
      problems.push(`${label} Hook names must be unique.`)
    }
    names.add(hook.name)

    let result: unknown
    try {
      result = hook.check(input)
    } catch (error) {
      problems.push(`${label} ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (isThenable(result)) {
      problems.push(`${label} Hooks must return synchronously.`)
      continue
    }
    if (!Array.isArray(result)) {
      problems.push(`${label} Hook result must be an array of diagnostics.`)
      continue
    }
    for (const diagnostic of result as unknown[]) {
      if (!isCompilerHookDiagnostic(diagnostic)) {
        problems.push(`${label} Hook returned an invalid diagnostic.`)
        continue
      }
      problems.push(`${label} ${formatDiagnostic(diagnostic)}`)
    }
  }

  if (problems.length > 0) {
    throw new Error(`Compiler hook validation failed:\n${problems.map((problem) => `- ${problem}`).join('\n')}`)
  }
}

/**
 * A plain object with exactly a non-empty string `name` and a function `check`. `defineConfig` checks the
 * same contract when the config is loaded; this check covers hooks reaching getGenerators otherwise.
 */
function isPrismaCompilerHook(value: unknown): value is PrismaCompilerHook {
  if (!isPlainObject(value)) {
    return false
  }
  const keys = Object.keys(value)
  return (
    keys.length === 2 &&
    keys.includes('name') &&
    keys.includes('check') &&
    isNonEmptyString(value['name']) &&
    typeof value['check'] === 'function'
  )
}

const DIAGNOSTIC_KEYS: readonly string[] = ['code', 'message', 'fileName', 'start', 'end']

/**
 * A plain object with only diagnostic keys, a non-empty `code` and `message`, and a position only within
 * a file: `start` and `end` both absent, or both integers with `0 <= start <= end`.
 */
function isCompilerHookDiagnostic(value: unknown): value is PrismaCompilerHookDiagnostic {
  if (!isPlainObject(value) || Object.keys(value).some((key) => !DIAGNOSTIC_KEYS.includes(key))) {
    return false
  }
  const { code, message, fileName, start, end } = value
  if (!isNonEmptyString(code) || !isNonEmptyString(message)) {
    return false
  }
  if (fileName === undefined) {
    return start === undefined && end === undefined
  }
  if (!isNonEmptyString(fileName)) {
    return false
  }
  if (start === undefined && end === undefined) {
    return true
  }
  return Number.isInteger(start) && Number.isInteger(end) && Number(start) >= 0 && Number(end) >= Number(start)
}

/** `<code>: <message>`, with ` <file>` or ` <file>:<start>-<end>` after the code when given. */
function formatDiagnostic(diagnostic: PrismaCompilerHookDiagnostic): string {
  const location =
    diagnostic.fileName === undefined
      ? ''
      : diagnostic.start === undefined
        ? ` ${diagnostic.fileName}`
        : ` ${diagnostic.fileName}:${diagnostic.start}-${diagnostic.end}`
  return `${diagnostic.code}${location}: ${diagnostic.message}`
}

function isThenable(value: unknown): boolean {
  return (
    ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}
