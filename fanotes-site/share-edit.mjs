// Merge for an editable share. Copy and live shares never call this.
// A line one person changed is kept. When both change the same line, both
// copies stay, so neither edit is dropped. Ink and text fields follow the
// same rule: an untouched side keeps the base, and additions from either side stay.

const normalizeNewlines = (value) => String(value ?? '').replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')

const linesOf = (value) => normalizeNewlines(value).split('\n')

// One POST /edit may run many line diffs (every changed note and text box). They share this budget of table cells,
// so a request cannot keep the server busy: past it, a text keeps both copies (as for one table over 250,000 cells).
const MERGE_LCS_CELLS = 6_000_000
let lcsBudget = Infinity

const lcsTable = (left, right) => {
  const cells = left.length * right.length
  if (cells > 250_000 || cells > lcsBudget) return null
  lcsBudget -= cells
  const rows = left.length + 1
  const columns = right.length + 1
  const table = Array.from({ length: rows }, () => new Uint16Array(columns))
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      table[row][column] = left[row - 1] === right[column - 1]
        ? table[row - 1][column - 1] + 1
        : Math.max(table[row - 1][column], table[row][column - 1])
    }
  }
  return table
}

const alignment = (before, after) => {
  const table = lcsTable(before, after)
  if (!table) return null
  const pairs = []
  let row = before.length
  let column = after.length
  while (row > 0 && column > 0) {
    if (before[row - 1] === after[column - 1]) {
      pairs.push([row - 1, column - 1])
      row -= 1
      column -= 1
    } else if (table[row - 1][column] >= table[row][column - 1]) {
      row -= 1
    } else {
      column -= 1
    }
  }
  pairs.reverse()
  return pairs
}

const hunksOf = (baseLines, editLines) => {
  const pairs = alignment(baseLines, editLines)
  if (!pairs) return null
  const anchors = [[-1, -1], ...pairs, [baseLines.length, editLines.length]]
  const hunks = []
  for (let index = 0; index < anchors.length - 1; index += 1) {
    const baseStart = anchors[index][0] + 1
    const editStart = anchors[index][1] + 1
    const baseEnd = anchors[index + 1][0]
    const editEnd = anchors[index + 1][1]
    const baseSlice = baseLines.slice(baseStart, baseEnd)
    const editSlice = editLines.slice(editStart, editEnd)
    if (baseSlice.join('\n') !== editSlice.join('\n')) {
      hunks.push({ baseStart, baseEnd, lines: editSlice })
    }
  }
  return hunks
}

const applyHunks = (baseLines, leftHunks, rightHunks) => {
  const events = [
    ...leftHunks.map((hunk) => ({ ...hunk, side: 'left' })),
    ...rightHunks.map((hunk) => ({ ...hunk, side: 'right' })),
  ].sort((left, right) => left.baseStart - right.baseStart || left.baseEnd - right.baseEnd)
  const out = []
  let cursor = 0
  let index = 0
  while (index < events.length) {
    const start = events[index].baseStart
    let end = events[index].baseEnd
    const group = [events[index]]
    index += 1
    while (index < events.length && (events[index].baseStart < end || (events[index].baseStart === start && start === end))) {
      end = Math.max(end, events[index].baseEnd)
      group.push(events[index])
      index += 1
    }
    out.push(...baseLines.slice(cursor, start))
    const leftLines = group.filter((hunk) => hunk.side === 'left').flatMap((hunk) => hunk.lines)
    const rightLines = group.filter((hunk) => hunk.side === 'right').flatMap((hunk) => hunk.lines)
    const leftOnly = group.every((hunk) => hunk.side === 'left')
    const rightOnly = group.every((hunk) => hunk.side === 'right')
    if (leftOnly) out.push(...leftLines)
    else if (rightOnly) out.push(...rightLines)
    else if (leftLines.join('\n') === rightLines.join('\n')) out.push(...leftLines)
    else {
      out.push(...leftLines)
      const leftSet = new Set(leftLines)
      for (const line of rightLines) {
        if (!leftSet.has(line)) out.push(line)
      }
    }
    cursor = end
  }
  out.push(...baseLines.slice(cursor))
  return out.join('\n')
}

/** Three-way line merge. `current` is the server copy, `incoming` is the other writer. */
export const mergeShareText = (base, current, incoming) => {
  const baseText = normalizeNewlines(base)
  const currentText = normalizeNewlines(current)
  const incomingText = normalizeNewlines(incoming)
  if (incomingText === currentText || incomingText === baseText) return currentText
  if (currentText === baseText) return incomingText
  const baseLines = linesOf(baseText)
  const currentHunks = hunksOf(baseLines, linesOf(currentText))
  const incomingHunks = hunksOf(baseLines, linesOf(incomingText))
  if (!currentHunks || !incomingHunks) return `${currentText}\n${incomingText}`
  return applyHunks(baseLines, currentHunks, incomingHunks)
}

const strokeKey = (stroke) => JSON.stringify([
  stroke?.color ?? '',
  stroke?.width ?? 0,
  stroke?.opacity ?? 1,
  Array.isArray(stroke?.points) ? stroke.points.map((point) => [point?.x, point?.y]) : [],
])

// Every merge below keys its items once and looks them up in a Set or Map: a request with thousands of strokes
// or fields costs linear time (the lookups used to scan the lists again for every item).
const mergeStrokes = (base, current, incoming) => {
  const baseKeys = new Set((base || []).map(strokeKey))
  const currentKeyed = (current || []).map((stroke) => [strokeKey(stroke), stroke])
  const incomingKeyed = (incoming || []).map((stroke) => [strokeKey(stroke), stroke])
  const currentKeys = new Set(currentKeyed.map(([key]) => key))
  const incomingKeys = new Set(incomingKeyed.map(([key]) => key))
  const seen = new Set()
  const result = []
  for (const [key, stroke] of [...currentKeyed, ...incomingKeyed]) {
    if (seen.has(key)) continue
    seen.add(key)
    const inCurrent = currentKeys.has(key)
    const inIncoming = incomingKeys.has(key)
    if (inCurrent && inIncoming) {
      result.push(stroke)
      continue
    }
    if (!baseKeys.has(key)) {
      result.push(stroke)
      continue
    }
    // Present on the base and only one side: the other side deleted it.
  }
  return result
}

/** The first item of each key, like `list.find(...)` gave. */
const firstByKey = (list, keyOf) => {
  const map = new Map()
  for (const item of list || []) {
    const key = keyOf(item)
    if (!map.has(key)) map.set(key, item)
  }
  return map
}

const fieldKey = (field) => [
  field?.page ?? 1,
  Math.round((Number(field?.x) || 0) * 1000),
  Math.round((Number(field?.y) || 0) * 1000),
].join(':')

const mergeFields = (base, current, incoming) => {
  const byKey = [base, current, incoming].map((list) => firstByKey(list, fieldKey))
  const keys = new Set()
  for (const map of byKey) for (const key of map.keys()) keys.add(key)
  const result = []
  for (const key of keys) {
    const baseField = byKey[0].get(key)
    const currentField = byKey[1].get(key)
    const incomingField = byKey[2].get(key)
    if (!currentField && !incomingField) continue
    if (currentField && !incomingField) {
      if (!baseField || JSON.stringify(currentField) !== JSON.stringify(baseField)) result.push(currentField)
      continue
    }
    if (incomingField && !currentField) {
      if (!baseField || JSON.stringify(incomingField) !== JSON.stringify(baseField)) result.push(incomingField)
      continue
    }
    result.push({
      ...currentField,
      text: mergeShareText(baseField?.text ?? '', currentField.text ?? '', incomingField.text ?? ''),
    })
  }
  return result
}

const sectionKey = (section) => String(section?.id || '')

const mergeSections = (base, current, incoming) => {
  const byKey = [base, current, incoming].map((list) => firstByKey(list, sectionKey))
  const keys = new Set()
  for (const map of byKey) for (const key of map.keys()) if (key) keys.add(key)
  const result = []
  for (const key of keys) {
    const baseSection = byKey[0].get(key)
    const currentSection = byKey[1].get(key)
    const incomingSection = byKey[2].get(key)
    if (!currentSection && !incomingSection) continue
    // One side removed the section: drop it unless the other side edited it (an edit wins over a delete).
    if (currentSection && !incomingSection) {
      if (!baseSection || JSON.stringify(currentSection) !== JSON.stringify(baseSection)) result.push(currentSection)
      continue
    }
    if (incomingSection && !currentSection) {
      if (!baseSection || JSON.stringify(incomingSection) !== JSON.stringify(baseSection)) result.push(incomingSection)
      continue
    }
    const currentJson = JSON.stringify(currentSection)
    const incomingJson = JSON.stringify(incomingSection)
    const baseJson = JSON.stringify(baseSection ?? null)
    if (incomingJson === baseJson) result.push(currentSection)
    else if (currentJson === baseJson) result.push(incomingSection)
    else {
      result.push({
        ...incomingSection,
        ...currentSection,
        title: mergeShareText(baseSection?.title ?? '', currentSection.title ?? '', incomingSection.title ?? ''),
      })
    }
  }
  return result
}

const mergeInk = (base, current, incoming) => {
  const strokes = mergeStrokes(base?.strokes, current?.strokes, incoming?.strokes)
  const sections = mergeSections(base?.sections, current?.sections, incoming?.sections)
  if (!strokes.length && !sections.length) return undefined
  const width = current?.width || incoming?.width || base?.width || 900
  const height = current?.height || incoming?.height || base?.height || 1273
  return {
    width,
    height,
    strokes,
    ...(sections.length ? { sections } : {}),
  }
}

/** Notes by path (the first note of a path, as a search would find it). */
const notesByPath = (notes) => {
  const map = new Map()
  if (!Array.isArray(notes)) return map
  for (const note of notes) if (note && !map.has(note.path)) map.set(note.path, note)
  return map
}

const noteOrBase = (note, base, path) => note || base || { path, title: '', content: '' }

/** Merge every note on the share. A missing note on one side means that side did not change it. */
export const mergeShareNotes = (base, current, incoming) => {
  const outer = lcsBudget
  lcsBudget = Math.min(outer, MERGE_LCS_CELLS)
  try {
    return mergeNotes(base, current, incoming)
  } finally {
    lcsBudget = outer
  }
}

const mergeNotes = (base, current, incoming) => {
  const unique = new Set()
  for (const list of [base, current, incoming]) {
    if (!Array.isArray(list)) continue
    for (const note of list) {
      if (note && typeof note.path === 'string') unique.add(note.path)
    }
  }
  const paths = [...unique].sort((left, right) => left.localeCompare(right, 'de'))
  const baseByPath = notesByPath(base)
  const currentByPath = notesByPath(current)
  const incomingByPath = notesByPath(incoming)
  return paths.map((path) => {
    const baseNote = baseByPath.get(path)
    const currentNote = noteOrBase(currentByPath.get(path), baseNote, path)
    const incomingNote = noteOrBase(incomingByPath.get(path), baseNote, path)
    const ink = mergeInk(baseNote?.ink, currentNote.ink, incomingNote.ink)
    const textFields = mergeFields(baseNote?.textFields, currentNote.textFields, incomingNote.textFields)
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

const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * Check the shape of the notes a guest sends with an edit and return them ready to merge, or null when the shape
 * is wrong (the route answers 400). A field the guest left out means "not changed", so it takes the base note's
 * value instead of reading as an empty text (which would wipe the note).
 */
export const cleanIncomingShareNotes = (notes, base) => {
  if (!Array.isArray(notes)) return null
  const baseByPath = notesByPath(base)
  const cleaned = []
  for (const note of notes) {
    if (!isPlain(note) || typeof note.path !== 'string' || !note.path) return null
    if (note.title !== undefined && typeof note.title !== 'string') return null
    if (note.content !== undefined && typeof note.content !== 'string') return null
    if (note.ink !== undefined && (!isPlain(note.ink) || (note.ink.strokes !== undefined && !Array.isArray(note.ink.strokes)) || (note.ink.sections !== undefined && !Array.isArray(note.ink.sections)))) return null
    if (note.textFields !== undefined && !Array.isArray(note.textFields)) return null
    const before = baseByPath.get(note.path)
    cleaned.push({
      ...note,
      title: note.title ?? before?.title ?? '',
      content: note.content ?? before?.content ?? '',
    })
  }
  return cleaned
}

export const sanitizeSharePersonName = (value) => {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80)
}

// ── Live co-editing helpers (share-live.mjs on the server, publicShareLive.ts on the desktop) ──

/** Lines with their own line break, so joining the pieces gives the text back exactly. */
const linePieces = (text) => String(text ?? '').match(/[^\n]*\n|[^\n]+$/gu) ?? []

const shrinkEdit = (before, from, to, insert) => {
  const old = before.slice(from, to)
  const limit = Math.min(old.length, insert.length)
  let prefix = 0
  while (prefix < limit && old.charCodeAt(prefix) === insert.charCodeAt(prefix)) prefix += 1
  if (prefix > 0 && prefix < limit && old.charCodeAt(prefix) >= 0xdc00 && old.charCodeAt(prefix) <= 0xdfff) prefix -= 1
  let suffix = 0
  while (
    suffix < limit - prefix
    && old.charCodeAt(old.length - 1 - suffix) === insert.charCodeAt(insert.length - 1 - suffix)
  ) suffix += 1
  if (suffix > 0 && suffix < limit - prefix) {
    const code = old.charCodeAt(old.length - suffix)
    if (code >= 0xdc00 && code <= 0xdfff) suffix -= 1
  }
  return { from: from + prefix, to: to - suffix, insert: insert.slice(prefix, insert.length - suffix) }
}

/**
 * The edits that turn `before` into `after`, one per changed run of lines, in ascending order and in
 * `before` offsets (apply them from the last to the first). Applying a change this way leaves the
 * untouched lines alone, so a concurrent edit elsewhere in a live document is not deleted and retyped.
 */
export const textEdits = (before, after) => {
  const left = String(before ?? '')
  const right = String(after ?? '')
  if (left === right) return []
  const leftPieces = linePieces(left)
  const rightPieces = linePieces(right)
  const pairs = alignment(leftPieces, rightPieces)
  if (!pairs) return [shrinkEdit(left, 0, left.length, right)]
  const leftStart = [0]
  for (const piece of leftPieces) leftStart.push(leftStart[leftStart.length - 1] + piece.length)
  const anchors = [[-1, -1], ...pairs, [leftPieces.length, rightPieces.length]]
  const edits = []
  for (let index = 0; index < anchors.length - 1; index += 1) {
    const fromPiece = anchors[index][0] + 1
    const toPiece = anchors[index + 1][0]
    const insert = rightPieces.slice(anchors[index][1] + 1, anchors[index + 1][1]).join('')
    const from = leftStart[fromPiece]
    const to = leftStart[toPiece]
    if (from === to && !insert) continue
    if (left.slice(from, to) === insert) continue
    edits.push(shrinkEdit(left, from, to, insert))
  }
  return edits
}

/** Applies `textEdits` output to a string (for tests and for callers without a live document). */
export const applyTextEdits = (text, edits) => {
  let out = String(text ?? '')
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index]
    out = out.slice(0, edit.from) + edit.insert + out.slice(edit.to)
  }
  return out
}

/**
 * Two copies without a known common ancestor: keep every line of both. Lines only one side has stay,
 * in place; where both changed the same lines, the shared copy's lines come first, then this side's.
 * A copy that only grew (the usual case: one person kept typing while offline) comes out unchanged.
 */
export const mergeShareTextWithoutBase = (shared, local) => {
  const sharedText = String(shared ?? '').replace(/\r\n/gu, '\n')
  const localText = String(local ?? '').replace(/\r\n/gu, '\n')
  if (sharedText === localText || !localText) return sharedText
  if (!sharedText) return localText
  const sharedLines = linesOf(sharedText)
  const hunks = hunksOf(sharedLines, linesOf(localText))
  if (!hunks) return `${sharedText}\n${localText}`
  const out = []
  let cursor = 0
  for (const hunk of hunks) {
    out.push(...sharedLines.slice(cursor, hunk.baseStart))
    // Lines only the shared copy has stay; a blank line is not content and may go.
    const removed = sharedLines.slice(hunk.baseStart, hunk.baseEnd).filter((line) => line.trim())
    out.push(...removed)
    for (const line of hunk.lines) if (!removed.includes(line) || !line.trim()) out.push(line)
    cursor = hunk.baseEnd
  }
  out.push(...sharedLines.slice(cursor))
  return out.join('\n')
}
