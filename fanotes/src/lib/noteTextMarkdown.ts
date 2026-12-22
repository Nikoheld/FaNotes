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

/**
 * The inline HTML tags a note writes (toolbar: underline, highlight, sub- and superscript; also typed bold / italic / strike
 * tags) and the element each one shows as. Other HTML stays literal text.
 */
const INLINE_TAGS: Record<string, string> = { sub: 'sub', sup: 'sup', u: 'u', mark: 'mark', b: 'strong', strong: 'strong', i: 'em', em: 'em', s: 'del', del: 'del' }
const INLINE_TAG = /<(\/?)(sub|sup|u|mark|b|strong|i|em|s|del)\s*>/giu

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

type TagPiece = { kind: 'node'; node: MdNodes } | { kind: 'open' | 'close'; tag: string; raw: MdText }

/** Wraps what sits between `<u>` and `</u>` (also across other nodes: `<u>**x**</u>`); a tag without its partner stays text. */
const wrapInlineTags = (children: MdNodes[], source: string): MdNodes[] | null => {
  if (!children.some((child) => child.type === 'text' && child.value.includes('<'))) return null
  const pieces: TagPiece[] = []
  let any = false
  for (const child of children) {
    if (child.type !== 'text' || !child.value.includes('<')) { pieces.push({ kind: 'node', node: child }); continue }
    const slice = textSlicer(child, source)
    let last = 0
    for (const match of child.value.matchAll(INLINE_TAG)) {
      const at = match.index ?? 0
      if (at > last) pieces.push({ kind: 'node', node: slice(last, at) })
      pieces.push({ kind: match[1] ? 'close' : 'open', tag: (match[2] ?? '').toLowerCase(), raw: slice(at, at + match[0].length) })
      any = true
      last = at + match[0].length
    }
    if (last === 0) pieces.push({ kind: 'node', node: child })
    else if (last < child.value.length) pieces.push({ kind: 'node', node: slice(last, child.value.length) })
  }
  if (!any) return null
  const root: MdNodes[] = []
  const stack: Array<{ tag: string; open: MdText; children: MdNodes[] }> = []
  const target = () => stack[stack.length - 1]?.children ?? root
  for (const piece of pieces) {
    if (piece.kind === 'node') { target().push(piece.node); continue }
    if (piece.kind === 'open') { stack.push({ tag: piece.tag, open: piece.raw, children: [] }); continue }
    // A closing tag matches the nearest open one of its kind; tags opened inside it that never closed stay text.
    let index = stack.length - 1
    while (index >= 0 && stack[index]?.tag !== piece.tag) index -= 1
    if (index < 0) { target().push(piece.raw); continue }
    while (stack.length - 1 > index) {
      const lost = stack.pop() as { open: MdText; children: MdNodes[] }
      target().push(lost.open, ...lost.children)
    }
    const done = stack.pop() as { tag: string; children: MdNodes[] }
    target().push({ type: 'emphasis', data: { hName: INLINE_TAGS[done.tag] }, children: done.children } as MdNodes)
  }
  while (stack.length) {
    const lost = stack.pop() as { open: MdText; children: MdNodes[] }
    target().push(lost.open, ...lost.children)
  }
  return root
}

const splitScripts = (node: MdNodes, source: string) => {
  if (!('children' in node)) return
  for (const child of node.children as MdNodes[]) splitScripts(child, source)
  const wrapped = wrapInlineTags(node.children as MdNodes[], source)
  if (wrapped) (node as { children: PhrasingContent[] }).children = wrapped as PhrasingContent[]
}

/** remark plugin: `<u>`, `<mark>`, `<sub>`, `<sup>` (what the toolbar writes) and typed `<b>` / `<i>` / `<s>` show like in a note; other HTML stays inert. */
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
 * owner typed shows as an empty line of the same height as in the editor, so the box does not change height when it opens.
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
        // Every blank line is one empty line, like in the editor (no margin between blocks: the gap is the blank line itself).
        const blank = index === 0 ? start - 1 : Math.max(0, start - before - 1)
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
