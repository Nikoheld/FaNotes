/**
 * Word-like editing of Markdown notes: formatting markers stay hidden and behave as one piece,
 * formatting toggles like Word (with and without a selection), and the note text stays plain
 * Markdown. "Show formatting marks" (the ¶ toggle) turns the hidden markers back into text.
 *
 * Everything here works on editor state (StateCommands, a transaction filter, a state field),
 * so it can be tested without a browser.
 */
import {
  Annotation,
  CharCategory,
  EditorSelection,
  EditorState,
  Facet,
  StateEffect,
  StateField,
  Transaction,
  findClusterBreak,
  type ChangeSpec,
  type Extension,
  type SelectionRange,
  type StateCommand,
  type TransactionSpec,
} from '@codemirror/state'
import type { Command, EditorView } from '@codemirror/view'
import { findTableBlocks, splitTableRow } from './markdownTable'
import { fenceIsOpen, isFenceLine, liveMathPairs } from './noteEveryday'
import {
  EDIT_STYLES,
  analyzeLine,
  canonicalPosition,
  expandRegion,
  formatsAt,
  hiddenClusters,
  linkAddressAt,
  linkEndingAt,
  rewriteRegion,
  sameFmt,
  serializeUnits,
  unitsOf,
  type Fmt,
  type FormatKind,
  type InlineSpan,
  type LineInfo,
  type MarkerStyle,
  type Unit,
} from './wordFormat'

/** True: the raw Markdown markers are shown ("show formatting marks"). False: Word mode. */
export const showMarksFacet = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })
/** Marks a transaction this module already shaped, so the filter leaves it alone. */
export const wordEditAnnotation = Annotation.define<boolean>()
/** A paste of Markdown (from FaNotes or converted from HTML): inserted as written, outside formatting runs. */
export const richPasteAnnotation = Annotation.define<boolean>()

/** Formatting chosen without a selection: applies to the next text typed at `pos` (Word's typing mode). */
export type PendingFormat = { pos: number; fmt: Fmt; wsFrom: number | null }
export const setPendingFormat = StateEffect.define<PendingFormat | null>()
export const pendingFormatField = StateField.define<PendingFormat | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setPendingFormat)) return effect.value
    if (!value) return null
    let next = value
    if (transaction.docChanged) {
      if (transaction.annotation(Transaction.userEvent)) return null
      next = { ...value, pos: transaction.changes.mapPos(value.pos), wsFrom: value.wsFrom === null ? null : transaction.changes.mapPos(value.wsFrom) }
    }
    if (transaction.selection) {
      const main = transaction.newSelection.main
      if (!main.empty || main.head !== next.pos) return null
    }
    return next
  },
})

export const isWordMode = (state: EditorState) => !state.facet(showMarksFacet)

const DELIMITED: FormatKind[] = ['strong', 'emphasis', 'strike']
const isSpaceUnit = (unit: Unit) => !unit.atom && !unit.raw && unit.fmt.code === undefined && /^\s+$/u.test(unit.text)
const MARKDOWN_SPECIAL = /[\\`*_~[\]<>$|#]/u

const charUnits = (text: string, fmt: Fmt): Unit[] => Array.from(text, (char) => ({ text: char, fmt }))

type Plan = { changes: ChangeSpec; selection: EditorSelection | SelectionRange; pending: PendingFormat | null }

const spanMarkers = (span: InlineSpan): Array<[number, number]> => [[span.from, span.openTo], [span.closeFrom, span.to]]

/** Deletes [from, to) but keeps every marker whose partner survives; runs left empty go entirely. */
export function protectedDeletion(infos: readonly LineInfo[], from: number, to: number): Array<[number, number]> {
  let ranges: Array<[number, number]> = [[from, to]]
  const subtract = (start: number, end: number) => {
    ranges = ranges.flatMap(([a, b]) => {
      if (end <= a || start >= b) return [[a, b] as [number, number]]
      const pieces: Array<[number, number]> = []
      if (start > a) pieces.push([a, start])
      if (end < b) pieces.push([end, b])
      return pieces
    })
  }
  const extra: Array<[number, number]> = []
  for (const info of infos) {
    for (const span of info.spans) {
      if (span.loose || span.to <= from || span.from >= to) continue
      const contentGone = from <= span.openTo && to >= span.closeFrom
      if (contentGone) { extra.push([span.from, span.to]); continue }
      for (const [a, b] of spanMarkers(span)) if (a < to && b > from) subtract(a, b)
    }
    for (const atom of info.atoms) {
      if (atom.kind !== 'wiki' || atom.to <= from || atom.from >= to) continue
      if (from <= atom.innerFrom && to >= atom.innerTo) { extra.push([atom.from, atom.to]); continue }
      for (const [a, b] of [[atom.from, atom.innerFrom], [atom.innerTo, atom.to]] as Array<[number, number]>) if (a < to && b > from) subtract(a, b)
    }
  }
  const all = [...ranges, ...extra].filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const range of all) {
    const last = merged[merged.length - 1]
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
    else merged.push([...range])
  }
  return merged
}

/** Moves a position that lies inside a hidden marker to the marker's start (`toStart`) or end. */
const snapOutOfMarkers = (infos: readonly LineInfo[], position: number, toStart: boolean) => {
  for (const info of infos) {
    for (const span of info.spans) {
      if (span.loose) continue
      for (const [a, b] of spanMarkers(span)) if (position > a && position < b) return toStart ? a : b
    }
  }
  return position
}

const touchesFormatting = (infos: readonly LineInfo[], from: number, to: number) => infos.some((info) => (
  info.spans.some((span) => !span.loose && ((span.from < to && span.to > from && !(from > span.openTo && to < span.closeFrom)) || span.to === from || span.from === to))
  || info.atoms.some((atom) => (atom.kind === 'escape' || atom.kind === 'math' || atom.kind === 'wiki') && atom.from < to && atom.to > from && (from > atom.from || to < atom.to) && !(atom.kind === 'wiki' && from >= atom.innerFrom && to <= atom.innerTo))
))

/**
 * How an edit (one change of a user transaction) is carried out in Word mode, or null to let it
 * through unchanged. Exported for tests.
 */
export function planEdit(
  state: EditorState,
  fromA: number,
  toA: number,
  text: string,
  options: { pending: PendingFormat | null; wordMode: boolean; paste: boolean; rich: boolean },
): Plan | null {
  const doc = state.doc
  let from = fromA
  let to = toA
  const firstLine = doc.lineAt(from)
  const lastLine = doc.lineAt(to)
  const info1 = analyzeLine(state, firstLine)
  const info2 = firstLine.number === lastLine.number ? info1 : analyzeLine(state, lastLine)
  const infos = info1 === info2 ? [info1] : [info1, info2]
  if (!info1.complete || !info2.complete) return null
  const insertion = from === to
  const hasBreak = text.includes('\n')
  const pending = options.pending && insertion && from === options.pending.pos && text && !hasBreak ? options.pending : null
  if (!pending && !options.wordMode) return null
  if (info1.raw || info2.raw) return null
  // The address of a link is shown while the caret is in it: plain text, edited as it stands.
  if (!pending && info1 === info2 && !hasBreak && linkAddressAt(info1, from, to)) return null

  let raw = false
  if (insertion) {
    if (!text) return null
    if (!pending) {
      const inside = info1.spans.some((span) => !span.loose && span.from < from && from < span.to)
      const markdownPaste = options.paste && (options.rich || hasBreak || MARKDOWN_SPECIAL.test(text))
      if (hasBreak || markdownPaste) {
        if (!inside) return null
        raw = true
      } else if (/^\s+$/u.test(text)) {
        const atEdge = info1.spans.some((span) => !span.loose && ((DELIMITED.includes(span.kind) && (from === span.closeFrom || from === span.openTo)) || from === span.from || from === span.to))
        if (!atEdge && !linkEndingAt(info1, from)) return null
      } else if (!info1.spans.some((span) => !span.loose && (from === span.from || from === span.to)) && !linkEndingAt(info1, from)) return null
    }
  } else {
    // Merging two lines takes the second line's prefix (bullet, heading marks) along.
    let adjusted = false
    if (info2 !== info1 && info2.prefix && to >= lastLine.from && to < info2.prefix.to) { to = info2.prefix.to; adjusted = true }
    if (info1.prefix && from > info1.prefix.from && from < info1.prefix.to) { from = info1.prefix.from; adjusted = true }
    if (info1.prefix && from <= info1.prefix.from && to > info1.prefix.from && to < info1.prefix.to) { to = info1.prefix.to; adjusted = true }
    for (const info of infos) {
      for (const atom of info.atoms) {
        if ((atom.kind === 'escape' || atom.kind === 'math') && atom.from < to && atom.to > from && (atom.from < from || atom.to > to)) {
          from = Math.min(from, atom.from)
          to = Math.max(to, atom.to)
          adjusted = true
        }
        if (atom.kind === 'wiki' && from <= atom.innerFrom && to >= atom.innerTo && atom.from < to && atom.to > from && (atom.from < from || atom.to > to)) {
          from = Math.min(from, atom.from)
          to = Math.max(to, atom.to)
          adjusted = true
        }
      }
    }
    const breakInside = (hasBreak || options.paste) && infos.some((info) => info.spans.some((span) => !span.loose && span.from < from && to < span.to))
    if (!touchesFormatting(infos, from, to) && !breakInside) {
      if (!adjusted) return null
      return { changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + text.length), pending: null }
    }
    from = snapOutOfMarkers(infos, from, true)
    to = snapOutOfMarkers(infos, to, false)
    if (hasBreak || (options.paste && (options.rich || MARKDOWN_SPECIAL.test(text)))) raw = true
  }

  const sameLine = info1 === info2
  let regionFrom = sameLine ? expandRegion(info1, from, to)[0] : expandRegion(info1, from, firstLine.to)[0]
  const regionTo = sameLine ? expandRegion(info1, from, to)[1] : expandRegion(info2, lastLine.from, to)[1]
  if (pending?.wsFrom !== null && pending?.wsFrom !== undefined && pending.wsFrom >= firstLine.from && pending.wsFrom <= from) {
    regionFrom = Math.min(regionFrom, expandRegion(info1, pending.wsFrom, pending.wsFrom)[0])
  }
  const head = unitsOf(info1, regionFrom, from)
  const tail = unitsOf(info2, to, regionTo)
  const removed = insertion ? [] : unitsOf(info1, from, sameLine ? to : firstLine.to)
  const fallback = () => (insertion ? null : deletionFallback(infos, from, to, text))
  if (!head || !tail) return fallback()

  let fmt: Fmt = formatsAt(info1, from)
  if (pending) fmt = pending.fmt
  else if (!insertion && removed && removed.length && !removed[0].atom) fmt = removed[0].fmt
  if (pending?.wsFrom !== null && pending?.wsFrom !== undefined) {
    const extra: Partial<Record<FormatKind, string>> = {}
    for (const kind of DELIMITED) if (pending.fmt[kind] !== undefined) extra[kind] = ''
    for (let index = 0; index < head.length; index += 1) {
      const unit = head[index]
      if (unit.source !== undefined && unit.source >= pending.wsFrom && isSpaceUnit(unit)) head[index] = { ...unit, fmt: { ...unit.fmt, ...extra } }
    }
  }
  const inserted: Unit[] = raw ? (text ? [{ text, fmt: {}, raw: true }] : []) : charUnits(text, fmt)
  const units = [...head, ...inserted, ...tail]
  const originals = [...info1.spans, ...(sameLine ? [] : info2.spans)].filter((span) => !span.loose && span.from >= regionFrom && span.to <= regionTo)
  const rewrite = rewriteRegion(
    { text: doc.sliceString(firstLine.from, regionFrom), from: firstLine.from },
    { text: doc.sliceString(regionTo, lastLine.to), to: lastLine.to },
    regionFrom,
    regionTo,
    units,
    originals,
    { before: [info1], after: [info2] },
  )
  let written = rewrite
  if (!written && raw) {
    // A line break inside formatting always closes and reopens it, even where the result reads
    // differently (an indented continuation that turns into a code block).
    const serialized = serializeUnits(units, EDIT_STYLES[0], originals)
    written = {
      from: regionFrom,
      to: regionTo,
      insert: serialized.text,
      starts: serialized.starts.map((offset) => regionFrom + offset),
      ends: serialized.ends.map((offset) => regionFrom + offset),
      units: serialized.units,
    }
  }
  if (!written) return fallback()
  const result = written

  // The caret: behind the last typed unit, or behind the unit before a deletion.
  const insertedEnd = head.length + inserted.length
  let caret: number
  if (raw && tail.length) caret = result.starts[insertedEnd]
  else if (insertedEnd > 0) caret = result.ends[insertedEnd - 1]
  else if (units.length) {
    const lineStart = !doc.sliceString(firstLine.from, regionFrom).trim() || (info1.prefix !== null && regionFrom <= info1.prefix.to)
    caret = lineStart ? result.starts[0] : regionFrom
  } else caret = regionFrom

  // Spaces typed at the end of a bold run sit outside it until the next word continues the run.
  let nextPending: PendingFormat | null = null
  if (insertion && !raw && inserted.length) {
    const written = result.units.slice(head.length, insertedEnd)
    const lost = written.length > 0 && written.some((unit, index) => !sameFmt(unit.fmt, inserted[index].fmt))
    if (lost) {
      let first = written.length
      while (first > 0 && isSpaceUnit(written[first - 1]) && !sameFmt(written[first - 1].fmt, fmt)) first -= 1
      const wsStart = first < written.length ? result.starts[head.length + first] : caret
      const previous = pending?.wsFrom ?? null
      const wsFrom = previous !== null ? Math.min(previous, wsStart) : wsStart
      nextPending = { pos: caret, fmt, wsFrom: Math.min(wsFrom, caret) }
    }
  }
  // The text of a link that is being written or corrected goes on in the link; it ends once the caret has been elsewhere.
  if (!nextPending && !raw && insertedEnd > 0 && fmt.link !== undefined && result.units[insertedEnd - 1]?.fmt.link !== undefined && result.units[insertedEnd]?.fmt.link === undefined) {
    nextPending = { pos: caret, fmt, wsFrom: null }
  }
  return {
    changes: { from: result.from, to: result.to, insert: result.insert },
    selection: EditorSelection.cursor(caret),
    pending: nextPending,
  }
}

function deletionFallback(infos: readonly LineInfo[], from: number, to: number, text: string): Plan {
  const ranges = protectedDeletion(infos, from, to)
  const at = ranges.length ? Math.min(from, ranges[0][0]) : from
  const changes: Array<{ from: number; to: number; insert?: string }> = ranges.map(([a, b]) => ({ from: a, to: b }))
  const host = changes.find((change) => change.from === at)
  if (text && host) host.insert = text
  else if (text) changes.push({ from: at, to: at, insert: text })
  let removedBefore = 0
  for (const [a, b] of ranges) if (b <= at) removedBefore += b - a
  return { changes, selection: EditorSelection.cursor(at - removedBefore + text.length), pending: null }
}

/** Shapes user edits in Word mode and applies the typing mode in both modes. */
const editFilter = EditorState.transactionFilter.of((transaction) => {
  if (transaction.annotation(wordEditAnnotation)) return transaction
  const state = transaction.startState
  const wordMode = isWordMode(state)
  if (!transaction.docChanged) return canonicalSelection(transaction, wordMode)
  const event = transaction.annotation(Transaction.userEvent)
  if (!event || transaction.isUserEvent('input.type.compose')) return transaction
  if (!transaction.isUserEvent('input') && !transaction.isUserEvent('delete')) return transaction
  const pending = state.field(pendingFormatField, false) ?? null
  if (!wordMode && !pending) return transaction
  if (state.selection.ranges.length > 1) return transaction
  const changes: Array<{ from: number; to: number; text: string }> = []
  transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => { changes.push({ from, to, text: inserted.toString() }) })
  if (changes.length !== 1) return transaction
  const [change] = changes
  let plan: Plan | null = null
  try {
    plan = planEdit(state, change.from, change.to, change.text, {
      pending,
      wordMode,
      paste: transaction.isUserEvent('input.paste') || transaction.isUserEvent('input.drop'),
      rich: Boolean(transaction.annotation(richPasteAnnotation)),
    })
  } catch (error) {
    console.error('Word-like edit fell back to plain Markdown.', error)
    plan = null
  }
  if (!plan) return transaction
  const spec: TransactionSpec = {
    changes: plan.changes,
    selection: plan.selection,
    effects: [...transaction.effects, setPendingFormat.of(plan.pending)],
    annotations: [Transaction.userEvent.of(event), wordEditAnnotation.of(true)],
    scrollIntoView: transaction.scrollIntoView,
  }
  return spec
})

/** A caret placed by the mouse or the keyboard among hidden markers moves to its Word position. */
function canonicalSelection(transaction: Transaction, wordMode: boolean) {
  if (!wordMode || !transaction.selection || !transaction.isUserEvent('select')) return transaction
  const state = transaction.startState
  const selection = transaction.newSelection
  let changed = false
  const ranges = selection.ranges.map((range) => {
    if (!range.empty) return range
    const line = state.doc.lineAt(range.head)
    const info = analyzeLine(state, line)
    // The address of a link that is open for editing: the caret moves in it as in any text.
    const here = linkAddressAt(info, range.head)
    const before = state.selection.main.head
    if (here && before > here.link.closeFrom && before < here.link.to) return range
    const target = canonicalPosition(info, range.head, hiddenClusters(info))
    if (target === range.head) return range
    changed = true
    return EditorSelection.cursor(target, range.assoc)
  })
  if (!changed) return transaction
  return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }]
}

/** The state part of Word mode: the typing-mode field and the edit filter. */
export const wordEditingState = (): Extension => [pendingFormatField, editFilter]

// ---- Caret motion -----------------------------------------------------------------------------

const clustersAt = (state: EditorState, position: number) => {
  const line = state.doc.lineAt(position)
  const info = analyzeLine(state, line)
  // Markers that are open around the caret (the address of a link) are text to it.
  return { line, info, clusters: hiddenClusters(info, linkAddressAt(info, position) ? [position] : []) }
}

/** The next caret position one visible character away, skipping hidden markers in one step. */
export function charTarget(state: EditorState, position: number, forward: boolean): number {
  const { line, info, clusters } = clustersAt(state, position)
  let p = position
  for (const [a, b] of clusters) {
    if (forward && p >= a && p < b) p = b
    if (!forward && p > a && p <= b) p = a
  }
  if (forward) {
    if (p >= line.to) {
      if (line.number >= state.doc.lines) return canonicalPosition(info, line.to, clusters)
      const next = clustersAt(state, line.to + 1)
      return canonicalPosition(next.info, next.line.from, next.clusters)
    }
    const step = findClusterBreak(line.text, p - line.from, true) + line.from
    return canonicalPosition(info, step, clusters)
  }
  if (!line.text.slice(0, p - line.from).trim()) {
    if (line.number <= 1) return position
    const previous = clustersAt(state, line.from - 1)
    return canonicalPosition(previous.info, previous.line.to, previous.clusters)
  }
  const step = findClusterBreak(line.text, p - line.from, false) + line.from
  return canonicalPosition(info, step, clusters)
}

/** Word-wise motion over visible characters (hidden markers inside a word do not stop it). */
export function groupTarget(state: EditorState, position: number, forward: boolean): number {
  const { line, info, clusters } = clustersAt(state, position)
  const hidden = (p: number) => clusters.find(([a, b]) => (forward ? p >= a && p < b : p > a && p <= b))
  let p = position
  const skip = () => { const cluster = hidden(p); if (cluster) p = forward ? cluster[1] : cluster[0] }
  skip()
  if (forward ? p >= line.to : p <= line.from) return charTarget(state, position, forward)
  const categorize = state.charCategorizer(p)
  const charAt = (at: number) => {
    if (forward) {
      const end = findClusterBreak(line.text, at - line.from, true) + line.from
      return { char: line.text.slice(at - line.from, end - line.from), next: end }
    }
    const start = findClusterBreak(line.text, at - line.from, false) + line.from
    return { char: line.text.slice(start - line.from, at - line.from), next: start }
  }
  let category: CharCategory | null = null
  let moved = false
  while (forward ? p < line.to : p > line.from) {
    skip()
    if (forward ? p >= line.to : p <= line.from) break
    const { char, next } = charAt(p)
    const kind = categorize(char)
    if (category === null) {
      if (kind === CharCategory.Space && !moved) { p = next; continue }
      category = kind
    } else if (kind !== category) break
    moved = true
    p = next
  }
  return canonicalPosition(info, p, clusters)
}

const moveWith = (target: (state: EditorState, position: number, forward: boolean) => number, forward: boolean, extend: boolean, group = false): Command => (target_) => {
  const { state } = target_
  if (!isWordMode(state)) return false
  // In the editor (not in state-only checks) a step across a line break is CodeMirror's own: it knows
  // the layout of folded lines, tables, formulas and the other block widgets.
  const view = typeof (target_ as Partial<EditorView>).moveByChar === 'function' ? target_ as EditorView : null
  const ranges = state.selection.ranges.map((range: SelectionRange) => {
    if (!extend && !range.empty) return EditorSelection.cursor(forward ? range.to : range.from)
    let head = target(state, range.head, forward)
    const line = state.doc.lineAt(range.head)
    if (view && (head < line.from || head > line.to)) {
      const start = EditorSelection.cursor(forward ? range.head : line.from)
      head = (group ? view.moveByGroup(start, forward) : view.moveByChar(start, forward)).head
    }
    return extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head)
  })
  target_.dispatch(state.update({ selection: EditorSelection.create(ranges, state.selection.mainIndex), scrollIntoView: true, userEvent: 'select' }))
  return true
}

export const wordCharLeft = moveWith(charTarget, false, false)
export const wordCharRight = moveWith(charTarget, true, false)
export const wordSelectCharLeft = moveWith(charTarget, false, true)
export const wordSelectCharRight = moveWith(charTarget, true, true)
export const wordGroupLeft = moveWith(groupTarget, false, false, true)
export const wordGroupRight = moveWith(groupTarget, true, false, true)
export const wordSelectGroupLeft = moveWith(groupTarget, false, true, true)
export const wordSelectGroupRight = moveWith(groupTarget, true, true, true)

/** Backspace: deletes the visible character before the caret; at the start of a list item or heading, its prefix. */
export const wordBackspace: StateCommand = ({ state, dispatch }) => {
  if (!isWordMode(state) || state.readOnly) return false
  const range = state.selection.main
  if (!range.empty || state.selection.ranges.length > 1) return false
  const { line, info, clusters } = clustersAt(state, range.head)
  let p = range.head
  for (const [a, b] of clusters) if (p > a && p <= b) p = a
  const lineStart = !line.text.slice(0, p - line.from).trim() || (info.prefix !== null && p <= info.prefix.from)
  if (lineStart) {
    if (info.prefix && range.head >= info.prefix.to) {
      dispatch(state.update({ changes: { from: info.prefix.from, to: info.prefix.to }, selection: EditorSelection.cursor(info.prefix.from), userEvent: 'delete.backward', scrollIntoView: true }))
      return true
    }
    if (p > line.from) return false
    if (line.number <= 1) return true
    // Joined to a table, a code block or a formula, the text would become part of it or break it: like in Word, nothing happens.
    const above = blockEdge(state, line.number - 1, 'last')
    if (above === 'table' || (above && line.text.trim())) return true
    if (line.text.trim() && !state.doc.line(line.number - 1).text.trim() && blockEdge(state, line.number - 2, 'last') === 'table') return true
    const previous = clustersAt(state, line.from - 1)
    const caret = canonicalPosition(previous.info, previous.line.to, previous.clusters)
    dispatch(state.update({ changes: { from: line.from - 1, to: line.from }, selection: EditorSelection.cursor(caret), userEvent: 'delete.backward', scrollIntoView: true }))
    return true
  }
  const start = findClusterBreak(line.text, p - line.from, false) + line.from
  dispatch(state.update({ changes: { from: start, to: p }, selection: EditorSelection.cursor(start), userEvent: 'delete.backward', scrollIntoView: true }))
  return true
}

/** Enter in the address of a link: the address is done, the caret goes behind the link. */
export const wordLinkEnter: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  if (!isWordMode(state) || state.selection.ranges.length > 1) return false
  const address = linkAddressAt(analyzeLine(state, state.doc.lineAt(range.head)), range.from, range.to)
  if (!address) return false
  dispatch(state.update({ selection: EditorSelection.cursor(address.link.to), scrollIntoView: true }))
  return true
}

/** The table, code block or formula a line belongs to as its first or last line, or null. */
const blockEdge = (state: EditorState, number: number, edge: 'first' | 'last'): 'table' | 'code' | 'math' | null => {
  const { doc } = state
  if (number < 1 || number > doc.lines) return null
  const text = doc.line(number).text
  if (splitTableRow(text)) {
    const { from, to } = doc.line(number)
    const tables = findTableBlocks(doc.lines, (at) => doc.line(at))
    return tables.some((table) => (edge === 'first' ? table.from === from : table.to === to)) ? 'table' : null
  }
  const fence = isFenceLine(text)
  if (!fence && !/^\s*\$\$\s*$/u.test(text)) return null
  const lines = doc.toString().split('\n')
  if (fence) return fenceIsOpen(lines.slice(0, number - 1)) === (edge === 'last') ? 'code' : null
  return liveMathPairs(lines).some(([first, last]) => (edge === 'first' ? first : last) === number - 1) ? 'math' : null
}

/** Delete: removes the visible character after the caret; at the end of a line it joins the next line (without its prefix). */
export const wordDelete: StateCommand = ({ state, dispatch }) => {
  if (!isWordMode(state) || state.readOnly) return false
  const range = state.selection.main
  if (!range.empty || state.selection.ranges.length > 1) return false
  const { line, clusters } = clustersAt(state, range.head)
  let p = range.head
  for (const [a, b] of clusters) if (p >= a && p < b) p = b
  if (p >= line.to) {
    if (line.number >= state.doc.lines) return true
    if (line.text.trim() && blockEdge(state, line.number + 1, 'first')) return true
    dispatch(state.update({ changes: { from: line.to, to: line.to + 1 }, selection: EditorSelection.cursor(range.head), userEvent: 'delete.forward', scrollIntoView: true }))
    return true
  }
  const end = findClusterBreak(line.text, p - line.from, true) + line.from
  dispatch(state.update({ changes: { from: p, to: end }, selection: EditorSelection.cursor(range.head), userEvent: 'delete.forward', scrollIntoView: true }))
  return true
}

// ---- Toggling formats -----------------------------------------------------------------------

/** The formats the toolbar shows as pressed at the caret (typing mode included). */
export function activeFormats(state: EditorState): Fmt {
  const range = state.selection.main
  const pending = state.field(pendingFormatField, false)
  if (range.empty && pending && pending.pos === range.head) return pending.fmt
  const line = state.doc.lineAt(range.from)
  const info = analyzeLine(state, line)
  if (range.empty) return formatsAt(info, range.head)
  // A selection: what every visible character of it has.
  const start = Math.max(range.from, info.prefix?.to ?? line.from)
  const end = Math.min(range.to, line.to)
  const units = start < end ? unitsOf(info, snapOutOfMarkers([info], start, false), snapOutOfMarkers([info], end, true)) : null
  if (!units || !units.length) return formatsAt(info, range.from)
  const common: Partial<Record<FormatKind, string>> = { ...units[0].fmt }
  for (const unit of units) for (const kind of Object.keys(common) as FormatKind[]) if (unit.fmt[kind] !== common[kind]) delete common[kind]
  return common
}

const toggled = (fmt: Fmt, kind: FormatKind, on: boolean): Fmt => {
  const next: Partial<Record<FormatKind, string>> = { ...fmt }
  if (!on) { delete next[kind]; return next }
  next[kind] = ''
  if (kind === 'sup') delete next.sub
  if (kind === 'sub') delete next.sup
  return next
}

const TOGGLE_STYLES: MarkerStyle[] = [
  ...EDIT_STYLES.filter((style) => !style.tags),
  { emphasis: '*', escape: true, reuse: false },
  { emphasis: '_', escape: true, reuse: false },
  { emphasis: '*', escape: true, reuse: false, htmlOuter: true },
  ...EDIT_STYLES.filter((style) => style.tags),
  { emphasis: '*', escape: true, reuse: false, tags: true },
]

/** Applies or removes one format on the selection, or arms it for the next typed text (no selection). */
export function toggleFormat(kind: Exclude<FormatKind, 'link'>): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    const selection = state.selection.main
    if (selection.empty) {
      const pending = state.field(pendingFormatField, false)
      const info = analyzeLine(state, state.doc.lineAt(selection.head))
      if (info.raw) return false
      const base = formatsAt(info, selection.head)
      const current = pending && pending.pos === selection.head ? pending.fmt : base
      const next = toggled(current, kind, current[kind] === undefined)
      const wsFrom = pending && pending.pos === selection.head ? pending.wsFrom : null
      dispatch(state.update({ effects: setPendingFormat.of(sameFmt(next, base) && wsFrom === null ? null : { pos: selection.head, fmt: next, wsFrom }) }))
      return true
    }
    const plan = formatSelection(state, selection.from, selection.to, kind, null)
    if (!plan) return false
    const range = selection.anchor <= selection.head ? EditorSelection.range(plan.from, plan.to) : EditorSelection.range(plan.to, plan.from)
    dispatch(state.update({ changes: plan.changes, selection: range, userEvent: 'format', annotations: wordEditAnnotation.of(true), scrollIntoView: true }))
    return true
  }
}

/**
 * Sets (`target` given) or toggles one format over [from, to), line by line. Returns the changes and
 * the new range of the same visible text, or null when the text there cannot carry it.
 */
export function formatSelection(state: EditorState, from: number, to: number, kind: FormatKind, target: Fmt | null) {
  const doc = state.doc
  const startLine = doc.lineAt(from).number
  const endLine = doc.lineAt(to > from && to === doc.lineAt(to).from ? to - 1 : to).number
  type Piece = { info: LineInfo; regionFrom: number; regionTo: number; head: Unit[]; mid: Unit[]; tail: Unit[] }
  const pieces: Piece[] = []
  for (let number = startLine; number <= endLine; number += 1) {
    const line = doc.line(number)
    const info = analyzeLine(state, line)
    if (!info.complete) return null
    if (info.raw) continue
    const contentStart = info.prefix ? info.prefix.to : line.from
    let start = Math.max(from, contentStart)
    let end = Math.min(to, line.to)
    if (end <= start) continue
    start = snapOutOfMarkers([info], start, false)
    end = snapOutOfMarkers([info], end, true)
    for (const atom of info.atoms) {
      if (atom.from < start && atom.to > start) start = atom.from
      if (atom.from < end && atom.to > end) end = atom.to
    }
    if (end <= start) continue
    const [regionFrom, regionTo] = expandRegion(info, start, end)
    const head = unitsOf(info, regionFrom, start)
    const mid = unitsOf(info, start, end)
    const tail = unitsOf(info, end, regionTo)
    if (!head || !mid || !tail) return null
    if (!mid.length) continue
    pieces.push({ info, regionFrom, regionTo, head, mid, tail })
  }
  if (!pieces.length) return null
  const visible = pieces.flatMap((piece) => piece.mid.filter((unit) => !isSpaceUnit(unit)))
  const on = target ? target[kind] !== undefined : !(visible.length > 0 && visible.every((unit) => unit.fmt[kind] !== undefined))
  const changes: Array<{ from: number; to: number; insert: string }> = []
  let delta = 0
  let newFrom = -1
  let newTo = -1
  for (const piece of pieces) {
    let mid: Unit[] = piece.mid
    if (kind === 'code' && on) {
      if (mid.some((unit) => unit.atom && unit.atom !== 'escape')) return null
      mid = mid.flatMap((unit) => (unit.atom === 'escape' ? [{ text: unit.text.slice(1), fmt: unit.fmt }] : [unit]))
    }
    mid = mid.map((unit) => {
      const fmt = target ?? toggled(unit.fmt, kind, on)
      // Formatting inside code cannot be written: code text keeps only what surrounds it.
      if (kind === 'code' && on) return { ...unit, fmt: { ...fmt, code: '' } }
      return { ...unit, fmt }
    })
    const units = [...piece.head, ...mid, ...piece.tail]
    const line = doc.lineAt(piece.regionFrom)
    const originals = piece.info.spans.filter((span) => !span.loose && span.from >= piece.regionFrom && span.to <= piece.regionTo)
    const rewrite = rewriteRegion(
      { text: doc.sliceString(line.from, piece.regionFrom), from: line.from },
      { text: doc.sliceString(piece.regionTo, line.to), to: line.to },
      piece.regionFrom,
      piece.regionTo,
      units,
      originals,
      { before: [piece.info], after: [piece.info] },
      TOGGLE_STYLES,
    )
    if (!rewrite) return null
    const first = piece.head.length
    const last = piece.head.length + mid.length - 1
    if (newFrom < 0) newFrom = rewrite.starts[first] + delta
    newTo = rewrite.ends[last] + delta
    changes.push({ from: rewrite.from, to: rewrite.to, insert: rewrite.insert })
    delta += rewrite.insert.length - (rewrite.to - rewrite.from)
  }
  return { changes, from: newFrom, to: newTo }
}

/** Applies a typing-mode format to text typed by an input method (composition) once it is finished. */
export function applyFormatsToRange(state: EditorState, from: number, to: number, fmt: Fmt): TransactionSpec | null {
  if (to <= from) return null
  const info = analyzeLine(state, state.doc.lineAt(from))
  const units = unitsOf(info, from, to)
  if (!units || !units.length || units.every((unit) => sameFmt(unit.fmt, fmt))) return null
  const plan = formatSelection(state, from, to, 'strong', fmt)
  if (!plan) return null
  return { changes: plan.changes, selection: EditorSelection.cursor(plan.to), userEvent: 'format', annotations: wordEditAnnotation.of(true) }
}

// ---- Clipboard ------------------------------------------------------------------------------

export const FANOTES_MARKDOWN_MIME = 'application/x-fanotes-markdown'

type CopiedLine = { info: LineInfo; prefix: string; units: Unit[] | null; raw: string }

const copiedLines = (state: EditorState, from: number, to: number): CopiedLine[] => {
  const lines: CopiedLine[] = []
  const first = state.doc.lineAt(from).number
  const last = state.doc.lineAt(to).number
  for (let number = first; number <= last; number += 1) {
    const line = state.doc.line(number)
    const info = analyzeLine(state, line)
    const start = Math.max(from, line.from)
    const end = Math.min(to, line.to)
    const raw = state.sliceDoc(start, end)
    if (info.raw || !info.complete) { lines.push({ info, prefix: '', units: null, raw }); continue }
    const contentStart = info.prefix ? info.prefix.to : line.from
    const prefix = info.prefix && start <= info.prefix.from ? state.sliceDoc(line.from, info.prefix.to) : ''
    let a = snapOutOfMarkers([info], Math.max(start, contentStart), false)
    let b = snapOutOfMarkers([info], end, true)
    for (const atom of info.atoms) {
      if (atom.from < a && atom.to > a) a = atom.from
      if (atom.from < b && atom.to > b) b = atom.to
    }
    lines.push({ info, prefix, units: b > a ? unitsOf(info, a, b) : [], raw })
  }
  return lines
}

/** The selection as balanced Markdown: formatting that starts or ends outside it is closed inside it. */
export function selectionMarkdown(state: EditorState, from: number, to: number): string {
  return copiedLines(state, from, to).map((line) => {
    if (!line.units) return line.raw
    return `${line.prefix}${serializeUnits(line.units, { emphasis: '*', escape: false, reuse: true }, line.info.spans).text}`
  }).join(state.lineBreak)
}

const unitPlainText = (unit: Unit) => {
  if (unit.atom === 'escape') return unit.text.slice(1)
  if (unit.atom === 'wiki') {
    const body = unit.text.slice(2, -2)
    const pipe = body.indexOf('|')
    return pipe >= 0 ? body.slice(pipe + 1) : body
  }
  if (unit.atom === 'html' && /^<br\s*\/?>$/iu.test(unit.text)) return '\n'
  if (unit.atom === 'html') return ''
  return unit.text
}

/** The selection as plain text, without Markdown markers. */
export function selectionPlainText(state: EditorState, from: number, to: number): string {
  return copiedLines(state, from, to).map((line) => {
    if (!line.units) return line.raw
    const prefix = line.info.prefix?.kind === 'heading' ? '' : line.prefix
    return `${prefix}${line.units.map(unitPlainText).join('')}`
  }).join('\n')
}

const escapeHtml = (text: string) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')

const linkHref = (close: string) => {
  const match = /^\]\(\s*<?([^\s>)]*)>?/u.exec(close)
  const href = match?.[1] ?? ''
  return /^(?:https?:|mailto:)/iu.test(href) ? href : ''
}

const HTML_TAGS: Partial<Record<FormatKind, [string, string]>> = {
  strong: ['<strong>', '</strong>'], emphasis: ['<em>', '</em>'], strike: ['<s>', '</s>'], code: ['<code>', '</code>'],
  sup: ['<sup>', '</sup>'], sub: ['<sub>', '</sub>'], underline: ['<u>', '</u>'], mark: ['<mark>', '</mark>'],
}

/** Inline HTML of units (the clipboard's rich flavour for other apps). */
export function unitsHtml(units: readonly Unit[]): string {
  // Each unit becomes HTML text; the nesting comes from the Markdown serializer's run logic.
  const order: FormatKind[] = ['link', 'mark', 'underline', 'strong', 'emphasis', 'strike', 'sup', 'sub', 'code']
  let html = ''
  const stack: Array<{ kind: FormatKind; attr: string }> = []
  for (const unit of units) {
    const fmt = unit.fmt
    const cut = stack.findIndex((entry) => fmt[entry.kind] !== entry.attr)
    if (cut >= 0) {
      for (let at = stack.length - 1; at >= cut; at -= 1) html += stack[at].kind === 'link' ? (linkHref(stack[at].attr) ? '</a>' : '') : HTML_TAGS[stack[at].kind]![1]
      stack.length = cut
    }
    for (const kind of order) {
      const attr = fmt[kind]
      if (attr === undefined || stack.some((entry) => entry.kind === kind)) continue
      if (kind === 'link') {
        const href = linkHref(attr)
        if (href) html += `<a href="${escapeHtml(href)}">`
      } else html += HTML_TAGS[kind]![0]
      stack.push({ kind, attr })
    }
    html += escapeHtml(unitPlainText(unit)).replace(/\n/gu, '<br>')
  }
  for (let at = stack.length - 1; at >= 0; at -= 1) html += stack[at].kind === 'link' ? (linkHref(stack[at].attr) ? '</a>' : '') : HTML_TAGS[stack[at].kind]![1]
  return html
}

/** The selection as an HTML fragment with headings, lists, quotes and inline formatting. */
export function selectionHtml(state: EditorState, from: number, to: number): string {
  const blocks: string[] = []
  let list: { tag: 'ul' | 'ol'; items: string[] } | null = null
  const flush = () => { if (list) { blocks.push(`<${list.tag}>${list.items.map((item) => `<li>${item}</li>`).join('')}</${list.tag}>`); list = null } }
  for (const line of copiedLines(state, from, to)) {
    if (!line.units) { flush(); blocks.push(`<pre>${escapeHtml(line.raw)}</pre>`); continue }
    const inline = unitsHtml(line.units)
    const prefix = line.prefix ? line.info.prefix : null
    if (prefix && (prefix.kind === 'bullet' || prefix.kind === 'task' || prefix.kind === 'ordered')) {
      const tag = prefix.kind === 'ordered' ? 'ol' : 'ul'
      if (list && list.tag !== tag) flush()
      list ??= { tag, items: [] }
      list.items.push(prefix.kind === 'task' ? `${prefix.checked ? '☑' : '☐'} ${inline}` : inline)
      continue
    }
    flush()
    if (!line.units.length && !line.prefix) continue
    if (prefix?.kind === 'heading') blocks.push(`<h${prefix.level}>${inline}</h${prefix.level}>`)
    else if (prefix?.kind === 'quote') blocks.push(`<blockquote><p>${inline}</p></blockquote>`)
    else blocks.push(`<p>${inline}</p>`)
  }
  flush()
  return blocks.join('')
}

// ---- Toolbar state ---------------------------------------------------------------------------

/** Toolbar actions that show a pressed state. */
export const FORMAT_ACTIONS: Partial<Record<FormatKind, string>> = {
  strong: 'bold', emphasis: 'italic', strike: 'strike', underline: 'underline', mark: 'highlight', sup: 'superscript', sub: 'subscript', code: 'inlineCode', link: 'link',
}

/** Pressed toolbar actions at the caret, as a stable string (`bold superscript`). */
export function activeActions(state: EditorState): string {
  const fmt = activeFormats(state)
  const actions = (Object.keys(fmt) as FormatKind[]).map((kind) => FORMAT_ACTIONS[kind]).filter(Boolean) as string[]
  const info = analyzeLine(state, state.doc.lineAt(state.selection.main.head))
  const prefix = info.prefix
  if (prefix?.kind === 'heading') actions.push(`heading${prefix.level}`)
  if (prefix?.kind === 'bullet') actions.push('bulletList')
  if (prefix?.kind === 'ordered') actions.push('numberedList')
  if (prefix?.kind === 'task') actions.push('checklist')
  if (prefix?.kind === 'quote') actions.push('quote')
  return actions.sort().join(' ')
}

type Listener = () => void
let formatSnapshot = ''
const listeners = new Set<Listener>()
/** Shared with the formatting toolbar: what is pressed at the caret of the focused note editor. */
export const editorFormatStore = {
  subscribe(listener: Listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  getSnapshot: () => formatSnapshot,
  publish(next: string) {
    if (next === formatSnapshot) return
    formatSnapshot = next
    for (const listener of listeners) listener()
  },
}

