/** The text inside a rectangle of the window, as it is written there: typed text, text boxes and the text of a PDF page. */
import { intersect, type Box } from './geometry'

const SKIP = 'script, style, button, .katex-mathml, .cm-cursorLayer, .cm-selectionLayer, .lw-drawing-board, .paper-view-hud, [data-snapshot="hide"]'

type Piece = { text: string; top: number; bottom: number; left: number }

const inside = (rect: DOMRect, area: Box) => {
  if (!(rect.width > 0) || !(rect.height > 0)) return false
  const x = rect.left + rect.width / 2
  const y = rect.top + rect.height / 2
  return x >= area.left && x <= area.left + area.width && y >= area.top && y <= area.top + area.height
}

/** Pieces of one text node, word by word when the area cuts through it. */
const piecesOf = (node: Text, area: Box): Piece[] => {
  const range = document.createRange()
  range.selectNodeContents(node)
  const whole = range.getBoundingClientRect()
  if (!intersect(whole, area)) return []
  const pieces: Piece[] = []
  for (const match of node.data.matchAll(/\S+\s*/gu)) {
    range.setStart(node, match.index)
    range.setEnd(node, match.index + match[0].trimEnd().length)
    const rect = range.getBoundingClientRect()
    if (inside(rect, area)) pieces.push({ text: match[0], top: rect.top, bottom: rect.bottom, left: rect.left })
  }
  return pieces
}

const MAX_TEXT = 20_000

export const textInArea = (plane: HTMLElement, area: Box): string => {
  const pieces: Piece[] = []
  const walker = document.createTreeWalker(plane, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT
      if (node.matches(SKIP)) return NodeFilter.FILTER_REJECT
      if (!(node instanceof HTMLElement)) return NodeFilter.FILTER_ACCEPT
      const rect = node.getBoundingClientRect()
      if (rect.height > 0 && rect.width > 0 && node.scrollHeight <= node.clientHeight && !intersect(rect, area)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let formula: Element | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (formula?.contains(node)) continue
    formula = null
    if (node instanceof Element) {
      if (node.matches('.katex')) {
        formula = node
        const rect = node.getBoundingClientRect()
        const tex = node.querySelector('annotation')?.textContent?.trim()
        if (tex && inside(rect, area)) pieces.push({ text: `$${tex}$ `, top: rect.top, bottom: rect.bottom, left: rect.left })
      } else if (node instanceof HTMLTextAreaElement || (node instanceof HTMLInputElement && !/^(?:checkbox|radio|file|range)$/u.test(node.type))) {
        const rect = node.getBoundingClientRect()
        if (node.value.trim() && inside(rect, area)) pieces.push({ text: `${node.value} `, top: rect.top, bottom: rect.bottom, left: rect.left })
      }
      continue
    }
    pieces.push(...piecesOf(node as Text, area))
  }
  let text = ''
  let last: Piece | null = null
  for (const piece of pieces) {
    // A new line starts where the next word lies lower (or higher, in another block) than the last one.
    const middle = (piece.top + piece.bottom) / 2
    if (last && (middle > last.bottom || middle < last.top)) text = `${text.trimEnd()}\n`
    else if (text && !/\s$/u.test(text)) text += ' '
    text += piece.text
    last = piece
  }
  return text.replace(/[ \t]+/gu, ' ').trim().slice(0, MAX_TEXT)
}
