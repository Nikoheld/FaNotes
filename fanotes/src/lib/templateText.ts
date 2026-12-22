/**
 * Template rules map a German sentence with placeholders to its English counterpart. They translate strings that
 * are composed at runtime ("„Mathe“ wurde installiert.") where the catalog cannot hold every possible value.
 *
 * Placeholders in both texts: {pN} text kept as it is (names, paths, numbers), {cN} text translated through the
 * catalog when it is a known phrase and kept otherwise, {nN} digits only, {vN} a version-like token.
 */
export type TemplateRule = readonly [german: string, english: string]

type CompiledTemplate = { expression: RegExp, kinds: string[], german: string, english: string, prefix: string }

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const PLACEHOLDER = /\{([pcnv]\d)\}/gu

const literalLength = (german: string) => german.replace(PLACEHOLDER, '').length

/** Compiles the rules, the most specific (most fixed text) first, so a general rule never shadows a precise one. */
export const compileTemplateRules = (rules: ReadonlyArray<TemplateRule>): CompiledTemplate[] => [...rules].sort((left, right) => literalLength(right[0]) - literalLength(left[0])).map(([german, english]) => {
  const kinds: string[] = []
  const firstPlaceholder = german.search(/\{[pcnv]\d\}/u)
  const prefix = firstPlaceholder === -1 ? german : german.slice(0, firstPlaceholder)
  let pattern = ''
  let cursor = 0
  for (const match of german.matchAll(PLACEHOLDER)) {
    pattern += escapeRegExp(german.slice(cursor, match.index))
    kinds.push(match[1])
    pattern += match[1].startsWith('n') ? '(\\d+)' : match[1].startsWith('v') ? '(\\d+(?:\\.\\d+)+(?:-[\\w.]+)?)' : '([\\s\\S]+?)'
    cursor = (match.index ?? 0) + match[0].length
  }
  pattern += escapeRegExp(german.slice(cursor))
  // A space in the template also matches a line break (confirm dialogs put the address on its own line).
  pattern = pattern.replace(/ /gu, '\\s+')
  return { expression: new RegExp(`^${pattern}$`, 'u'), kinds, german, english, prefix }
})

/** The German template `source` was made from and what stands at its placeholders, or `null`. */
export const matchTemplate = (compiled: ReadonlyArray<CompiledTemplate>, source: string): { template: string, values: Record<string, string> } | null => {
  for (const rule of compiled) {
    if (rule.prefix && !source.startsWith(rule.prefix)) continue
    const match = rule.expression.exec(source)
    if (match) return { template: rule.german, values: Object.fromEntries(rule.kinds.map((name, index) => [name, match[index + 1]])) }
  }
  return null
}

/** English text for `source`, or `null` when no rule matches. `translateInner` handles the {cN} placeholders. */
export const applyTemplateRules = (compiled: ReadonlyArray<CompiledTemplate>, source: string, translateInner: (value: string) => string): string | null => {
  for (const rule of compiled) {
    if (rule.prefix && !source.startsWith(rule.prefix)) continue
    const match = rule.expression.exec(source)
    if (!match) continue
    const values = new Map<string, string>()
    rule.kinds.forEach((name, index) => values.set(name, name.startsWith('c') ? translateInner(match[index + 1]) : match[index + 1]))
    return rule.english.replace(PLACEHOLDER, (_all, name: string) => values.get(name) ?? '')
  }
  return null
}
