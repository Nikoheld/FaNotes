// Two notes under one name are never merged: a readable `created` that is none of the dates the common note is known by means
// another note (docs/SYNC.md). The cases are in fixtures/fanote-note-dates-cases.json, for the desktop and the tablet.
// fixtures/fanote-another-note-cases.json holds the earlier rule (only a later date) and is read by the Kotlin test alone: it goes when the tablet has this rule.
// `--write` makes it anew. In a case:
//   baseCreated     the date of the common version (`base`)
//   localCreated    the date this device recorded for its own file at the last sync, when it is another one: the note was
//                   converted twice and the file with equal content was left as it is. Missing: the same as `baseCreated`, or not known. An
//                   old record gets it while the file is unchanged since the last sync, never from an edited one
//   managed         the task list or the calendar: no date rule
//   merged          whether `local` and `remote` are merged; the merge has the date `baseCreated`
//   remote: null    the other device deleted the note. `deleted`: whether `local`, which has the text of `base`, goes too
//   uploadCreated   the date in the manifest when `local` goes up; missing: that of `local`
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const target = fileURLToPath(new URL('./fixtures/fanote-note-dates-cases.json', import.meta.url))
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const fanote = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const { isAnotherNote, madeAtAnotherTime } = fanote
const { mergeFanote, buildFanoteBase, parseFanoteBase, fanoteCreated, withDate } = await vite.ssrLoadModule('/src/lib/sync/fanoteMerge.ts')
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
  const EARLIER = '2026-10-01T10:00:00.000Z'
  // name, base, local, remote, merged?, managed?
  const list = [
    ['text: the remote note is another one', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [LATER, text('?', 'neu')], false],
    ['text: the local note is another one', [OLD, text('?', 'alt')], [LATER, text('?', 'neu')], [OLD, text('5. Januar', 'alt')], false],
    ['text: the same note merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [OLD, text('?', 'neu')], true],
    ['text: the same moment written in another way merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['2026-11-01T11:00:00+01:00', text('?', 'neu')], true],
    ['text: half an hour earlier, though later as text, is another one', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['2026-11-01T10:30:00+01:00', text('?', 'neu')], false],
    ['text: an older remote note is another one', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [EARLIER, text('?', 'neu')], false],
    ['text: an older local note is another one', [OLD, text('?', 'alt')], [EARLIER, text('?', 'neu')], [OLD, text('5. Januar', 'alt')], false],
    ['text: an older remote note of the same template is another one', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [EARLIER, text('?', 'alt')], false],
    ['text: an older local note of the same template is another one', [OLD, text('?', 'alt')], [EARLIER, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], false],
    ['text: a date that cannot be read merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['gestern', text('?', 'neu')], true],
    ['text: a local date that cannot be read merges', [OLD, text('?', 'alt')], ['gestern', text('5. Januar', 'alt')], [OLD, text('?', 'neu')], true],
    ['text: a day without a time is no date and merges', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], ['2026-12-08', text('?', 'neu')], true],
    ['text: a common version without a readable date merges', ['gestern', text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [LATER, text('?', 'neu')], true],
    ['ink: another note', [OLD, { 'note.famd': drawn(1) }, 'famd'], [OLD, { 'note.famd': drawn(1, 2) }, 'famd'], [LATER, { 'note.famd': drawn(1, 3) }, 'famd'], false],
    ['ink: the same note merges', [OLD, { 'note.famd': drawn(1) }, 'famd'], [OLD, { 'note.famd': drawn(1, 2) }, 'famd'], [OLD, { 'note.famd': drawn(1, 3) }, 'famd'], true],
    ['pictures: another note', [OLD, text('?', 'alt')], [OLD, picture(1)], [LATER, picture(2)], false],
    ['a different entry: the remote text is another note, here an attachment was edited', [OLD, attached('alt', 'eins')], [OLD, attached('alt', 'zwei')], [LATER, attached('neu', 'eins')], false],
    ['a different entry: the local text is another note, there an attachment was edited', [OLD, attached('alt', 'eins')], [LATER, attached('neu', 'eins')], [OLD, attached('alt', 'zwei')], false],
    ['a different entry of the same note merges', [OLD, attached('alt', 'eins')], [OLD, attached('alt', 'zwei')], [OLD, attached('neu', 'eins')], true],
    ['PDF with side pages: another note', [OLD, { 'document.pdf': pdf, 'side-pages.famd': drawn(1) }, 'pdf'], [OLD, { 'document.pdf': pdf, 'side-pages.famd': drawn(1, 2) }, 'pdf'], [LATER, { 'document.pdf': pdf, 'side-pages.famd': drawn(1), 'note.famd': drawn(4) }, 'pdf'], false],
    ['a list (managed) keeps its own rule', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [LATER, text('?', 'neu')], true, true],
    ['a list (managed) with an earlier date keeps its own rule', [OLD, text('?', 'alt')], [OLD, text('5. Januar', 'alt')], [EARLIER, text('?', 'neu')], true, true],
  ]
  const [mine, theirs] = [text('5. Januar', 'alt'), text('?', 'neu')]
  // The same with the later and with the earlier date on this device. An old record holds no date of the file here.
  const twice = [['later', LATER], ['earlier', EARLIER]].flatMap(([word, own]) => [
    { name: `converted twice, ${word} here: only this device edits`, base: [OLD, text('?', 'alt')], localCreated: own, local: [own, mine], remote: [OLD, text('?', 'alt')], merged: true, uploadCreated: OLD },
    { name: `converted twice, ${word} here: only the other device edits`, base: [OLD, text('?', 'alt')], localCreated: own, local: [own, text('?', 'alt')], remote: [OLD, theirs], merged: true },
    { name: `converted twice, ${word} here: both edit`, base: [OLD, text('?', 'alt')], localCreated: own, local: [own, mine], remote: [OLD, theirs], merged: true, uploadCreated: OLD },
    { name: `converted twice, ${word} here: both edit, the other one sends the date recorded here`, base: [OLD, text('?', 'alt')], localCreated: own, local: [own, mine], remote: [own, theirs], merged: true, uploadCreated: OLD },
    { name: `converted twice, ${word} here: the other device deletes`, base: [OLD, text('?', 'alt')], localCreated: own, local: [own, text('?', 'alt')], remote: null, deleted: true },
    { name: `converted twice, ${word} here, an old record: this device has edited, both are kept`, base: [OLD, text('?', 'alt')], local: [own, mine], remote: [OLD, theirs], merged: false },
    { name: `converted twice, ${word} here, then a third note takes the name: another one`, base: [OLD, text('?', 'alt')], localCreated: own, local: ['2026-12-09T09:00:00.000Z', mine], remote: [OLD, theirs], merged: false },
    { name: `another note of the same template, ${word}: not deleted for the old one`, base: [OLD, text('?', 'alt')], local: [own, text('?', 'alt')], remote: null, deleted: false },
  ])
  const cases = []
  for (const [name, base, local, remote, merged, managed = false] of list) {
    const [b, l, r] = await Promise.all([base, local, remote].map((side) => make(...side)))
    const base64 = (value) => Buffer.from(value).toString('base64')
    cases.push({ name, managed, merged, baseCreated: base[0], base: base64(b), local: base64(l), remote: base64(r) })
  }
  for (const { name, base, localCreated, local, remote, ...wanted } of twice) {
    const [b, l, r] = await Promise.all([base, local, remote].map((side) => side && make(...side)))
    const base64 = (value) => value && Buffer.from(value).toString('base64')
    cases.push({ name, managed: false, ...wanted, baseCreated: base[0], ...(localCreated ? { localCreated } : {}), base: base64(b), local: base64(l), remote: base64(r) })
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
    const dates = [item.baseCreated, ...(item.localCreated ? [item.localCreated] : [])]
    const local = from(item.local)
    if (item.remote === null) assert.equal(!isAnotherNote(fanoteCreated(local), dates), item.deleted)
    else {
      const result = await mergeFanote({ base, managed: item.managed, dates, local, remote: from(item.remote), generator, now: new Date(now) })
      assert.equal(result !== null, item.merged)
      if (result?.kind === 'merged') assert.equal(fanote.openFanote(result.bytes).manifest.created, item.baseCreated, 'a merge keeps the date of the common version')
    }
    if (item.uploadCreated) {
      assert.ok(!isAnotherNote(fanoteCreated(local), dates) && madeAtAnotherTime(fanoteCreated(local), dates[0]))
      const sent = await withDate(local, dates[0])
      const [before, after] = [fanote.openFanote(local), fanote.openFanote(sent)]
      assert.equal(after.manifest.created, item.uploadCreated)
      assert.deepEqual({ ...after.manifest, created: '' }, { ...before.manifest, created: '' }, 'only the date changes')
      for (const { name } of before.directory.entries) if (name !== 'manifest.json' && name !== 'mimetype') assert.deepEqual(await after.read(name), await before.read(name), name)
    }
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
