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
  console.log('pdf-mark-history: ok')
} finally {
  await server.close()
}
