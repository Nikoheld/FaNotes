// What the helpers behind the window report (electron/*.cjs and qwen-vision-worker.py: hardware, drivers, other programs,
// network, damaged files) is shown in the window, but many of these texts appear only on some computers. So they are not
// waited for: every one is read from the source, filled with sample values and put through the real translator.
//   1. the worker sends codes, never sentences; every code it can send has its words, and none is left over
//   2. every worker message, with values, in English, French and Italian: no German left, the values unchanged
//   3. every error and message of the electron files, each branch of a text with optional parts on its own
// Run: node scripts/check-helper-texts.mjs (--list prints every text that is checked)
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { germanReasons } from './lib/i18n-german.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = fileURLToPath(new URL('..', import.meta.url))
const { WORKER_MESSAGES, readWorkerReply, workerMessage } = require('../electron/qwen-vision-messages.cjs')
const worker = readFileSync(join(root, 'electron/qwen-vision-worker.py'), 'utf8')

globalThis.window = { localStorage: { getItem: () => null, setItem: () => {} }, dispatchEvent: () => true, addEventListener: () => {}, setTimeout, clearTimeout, requestIdleCallback: (callback) => { callback(); return 0 } }
globalThis.document = { documentElement: { lang: '', dataset: {} }, querySelector: () => null, createTreeWalker: () => ({ nextNode: () => null }), body: {} }
globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }
globalThis.Element = class Element {}
globalThis.Text = class Text {}
globalThis.MutationObserver = class { observe() {} disconnect() {} }

// 1. Codes only.
const sent = new Set([...worker.matchAll(/(?:message|WorkerError)\(\s*"([a-z0-9-]+)"/gu)].map(([, code]) => code))
assert.deepEqual([...sent].sort(), Object.keys(WORKER_MESSAGES).sort(), 'the codes of qwen-vision-worker.py and their words in qwen-vision-messages.cjs')
for (const [, value] of worker.matchAll(/"error":\s*(?!MESSAGE)([^\s][^\n]*)/gu)) assert.match(value, /^(?:message\(|error\.message|probe_state)/u, `the worker sends a sentence instead of a code: ${value}`)
assert.doesNotMatch(worker, /hints\.append\((?!message\()/u, 'a hint of the worker is a code too')

// 3. The texts of the electron files. A placeholder is a sample value; names that stand for a text of the app get that text.
const VALUES = ['Zq', '7', '2026.12.1']
const KNOWN = {
  phaseLabel: ['Die Updateprüfung', 'Der Update-Download'],
  status: ['403'],
  installHint: ['Im Terminal: Zq'],
  "options.label ?? 'OneNote-Werkzeug'": ['OneNote-Werkzeug', 'Archivprüfung', 'Archivextraktion', 'OneNote-Konvertierung', 'OneNote-Abschnitt Zq.one'],
  // At the start of a sentence only; in "Die {label}-Größe" it is a file kind.
  'updater.cjs ^label': ['Die Adresse des Delta-Updates', 'Die Manifest-Adresse'],
}
const join2 = (left, right) => left.flatMap((one) => right.map((two) => one + two))
/** Every way the text can come out: each branch of a condition, each known text of a placeholder. */
const variants = (node, value, file) => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
  if (ts.isParenthesizedExpression(node)) return variants(node.expression, value, file)
  if (ts.isConditionalExpression(node)) return [...variants(node.whenTrue, value, file), ...variants(node.whenFalse, value, file)]
  if (ts.isTemplateExpression(node)) return node.templateSpans.reduce((all, span) => join2(join2(all, all.length === 1 && all[0] === '' && KNOWN[`${file} ^${span.expression.getText()}`] ? KNOWN[`${file} ^${span.expression.getText()}`] : variants(span.expression, value, file)), [span.literal.text]), [node.head.text])
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return join2(variants(node.left, value, file), variants(node.right, value, file))
  return KNOWN[node.getText()] ?? [value]
}
const isText = (node) => ts.isStringLiteral(node) || ts.isTemplateLiteral(node) || ts.isParenthesizedExpression(node) || ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
/** text -> { where, samples: the same text with each sample value } */
const texts = new Map()
for (const file of readdirSync(join(root, 'electron')).filter((name) => name.endsWith('.cjs') && !/\.(?:test|bundle)\./u.test(name))) {
  const source = ts.createSourceFile(file, readFileSync(join(root, 'electron', file), 'utf8'), ts.ScriptTarget.Latest, true)
  const add = (node) => {
    const filled = VALUES.map((value) => variants(node, value, file))
    filled[0].forEach((text, index) => {
      const clean = text.trim()
      if (!/\p{L}{3}.*\s/u.test(clean) || !germanReasons(clean).length || texts.has(clean)) return
      texts.set(clean, { where: `electron/${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, samples: filled.map((all) => all[index].trim()) })
    })
  }
  const visit = (node) => {
    let text = null
    if (ts.isNewExpression(node) && /Error$/u.test(node.expression.getText())) text = node.arguments?.[0]
    else if (ts.isPropertyAssignment(node) && /^(?:error|message|reason|detail|hint|warning)$/u.test(node.name.getText())) text = node.initializer
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && /(?:error|message)$/iu.test(node.left.getText())) text = node.right
    else if (file === 'qwen-vision.cjs' && ts.isReturnStatement(node)) text = node.expression
    if (text && isText(text)) add(text)
    ts.forEachChild(node, visit)
  }
  visit(source)
}
if (process.argv.includes('--list')) for (const [text, { where }] of [...texts, ...Object.entries(WORKER_MESSAGES).map(([code, text]) => [text, { where: `worker ${code}` }])]) console.log(`${where}\t${text}`)
assert.ok(texts.size > 500, `only ${texts.size} texts found: the scan no longer reads the sources`)

const problems = []
const server = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const i18n = await server.ssrLoadModule('/src/i18n.ts')
  // As the worker reports it on a computer that has the device, whatever this one has.
  const reply = readWorkerReply({ ok: true, npu: false, error: { code: 'npu-not-seen', values: [''] }, host: { driverPaths: ['/sys/class/accel'], hints: [{ code: 'npu-device-file', values: ['/sys/class/accel'] }] } })
  assert.deepEqual(reply.host.hints, ['NPU-Gerätedatei vorhanden: /sys/class/accel'])
  assert.match(reply.error, /sichtbare Geräte: keine/u)
  await i18n.setUiLanguage('de')
  assert.equal(i18n.translateUiText(reply.host.hints[0]), reply.host.hints[0], 'German stays as it is')
  for (const language of ['en', 'fr', 'it']) {
    await i18n.setUiLanguage(language)
    i18n.warmUiTranslator()
    const catalog = JSON.parse(readFileSync(join(root, `resources/i18n/${language}.json`), 'utf8'))
    // A German word of the source that is still there. (French "adresse" is no German word, "Adresse" is one.)
    const german = (source, translated) => {
      if (catalog[source] !== undefined) return false
      if (translated === source) return true
      const words = new Set(source.match(/\p{L}{3,}/gu))
      return (translated.match(/\p{L}{3,}/gu) ?? []).some((word) => words.has(word) && germanReasons(word).length > 0) || (language === 'en' && germanReasons(translated).length > 0)
    }
    for (const [code, template] of Object.entries(WORKER_MESSAGES)) {
      const values = ['/sys/class/accel', 'Error "x" (0x1)']
      const source = workerMessage({ code, values })
      const translated = i18n.translateUiText(source)
      const used = values.filter((_value, index) => new RegExp(`\\{[pc]${index + 1}\\}`, 'u').test(template))
      if (german(source, translated) || used.some((value) => !translated.includes(value))) problems.push(`${language} worker ${code}: ${translated}`)
    }
    const none = i18n.translateUiText(reply.error)
    if (/keine|sichtbar/u.test(none)) problems.push(`${language} no visible devices: ${none}`)
    for (const [text, { where, samples }] of texts) if (samples.every((sample) => german(sample, i18n.translateUiText(sample)))) problems.push(`${language} ${where} «${text}»`)
  }
} finally { await server.close() }

if (problems.length) {
  console.error(`${problems.join('\n')}\n\n${problems.length} text(s) of the helpers stay German. Without a value in them: resources/i18n/*.json. With a value: src/lib/uiTemplates.ts and resources/i18n/templates.*.json.`)
  process.exit(1)
}
console.log(`helper texts: ok (${texts.size} texts of electron/*.cjs and ${sent.size} messages of the NPU worker, in English, French and Italian)`)
process.exit(0)
