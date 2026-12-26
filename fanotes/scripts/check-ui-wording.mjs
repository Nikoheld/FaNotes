// FN-79, FN-80, FN-82, FN-84: the interface uses one word for one thing, no file format or tool from the early days, and
// one way to write dates. The words are in ui-words.json.
//   1. no shown text (German source and its English, French and Italian version) uses a word that was replaced
//   2. every date and time on screen uses getUiDateLocale() with a named format, never a purely numeric English date
// Run: node scripts/check-ui-wording.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { listSourceFiles, scanSource } from './lib/i18n-source-scan.mjs'

const ts = createRequire(import.meta.url)('typescript')
const root = fileURLToPath(new URL('..', import.meta.url))
const words = JSON.parse(readFileSync(new URL('./ui-words.json', import.meta.url), 'utf8'))
const skipped = new Set(JSON.parse(readFileSync(new URL('./i18n-catalog-allow.json', import.meta.url), 'utf8')).skipFiles)
const catalogs = Object.fromEntries(['en', 'fr', 'it'].map((language) => [language, JSON.parse(readFileSync(join(root, `resources/i18n/${language}.json`), 'utf8'))]))
const rules = words.replaced.map((rule) => ({ ...rule, pattern: new RegExp(rule.old, 'u') }))
const allowed = new Set(words.allowedTexts.map((entry) => entry.text))
const starts = words.allowedStarts.map((entry) => entry.text)
const problems = []
let texts = 0

const seen = new Set()
const judge = (language, text, where) => {
  for (const rule of rules) {
    if (rule.languages.includes(language) && rule.pattern.test(text)) problems.push(`${where} (${language}) «${text}»: ${rule.use}`)
  }
}
const DATE_CALLS = new Set(['toLocaleDateString', 'toLocaleTimeString'])
const DATE_OPTIONS = /\b(?:dateStyle|timeStyle|weekday|day|month|year|hour|minute)\s*:/u
/** Files that read or write dates for a machine, or get the locale handed in. */
const DATE_FILES = new Set(words.dateFiles.map((entry) => entry.file))

for (const path of listSourceFiles(root, (file) => skipped.has(file))) {
  const source = readFileSync(join(root, path), 'utf8')
  for (const hit of scanSource(path, source)) {
    const text = hit.text.replace(/\s+/gu, ' ').trim()
    if (!text || allowed.has(text) || seen.has(text) || starts.some((start) => text.startsWith(start))) continue
    seen.add(text)
    texts += 1
    judge('de', text, `${path}:${hit.line}`)
    for (const [language, catalog] of Object.entries(catalogs)) if (typeof catalog[text] === 'string') judge(language, catalog[text], `${path}:${hit.line}`)
  }
  if (path.startsWith('electron/') || DATE_FILES.has(path)) continue
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (node) => {
    let args = null
    if (ts.isNewExpression(node) && node.expression.getText(file) === 'Intl.DateTimeFormat') args = node.arguments ?? []
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text
      const options = node.arguments[1]?.getText(file) ?? ''
      if (DATE_CALLS.has(name) || (name === 'toLocaleString' && (DATE_OPTIONS.test(options) || /\bDate\(/u.test(node.expression.expression.getText(file))))) args = node.arguments
    }
    if (args) {
      const where = `${path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`
      const options = args[1]?.getText(file) ?? ''
      if (args[0]?.getText(file) !== 'getUiDateLocale()') problems.push(`${where} a date with another locale than getUiDateLocale()`)
      if (!options) problems.push(`${where} a date without a format reads 12/26/2026 in English; use { dateStyle: 'medium' }`)
      else if (/\bmonth\s*:\s*'(?:numeric|2-digit)'|dateStyle\s*:\s*'short'/u.test(options)) problems.push(`${where} a date with a numeric month; use month: 'short'`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
}
if (problems.length) {
  console.error(`${problems.join('\n')}\n\n${problems.length} problem(s). The words are explained in scripts/ui-words.json.`)
  process.exit(1)
}
console.log(`ui wording: ok (${texts} texts, ${rules.length} replaced words)`)
