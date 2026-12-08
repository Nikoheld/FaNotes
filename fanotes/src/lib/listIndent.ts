import { ChangeSet, type EditorState, type Transaction } from '@codemirror/state'
import { indentLess, indentMore } from '@codemirror/commands'

/**
 * Tab / Shift+Tab on Markdown list items. A child list only nests when it is indented to the content column of
 * its parent item: under `1. a` that is three columns, not the editor's two-space indent unit, so Tab on a numbered
 * item (or on a bullet below one) used to leave it a sibling. The new indent follows the previous list item instead.
 */
const ITEM = /^(\s*)((?:[-*+]|(\d{1,9})([.)]))[ \t]+)/u

type Item = { indent: number; width: number; number: number | null; delimiter: string }

const parseItem = (line: string): Item | null => {
  const match = ITEM.exec(line)
  if (!match) return null
  return { indent: match[1].length, width: match[2].length, number: match[3] === undefined ? null : Number(match[3]), delimiter: match[4] ?? '' }
}

const reindent = (line: string, item: Item, indent: number, number: number | null) => {
  const rest = line.slice(item.indent)
  const numbered = number !== null && item.number !== null ? rest.replace(/^\d{1,9}/u, String(number)) : rest
  return ' '.repeat(indent) + numbered
}

/** Number of the list item right above `index` at `indent` (same list), or null when that list starts here. */
const previousNumberAt = (lines: readonly string[], index: number, indent: number): number | null => {
  for (let above = index - 1; above >= 0; above -= 1) {
    const other = parseItem(lines[above])
    if (!other) continue
    if (other.indent === indent) return other.number
    if (other.indent < indent) return null
  }
  return null
}

/**
 * The lines with the list items among them moved one level; null when none of `indices` is a list item.
 * An item whose parent moves in the same selection moves by the same amount, so a selected sub-tree keeps its shape.
 */
export function moveListItems(lines: readonly string[], indices: readonly number[], outdent: boolean): string[] | null {
  const next = [...lines]
  const delta = new Map<number, number>()
  let any = false
  for (const index of indices) {
    const item = parseItem(lines[index] ?? '')
    if (!item) continue
    any = true
    // The nearest item above that this one nests under (Tab) or leaves (Shift+Tab).
    let anchorIndex = -1
    let anchor: Item | null = null
    for (let above = index - 1; above >= 0 && !anchor; above -= 1) {
      const other = parseItem(lines[above])
      // A blank line or an indented continuation may sit inside a list; other text ends it.
      if (!other) { if (lines[above].trim() === '' || /^\s/u.test(lines[above])) continue; break }
      if (outdent ? other.indent < item.indent : other.indent <= item.indent) { anchor = other; anchorIndex = above }
    }
    const inherited = anchorIndex >= 0 ? delta.get(anchorIndex) : undefined
    let indent: number
    let number: number | null = item.number
    if (inherited !== undefined) {
      indent = Math.max(0, item.indent + inherited)
    } else {
      if (outdent) indent = anchor ? anchor.indent : Math.max(0, item.indent - 2)
      else indent = anchor && anchor.indent === item.indent ? item.indent + anchor.width : item.indent + 2
      if (item.number !== null) {
        const above = previousNumberAt(next, index, indent)
        number = above === null ? (outdent ? item.number : 1) : above + 1
      }
    }
    if (outdent && item.indent === 0) continue
    delta.set(index, indent - item.indent)
    next[index] = reindent(lines[index], item, indent, number)
  }
  return any && next.some((line, at) => line !== lines[at]) ? next : null
}

type Target = { state: EditorState; dispatch: (transaction: Transaction) => void }

/** Tab / Shift+Tab: list items nest by their parent's content column; anything else keeps CodeMirror's indent. */
export const listTabCommand = (outdent: boolean) => (target: Target): boolean => {
  const { state } = target
  if (state.readOnly) return false
  const first = state.doc.lineAt(state.selection.main.from).number
  const lastRange = state.selection.main
  let last = state.doc.lineAt(lastRange.to).number
  // A selection that ends at the start of a line leaves that line alone.
  if (last > first && lastRange.to === state.doc.line(last).from) last -= 1
  const lines: string[] = []
  for (let n = 1; n <= last; n += 1) lines.push(state.doc.line(n).text)
  const indices = Array.from({ length: last - first + 1 }, (_, i) => first - 1 + i)
  const moved = moveListItems(lines, indices, outdent)
  if (!moved) return (outdent ? indentLess : indentMore)(target as never)
  const changes = indices.flatMap((index) => {
    if (moved[index] === lines[index]) return []
    const line = state.doc.line(index + 1)
    return [{ from: line.from, to: line.to, insert: moved[index] }]
  })
  const set = ChangeSet.of(changes, state.doc.length)
  target.dispatch(state.update({ changes: set, selection: state.selection.map(set), scrollIntoView: true, userEvent: outdent ? 'delete.dedent' : 'input.indent' }))
  return true
}
