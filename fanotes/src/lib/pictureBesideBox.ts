import { measurePaperFrame } from './sheetImage'

/**
 * Where a picture goes that was pasted while a text box was being edited: on the sheet right next to that box, never on top of it.
 * (A note keeps pasted pictures on the sheet too, not in its text.) Any unit works as long as all rectangles share it.
 */
export type PlainRect = { left: number; top: number; right: number; bottom: number }

const overlaps = (a: PlainRect, b: PlainRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

/**
 * Centre of a `width` x `height` picture beside `box`: right of it, else left of it, else the nearest free spot, else below
 * whatever is in the way. A spot that is fully in `view` (the part of the sheet on screen) goes first: a box can be taller than
 * the window. `bounds` is the sheet or the PDF page; a page has a bottom edge (`closed`), a sheet grows.
 */
export function pictureBesideBox(
  box: PlainRect,
  size: { width: number; height: number },
  bounds: PlainRect,
  others: readonly PlainRect[],
  gap: number,
  closed = false,
  view: PlainRect | null = null,
): { x: number; y: number } {
  const { width, height } = size
  const at = (left: number, top: number): PlainRect => ({ left, top, right: left + width, bottom: top + height })
  const inside = (rect: PlainRect) => rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && (!closed || rect.bottom <= bounds.bottom)
  const free = (rect: PlainRect) => inside(rect) && !others.some((other) => overlaps(rect, other))
  const centre = (rect: PlainRect) => ({ x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 })
  const shown = (rect: PlainRect) => !view || (rect.left >= view.left && rect.right <= view.right && rect.top >= view.top && rect.bottom <= view.bottom)
  // Beside the part of the box that is on screen.
  const beside = view ? Math.min(Math.max(box.top, view.top + gap), Math.max(box.top, box.bottom - gap)) : box.top
  const sides = [box.top, beside].flatMap((top) => [at(box.right + gap, top), at(box.left - gap - width, top)])
  // Else the nearest free spot around it: every edge of what is in the way, and of the sheet, is a place to start from.
  const reach = 600
  const distance = (rect: PlainRect) => Math.max(rect.left - box.right, box.left - rect.right, rect.top - box.bottom, box.top - rect.bottom)
  const edges = [box, ...others.filter((other) => distance(other) <= reach)]
  const lefts = [box.left, bounds.left, bounds.right - width, ...edges.flatMap((rect) => [rect.right + gap, rect.left - gap - width])]
  const tops = [box.top, beside, bounds.top, ...(closed ? [bounds.bottom - height] : []), ...edges.flatMap((rect) => [rect.bottom + gap, rect.top - gap - height])]
  const spots = lefts.flatMap((x) => tops.map((y) => at(x, y)))
    .filter((rect) => inside(rect) && !overlaps(rect, box) && distance(rect) <= reach)
    .sort((a, b) => distance(a) - distance(b))
  const nearest = sides.find((rect) => shown(rect) && free(rect)) ?? spots.find((rect) => shown(rect) && free(rect)) ?? sides.find(free) ?? spots.find(free)
  if (nearest) return centre(nearest)
  const left = Math.max(bounds.left, Math.min(box.left, bounds.right - width))
  let below = at(left, box.bottom + gap)
  for (let pass = 0; pass <= others.length; pass += 1) {
    const hit = others.find((other) => overlaps(below, other))
    if (!hit) break
    below = at(left, hit.bottom + gap)
  }
  if (inside(below)) return centre(below)
  // A full PDF page: above the box when there is room, else as low as the page allows (the owner can drag it).
  const above = at(left, box.top - gap - height)
  return centre(free(above) ? above : at(left, Math.max(bounds.top, Math.min(below.top, bounds.bottom - height))))
}

/** The text box a paste went into, if it went into one. */
export const textBoxOfEvent = (event: Event): string | undefined => (
  event.target instanceof Element
    ? event.target.closest('.note-text-field')?.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field') ?? undefined
    : undefined
)

const GAP_PX = 14

/**
 * Screen point for the centre of a picture next to text box `id` on `paper`. `place` gives the size the picture will have there
 * (`width` is a fraction of the sheet's or page's width). Null when the box is gone; the picture then goes where it usually goes.
 */
export function pointBesideTextBox(
  paper: HTMLElement,
  id: string,
  place: (centre: { x: number; y: number }) => { placement: { width: number }; aspect: number } | null,
  pages?: ReadonlyArray<{ left: number; top: number; width: number; height: number }>,
): { x: number; y: number } | null {
  const node = paper.querySelector(`[data-note-text-field="${CSS.escape(id)}"]`)?.closest('.note-text-field')
  if (!node) return null
  const plain = (rect: PlainRect): PlainRect => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
  const box = plain(node.getBoundingClientRect())
  const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }
  const page = pages?.find((rect) => middle.x >= rect.left && middle.x <= rect.left + rect.width && middle.y >= rect.top && middle.y <= rect.top + rect.height)
  if (pages && !page) return null
  const sheet = paper.getBoundingClientRect()
  // On a sheet a picture can only stand in the writing column (`clampSheetPlacement`), and in a wide window the sheet, with the
  // boxes on it, is wider than that. A spot outside would be pushed back into the column, onto the text.
  const column = measurePaperFrame(paper)
  const bounds = page ? { left: page.left, top: page.top, right: page.left + page.width, bottom: page.top + page.height }
    : { left: column.left, top: column.top + 0.02 * column.unit, right: column.left + column.unit, bottom: sheet.bottom }
  const size = place(middle)
  if (!size) return null
  const width = size.placement.width * (bounds.right - bounds.left)
  const others: PlainRect[] = []
  for (const other of paper.querySelectorAll('.note-text-field, .worksheet-page, .sheet-image')) {
    const rect = other.getBoundingClientRect()
    if (other !== node && rect.width > 0 && rect.height > 0) others.push(plain(rect))
  }
  for (const line of paper.querySelectorAll('.markdown-editor:not(.is-embedded) .cm-line')) if (line.textContent?.trim()) {
    const range = line.ownerDocument.createRange()
    range.selectNodeContents(line)
    others.push(plain(range.getBoundingClientRect()))
  }
  // Text the editor has not drawn (far from the screen) is there all the same.
  for (const gapNode of paper.querySelectorAll('.markdown-editor:not(.is-embedded) .cm-gap')) others.push(plain(gapNode.getBoundingClientRect()))
  const view = paper.closest('.paper-view')?.getBoundingClientRect()
  return pictureBesideBox(box, { width, height: width * size.aspect }, bounds, others, GAP_PX, Boolean(page), view ? plain(view) : null)
}
