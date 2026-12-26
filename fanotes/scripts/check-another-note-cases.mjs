// Two notes under one name are never merged: `created` later than that of the common version means another note (docs/SYNC.md).
// The cases are in fixtures/fanote-another-note-cases.json; the Android tests read the same file. `--write` makes it anew.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const target = fileURLToPath(new URL('./fixtures/fanote-another-note-cases.json', import.meta.url))
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const fanote = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const { mergeFanote, buildFanoteBase, parseFanoteBase } = await vite.ssrLoadModule('/src/lib/sync/fanoteMerge.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const { losesMuch } = createRequire(import.meta.url)('../electron/note-history.cjs')
const generator = { app: 'FaNotes', version: '1.0.0', platform: 'test' }
const now = '2026-12-08T12:00:00.000Z'
const OLD = '2026-11-01T10:00:00.000Z'

if (process.argv.includes('--write')) {
  const bytes = (text) => new TextEncoder().encode(text)
  const stroke = (n) => ({ tool: 'pen', color: '#1b1b1b', width: 2, points: [{ x: n / 100, y: 0.25, t: 0, p: 0.5 }, { x: n / 100 + 0.01, y: 0.3, t: 8, p: 0.5 }] })
  const drawn = (...strokes) => bytes(famd.serializeFamd('', { schema: 'fanotes-famd-v1', updatedAt: OLD, ink: { strokes: strokes.map(stroke), sourceWidth: 1000, sourceHeight: 1400, updatedAt: OLD }, worksheets: [] }, 'v1'))
  const make = async (created, entries, kind = 'markdown') => (await fanote.writeFanote({ kind, title: 'Heft', created, modified: now, generator, entries: new Map(Object.entries(entries)), preview: null })).bytes
  const text = (day, body) => ({ 'note.md': bytes(`# Heft\n\nDatum: ${day}\n\n## Aufgaben\n\n${body}\n`) })
  const pdf = bytes('%PDF-1.4\n%%EOF\n')
  const picture = (n) => ({ ...text('?', 'alt'), [`assets/${n}.png`]: bytes(`picture ${n}`) })
  const attached = (body, file) => ({ ...text('?', body), 'assets/daten.txt': bytes(file) })
  const LATER = '2026-12-08T09:00:00.000Z'
  // name, base, local, remote, merged?, managed?
  const list = [
    ['text: the remote note is another one', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [LATER, text('?', 'neu')], false],
    ['text: the local note is another one', [OLD, text('?', 'alt')], [LATER, text('?', 'neu')], [OLD, text('5. Januar', 'alt')], false],
    ['text: the same note merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [OLD, text('?', 'neu')], true],
    ['text: the same moment written in another way merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['2026-11-01T11:00:00+01:00', text('?', 'neu')], true],
    ['text: later as text, earlier as a time, merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['2026-11-01T10:30:00+01:00', text('?', 'neu')], true],
    ['text: an earlier date merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['2026-10-01T10:00:00.000Z', text('?', 'neu')], true],
    ['text: a date that cannot be read merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['gestern', text('?', 'neu')], true],
    ['text: a common version without a readable date merges', ['gestern', text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [LATER, text('?', 'neu')], true],
    ['ink: another note', [OLD, { 'note.famd': drawn(1) }, 'famd'], [OLD, { 'note.famd': drawn(1, 2) }, 'famd'], [LATER, { 'note.famd': drawn(1, 3) }, 'famd'], false],
    ['ink: the same note merges', [OLD, { 'note.famd': drawn(1) }, 'famd'], [OLD, { 'note.famd': drawn(1, 2) }, 'famd'], [OLD, { 'note.famd': drawn(1, 3) }, 'famd'], true],
    ['pictures: another note', [OLD, text('?', 'alt')], [OLD, picture(1)], [LATER, picture(2)], false],
    ['a different entry: the remote text is another note, here an attachment was edited', [OLD, attached('alt', 'eins')], [OLD, attached('alt', 'zwei')], [LATER, attached('neu', 'eins')], false],
    ['a different entry: the local text is another note, there an attachment was edited', [OLD, attached('alt', 'eins')], [LATER, attached('neu', 'eins')], [OLD, attached('alt', 'zwei')], false],
    ['a different entry of the same note merges', [OLD, attached('alt', 'eins')], [OLD, attached('alt', 'zwei')], [OLD, attached('neu', 'eins')], true],
    ['PDF with side pages: another note', [OLD, { 'document.pdf': pdf, 'side-pages.famd': drawn(1) }, 'pdf'], [OLD, { 'document.pdf': pdf, 'side-pages.famd': drawn(1, 2) }, 'pdf'], [LATER, { 'document.pdf': pdf, 'side-pages.famd': drawn(1), 'note.famd': drawn(4) }, 'pdf'], false],
    ['a list (managed) keeps its own rule', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [LATER, text('?', 'neu')], true, true],
  ]
  const cases = []
  for (const [name, base, local, remote, merged, managed = false] of list) {
    const [b, l, r] = await Promise.all([base, local, remote].map((side) => make(...side)))
    const base64 = (value) => Buffer.from(value).toString('base64')
    cases.push({ name, managed, merged, baseCreated: base[0], base: base64(b), local: base64(l), remote: base64(r) })
  }
  writeFileSync(target, `${JSON.stringify(cases, null, 1)}\n`)
}

const cases = JSON.parse(readFileSync(target, 'utf8'))
const from = (value) => new Uint8Array(Buffer.from(value, 'base64'))
const failed = []
for (const item of cases) {
  try {
    const sha = 'a'.repeat(64)
    const base = parseFanoteBase(buildFanoteBase(from(item.base), sha), sha)
    assert.ok(base)
    const result = await mergeFanote({ base, managed: item.managed, local: from(item.local), remote: from(item.remote), generator, now: new Date(now) })
    assert.equal(result !== null, item.merged)
    if (result?.kind === 'merged') assert.equal(fanote.openFanote(result.bytes).manifest.created, item.baseCreated, 'a merge keeps the date of the common version')
    console.log(`  ok  ${item.name}`)
  } catch (error) { failed.push(item.name); console.log(`FAILED: ${item.name}: ${String(error.message).split('\n')[0]}`) }
}
// What the history keeps at once before the sync replaces a loose note.
const old = `# Heft\n\n${Array.from({ length: 20 }, (_, n) => `Zeile ${n}`).join('\n')}\n`
const ink = (length) => `# Heft\n<!-- fanotes-famd:v1 -->\n{${'x'.repeat(length)}}\n`
for (const [name, before, after, wanted] of [
  ['another note from the same template', old, '# Heft\n\nZeile 0\n\nNeu.\n', true],
  ['an added line', old, `${old}Mehr.\n`, false],
  ['one line changed while two devices type', old, old.replace('Zeile 3\n', 'Zeile drei\n'), false],
  ['one line changed in a very short note', '# Heft\n\nEins\n', '# Heft\n\nZwei\n', false],
  ['most of the ink is gone', ink(9000), ink(300), true],
  ['a little more ink', ink(9000), ink(9500), false],
]) {
  if (losesMuch(before, after) === wanted) console.log(`  ok  history: ${name}`)
  else { failed.push(name); console.log(`FAILED: history: ${name}`) }
}
await vite.close()
console.log(failed.length ? `${failed.length} failed` : `${cases.length} cases ok`)
process.exit(failed.length ? 1 : 0)
