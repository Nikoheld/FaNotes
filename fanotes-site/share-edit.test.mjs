// The editable-share merge (share-edit.mjs): linear in the size of the request, and the same result as the
// previous (quadratic) merge for ordinary edits. Synthetic notes only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeShareNotes, mergeShareText } from './share-edit.mjs'

// ── The merge as it was before (list scans per item), kept here as the reference ──
const strokeKey = (stroke) => JSON.stringify([
  stroke?.color ?? '',
  stroke?.width ?? 0,
  stroke?.opacity ?? 1,
  Array.isArray(stroke?.points) ? stroke.points.map((point) => [point?.x, point?.y]) : [],
])
const referenceStrokes = (base, current, incoming) => {
  const baseKeys = new Set((base || []).map(strokeKey))
  const currentKeys = new Set((current || []).map(strokeKey))
  const seen = new Set()
  const result = []
  for (const stroke of [...(current || []), ...(incoming || [])]) {
    const key = strokeKey(stroke)
    if (seen.has(key)) continue
    seen.add(key)
    const inCurrent = currentKeys.has(key)
    const inIncoming = (incoming || []).some((item) => strokeKey(item) === key)
    if (inCurrent && inIncoming) { result.push(stroke); continue }
    if (!baseKeys.has(key)) { result.push(stroke); continue }
  }
  return result
}
const fieldKey = (field) => [field?.page ?? 1, Math.round((Number(field?.x) || 0) * 1000), Math.round((Number(field?.y) || 0) * 1000)].join(':')
const referenceFields = (base, current, incoming) => {
  const keys = []
  for (const list of [base || [], current || [], incoming || []]) for (const field of list) { const key = fieldKey(field); if (!keys.includes(key)) keys.push(key) }
  const find = (list, key) => (list || []).find((field) => fieldKey(field) === key)
  const result = []
  for (const key of keys) {
    const baseField = find(base, key)
    const currentField = find(current, key)
    const incomingField = find(incoming, key)
    if (!currentField && !incomingField) continue
    if (currentField && !incomingField) { if (!baseField || JSON.stringify(currentField) !== JSON.stringify(baseField)) result.push(currentField); continue }
    if (incomingField && !currentField) { if (!baseField || JSON.stringify(incomingField) !== JSON.stringify(baseField)) result.push(incomingField); continue }
    result.push({ ...currentField, text: mergeShareText(baseField?.text ?? '', currentField.text ?? '', incomingField.text ?? '') })
  }
  return result
}
const sectionKey = (section) => String(section?.id || '')
const referenceSections = (base, current, incoming) => {
  const keys = []
  for (const list of [base || [], current || [], incoming || []]) for (const section of list) { const key = sectionKey(section); if (key && !keys.includes(key)) keys.push(key) }
  const find = (list, key) => (list || []).find((section) => sectionKey(section) === key)
  const result = []
  for (const key of keys) {
    const baseSection = find(base, key)
    const currentSection = find(current, key)
    const incomingSection = find(incoming, key)
    if (!currentSection && !incomingSection) continue
    if (currentSection && !incomingSection) { if (!baseSection || JSON.stringify(currentSection) !== JSON.stringify(baseSection)) result.push(currentSection); continue }
    if (incomingSection && !currentSection) { if (!baseSection || JSON.stringify(incomingSection) !== JSON.stringify(baseSection)) result.push(incomingSection); continue }
    const currentJson = JSON.stringify(currentSection)
    const incomingJson = JSON.stringify(incomingSection)
    const baseJson = JSON.stringify(baseSection ?? null)
    if (incomingJson === baseJson) result.push(currentSection)
    else if (currentJson === baseJson) result.push(incomingSection)
    else result.push({ ...incomingSection, ...currentSection, title: mergeShareText(baseSection?.title ?? '', currentSection.title ?? '', incomingSection.title ?? '') })
  }
  return result
}
const referenceInk = (base, current, incoming) => {
  const strokes = referenceStrokes(base?.strokes, current?.strokes, incoming?.strokes)
  const sections = referenceSections(base?.sections, current?.sections, incoming?.sections)
  if (!strokes.length && !sections.length) return undefined
  return { width: current?.width || incoming?.width || base?.width || 900, height: current?.height || incoming?.height || base?.height || 1273, strokes, ...(sections.length ? { sections } : {}) }
}
const byPath = (notes, path) => (Array.isArray(notes) ? notes.find((note) => note && note.path === path) : undefined)
const noteOrBase = (note, base, path) => note || base || { path, title: '', content: '' }
const referenceNotes = (base, current, incoming) => {
  const paths = []
  for (const list of [base, current, incoming]) {
    if (!Array.isArray(list)) continue
    for (const note of list) if (note && typeof note.path === 'string' && !paths.includes(note.path)) paths.push(note.path)
  }
  paths.sort((left, right) => left.localeCompare(right, 'de'))
  return paths.map((path) => {
    const baseNote = byPath(base, path)
    const currentNote = noteOrBase(byPath(current, path), baseNote, path)
    const incomingNote = noteOrBase(byPath(incoming, path), baseNote, path)
    const ink = referenceInk(baseNote?.ink, currentNote.ink, incomingNote.ink)
    const textFields = referenceFields(baseNote?.textFields, currentNote.textFields, incomingNote.textFields)
    const textColumn = currentNote.textColumn || incomingNote.textColumn || baseNote?.textColumn
    return {
      path,
      title: mergeShareText(baseNote?.title ?? '', currentNote.title ?? '', incomingNote.title ?? ''),
      content: mergeShareText(baseNote?.content ?? '', currentNote.content ?? '', incomingNote.content ?? ''),
      ...(ink ? { ink } : {}),
      ...(textFields.length ? { textFields } : {}),
      ...(textColumn ? { textColumn } : {}),
    }
  })
}

// ── Synthetic edits ──
let seed = 7
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const pick = (list) => list[Math.floor(random() * list.length)]
const stroke = () => ({ color: pick(['#20222b', '#c0392b', '#2e86de']), width: pick([2, 3.5, 6]), opacity: 1, points: Array.from({ length: 2 + Math.floor(random() * 6) }, () => ({ x: Math.round(random() * 1e4) / 1e4, y: Math.round(random() * 1e4) / 1e4 })) })
const field = () => ({ page: 1 + Math.floor(random() * 2), x: Math.round(random() * 20) / 20, y: Math.round(random() * 20) / 20, width: 0.32, fontSize: 16, text: pick(['a', 'b\nc', 'Notiz', '']) })
const section = (index) => ({ id: `s${index}`, top: index / 10, bodyTop: index / 10 + 0.02, ...(random() < 0.5 ? { title: pick(['Teil', 'Aufgabe', '']) } : {}) })
const lines = () => Array.from({ length: Math.floor(random() * 8) }, () => pick(['Zeile', 'Aufgabe 1', 'x = 2', '', 'Merke'])).join('\n')
const change = (list, make) => {
  const next = list.filter(() => random() > 0.2).map((item) => (random() < 0.1 ? make() : item))
  for (let count = Math.floor(random() * 3); count > 0; count -= 1) next.splice(Math.floor(random() * (next.length + 1)), 0, make())
  if (random() < 0.15 && next.length) next.push(next[0])
  return next
}
const note = (path) => ({
  path,
  title: pick(['Bio', 'Mathe', 'Deutsch']),
  content: lines(),
  ink: { width: 900, height: 1273, strokes: Array.from({ length: Math.floor(random() * 12) }, stroke), sections: Array.from({ length: Math.floor(random() * 3) }, (_, index) => section(index)) },
  textFields: Array.from({ length: Math.floor(random() * 4) }, field),
})
const edited = (source) => ({
  ...source,
  content: random() < 0.5 ? source.content : `${source.content}\n${lines()}`,
  title: random() < 0.8 ? source.title : `${source.title}!`,
  ink: { ...source.ink, strokes: change(source.ink.strokes, stroke), sections: random() < 0.7 ? source.ink.sections : change(source.ink.sections, () => section(Math.floor(random() * 5))) },
  textFields: change(source.textFields, field),
})

test('the merge gives the same notes as the previous merge for ordinary edits', () => {
  for (let round = 0; round < 300; round += 1) {
    const paths = ['a.md', 'b.md', 'Ordner/c.md', 'Ä.md'].filter(() => random() < 0.8)
    const base = paths.map(note)
    const current = base.filter(() => random() < 0.9).map((item) => (random() < 0.6 ? edited(item) : item))
    const incoming = base.filter(() => random() < 0.9).map((item) => (random() < 0.6 ? edited(item) : item))
    if (random() < 0.3) incoming.push(note(`neu-${round}.md`))
    assert.deepEqual(mergeShareNotes(base, current, incoming), referenceNotes(base, current, incoming), `round ${round}`)
  }
})

test('thousands of strokes and text boxes merge in linear time', () => {
  const count = 20_000
  const strokes = Array.from({ length: count }, (_, index) => ({ color: '#20222b', width: 3, opacity: 1, points: [{ x: index / count, y: 0.5 }, { x: index / count, y: 0.6 }] }))
  const fields = Array.from({ length: 4000 }, (_, index) => ({ page: 1, x: (index % 1000) / 1000, y: Math.floor(index / 1000) / 10, width: 0.3, fontSize: 16, text: `${index}` }))
  const base = [{ path: 'a.md', title: 'A', content: '', ink: { width: 900, height: 1273, strokes: strokes.slice(0, count / 2) }, textFields: fields.slice(0, 2000) }]
  const incoming = [{ ...base[0], ink: { ...base[0].ink, strokes }, textFields: fields }]
  const started = performance.now()
  const merged = mergeShareNotes(base, base, incoming)
  const elapsed = performance.now() - started
  assert.equal(merged[0].ink.strokes.length, count)
  assert.equal(merged[0].textFields.length, 4000)
  // The quadratic merge took minutes for this; the linear one well under a second on CI hardware.
  assert.ok(elapsed < 3000, `merge took ${Math.round(elapsed)} ms`)
})

test('the line diffs of one merge share a budget: past it, both copies stay', () => {
  const block = (tag) => Array.from({ length: 499 }, (_, index) => `${tag} ${index}`).join('\n')
  const notes = Array.from({ length: 40 }, (_, index) => ({ path: `n${String(index).padStart(2, '0')}.md`, title: '', content: block('base') }))
  const current = notes.map((item) => ({ ...item, content: `${item.content}\ncurrent` }))
  const incoming = notes.map((item) => ({ ...item, content: `incoming\n${item.content}` }))
  const started = performance.now()
  const merged = mergeShareNotes(notes, current, incoming)
  assert.ok(performance.now() - started < 5000)
  // Early notes get the line merge; once the budget is spent, a note keeps both copies (nothing is dropped).
  assert.equal(merged[0].content, `incoming\n${block('base')}\ncurrent`)
  const last = merged[merged.length - 1].content
  assert.ok(last.includes('current') && last.includes('incoming'))
  // The budget is per merge: the next request starts with a full one.
  assert.equal(mergeShareNotes(notes.slice(0, 1), current.slice(0, 1), incoming.slice(0, 1))[0].content, `incoming\n${block('base')}\ncurrent`)
})

test('a section deleted on one side stays deleted; one edited on the other side stays', () => {
  const section = { id: 's1', title: 'Sec', top: 0.1, bodyTop: 0.15 }
  const note = (sections) => [{ path: 'a.md', title: 'A', content: 'x', ink: { width: 900, height: 1273, strokes: [], sections } }]
  const sectionsOf = (merged) => merged[0].ink?.sections ?? []
  const base = note([section])
  // Local deletion (current = remote unchanged, incoming = local) and remote deletion (the other way round).
  assert.deepEqual(sectionsOf(mergeShareNotes(base, base, note([]))), [])
  assert.deepEqual(sectionsOf(mergeShareNotes(base, note([]), base)), [])
  // Deleted on one side, renamed on the other: the edit wins.
  const renamed = note([{ ...section, title: 'Neu' }])
  assert.deepEqual(sectionsOf(mergeShareNotes(base, renamed, note([]))), [{ ...section, title: 'Neu' }])
  assert.deepEqual(sectionsOf(mergeShareNotes(base, note([]), renamed)), [{ ...section, title: 'Neu' }])
  // A section new on one side is kept.
  assert.deepEqual(sectionsOf(mergeShareNotes(note([]), note([]), base)), [section])
})
