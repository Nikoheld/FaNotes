// Undo and redo of PDF text marks (lib/pdfMarkHistory.ts): exact inverse, other changes in between stay, one history per note.
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { createPdfMarkHistory } = await server.ssrLoadModule('/src/lib/pdfMarkHistory.ts')
  const { readPdfMarks, addPdfMark, writePdfMarks } = await server.ssrLoadModule('/src/lib/pdfTextMarks.ts')
  const quotes = (content) => readPdfMarks(content).map((mark) => `${mark.quote}:${mark.color ?? ''}`).sort()
  const mark = (quote, color = '#22c55e', page = 1) => ({ kind: 'mark', color, inputs: [{ page, quote, nth: 0 }] })
  const history = createPdfMarkHistory()
  assert.equal(history.apply('a.pdf', 'Text\n', { kind: 'undo' }), null, 'nothing to undo')
  const one = history.apply('a.pdf', 'Text\n', mark('Kraft'))
  const two = history.apply('a.pdf', one, mark('Weg', '#f97316'))
  assert.ok(history.nextAt('a.pdf', 'undo') > 0)
  assert.equal(history.nextAt('a.pdf', 'redo'), undefined)
  assert.equal(history.apply('b.pdf', two, { kind: 'undo' }), null, 'another note has its own steps')
  const back = history.apply('a.pdf', two, { kind: 'undo' })
  assert.deepEqual(readPdfMarks(back), readPdfMarks(one))
  assert.deepEqual(readPdfMarks(history.apply('a.pdf', back, { kind: 'redo' })), readPdfMarks(two))

  // Recoloured, then a mark from another device: undo gives the colour back and keeps the other mark.
  const id = readPdfMarks(two).find((entry) => entry.quote === 'Kraft').id
  const red = history.apply('a.pdf', two, { kind: 'change', id, change: { color: '#e879f9' } })
  const synced = writePdfMarks(red, addPdfMark(readPdfMarks(red), { page: 3, quote: 'Fremd', nth: 0 }))
  const undone = history.apply('a.pdf', synced, { kind: 'undo' })
  assert.deepEqual(quotes(undone), ['Fremd:', 'Kraft:#22c55e', 'Weg:#f97316'])

  // A step whose mark is gone already is passed over: the one before it is meant.
  const gone = writePdfMarks(undone, readPdfMarks(undone).filter((entry) => entry.quote !== 'Weg'))
  assert.deepEqual(quotes(history.apply('a.pdf', gone, { kind: 'undo' })), ['Fremd:'])

  // The same mark recoloured on both devices, the other one last: undo keeps the other's colour and never makes it two.
  const both = createPdfMarkHistory()
  const green = both.apply('a.pdf', '', mark('Kraft'))
  const own = readPdfMarks(green)[0].id
  const blue = both.apply('a.pdf', green, { kind: 'change', id: own, change: { color: '#38bdf8' } })
  const theirs = writePdfMarks(blue, readPdfMarks(blue).map((entry) => ({ ...entry, color: '#f97316' })))
  assert.equal(both.apply('a.pdf', theirs, { kind: 'undo' }), null, 'nothing of this window is left to take back')
  assert.deepEqual(quotes(theirs), ['Kraft:#f97316'])

  // A new edit ends the way forward.
  const other = createPdfMarkHistory()
  const first = other.apply('a.pdf', '', mark('A1'))
  const empty = other.apply('a.pdf', first, { kind: 'undo' })
  assert.deepEqual(quotes(empty), [])
  const next = other.apply('a.pdf', empty, mark('B2'))
  assert.equal(other.apply('a.pdf', next, { kind: 'redo' }), null)

  // The steps belong to the note, not to its name.
  const { recordNoteMove, recordVaultLeft } = await server.ssrLoadModule('/src/lib/noteMoves.ts')
  let disk = { file: 'one', made: '2026' }
  const kept = createPdfMarkHistory(async () => disk)
  const undo = async (path, content) => { await kept.checked(path, 'undo'); return kept.apply(path, content, { kind: 'undo' }) }
  const start = (path) => { const marked = kept.apply(path, '# T\n', mark('Kraft')); return kept.apply(path, marked, { kind: 'change', id: readPdfMarks(marked)[0].id, change: { remove: true } }) }
  let off = start('Mathe.pdf')
  recordNoteMove('Mathe.pdf', 'Fach/Mathe.pdf')
  assert.equal(await undo('Mathe.pdf', off), null, 'renamed: nothing for the note that has the name now')
  start('Mathe.pdf')
  recordNoteMove('Fach', 'Archiv')
  assert.deepEqual(quotes(await undo('Archiv/Mathe.pdf', off)), ['Kraft:#22c55e'], 'the steps went with the note')
  recordNoteMove('Mathe.pdf', null)
  assert.equal(await undo('Mathe.pdf', off), null, 'trashed')
  start('Mathe.pdf')
  recordVaultLeft()
  assert.equal(await undo('Mathe.pdf', off), null, 'another folder of notes')
  start('Mathe.pdf')
  kept.keep(new Set(['b.pdf']))
  assert.equal(kept.nextAt('Mathe.pdf', 'undo'), undefined, 'the last view was closed')
  for (const [what, now] of [['another PDF', { file: 'two', made: '2026' }], ['another note with the same PDF', { file: 'one', made: '2025' }], ['cannot be read', null]]) {
    disk = { file: 'one', made: '2026' }
    off = start('Mathe.pdf')
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    disk = now
    assert.equal(await undo('Mathe.pdf', off), null, what)
    assert.equal(kept.nextAt('Mathe.pdf', 'undo'), undefined, `${what}: all steps are dropped`)
  }
  disk = { file: 'one', made: null }
  start('Mathe.pdf')
  assert.equal(await undo('Mathe.pdf', off.replace('# T', '# Etwas anderes')), null, 'another text')
  start('Mathe.pdf')
  const foreign = writePdfMarks(off, addPdfMark([], { page: 2, quote: 'Fremd', nth: 0 }))
  assert.equal(await undo('Mathe.pdf', foreign), null, 'not provable: only marks nobody knows, and no date')
  // With one own mark still there, or the same date, the marks of another device are no reason to drop the steps.
  disk = { file: 'one', made: '2026' }
  start('Mathe.pdf')
  await new Promise((resolve) => { setTimeout(resolve, 5) })
  assert.deepEqual(quotes(await undo('Mathe.pdf', foreign)), ['Fremd:', 'Kraft:#22c55e'])
  // A drive that does not answer: the key is let go after a second.
  start('Mathe.pdf')
  const hanging = createPdfMarkHistory(() => new Promise(() => {}))
  hanging.apply('a.pdf', '', mark('Kraft'))
  const began = Date.now()
  await hanging.checked('a.pdf', 'undo')
  assert.ok(Date.now() - began < 1500)
  assert.equal(hanging.nextAt('a.pdf', 'undo'), undefined)
  // Two keys in a row: one step each, in order; an edit asked for meanwhile comes after them.
  const quick = createPdfMarkHistory(async () => disk)
  let content = quick.apply('q.pdf', quick.apply('q.pdf', '', mark('A1')), mark('B2'))
  const order = []
  const ask = (request) => { const step = () => { content = quick.apply('q.pdf', content, request) ?? content; order.push(quotes(content).join()) }; const wait = quick.checked('q.pdf', request.kind); return wait ? wait.then(step) : step() }
  await Promise.all([ask({ kind: 'undo' }), ask({ kind: 'undo' }), ask(mark('C3'))])
  assert.deepEqual(order, ['A1:#22c55e', '', 'C3:#22c55e'])
  console.log('pdf-mark-history: ok')
} finally {
  await server.close()
}
