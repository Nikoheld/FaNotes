import { splitTableRow } from './markdownTable'
import { INK_MARKER_ANY } from './inkMarkers'
import { isFenceLine } from './noteEveryday'

/**
 * The block buttons of the formatting bar (headings, lists, quote) as edits of whole lines.
 *
 * - The button of the kind a line already has takes it off again, like in Word.
 * - A list keeps its levels: children are indented to the text of their new parent (two columns under `-`, three under `1.`).
 * - A task that is ticked stays ticked when lines beside it become tasks.
 * - Of several lines, empty ones, code, tables and the hidden ink anchors stay as they are.
 */
export type LineFormat = 'heading1' | 'heading2' | 'heading3' | 'heading4' | 'heading5' | 'heading6' | 'quote' | 'bulletList' | 'numberedList' | 'checklist'

const PREFIX = /^(\s*)(?:(#{1,6})[ \t]+|(>)[ \t]?|([-*+])[ \t]+\[[ xX]\](?:[ \t]+|$)|([-*+])[ \t]+|(\d{1,9}[.)])[ \t]+)/u

type Parsed = { indent: string; prefix: string; kind: LineFormat | null; text: string; checked: boolean }

const parse = (line: string): Parsed => {
  const match = PREFIX.exec(line)
  if (!match) return { indent: /^\s*/u.exec(line)![0], prefix: '', kind: null, text: line.trimStart(), checked: false }
  const kind: LineFormat = match[2] ? `heading${match[2].length}` as LineFormat : match[3] ? 'quote' : match[4] ? 'checklist' : match[5] ? 'bulletList' : 'numberedList'
  return { indent: match[1], prefix: match[0].slice(match[1].length), kind, text: line.slice(match[0].length), checked: /\[[xX]\]/u.test(match[4] ? match[0] : '') }
}

const isList = (kind: LineFormat | null) => kind === 'bulletList' || kind === 'numberedList' || kind === 'checklist'

/** `fenceOpen`: the first line stands inside a code block. Returns the new text of each line. */
export function formatLines(lines: readonly string[], action: LineFormat, fenceOpen = false): string[] {
  let fence = fenceOpen
  const parsed = lines.map((line) => {
    if (isFenceLine(line)) { fence = !fence; return null }
    if (fence || INK_MARKER_ANY.test(line) || splitTableRow(line)) return null
    if (!line.trim() && lines.length > 1) return null
    return parse(line)
  })
  const touched = parsed.filter((entry) => entry !== null)
  const off = touched.length > 0 && touched.every((entry) => entry.kind === action)
  // The items above the current one, outermost first: their old indent, the indent their children get now, the number so far.
  const levels: Array<{ old: number; indent: number; children: number; count: number }> = []
  return lines.map((line, index) => {
    const entry = parsed[index]
    if (!entry) return line
    if (off) return entry.text.trimStart()
    if (!isList(action)) return `${action === 'quote' ? '>' : '#'.repeat(Number(action.slice(-1)))} ${entry.text.trimStart()}`
    const old = isList(entry.kind) ? entry.indent.replace(/\t/gu, '    ').length : 0
    while (levels.length && levels[levels.length - 1].old > old) levels.pop()
    let level = levels[levels.length - 1]
    if (!level || level.old < old) {
      // The first line keeps where it stands: its parent may be above the selection.
      level = { old, indent: level ? level.children : old, children: 0, count: 0 }
      levels.push(level)
    }
    level.count += 1
    const marker = action === 'bulletList' ? '- ' : action === 'checklist' ? `- [${entry.checked ? 'x' : ' '}] ` : `${level.count}. `
    level.children = level.indent + (action === 'numberedList' ? marker.length : 2)
    return `${' '.repeat(level.indent)}${marker}${entry.text.trimStart()}`
  })
}

/** Where a caret at `offset` of the old line stands in the new one: before the same letter, never inside the new prefix. */
export function caretAfterLineFormat(before: string, after: string, offset: number): number {
  const parsed = parse(after)
  const start = parsed.indent.length + parsed.prefix.length
  return Math.max(start, after.length - Math.max(0, before.length - offset))
}
