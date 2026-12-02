// Canonical JSON for manifest.json. The same value must give the same bytes on every platform (the Kotlin port
// in android/core/.../fanote/FanoteJson.kt follows these rules exactly):
// - object keys sorted by UTF-16 code unit order (plain `<` on strings), keys with `undefined` values dropped;
// - two-space indentation and `\n` line breaks, as `JSON.stringify(value, null, 2)` lays them out, plus one final `\n`;
// - strings escaped as `JSON.stringify` does (", \, \b \f \n \r \t, other controls as \u00xx, lone surrogates as
//   \udxxx, everything else raw UTF-8);
// - numbers only as integers in the safe range. Fractions and exponents are refused: a future field that needs
//   one stores it as a string, so no platform has to agree on float formatting.
import { FanoteError } from './errors'

export const isCanonicalInteger = (value: unknown): value is number => (
  typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)
)

export const canonicalJson = (value: unknown): string => `${write(value, '')}\n`

const write = (value: unknown, indent: string): string => {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!isCanonicalInteger(value)) throw new FanoteError('manifest-invalid', `Manifest numbers must be safe integers (got ${value})`)
    return String(value)
  }
  const inner = `${indent}  `
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return `[\n${value.map((item) => `${inner}${write(item === undefined ? null : item, inner)}`).join(',\n')}\n${indent}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    if (keys.length === 0) return '{}'
    return `{\n${keys.map((key) => `${inner}${JSON.stringify(key)}: ${write((value as Record<string, unknown>)[key], inner)}`).join(',\n')}\n${indent}}`
  }
  throw new FanoteError('manifest-invalid', `Unsupported manifest value of type ${typeof value}`)
}

/** Throws unless every number in `value` is a canonical integer (the rule above). */
export const assertCanonicalNumbers = (value: unknown, depth = 0): void => {
  if (depth > 32) throw new FanoteError('manifest-invalid', 'Manifest nests too deeply')
  if (typeof value === 'number') {
    if (!isCanonicalInteger(value)) throw new FanoteError('manifest-invalid', `Manifest numbers must be safe integers (got ${value})`)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) assertCanonicalNumbers(item, depth + 1)
    return
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) assertCanonicalNumbers(item, depth + 1)
  }
}
