// Text of an open note that changed outside its editor: the sync applied another device's version, the file was
// edited by another program, a share or the ink save changed it. The editor takes it over as small changes, so that
// the caret, the selection, the scroll position and the undo steps stay with the text around them.
import { ChangeSet, EditorSelection, type EditorState, type SelectionRange } from '@codemirror/state'
import { diffOps, type TextChange } from './aiActions/diff'
import { sameEditAt } from './sameEdit'
import { minimalReplacement } from './textReplacement'

/** CodeMirror joins its lines with \n, whatever the file uses. */
export const editorLineEndings = (text: string): string => (text.includes('\r') ? text.replace(/\r\n?/gu, '\n') : text)

/**
 * The changes that turn `current` into `next`: whole lines where lines came or went, else the words that differ.
 * Text between two changes is in none of them.
 */
export const textChanges = (current: string, next: string): TextChange[] => {
  if (current === next) return []
  // Only the lines around the differing span are compared.
  const span = minimalReplacement(current, next)
  const from = span.from === 0 ? 0 : current.lastIndexOf('\n', span.from - 1) + 1
  const lineEnd = current.indexOf('\n', span.to)
  const to = lineEnd < 0 ? current.length : lineEnd + 1
  const changes: TextChange[] = []
  let position = from
  let open: { from: number; before: string; after: string } | null = null
  const close = () => {
    if (!open) return
    const part = minimalReplacement(open.before, open.after)
    if (part.to > part.from || part.insert) changes.push({ from: open.from + part.from, to: open.from + part.to, insert: part.insert })
    open = null
  }
  for (const { op, text } of diffOps(current.slice(from, to), next.slice(from, next.length - (current.length - to)))) {
    if (op === 'eq') close()
    else {
      open ??= { from: position, before: '', after: '' }
      if (op === 'del') open.before += text
      else open.after += text
    }
    if (op !== 'ins') position += text.length
  }
  close()
  return changes
}

/** A caret at the start of a line goes down with it when new lines come in above; else a caret stays behind the text before it. */
const mapRange = (range: SelectionRange, changes: ChangeSet, state: EditorState): SelectionRange => {
  let assoc = -1
  if (range.empty && state.doc.lineAt(range.head).from === range.head) {
    changes.iterChanges((from, to, _fromB, _toB, insert) => {
      if (from === range.head && to === from && insert.lines > 1 && insert.line(insert.lines).length === 0) assoc = 1
    }, true)
  }
  return range.map(changes, assoc)
}

/**
 * A note's file keeps no blank lines at its end, so every version that comes from a file lacks the ones on the screen.
 * While the caret is behind that text (Enter pressed, the next words still to come) they stay: without them it would sit
 * behind the last text, and the next words would continue that line.
 */
export const withOpenEnd = (state: EditorState, base: string, unsent: ChangeSet | null, next: string): string => {
  const end = base.trimEnd().length
  if (end === base.length || !next || next !== next.trimEnd()) return next
  return state.selection.main.head > (unsent?.length === base.length ? unsent.mapPos(end, -1) : end) ? next + base.slice(end) : next
}

/**
 * True when the edits since `base` (`typed`, giving `doc`) already made the whole outside change from `base` to `next`.
 * The same edit can reach an open note twice: a live-shared note takes the shared text over (which has the edit) and a
 * moment later the recovered file (which has it too) comes in as outside text. Merged as two edits, the sentence stood
 * there twice (2026-12-15). Both are compared as one span each (the word-by-word changes split an insert into pieces,
 * and a short piece would be kept twice). The outside insert has to stand at the start or end of what the edits wrote at
 * that very place, as the same edit (long enough, cut between words: sameEdit.ts); anything else is merged as before.
 */
const alreadyMade = (base: string, next: string, typed: ChangeSet, doc: string): boolean => {
  let fromA = Infinity
  let toA = -1
  let fromB = 0
  let toB = 0
  typed.iterChangedRanges((changeFromA, changeToA, changeFromB, changeToB) => {
    if (changeFromA < fromA) { fromA = changeFromA; fromB = changeFromB }
    if (changeToA > toA) { toA = changeToA; toB = changeToB }
  })
  if (toA < 0) return false
  const theirs = minimalReplacement(base, next)
  if (theirs.from < fromA || theirs.to > toA) return false
  const at = sameEditAt(doc.slice(fromB, toB), theirs.insert)
  return (at === 'start' && theirs.from === fromA) || (at === 'end' && theirs.to === toA)
}

/**
 * The transaction that brings `next` into the editor. `base` is the text the new one replaces: what the app last had
 * from this editor. What was typed since (`unsent`, changes of `base`) is kept in its place, and the outside changes go
 * around it. An outside change the typed edits already made is not made a second time.
 */
export const outsideUpdate = (state: EditorState, base: string, unsent: ChangeSet | null, next: string): { changes: ChangeSet; selection?: EditorSelection } => {
  const known = unsent ? unsent.length === base.length && unsent.newLength === state.doc.length : base.length === state.doc.length
  const from = known ? base : state.doc.toString()
  const typed = known ? unsent : null
  const doc = typed ? state.doc.toString() : ''
  const changes = typed && !typed.empty && alreadyMade(from, next, typed, doc) ? [] : textChanges(from, next)
  const isLines = (change: TextChange) => change.from === change.to && change.insert.endsWith('\n') && (change.from === 0 || from[change.from - 1] === '\n')
  // New lines go above what was typed at the start of a line, everything else goes behind what was typed at its place.
  const part = (list: TextChange[], first: boolean) => {
    const set = ChangeSet.of(list, from.length)
    return typed ? set.map(typed, first) : set
  }
  const lines = part(changes.filter(isLines), true)
  const set = lines.compose(part(changes.filter((change) => !isLines(change)), false).map(lines))
  const selection = EditorSelection.create(state.selection.ranges.map((range) => mapRange(range, set, state)), state.selection.mainIndex)
  return selection.eq(state.selection.map(set)) ? { changes: set } : { changes: set, selection }
}
