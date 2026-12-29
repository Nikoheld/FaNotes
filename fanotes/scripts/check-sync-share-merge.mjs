// The desktop's merge for an editable share (src/lib/sync/shareMerge.mjs) is a twin of the server's
// (fanotes-site/share-edit.mjs). The twins must give the same notes for the same input, and the desktop copy must stay
// linear in the number of strokes: it ran for seconds on a page of 1000 strokes (every edit commit and every
// prepareLocalEdit merges), because each stroke looked itself up again in the other side's list.
import assert from 'node:assert/strict'
import { mergeShareNotes as desktopMerge } from '../src/lib/sync/shareMerge.mjs'
import { mergeShareNotes as serverMerge } from '../../fanotes-site/share-edit.mjs'
import { sanitizeSharePayload } from '../../fanotes-site/share-api.mjs'

let seed = 20261208
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
const pick = (list) => list[Math.floor(random() * list.length)]
const stroke = (index, length = 5) => ({ color: pick(['#000000', '#c0392b']), width: 3, opacity: 1, points: Array.from({ length }, (_, point) => ({ x: (index + point) / 100, y: point / 100 })) })
const field = (index) => ({ page: 1, x: (index % 7) / 10, y: Math.floor(index / 7) / 10, width: 0.3, fontSize: 16, text: `box ${index}\nzweite Zeile` })
const section = (index) => ({ id: `s${index}`, title: `Abschnitt ${index}`, top: index / 10, bodyTop: index / 10 + 0.05 })
const subset = (list, keep) => list.filter(() => random() < keep)
const lines = (count) => Array.from({ length: count }, (_, index) => `Zeile ${index} ${pick(['a', 'b', 'c'])}`)

const variant = (note) => ({
  ...note,
  content: random() < 0.5 ? note.content : lines(4 + Math.floor(random() * 4)).join('\n'),
  ink: {
    width: 900,
    height: 1273,
    strokes: [...subset(note.ink.strokes, 0.8), ...Array.from({ length: Math.floor(random() * 3) }, (_, index) => stroke(100 + index + Math.floor(random() * 4)))],
    sections: [...subset(note.ink.sections, 0.8), ...(random() < 0.4 ? [{ ...section(Math.floor(random() * 6)), title: pick(['X', 'Y']) }] : [])],
  },
  textFields: [...subset(note.textFields, 0.8), ...(random() < 0.5 ? [field(20 + Math.floor(random() * 5))] : [])],
})

let compared = 0
for (let round = 0; round < 60; round += 1) {
  const base = ['a.md', 'b.md'].map((path) => ({
    path,
    title: path,
    content: lines(6).join('\n'),
    ink: { width: 900, height: 1273, strokes: Array.from({ length: 6 }, (_, index) => stroke(index)), sections: Array.from({ length: 3 }, (_, index) => section(index)) },
    textFields: Array.from({ length: 4 }, (_, index) => field(index)),
  }))
  const current = base.map(variant)
  const incoming = base.map(variant)
  assert.deepEqual(desktopMerge(base, current, incoming), serverMerge(base, current, incoming), `round ${round}: same notes as the server's merge`)
  compared += 1
}

// A section deleted on one side stays deleted (it came back after every edit commit); an edited one beats the delete.
{
  const sec = { id: 's1', title: 'Sec', top: 0.1, bodyTop: 0.15 }
  const note = (sections) => [{ path: 'a.md', title: 'A', content: 'x', ink: { width: 900, height: 1273, strokes: [], sections } }]
  const renamed = note([{ ...sec, title: 'Neu' }])
  for (const merge of [desktopMerge, serverMerge]) {
    assert.deepEqual(merge(note([sec]), note([sec]), note([]))[0].ink?.sections ?? [], [], 'local deletion is kept')
    assert.deepEqual(merge(note([sec]), note([]), note([sec]))[0].ink?.sections ?? [], [], 'remote deletion is kept')
    assert.deepEqual(merge(note([sec]), renamed, note([]))[0].ink.sections, [{ ...sec, title: 'Neu' }], 'an edit beats a delete')
    assert.deepEqual(merge(note([]), note([]), note([sec]))[0].ink.sections, [sec], 'a new section is kept')
  }
}

// Handwriting of a section nobody can read is an entry without id and edges. It is the owner's file that keeps it: no share brings
// it to the server, a record that has one all the same loses nothing else, and no merge puts it there twice.
{
  const lost = { hidden: { widthPx: 900, heightPx: 200, strokes: [stroke(1, 1)] } }
  const sec = { id: 's1', title: 'Sec', top: 0.1, bodyTop: 0.15 }
  const note = (sections) => [{ path: 'a.md', title: 'A', content: 'x', ink: { width: 900, height: 1273, strokes: [stroke(0, 0)], sections } }]
  for (const merge of [desktopMerge, serverMerge]) {
    for (const [base, current, incoming] of [[[lost, sec], [lost, sec], [lost, sec]], [[sec], [lost, sec], [sec]], [[lost, lost, sec], [lost, lost, sec], [sec, lost, lost]]]) {
      const ink = merge(note(base), note(current), note(incoming))[0].ink
      assert.deepEqual(ink.sections.filter((entry) => entry.id), [sec], 'the sections of the share stay')
      assert.ok(ink.sections.length <= Math.max(current.length, incoming.length), 'no entry twice')
      assert.equal(ink.strokes.length, 1)
    }
  }
  const stored = sanitizeSharePayload({ schemaVersion: 1, id: 'a'.repeat(32), mode: 'edit', kind: 'note', rootPath: 'a.md', title: 'A', notes: note([lost, sec]) }, 'a'.repeat(32))
  assert.deepEqual(stored.notes[0].ink.sections.map((entry) => entry.id), ['s1'], 'the server stores the readable sections')
}

const many = (count, offset) => Array.from({ length: count }, (_, index) => stroke(offset + index * 3, 100))
const heavy = (strokes) => [{ path: 'a.md', title: 't', content: 'x', ink: { width: 900, height: 1273, strokes } }]
const baseStrokes = many(1000, 0)
const started = performance.now()
const merged = desktopMerge(heavy(baseStrokes), heavy([...baseStrokes, ...many(5, 5000)]), heavy([...baseStrokes, ...many(5, 9000)]))
const elapsed = performance.now() - started
assert.equal(merged[0].ink.strokes.length, 1010, 'every stroke of both sides is kept')
assert.ok(elapsed < 1500, `1000 strokes merge in linear time (took ${Math.round(elapsed)} ms)`)

console.log(`check-sync-share-merge: ok (${compared} rounds against the server's merge, 1000 strokes in ${Math.round(elapsed)} ms)`)
