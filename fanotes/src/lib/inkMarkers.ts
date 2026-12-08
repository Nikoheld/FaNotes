/**
 * The hidden anchors in a note's Markdown: `<!-- fanotes-ink:<id> -->` ties a note to its handwriting record
 * (and `fanotes-worksheet` to its worksheet). The editor never shows them and never lets a keystroke split them.
 *
 * Why they leaked: the live preview used to hide a marker only when its line held nothing else. Typing right
 * after the marker (or pasting, Enter, Backspace at the boundary) made the line "marker + text", the whole-line
 * test failed and the raw comment appeared in the text. Now every occurrence, wherever it sits, is its own
 * atomic replace range, and a transaction filter keeps every edit away from the inside of a marker:
 * a deletion that reaches a marker spares it, an insertion inside it moves behind it, the caret never rests
 * inside it, and a pasted marker whose link already exists in the note is dropped (no duplicate ink).
 */
import { Annotation, type ChangeSpec, ChangeSet, EditorSelection, EditorState, type Extension, Facet, StateField, type Transaction } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'

export type InkMarker = { from: number; to: number; key: string }

const SOURCE = '<!--[ \\t]*fanotes-(ink|worksheet):([a-zA-Z0-9_-]{1,96})[ \\t]*-->'
const markerPattern = () => new RegExp(SOURCE, 'gu')
export const INK_MARKER_ANY = /<!--[ \t]*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}[ \t]*-->/u

/** Markers inside one piece of text, offsets relative to the text. */
export const findInkMarkers = (text: string): InkMarker[] => {
  const found: InkMarker[] = []
  for (const match of text.matchAll(markerPattern())) {
    found.push({ from: match.index, to: match.index + match[0].length, key: `${match[1]}:${match[2]}` })
  }
  return found
}

/** A caret offset that falls inside a marker moves to the nearer edge (a remembered caret of an older text can land there). */
export const snapOutOfInkMarkers = (text: string, position: number): number => {
  if (!text.includes('<!--')) return position
  for (const marker of findInkMarkers(text)) {
    if (position > marker.from && position < marker.to) return position - marker.from <= marker.to - position ? marker.from : marker.to
  }
  return position
}

/** The text a reader sees: the markers are not part of it. */
export const visibleNoteText = (text: string) => text.replace(markerPattern(), '')

/** The loose spelling of a (possibly damaged) marker. */
const LOOSE = /(<!-{0,2}[ \t]*)?fanotes-(ink|worksheet):[ \t]*([A-Za-z0-9_-]*)([ \t]*-{0,2}>?)/gu
const CANONICAL = /^<!--[ \t]*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}[ \t]*-->$/u
const VALID_ID = /^[a-zA-Z0-9_-]{1,96}$/u

type Loose = { from: number; to: number; kind: string; id: string; canonical: boolean }

const looseMarkers = (text: string): Loose[] => {
  const parts: Loose[] = []
  for (const match of text.matchAll(LOOSE)) {
    let id = match[3]
    const tail = match[4]
    // Prose that merely mentions the word is not a marker: it needs the comment opener or the closer.
    if (!match[1] && !tail.includes('>')) continue
    if (tail.startsWith('>')) id = id.replace(/-{1,2}$/u, '')
    parts.push({ from: match.index, to: match.index + match[0].length, kind: match[2], id, canonical: CANONICAL.test(match[0]) })
  }
  return parts
}

/**
 * A note that already carries a damaged marker (`<!-- fanotes-ink:abc`, `<!-- fanotes-ink:abc --`, a lost `<!--`,
 * an empty or truncated id, a pasted duplicate) is brought back to the one canonical form. The link is kept
 * (same id) and never doubled; a fragment without a usable id, or one that is a cut-off copy of another marker,
 * is dropped. Notes without damage come back byte-identical.
 */
export const repairInkMarkers = (text: string): string => {
  if (!text.includes('fanotes-ink:') && !text.includes('fanotes-worksheet:')) return text
  const parts = looseMarkers(text)
  const whole = parts.filter((part) => part.canonical).map((part) => `${part.kind}:${part.id}`)
  const seen = new Set<string>()
  let out = ''
  let cursor = 0
  let changed = false
  for (const part of parts) {
    const key = `${part.kind}:${part.id}`
    let replacement: string
    if (part.canonical && !seen.has(key)) { seen.add(key); continue }
    if (!VALID_ID.test(part.id) || seen.has(key)) replacement = ''
    else if (whole.some((other) => other.length > key.length && other.startsWith(key))) replacement = ''
    else { seen.add(key); replacement = `<!-- fanotes-${part.kind}:${part.id} -->` }
    let from = part.from
    let to = part.to
    // A dropped marker that sat alone on its line takes the line with it.
    if (replacement === '') {
      const lineStart = text.lastIndexOf('\n', from - 1) + 1
      const lineEndRaw = text.indexOf('\n', to)
      const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw
      if (text.slice(lineStart, from).trim() === '' && text.slice(to, lineEnd).trim() === '') {
        from = Math.max(lineStart, cursor)
        to = Math.min(text.length, lineEnd + 1)
      }
    }
    out += text.slice(cursor, from) + replacement
    cursor = to
    changed = true
  }
  return changed ? out + text.slice(cursor) : text
}

/** Marks a transaction that may touch markers (the app's own repair of a damaged one). */
export const inkMarkerBypass = Annotation.define<boolean>()
/** Extra bypass tests, e.g. text that arrives from a live co-editing peer (it is the shared truth). */
export const inkMarkerBypassFacet = Facet.define<(transaction: Transaction) => boolean>()

type MarkerState = { markers: readonly InkMarker[]; deco: DecorationSet }
const hidden = Decoration.replace({})

const build = (markers: readonly InkMarker[]): MarkerState => ({
  markers,
  deco: Decoration.set(markers.map((marker) => hidden.range(marker.from, marker.to)), true),
})

const scan = (state: EditorState): InkMarker[] => {
  const found: InkMarker[] = []
  for (let n = 1; n <= state.doc.lines; n += 1) {
    const line = state.doc.line(n)
    if (!line.text.includes('<!--')) continue
    for (const marker of findInkMarkers(line.text)) found.push({ from: line.from + marker.from, to: line.from + marker.to, key: marker.key })
  }
  return found
}

/** Every marker of the document (kept up to date incrementally: only the lines an edit touched are rescanned). */
export const inkMarkerField = StateField.define<MarkerState>({
  create: (state) => build(scan(state)),
  update(value, tr) {
    if (!tr.docChanged) return value
    const kept: InkMarker[] = []
    for (const marker of value.markers) {
      const from = tr.changes.mapPos(marker.from, 1)
      const to = tr.changes.mapPos(marker.to, -1)
      let untouched = true
      tr.changes.iterChangedRanges((fromA, toA) => { if (fromA < marker.to && toA > marker.from) untouched = false })
      // A marker that was edited is rescanned with its line below.
      if (untouched) kept.push({ from, to, key: marker.key })
    }
    const lines = new Set<number>()
    tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
      const first = tr.state.doc.lineAt(fromB).number
      const last = tr.state.doc.lineAt(Math.min(toB, tr.state.doc.length)).number
      for (let n = first; n <= last; n += 1) lines.add(n)
    })
    // A marker next to an edit sits on a line that was touched too: rescan those lines wholesale.
    const fresh: InkMarker[] = []
    const dirty: Array<[number, number]> = []
    for (const n of lines) { const line = tr.state.doc.line(n); dirty.push([line.from, line.to]) }
    const outside = kept.filter((marker) => !dirty.some(([from, to]) => marker.from >= from && marker.to <= to))
    for (const [from, to] of dirty) {
      const text = tr.state.doc.sliceString(from, to)
      if (!text.includes('<!--')) continue
      for (const marker of findInkMarkers(text)) fresh.push({ from: from + marker.from, to: from + marker.to, key: marker.key })
    }
    return build([...outside, ...fresh].sort((a, b) => a.from - b.from))
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.deco),
    EditorView.atomicRanges.of((view) => view.state.field(field).deco),
  ],
})

export const inkMarkersIn = (state: EditorState): readonly InkMarker[] => state.field(inkMarkerField, false)?.markers ?? []

type Edit = { from: number; to: number; insert: string }

/** The edits of a transaction with the markers spared; null when nothing had to change. */
const sparedEdits = (tr: Transaction, markers: readonly InkMarker[]): Edit[] | null => {
  const keys = new Set(markers.map((marker) => marker.key))
  const backward = tr.isUserEvent('delete.backward') || (tr.isUserEvent('delete') && !tr.isUserEvent('delete.forward') && !tr.isUserEvent('delete.cut'))
  const forward = tr.isUserEvent('delete.forward')
  const out: Edit[] = []
  let dirty = false
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    let insert = inserted.toString()
    if (insert.includes('fanotes-')) {
      const cleaned = insert.replace(LOOSE, (whole, opener: string | undefined, kind: string, id: string, tail: string) => {
        if (!opener && !tail.includes('>')) return whole
        const key = `${kind}:${id.replace(/-{1,2}$/u, '')}`
        if (CANONICAL.test(whole) && !keys.has(key)) { keys.add(key); return whole }
        return ''
      })
      if (cleaned !== insert) { insert = cleaned; dirty = true }
    }
    const hit = markers.filter((marker) => marker.from < toA && marker.to > fromA)
    // An insertion strictly inside a marker goes behind it.
    const inside = fromA === toA ? markers.find((marker) => fromA > marker.from && fromA < marker.to) : undefined
    if (hit.length === 0 && !inside) {
      if (fromA !== toA || insert) out.push({ from: fromA, to: toA, insert })
      return
    }
    dirty = true
    if (inside) { out.push({ from: inside.to, to: inside.to, insert }); return }
    // Backspace / Delete over a marker removes the character beyond it instead.
    if (insert === '' && hit.length === 1 && fromA >= hit[0].from && toA <= hit[0].to && (backward || forward)) {
      const marker = hit[0]
      // The atomic range makes the key delete the whole marker; without it the key nibbles its last/first character.
      if (backward && toA === marker.to && marker.from > 0 && !markers.some((other) => other.to === marker.from)) out.push({ from: marker.from - 1, to: marker.from, insert: '' })
      else if (forward && fromA === marker.from && marker.to < tr.startState.doc.length && !markers.some((other) => other.from === marker.to)) out.push({ from: marker.to, to: marker.to + 1, insert: '' })
      return
    }
    const pieces: Array<[number, number]> = []
    let at = fromA
    for (const marker of hit) {
      if (marker.from > at) pieces.push([at, marker.from])
      at = Math.max(at, marker.to)
    }
    if (at < toA) pieces.push([at, toA])
    if (pieces.length === 0) { out.push({ from: hit[hit.length - 1].to, to: hit[hit.length - 1].to, insert }); return }
    pieces.forEach(([from, to], index) => out.push({ from, to, insert: index === 0 ? insert : '' }))
  })
  return dirty ? out : null
}

const filter = EditorState.transactionFilter.of((tr) => {
  if (tr.annotation(inkMarkerBypass)) return tr
  const field = tr.startState.field(inkMarkerField, false)
  if (!field) return tr
  if (tr.startState.facet(inkMarkerBypassFacet).some((test) => test(tr))) return tr
  let changes = tr.changes
  let selection = tr.selection
  let spared: Edit[] | null = null
  if (tr.docChanged) {
    spared = sparedEdits(tr, field.markers)
    if (spared) {
      const specs: ChangeSpec[] = spared.map((edit) => ({ from: edit.from, to: edit.to, insert: edit.insert }))
      changes = ChangeSet.of(specs, tr.startState.doc.length)
      const last = spared[spared.length - 1]
      selection = EditorSelection.create([EditorSelection.cursor(last ? changes.mapPos(last.to, 1) : tr.startState.selection.main.head)])
      if (!last) selection = tr.startState.selection.map(changes)
    }
  }
  // The caret never rests inside a marker.
  const after = selection ?? (tr.docChanged ? tr.startState.selection.map(changes) : null)
  const markersAfter = tr.docChanged
    ? field.markers.map((marker) => ({ from: changes.mapPos(marker.from, 1), to: changes.mapPos(marker.to, -1) }))
    : field.markers
  let snapped = false
  const snap = (position: number) => {
    const marker = markersAfter.find((candidate) => position > candidate.from && position < candidate.to)
    if (!marker) return position
    snapped = true
    return position - marker.from <= marker.to - position ? marker.from : marker.to
  }
  let finalSelection = selection
  if (after && markersAfter.length > 0) {
    const ranges = after.ranges.map((range) => EditorSelection.range(snap(range.anchor), snap(range.head)))
    if (snapped) finalSelection = EditorSelection.create(ranges, after.mainIndex)
  }
  if (!spared && !snapped) return tr
  return {
    changes,
    selection: finalSelection ?? undefined,
    effects: tr.effects,
    // `annotations` is public at runtime (typings omit it): the user event, history flag and the like carry over.
    annotations: (tr as unknown as { annotations: readonly Annotation<unknown>[] }).annotations,
    scrollIntoView: tr.scrollIntoView,
    filter: false,
  }
})

export const inkMarkerExtension = (): Extension => [inkMarkerField, filter]
