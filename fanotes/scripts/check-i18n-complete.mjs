// FN-78: no German text may be left over in the English, French or Italian interface, not even a single word that does not
// look German ("Stern", "Labor"). check-i18n-catalog recognises German by its words; this check needs no guess: every text
// that is written into the interface must change when it is translated, or be listed as "the same in every language".
//   1. every label, title, hint and text in the renderer goes through the real translator in en, fr and it
//   2. every German text that code hands to uiText, uiSentence, L or localizedCopy has a French and an Italian entry
//   3. no list of German weekday or month names in the code (Intl knows them in every language)
// Run: node scripts/check-i18n-complete.mjs (--list prints every finding as JSON)
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listSourceFiles, scanSource } from './lib/i18n-source-scan.mjs'

const ts = createRequire(import.meta.url)('typescript')
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const allow = JSON.parse(readFileSync(new URL('./i18n-catalog-allow.json', import.meta.url), 'utf8'))
const same = JSON.parse(readFileSync(new URL('./i18n-same-in-every-language.json', import.meta.url), 'utf8'))
const skipped = new Set(allow.skipFiles)
const sameTexts = new Set(same.texts)
const samePatterns = same.patterns.map((pattern) => new RegExp(pattern, 'u'))
const isSame = (text) => !/\p{L}{2}/u.test(text.replace(/\bAlpha\b/gu, '')) || sameTexts.has(text) || samePatterns.some((pattern) => pattern.test(text))

const storage = new Map()
const windowStub = {
  localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, String(value)) } },
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  setTimeout,
  clearTimeout,
  requestIdleCallback: (callback) => { callback(); return 0 },
}
globalThis.window = windowStub
globalThis.document = { documentElement: { lang: '', dataset: {} }, querySelector: () => null, createTreeWalker: () => ({ nextNode: () => null }), body: {} }
globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }
globalThis.Element = class Element {}
globalThis.Text = class Text {}
globalThis.MutationObserver = class { observe() {} disconnect() {} }

const COPY_CALLS = new Set(['uiText', 'uiSentence', 'L'])
const SHOWN = /^(?:jsx-text|jsx-expression|attr:(?:label|title|description|detail|hint|placeholder|alt|aria-label|aria-description|aria-valuetext|data-tooltip|caption|summary|heading|subtitle|message|note|badge|legend|helper|help|emptyLabel|buttonLabel|confirmLabel|cancelLabel|ariaLabel)|prop:(?:label|title|description|detail|hint|placeholder|caption|heading|subtitle|badge|legend|helper|help|tooltip|buttonLabel|confirmLabel|cancelLabel|ariaLabel|aria-label)|call:(?:toast|alert|confirm|setNotice|setError|setHint))$/u
const texts = new Map()
const add = (text, where, kind, variants = [text]) => {
  const clean = text.replaceAll('&nbsp;', ' ').replace(/\s+/gu, ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim()
  if (!clean || isSame(clean)) return
  const known = texts.get(clean)
  if (known) known.where.push(where)
  else texts.set(clean, { kind, where: [where], variants })
}
const problems = []

const plain = (node) => (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null)
for (const path of listSourceFiles(appRoot, (file) => skipped.has(file) || file.startsWith('electron/'))) {
  const source = readFileSync(join(appRoot, path), 'utf8')
  for (const hit of scanSource(path, source)) if (SHOWN.test(hit.context)) add(hit.text, `${path}:${hit.line}`, 'text', hit.variants)
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const at = (node) => `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
  const tables = new Map()
  const localized = []
  // Every string of the German table, the ones a function returns included.
  const collect = (node) => {
    if (ts.isPropertyAssignment(node)) { collect(node.initializer); return }
    const text = plain(node)
    if (text !== null) { add(text, at(node), 'copy'); return }
    if (ts.isTemplateExpression(node)) {
      const fill = (value) => node.head.text + node.templateSpans.map((span) => value(span.expression) + span.literal.text).join('')
      add(fill(() => '3'), at(node), 'copy', [fill(() => '3'), fill((expression) => (expression.getText() === 'page' ? '' : ts.isConditionalExpression(expression) ? plain(expression.whenFalse) ?? '3' : '3')), fill(() => 'Alpha')])
      return
    }
    ts.forEachChild(node, collect)
  }
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) tables.set(node.name.text, node.initializer)
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text
      if (COPY_CALLS.has(name) && node.arguments.length === 2) {
        const german = node.arguments[0]
        if (plain(german) !== null || ts.isTemplateExpression(german)) collect(german)
        else if (ts.isConditionalExpression(german)) { collect(german.whenTrue); collect(german.whenFalse) }
      }
      if (name === 'localizedCopy') localized.push(node.arguments[0])
      // Figure names are positional arguments, not properties.
      if (name === 'define' && node.arguments.length > 1 && plain(node.arguments[1])) add(plain(node.arguments[1]), at(node), 'text')
    }
    if (ts.isArrayLiteralExpression(node) && node.elements.length >= 7) {
      const values = node.elements.map((element) => plain(element))
      if (['Mo', 'Di', 'Mi'].every((day) => values.includes(day)) || ['Montag', 'Dienstag'].every((day) => values.includes(day)) || ['Mai', 'Oktober'].every((month) => values.includes(month))) {
        problems.push(`${at(node)} a list of German weekday or month names; use uiWeekdays() or Intl.DateTimeFormat(getUiLocale())`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  for (const argument of localized) {
    let node = argument
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      let table = tables.get(node.expression.text)
      while (table && (ts.isAsExpression(table) || ts.isSatisfiesExpression(table))) table = table.expression
      node = table && ts.isObjectLiteralExpression(table) ? table.properties.find((property) => property.name?.getText() === argument.name.text) : null
    }
    if (node) collect(node)
    else problems.push(`${at(argument)} localizedCopy: the German table was not found`)
  }
}

// Long messages of the main process are written in pieces ('…' + '…'); the window translates them as one text.
for (const name of readdirSync(join(appRoot, 'electron'))) {
  if (!name.endsWith('.cjs') || name.includes('.test.')) continue
  const source = readFileSync(join(appRoot, 'electron', name), 'utf8')
  for (const match of source.matchAll(/'(?:[^'\\\n]|\\.)*'(?:\s*\n\s*\+\s*'(?:[^'\\\n]|\\.)*')+/gu)) {
    const text = [...match[0].matchAll(/'((?:[^'\\\n]|\\.)*)'/gu)].map(([, piece]) => piece).join('')
    if (/[äöüß]/iu.test(text)) add(text, `electron/${name}`, 'copy')
  }
}

// The tablet app shows its German texts through the same catalogs (android/core UiLanguage.kt), so an entry that no
// screen of the desktop uses may still be one of its texts.
const androidRoot = join(appRoot, '..', 'android')
const ANDROID_SAME = new Set(['‹', '›', '+', '●', '✓', 'Local first'])
const androidTexts = new Map()
for (const part of ['app/src/main', 'core/src/main']) {
  if (!existsSync(join(androidRoot, part))) continue
  for (const name of readdirSync(join(androidRoot, part), { recursive: true })) {
    if (!name.endsWith('.kt')) continue
    const source = readFileSync(join(androidRoot, part, name), 'utf8')
    const literal = String.raw`"((?:[^"\\$]|\\.)*)"`
    for (const pattern of [String.raw`\bui\(\s*${literal}\s*[,)]`, String.raw`\bPaletteCommand\(\s*"[^"]*",\s*${literal}`, String.raw`\bPaletteCommand\(\s*"[^"]*",\s*"[^"]*",\s*"[^"]*",\s*${literal}`]) {
      for (const [, raw] of source.matchAll(new RegExp(pattern, 'gu'))) {
        const text = raw.replaceAll('\\n', '\n').replaceAll('\\"', '"')
        if (text && !ANDROID_SAME.has(text) && !isSame(text)) androidTexts.set(text, `android ${name.split('/').pop()}`)
      }
    }
  }
}

const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const i18n = await server.ssrLoadModule('/src/i18n.ts')
  const catalogs = Object.fromEntries(['en', 'fr', 'it'].map((language) => [language, JSON.parse(readFileSync(join(appRoot, `resources/i18n/${language}.json`), 'utf8'))]))
  const missing = new Map()
  for (const language of ['en', 'fr', 'it']) {
    await i18n.setUiLanguage(language)
    i18n.warmUiTranslator()
    for (const [text, entry] of texts) {
      if (language === 'en' && entry.kind === 'copy' && !entry.where[0].startsWith('electron/')) continue
      if (catalogs[language][text] !== undefined) continue
      // A template is sampled several ways; one that translates is enough.
      if (entry.variants.some((variant) => catalogs[language][variant] !== undefined || i18n.translateUiText(variant) !== variant)) continue
      missing.set(text, [...(missing.get(text) ?? []), language])
    }
  }
  for (const [text, where] of androidTexts) {
    const languages = ['en', 'fr', 'it'].filter((language) => catalogs[language][text] === undefined)
    if (languages.length) problems.push(`${where} «${text}» is a text of the tablet app and has no translation (${languages.join(', ')})`)
  }
  if (process.argv.includes('--list')) console.log(JSON.stringify([...missing].map(([text, languages]) => ({ text, languages, where: texts.get(text).where[0] })), null, 1))
  for (const [text, languages] of missing) problems.push(`${texts.get(text).where[0]} «${text}» has no translation (${languages.join(', ')})`)
} finally { await server.close() }

if (problems.length) {
  if (!process.argv.includes('--list')) console.error(`${problems.join('\n')}\n\n${problems.length} untranslated text(s). Add them to resources/i18n/*.json, or to scripts/i18n-same-in-every-language.json when they read the same everywhere (names, units, code).`)
  process.exit(1)
}
console.log(`i18n complete: ok (${texts.size} texts in English, French and Italian, ${androidTexts.size} of the tablet app)`)
process.exit(0)
