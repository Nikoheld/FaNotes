import type { Root as MdRoot } from 'mdast'

/** A collapsible block (`<details>`) in the text of a box. Lines are 1-based, like Markdown positions. */
export type NoteTextDetails = { startLine: number; endLine: number; from: number; summary: string; body: string; bodyLine: number; open: boolean }

const INLINE = /^\s*<details(\s+open)?\s*>\s*<summary>(.*?)<\/summary>\s*(.*?)\s*<\/details>\s*$/iu
const OPENER = /^\s*<details(\s+open)?\s*>\s*(?:<summary>(.*?)<\/summary>)?\s*$/iu
const SUMMARY = /^\s*<summary>(.*?)<\/summary>\s*$/iu
const cleanSummary = (value: string) => value.replace(/<[^>]*>/gu, '').replace(/^(?:\*\*|__)(.*)(?:\*\*|__)$/u, '$1').trim() || 'Details'

/** The same blocks the note editor folds (MarkdownEditor `findDetailsBlocks`); one without its end, or inside a code block, stays text. */
export function findNoteTextDetails(text: string): NoteTextDetails[] {
  if (!/<details/iu.test(text)) return []
  const lines = text.split('\n')
  const starts: number[] = []
  let offset = 0
  for (const line of lines) { starts.push(offset); offset += line.length + 1 }
  const blocks: NoteTextDetails[] = []
  let fence = ''
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    const mark = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1]
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ''; continue }
    if (mark) { fence = mark; continue }
    const inline = INLINE.exec(line)
    if (inline) {
      blocks.push({ startLine: index + 1, endLine: index + 1, from: starts[index] as number, summary: cleanSummary(inline[2] ?? ''), body: (inline[3] ?? '').trim(), bodyLine: index + 1, open: Boolean(inline[1]) })
      continue
    }
    const opener = OPENER.exec(line)
    if (!opener) continue
    let summaryIndex = index
    let summary: string | undefined = opener[2]
    if (!summary) {
      summary = SUMMARY.exec(lines[index + 1] ?? '')?.[1]
      if (summary === undefined) continue
      summaryIndex = index + 1
    }
    let depth = 1
    let end = -1
    for (let at = summaryIndex + 1; at < lines.length && end < 0; at += 1) {
      const candidate = lines[at] as string
      depth += [...candidate.matchAll(/<details(?:\s|>)/giu)].length - [...candidate.matchAll(/<\/details\s*>/giu)].length
      if (depth <= 0) end = at
    }
    if (end < 0) continue
    blocks.push({ startLine: index + 1, endLine: end + 1, from: starts[index] as number, summary: cleanSummary(summary), body: lines.slice(summaryIndex + 1, end).join('\n'), bodyLine: summaryIndex + 2, open: Boolean(opener[1]) })
    index = end
  }
  return blocks
}

/** The text with the lines of `blocks` as spaces: the Markdown around them keeps its lines and offsets. */
export const blankNoteTextDetails = (text: string, blocks: readonly NoteTextDetails[]): string => {
  if (!blocks.length) return text
  return text.split('\n').map((line, index) => (blocks.some((block) => index + 1 >= block.startLine && index + 1 <= block.endLine) ? ' '.repeat(line.length) : line)).join('\n')
}

/** remark plugin: puts a `<details data-md-details="n">` where block n of the blanked text was. */
export function remarkNoteTextDetails(blocks: readonly NoteTextDetails[]) {
  return () => (tree: MdRoot) => {
    blocks.forEach((block, index) => {
      const node = {
        type: 'paragraph',
        children: [],
        position: { start: { line: block.startLine, column: 1 }, end: { line: block.endLine, column: 1 } },
        data: { hName: 'details', hProperties: { 'data-md-details': String(index) } },
      } as unknown as MdRoot['children'][number]
      const at = tree.children.findIndex((child) => (child.position?.start.line ?? 0) > block.startLine)
      tree.children.splice(at < 0 ? tree.children.length : at, 0, node)
    })
  }
}

/** remark plugin, after the blank lines were added: leaves out the sections whose heading is folded and marks the heading. */
export function remarkNoteTextFolds(folded: ReadonlyArray<{ heading: number; from: number; to: number }>) {
  return () => (tree: MdRoot) => {
    for (const range of folded) {
      const at = tree.children.findIndex((child) => child.type === 'heading' && child.position?.start.line === range.heading)
      if (at < 0) continue
      let last = at
      tree.children.forEach((child, index) => { if (index > at && child.position && child.position.start.line <= range.to) last = index })
      const heading = tree.children[at] as { data?: { hProperties?: Record<string, unknown> } }
      heading.data = { ...heading.data, hProperties: { ...heading.data?.hProperties, className: ['is-folded'] } }
      tree.children.splice(at + 1, last - at)
    }
  }
}
