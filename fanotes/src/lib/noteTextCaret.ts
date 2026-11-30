/**
 * Click position in the rendered Markdown of a text box -> caret position in its source.
 *
 * `rehypeNoteTextSource` marks every rendered piece of text with the source range
 * it came from; a click then only has to be matched inside that one short range.
 */
import type { Element as HastElement, ElementContent, Root as HastRoot } from 'hast'

const FROM = 'data-md-from'
const TO = 'data-md-to'
const MATH = 'data-md-math'
const MARKED = `[${FROM}]`

const ENTITY = /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z][a-zA-Z\d]{1,31});/u
const FENCE = /^(?:`{3,}|~{3,})[^\n]*\n/u

/**
 * Source range of every UTF-16 unit of `rendered`, a text taken from
 * `source.slice(from, to)`. Markup that is not shown (escapes, backticks, the
 * `> ` of a quoted line) is skipped over.
 */
export function alignNoteText(source: string, from: number, to: number, rendered: string): Array<[number, number]> {
  const slice = source.slice(from, to)
  // The language line of a fenced code block is not part of its text.
  let cursor = FENCE.exec(slice)?.[0].length ?? 0
  const ranges: Array<[number, number]> = []
  for (let index = 0; index < rendered.length; index += 1) {
    const char = rendered[index] as string
    const space = /\s/u.test(char)
    let found = cursor
    while (found < slice.length) {
      const here = slice[found] as string
      if (here === char || (space && /\s/u.test(here))) break
      // An entity such as `&lt;` is one shown character.
      if (here === '&' && ENTITY.test(slice.slice(found, found + 40))) break
      found += 1
    }
    if (found >= slice.length) {
      ranges.push([from + cursor, from + cursor])
      continue
    }
    const entity = slice[found] === '&' ? ENTITY.exec(slice.slice(found, found + 40))?.[0] : undefined
    // An unknown entity (or one inside code) is shown as typed, so it is matched letter by letter.
    const length = entity && !rendered.startsWith(entity, index) ? entity.length : 1
    ranges.push([from + found, from + found + length])
    cursor = found + length
  }
  return ranges
}

/** Source caret for the caret before `rendered[offset]`. */
export function noteTextSourceCaret(source: string, from: number, to: number, rendered: string, offset: number): number {
  const ranges = alignNoteText(source, from, to, rendered)
  if (!ranges.length) return from
  const at = Math.max(0, Math.min(rendered.length, offset))
  // At the start of the text or of a line: in front of that character, behind any hidden markup.
  if (at === 0 || (rendered[at - 1] === '\n' && at < rendered.length)) return (ranges[at] as [number, number])[0]
  // A trailing newline (code blocks) belongs to the line before it.
  if (at === rendered.length && at > 1 && rendered[at - 1] === '\n') return (ranges[at - 2] as [number, number])[1]
  return (ranges[at - 1] as [number, number])[1]
}

const isMath = (node: ElementContent): boolean => {
  if (node.type !== 'element') return false
  if (node.tagName === 'pre') return node.children.some((child) => child.type === 'element' && isMath(child))
  const classes = node.properties?.className
  return node.tagName === 'code' && Array.isArray(classes) && classes.some((name) => name === 'math-inline' || name === 'math-display')
}

const marker = (tagName: 'span' | 'div', from: number, to: number, child: ElementContent, math = false): HastElement => ({
  type: 'element',
  tagName,
  properties: { dataMdFrom: from, dataMdTo: to, ...(math ? { dataMdMath: '' } : {}) },
  children: [child],
})

const markChildren = (parent: HastRoot | HastElement) => {
  parent.children.forEach((child, index) => {
    if (child.type === 'element' && isMath(child)) {
      const from = child.position?.start.offset
      const to = child.position?.end.offset
      // rehype-katex replaces the element itself, so the range goes on a wrapper.
      if (from !== undefined && to !== undefined) parent.children[index] = marker(child.tagName === 'pre' ? 'div' : 'span', from, to, child, true)
      return
    }
    if (child.type === 'element') {
      markChildren(child)
      return
    }
    if (child.type !== 'text') return
    // Text of a code block carries no position of its own; its `<code>` element does.
    const position = child.position ?? (parent.type === 'element' && parent.tagName === 'code' ? parent.position : undefined)
    const from = position?.start.offset
    const to = position?.end.offset
    if (from !== undefined && to !== undefined) parent.children[index] = marker('span', from, to, child)
  })
}

/** rehype plugin, before rehype-katex: remember where in the source each shown text came from. */
export function rehypeNoteTextSource() {
  return (tree: HastRoot) => markChildren(tree)
}

const caretAt = (document: Document, x: number, y: number): { node: Node; offset: number } | null => {
  if (typeof document.caretPositionFromPoint === 'function') {
    const position = document.caretPositionFromPoint(x, y)
    return position ? { node: position.offsetNode, offset: position.offset } : null
  }
  const range = document.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/**
 * Caret position in `source` for a click at (x, y) on its rendering in `root`.
 * A click beside the text takes the nearest line. Null when nothing is shown.
 */
export function noteTextCaretFromPoint(root: HTMLElement, source: string, x: number, y: number): number | null {
  let best: { element: Element; rect: DOMRect; dx: number; dy: number } | null = null
  for (const element of root.querySelectorAll(MARKED)) {
    const rects = element.hasAttribute(MATH) ? [element.getBoundingClientRect()] : Array.from(element.getClientRects())
    for (const rect of rects) {
      if (rect.width <= 0 || rect.height <= 0) continue
      const dx = Math.max(rect.left - x, 0, x - rect.right)
      const dy = Math.max(rect.top - y, 0, y - rect.bottom)
      if (!best || dy < best.dy || (dy === best.dy && dx < best.dx)) best = { element, rect, dx, dy }
    }
  }
  if (!best) return null
  const { element, rect } = best
  const from = Number(element.getAttribute(FROM))
  const to = Number(element.getAttribute(TO))
  const after = x > rect.left + rect.width / 2
  // A formula has no letters that match its source: go before or behind it.
  if (element.hasAttribute(MATH)) return after ? to : from
  const text = element.textContent ?? ''
  const inside = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
  const hit = caretAt(
    root.ownerDocument,
    inside(x, rect.left + 0.5, rect.right - 0.5),
    inside(y, rect.top + rect.height * 0.25, rect.bottom - rect.height * 0.25),
  )
  const offset = hit && hit.node.nodeType === Node.TEXT_NODE && hit.node.parentElement === element
    ? hit.offset
    : after ? text.length : 0
  return noteTextSourceCaret(source, from, to, text, offset)
}
