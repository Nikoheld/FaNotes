import { markdownLanguage } from '@codemirror/lang-markdown'

/**
 * The one heading parser of the app. The editor folds, and the handwriting sections pair up with, exactly the
 * headings of the CommonMark syntax tree: ATX headings indented up to three spaces, empty ones (`#`), setext
 * headings (a line underlined with `===` / `---`), and headings inside quotes or lists, but nothing inside code.
 * The outline, the heading folds and the section order all read it from here so they can never disagree.
 */
export type MarkdownHeading = {
  /** 1-based line of the heading's first line. */
  line: number
  level: number
  /** The heading text without marks (empty for `#`). */
  text: string
  setext: boolean
}

const lineStarts = (text: string): number[] => {
  const starts = [0]
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1)
  return starts
}

const lineOf = (starts: readonly number[], offset: number): number => {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

export const parseMarkdownHeadings = (content: string): MarkdownHeading[] => {
  const text = String(content ?? '').replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
  const headings: MarkdownHeading[] = []
  if (!text.includes('#') && !/^[ \t]{0,3}(?:=+|-+)[ \t]*$/mu.test(text)) return headings
  const starts = lineStarts(text)
  markdownLanguage.parser.parse(text).iterate({
    enter(node) {
      const atx = /^ATXHeading([1-6])$/u.exec(node.name)
      const setext = /^SetextHeading([12])$/u.exec(node.name)
      if (!atx && !setext) return
      const source = text.slice(node.from, node.to)
      let title: string
      if (atx) title = source.replace(/^#{1,6}[ \t]*/u, '').replace(/(?:^|[ \t]+)#+[ \t]*$/u, '').trim()
      else title = source.split('\n').slice(0, -1).map((part) => part.trim()).join(' ').trim()
      headings.push({ line: lineOf(starts, node.from), level: Number((atx ?? setext)![1]), text: title, setext: Boolean(setext) })
      return false
    },
  })
  return headings
}
