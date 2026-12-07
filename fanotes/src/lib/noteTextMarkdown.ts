import type { Root as MdRoot, Nodes as MdNodes, PhrasingContent, Text as MdText } from 'mdast'
import { parseHyperlink, WIKI_LINK_PATTERN, wikiLinkHref, wikiLinkLabel } from './hyperlinks'
import { alignNoteText } from './noteTextCaret'

/**
 * Markdown for keyboard text boxes on notes and PDFs.
 *
 * A box keeps its raw Markdown in `NoteTextField.text`; it is rendered when
 * the box is not being edited. Text written before Markdown support must look
 * the same, so the dialect is a little stricter than plain GFM:
 * - a single line break stays a line break (as typed in the old textarea),
 * - indentation never turns a line into a code block,
 * - HTML is never interpreted; `<b>` stays the literal text `<b>`.
 */

type MicromarkData = { micromarkExtensions?: unknown[] }

/** remark plugin: no indented code blocks and no raw HTML in text boxes. */
export function remarkNoteTextDialect(this: unknown) {
  const data = (this as { data: () => MicromarkData }).data()
  const extensions = data.micromarkExtensions ?? (data.micromarkExtensions = [])
  extensions.push({ disable: { null: ['codeIndented', 'htmlFlow', 'htmlText'] } })
}

const SCRIPT_TAG = /<(sub|sup)>([^<\n]+)<\/\1>/gu

/** Cuts pieces out of a text node; each keeps its own source position (for click-to-caret). */
const textSlicer = (node: MdText, source: string) => {
  const from = node.position?.start.offset
  const to = node.position?.end.offset
  const ranges = from === undefined || to === undefined ? null : alignNoteText(source, from, to, node.value)
  return (start: number, end: number): MdText => {
    const piece: MdText = { type: 'text', value: node.value.slice(start, end) }
    const first = ranges?.[start]
    const last = ranges?.[end - 1]
    if (node.position && first && last) {
      piece.position = {
        start: { ...node.position.start, offset: first[0] },
        end: { ...node.position.end, offset: last[1] },
      }
    }
    return piece
  }
}

const splitScripts = (node: MdNodes, source: string) => {
  if (!('children' in node)) return
  const next: MdNodes[] = []
  let changed = false
  for (const child of node.children as MdNodes[]) {
    if (child.type === 'text' && child.value.includes('<s')) {
      const value = child.value
      const slice = textSlicer(child, source)
      let last = 0
      for (const match of value.matchAll(SCRIPT_TAG)) {
        changed = true
        const at = match.index ?? 0
        if (at > last) next.push(slice(last, at))
        // An emphasis node rendered as <sub>/<sup>: HTML itself stays inert in text boxes.
        const inner = at + (match[1]?.length ?? 0) + 2
        next.push({ type: 'emphasis', data: { hName: match[1] }, children: [slice(inner, inner + (match[2]?.length ?? 0))] } as MdNodes)
        last = at + match[0].length
      }
      if (last === 0) next.push(child)
      else if (last < value.length) next.push(slice(last, value.length))
      continue
    }
    splitScripts(child, source)
    next.push(child)
  }
  if (changed) (node as { children: PhrasingContent[] }).children = next as PhrasingContent[]
}

/** remark plugin: `<sub>x</sub>` and `<sup>x</sup>` (what the toolbar writes) show as sub/superscript. */
export function remarkNoteTextScripts() {
  return (tree: MdRoot, file: { value?: unknown }) => splitScripts(tree, String(file.value ?? ''))
}

const splitSoftBreaks = (node: MdNodes, source: string) => {
  if (!('children' in node)) return
  const next: MdNodes[] = []
  let changed = false
  for (const child of node.children as MdNodes[]) {
    if (child.type === 'text' && child.value.includes('\n')) {
      changed = true
      const slice = textSlicer(child, source)
      let start = 0
      child.value.split(/(\r?\n)/u).forEach((part, index) => {
        // Odd entries are the line breaks themselves.
        if (index % 2) next.push({ type: 'break' })
        else if (part) next.push(slice(start, start + part.length))
        start += part.length
      })
      continue
    }
    splitSoftBreaks(child, source)
    next.push(child)
  }
  if (changed) (node as { children: PhrasingContent[] }).children = next as PhrasingContent[]
}

/** remark plugin: every typed line break is shown, like in the editor. */
export function remarkNoteTextSoftBreaks() {
  return (tree: MdRoot, file: { value?: unknown }) => splitSoftBreaks(tree, String(file.value ?? ''))
}

const blankLine = (): MdNodes => ({
  type: 'paragraph',
  children: [],
  data: { hName: 'div', hProperties: { className: ['note-text-md-gap'], 'aria-hidden': 'true' } },
} as MdNodes)

/**
 * remark plugin: empty lines stay visible. Markdown folds any number of blank lines between two blocks into one
 * paragraph gap and drops the ones before the first and after the last block; in a text box each empty line the
 * owner typed shows as an empty line. One blank line stays the ordinary gap between two blocks.
 */
export function remarkNoteTextBlankLines() {
  return (tree: MdRoot, file: { value?: unknown }) => {
    const blocks = tree.children
    if (!blocks.length) return
    const source = String(file.value ?? '')
    const lines = source.split('\n').length
    const next: MdNodes[] = []
    blocks.forEach((block, index) => {
      const start = block.position?.start.line
      const before = index === 0 ? 1 : blocks[index - 1]?.position?.end.line
      if (start !== undefined && before !== undefined) {
        // Between two blocks the first blank line is the paragraph gap itself.
        const blank = index === 0 ? start - 1 : Math.max(0, start - before - 2)
        for (let n = 0; n < blank; n += 1) next.push(blankLine())
      }
      next.push(block)
    })
    const end = blocks[blocks.length - 1]?.position?.end.line
    if (end !== undefined) for (let n = 0; n < lines - end; n += 1) next.push(blankLine())
    if (next.length !== blocks.length) tree.children = next as MdRoot['children']
  }
}

const splitWikiLinks = (node: MdNodes, source: string) => {
  if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return
  const next: MdNodes[] = []
  let changed = false
  for (const child of node.children as MdNodes[]) {
    if (child.type === 'text' && child.value.includes('[[')) {
      const value = child.value
      const slice = textSlicer(child, source)
      let last = 0
      for (const match of value.matchAll(WIKI_LINK_PATTERN)) {
        changed = true
        const at = match.index ?? 0
        if (at > last) next.push(slice(last, at))
        const label = wikiLinkLabel(match[1] ?? '', match[2])
        const from = value.indexOf(label, at + (match[2] ? 3 + (match[1]?.length ?? 0) : 2))
        next.push({ type: 'link', url: wikiLinkHref(match[1] ?? ''), children: [slice(from, from + label.length)] })
        last = at + match[0].length
      }
      if (last === 0) next.push(child)
      else if (last < value.length) next.push(slice(last, value.length))
      continue
    }
    splitWikiLinks(child, source)
    next.push(child)
  }
  if (changed) (node as { children: PhrasingContent[] }).children = next as PhrasingContent[]
}

/** remark plugin: `[[Note]]` and `[[Script.pdf#page=3|label]]` become links. */
export function remarkNoteTextWikiLinks() {
  return (tree: MdRoot, file: { value?: unknown }) => splitWikiLinks(tree, String(file.value ?? ''))
}

const TASK_MARKER = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\])/u

/**
 * Flip the task checkbox on a 1-based source line. Returns the text unchanged
 * when that line holds no task marker (e.g. the text changed meanwhile).
 */
export function toggleNoteTextTask(text: string, line: number): string {
  if (!Number.isSafeInteger(line) || line < 1) return text
  const lines = text.split('\n')
  const index = line - 1
  if (index >= lines.length) return text
  const source = lines[index]
  const match = TASK_MARKER.exec(source)
  if (!match) return text
  const mark = match[2] === ' ' ? 'x' : ' '
  lines[index] = `${match[1]}${mark}${match[3]}${source.slice(match[0].length)}`
  return lines.join('\n')
}

/** A link to a note, PDF page or heading; footnote jumps inside the box are not one. */
export function noteTextVaultLink(href: string | null | undefined): string | null {
  if (!href || href.startsWith('#user-content-') || parseHyperlink(href)?.kind !== 'note') return null
  return href
}

/** Only web and mail links leave the app; anything else stays inert. */
export function openableNoteTextLink(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null
  const value = href.trim()
  if (!/^(?:https?:\/\/|mailto:)/iu.test(value)) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:' ? url.href : null
  } catch {
    return null
  }
}
