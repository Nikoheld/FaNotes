// `Hausaufgaben.fanote` and `Kalender.fanote` in the main folder belong to the task list and the calendar (docs/MANAGED_NOTES_MERGE.md,
// "The two names"): the conversion and the import store any other note of that name under its label, and an old list file
// beside its archive waits to be united instead of becoming a copy nobody opens. Synthetic data in a temp folder.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { createConverter } = require('../electron/fanote-convert.cjs')
const { createImporter } = require('../electron/fanote-import.cjs')
const { core } = require('../electron/fanote-store.cjs')
const layout = require('../electron/fanote-layout.cjs')

const scratch = fs.mkdtempSync(path.join(tmpdir(), 'list-names-'))
const PDF = '%PDF-1.4\nmade up\n%%EOF\n'
const task = (id) => ({ id, title: id, done: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
const tasks = (...ids) => `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks: ids.map(task) })}\n-->\n`
const sha = (text) => createHash('sha256').update(text).digest('hex')
let vaults = 0
const vaultWith = (files) => {
  const root = path.join(scratch, `v${vaults += 1}`)
  fs.mkdirSync(root)
  put(root, files)
  return root
}
const put = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    const old = new Date(Date.now() - 3_600_000)
    fs.utimesSync(file, old, old)
  }
}
const open = (root, name) => core.openFanote(new Uint8Array(fs.readFileSync(path.join(root, name))))
/** Every file outside the hidden folders, archives with their kind. */
const listing = (root) => Object.fromEntries(fs.readdirSync(root, { recursive: true }).map(String).filter((name) => !name.startsWith('.') && fs.statSync(path.join(root, name)).isFile()).sort().map((name) => [name.split(path.sep).join('/'), layout.isFanotePath(name) ? open(root, name).kind : 'file']))
const aliases = (root) => JSON.parse(fs.readFileSync(path.join(root, '.fanotes/fanote-aliases.json'), 'utf8')).aliases
const WAYS = {
  conversion: (root, { again = false, ...options } = {}) => createConverter({ appVersion: '1.0.0', deviceName: 'Test' })[again ? 'convertStragglers' : 'convertVault'](root, options).then((result) => ({ waits: result.skipped.filter((item) => item.reason === 'list-waits').map((item) => item.path) })),
  import: (root, { again: _again, ...options } = {}) => createImporter({ appVersion: '1.0.0', deviceName: 'Test', settleMs: 0 }).run(root, { exclude: [], ...options }).then((result) => ({ waits: result.left.filter((item) => item.reason === 'busy').map((item) => item.path) })),
}
let checks = 0
let failed = 0
const check = async (name, run) => {
  checks += 1
  try { await run(); console.log(`  ok  ${name}`) } catch (error) { failed += 1; console.error(`FAIL  ${name}\n${error?.stack ?? error}`) }
}
for (const [way, run] of Object.entries(WAYS)) {
  await check(`${way}: a PDF called like a list gets its label, its links lead there, and other folders are not touched`, async () => {
    const root = vaultWith({ 'Kalender.pdf': PDF, 'hausaufgaben.pdf': PDF, 'Fach/Kalender.pdf': PDF, 'Hausaufgaben.md': tasks('a') })
    await run(root)
    // Two spellings are two files here; on Windows and macOS they are one name, so `hausaufgaben.pdf` is kept away too.
    assert.deepEqual(listing(root), { 'Fach/Kalender.fanote': 'pdf', 'Hausaufgaben.fanote': 'markdown', 'Kalender (PDF).fanote': 'pdf', 'hausaufgaben (PDF).fanote': 'pdf' })
    assert.equal(aliases(root)['Kalender.pdf'], 'Kalender (PDF).fanote')
  })
  await check(`${way}: a page, a writing project and a .markdown file of that name as well`, async () => {
    const page = require('../electron/famd.cjs').createNoteCompanion('Seite\n', '2026-01-01T00:00:00.000Z')
    const root = vaultWith({ 'Kalender.famd': page, 'Hausaufgaben.markdown': '# Text\n' })
    await run(root)
    assert.deepEqual(listing(root), { 'Hausaufgaben (Markdown).fanote': 'markdown', 'Kalender (Handschrift).fanote': 'famd' })
  })
  await check(`${way}: never over a note that has the labelled name already`, async () => {
    const root = vaultWith({ 'Kalender (PDF).pdf': PDF.replace('made up', 'another one') })
    await run(root)
    const before = fs.readFileSync(path.join(root, 'Kalender (PDF).fanote'))
    put(root, { 'Kalender.pdf': PDF })
    await run(root, { again: true })
    assert.ok(before.equals(fs.readFileSync(path.join(root, 'Kalender (PDF).fanote'))))
    const names = Object.keys(listing(root))
    assert.deepEqual([names.length, names.includes('Kalender.fanote'), names.includes('Kalender.pdf')], [2, false, false], names.join(', '))
  })
  await check(`${way}: a newer Hausaufgaben.md beside its archive waits; only one that cannot be united becomes a copy`, async () => {
    const root = vaultWith({ 'Hausaufgaben.md': tasks('Alt') })
    await run(root)
    const newer = tasks('Alt', 'Neu')
    put(root, { 'Hausaufgaben.md': newer })
    const { waits } = await run(root, { again: true })
    assert.deepEqual(waits, ['Hausaufgaben.md'])
    assert.deepEqual(listing(root), { 'Hausaufgaben.fanote': 'markdown', 'Hausaufgaben.md': 'file' })
    // The permission is for exact bytes.
    await run(root, { again: true, listCopies: { 'Hausaufgaben.md': sha('other') } })
    assert.deepEqual(Object.keys(listing(root)), ['Hausaufgaben.fanote', 'Hausaufgaben.md'])
    await run(root, { again: true, listCopies: { 'Hausaufgaben.md': sha(newer) } })
    const names = Object.keys(listing(root))
    assert.ok(names.length === 2 && names.some((name) => name.startsWith('Hausaufgaben (Konflikt ')) && names.includes('Hausaufgaben.fanote'), names.join(', '))
  })
  await check(`${way}: the same old list once more only leaves`, async () => {
    const root = vaultWith({ 'Hausaufgaben.md': tasks('Alt') })
    await run(root)
    put(root, { 'Hausaufgaben.md': tasks('Alt') })
    await run(root, { again: true })
    assert.deepEqual(listing(root), { 'Hausaufgaben.fanote': 'markdown' })
  })
}
await check('converting back gives the PDF its old name', async () => {
  const root = vaultWith({ 'Kalender.pdf': PDF, 'Kalender.md': '# Kalender\n' })
  const converter = createConverter({ appVersion: '1.0.0', deviceName: 'Test' })
  await converter.convertVault(root)
  assert.deepEqual(listing(root), { 'Kalender (PDF).fanote': 'pdf', 'Kalender.fanote': 'markdown' })
  await converter.revertVault(root)
  assert.deepEqual(listing(root), { 'Kalender.md': 'file', 'Kalender.pdf': 'file' })
  assert.equal(fs.readFileSync(path.join(root, 'Kalender.pdf'), 'utf8'), PDF)
})
await check('every way to a new archive says what the note is, so the two names stay free', () => {
  const folder = new URL('../electron/', import.meta.url)
  let calls = 0
  const wrong = []
  for (const name of fs.readdirSync(folder).filter((item) => /\.[cm]js$/u.test(item) && !item.includes('.test.'))) {
    const text = fs.readFileSync(new URL(name, folder), 'utf8')
    if (!text.includes('freeFanoteName')) continue
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'freeFanoteName') {
        calls += 1
        const note = node.arguments[2]
        const fields = note && ts.isObjectLiteralExpression(note) ? note.properties.map((item) => item.name?.text) : null
        const whole = note && (fields ? ['folder', 'kind', 'legacyExtension'].every((field) => fields.includes(field)) : ts.isIdentifier(note))
        if (!whole) wrong.push(`${name}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  // New notes, imports and copies share one place that makes an archive (two calls); rename and move are the others.
  assert.ok(calls >= 4, `${calls} calls found`)
  assert.deepEqual(wrong, [], 'freeFanoteName without folder, kind and legacyExtension')
})
fs.rmSync(scratch, { recursive: true, force: true })
console.log(failed ? `list names: ${failed} of ${checks} failed` : `list names: ${checks} checks passed`)
process.exit(failed ? 1 : 0)
