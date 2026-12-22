// Cases for the merge of the text boxes of an open note, with the desktop's answers (electron/noteTextFieldMerge.mjs,
// src/lib/noteTextField.ts). The tablet's port (android/core/.../desk/NoteTextFieldMerge.kt, NoteTextField.kt) must give
// the same boxes, byte for byte as they are stored: NoteTextFieldGoldenTest.kt reads fixtures/text-box-merge-golden.json.
import { applyNoteTextFieldOps, diffNoteTextFields, mergeNoteTextFields, mergeNoteTextFieldTexts, noteTextFieldsKnown } from '../../electron/noteTextFieldMerge.mjs'

/** The same numbers in every run (mulberry32). */
const randomFrom = (seed) => {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

export const textBoxGoldenCases = ({ parseNoteTextFields, patchNoteTextField }) => {
  const cases = []
  const clean = (list) => parseNoteTextFields(list)
  const box = (id, extra = {}) => ({ id, page: 1, x: 0.1, y: 0.2, width: 0.32, fontSize: 16, text: 'Zeile eins\nZeile zwei', updatedAt: 1000, ...extra })
  const line = { kind: 'line', x: 0.1, y: 0.2, w: 0.3, h: 0.02, size: 11.5, baseline: 0.215 }
  const comb = { kind: 'comb', x: 0.4, y: 0.5, w: 0.2, h: 0.03, size: 13, cells: 8, align: 'center', name: 'AHV-Nr.' }

  const merge = (name, base, local, remote) => {
    const [from, here, there] = [clean(base), clean(local), clean(remote)]
    const merged = mergeNoteTextFields(from, here, there)
    cases.push({ kind: 'merge', name, base: from, local: here, remote: there, expected: clean(merged), known: clean(noteTextFieldsKnown(from, merged, there)) })
  }
  const save = (name, base, local, disk, tombstones, now) => {
    const [from, here, stored] = [clean(base), clean(local), clean(disk)]
    const result = applyNoteTextFieldOps(stored, tombstones, diffNoteTextFields(from, here, now), now)
    cases.push({ kind: 'save', name, base: from, local: here, disk: stored, tombstones, now, expected: clean(result.fields), expectedTombstones: result.tombstones })
  }
  const text = (name, base, local, remote) => cases.push({ kind: 'text', name, base, local, remote, expected: mergeNoteTextFieldTexts(base, local, remote) })
  const patch = (name, field, change, now) => {
    const [from] = clean([field])
    cases.push({ kind: 'patch', name, field: from, patch: change, now, expected: patchNoteTextField([from], from.id, change, now)[0] })
  }

  text('typed at the start and at the end', 'ab cd', 'Xab cd', 'ab cd Y')
  text('typed at the same place', 'ab', 'aXb', 'aYb')
  text('two emojis of one pair are not cut', 'x 😀 y', 'x 😁 y', 'x 😀 y!')
  text('nothing left of the base', 'abc', '', 'abcd')
  text('longer than a box holds', 'x'.repeat(7999), `a${'x'.repeat(7999)}`, `${'x'.repeat(7999)}b`)

  merge('typing here, a move there', [box('a')], [box('a', { text: 'neu', updatedAt: 3000 })], [box('a', { x: 0.4, y: 0.6, updatedAt: 2000 })])
  merge('typing in two places', [box('a')], [box('a', { text: 'AZeile eins\nZeile zwei', updatedAt: 2000 })], [box('a', { text: 'Zeile eins\nZeile zwei B', updatedAt: 3000 })])
  merge('a new box on each side', [], [box('a')], [box('b')])
  merge('deleted there, typed here', [box('a')], [box('a', { text: 'getippt', updatedAt: 2000 })], [])
  merge('deleted there, only moved here', [box('a')], [box('a', { x: 0.5, updatedAt: 2000 })], [])
  merge('typing here, fitted to a form field there', [box('a')], [box('a', { text: 'neu', updatedAt: 3000 })], [box('a', { form: line, updatedAt: 2000 })])
  merge('another form name is another place', [box('a', { form: comb })], [box('a', { form: { ...comb, name: 'Nr.' }, updatedAt: 2000 })], [box('a', { form: comb, bold: true, updatedAt: 3000 })])
  save('a slow clock loses no typed text', [box('a')], [box('a', { text: 'getippt', updatedAt: 1500 })], [box('a', { updatedAt: 9000 })], [], 10_000)
  save('deleted here, typed there', [box('a')], [], [box('a', { text: 'getippt', updatedAt: 2000 })], [], 10_000)
  save('typed here, deleted there later', [box('a')], [box('a', { text: 'getippt', updatedAt: 2000 })], [], [{ id: 'a', deletedAt: 9000 }], 10_000)

  patch('a fitted box is typed in', box('a', { form: line }), { text: 'Muster' }, 5000)
  patch('a fitted box is moved', box('a', { form: line }), { x: 0.25, y: 0.3 }, 5000)
  patch('a fitted box is moved over the edge', box('a', { form: comb }), { x: 0.68, y: 0.97 }, 5000)
  patch('a fitted box gets a size', box('a', { form: comb }), { fontSize: 24 }, 5000)
  patch('a fitted box is widened', box('a', { form: comb }), { width: 0.5 }, 5000)
  patch('a move that changes nothing', box('a', { form: line }), { x: 0.1, y: 0.2 }, 5000)

  const random = randomFrom(20261222)
  const pick = (list) => list[Math.floor(random() * list.length)]
  const words = ['ä', '😀', 'x', '\n', '- [ ] ', '| ', '**fett**', ' ']
  const typed = (from) => {
    const letters = [...from]
    letters.splice(Math.floor(random() * (letters.length + 1)), Math.floor(random() * 3), ...Array.from({ length: Math.floor(random() * 3) }, () => pick(words)))
    return letters.join('')
  }
  const edited = (field) => {
    const next = { ...field, updatedAt: pick([undefined, 900, 1000, 2000, 2000, 3000, 400_000_000]) }
    const change = random()
    if (change < 0.45 || change > 0.9) next.text = typed(field.text)
    if (change > 0.4 && change < 0.65) Object.assign(next, { x: pick([0, 0.25, 0.61]), y: pick([0.1, 0.999]), aspect: pick([undefined, 1.414, 1.75]) })
    if (change > 0.6 && change < 0.72) next.width = pick([0.12, 0.5])
    if (change > 0.7 && change < 0.8) next.color = pick([undefined, '#c62f4a', '#2563c9'])
    if (change > 0.75 && change < 0.85) next.bold = !field.bold
    if (change > 0.83 && change < 0.92) next.form = pick([undefined, line, comb, { ...line, size: 12 }])
    if (change > 0.88 && change < 0.95) next.fontSize = pick([12, 20])
    if (change > 0.97) next.side = !field.side
    return next
  }
  const side = (base) => {
    const list = base.flatMap((field) => (random() < 0.15 ? [] : [random() < 0.6 ? edited(field) : field]))
    if (random() < 0.3) list.push(box(pick(['n', 'm']), { text: pick(['neu', '', 'Notiz']), updatedAt: pick([1000, 2000]) }))
    return list
  }
  const start = () => ['a', 'b'].map((id) => box(id, { text: pick(['', 'Zeile eins\nZeile zwei', '| A | B |\n| --- | --- |\n| 1 😀 | 2 |']), ...(random() < 0.3 ? { form: pick([line, comb]) } : {}) }))
  for (let index = 0; index < 80; index += 1) {
    const base = start()
    merge(`merge ${index}`, base, side(base), side(base))
  }
  for (let index = 0; index < 80; index += 1) {
    const base = start()
    const disk = side(base)
    const gone = base.filter((field) => !disk.some((entry) => entry.id === field.id)).filter(() => random() < 0.8)
    save(`save ${index}`, base, side(base), disk, gone.map(({ id }) => ({ id, deletedAt: pick([1500, 5000, 400_000_000]) })), 10_000)
  }
  return cases
}
