// Where a floating bar next to an ink selection goes, in screen pixels.
// The bar has one fixed on-screen size (it does not grow with the page zoom), so the only questions are on which side
// of the selection it sits and how it stays inside the visible part of the window. The selection and its grips are
// never covered while any side has room; a selection bigger than the window gets the bar inside it, at its bottom.

export type ScreenBox = { x: number; y: number; w: number; h: number }

export type FloatingSide = 'below' | 'above' | 'right' | 'left' | 'inside-bottom' | 'inside-top' | 'corner'

export type FloatingPlacement = { x: number; y: number; side: FloatingSide }

const overlapArea = (a: ScreenBox, b: ScreenBox) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

const grown = (box: ScreenBox, by: number): ScreenBox => ({ x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 })

/** The part of `view` a bar of `size` may sit in: its top-left can go from view.x to view.x + view.w - size.w. */
const clampInto = (value: number, low: number, size: number, span: number) => Math.max(low, Math.min(value, low + span - size))

/**
 * Picks the side for a bar of `bar` size around `anchor` (the selection box on screen). `avoid` lists boxes the bar must
 * not cover next to the anchor (the rotate handle); `reach` is how far the grips stick out of the anchor.
 * Order: below, above, right, left (all outside the grips), then inside the anchor at its bottom or top, finally the
 * corner of the view that covers the least of the anchor. The result always lies inside `view` (as far as the bar fits).
 */
export const placeFloatingBar = (
  anchor: ScreenBox,
  bar: { w: number; h: number },
  view: ScreenBox,
  options: { avoid?: readonly ScreenBox[]; reach?: number; gap?: number } = {},
): FloatingPlacement => {
  const reach = options.reach ?? 16
  const gap = options.gap ?? 6
  const keepClear = [grown(anchor, reach), ...(options.avoid ?? []).map((box) => grown(box, 2))]
  const centreX = anchor.x + anchor.w / 2 - bar.w / 2
  const centreY = anchor.y + anchor.h / 2 - bar.h / 2
  const fits = (x: number, y: number) => (
    x >= view.x - 0.5 && y >= view.y - 0.5 && x + bar.w <= view.x + view.w + 0.5 && y + bar.h <= view.y + view.h + 0.5
  )
  const covers = (x: number, y: number, boxes: readonly ScreenBox[]) => boxes.some((box) => overlapArea({ x, y, w: bar.w, h: bar.h }, box) > 0)
  const outside: Array<[FloatingSide, number, number]> = [
    ['below', clampInto(centreX, view.x, bar.w, view.w), anchor.y + anchor.h + reach + gap],
    ['above', clampInto(centreX, view.x, bar.w, view.w), anchor.y - reach - gap - bar.h],
    ['right', anchor.x + anchor.w + reach + gap, clampInto(centreY, view.y, bar.h, view.h)],
    ['left', anchor.x - reach - gap - bar.w, clampInto(centreY, view.y, bar.h, view.h)],
  ]
  for (const [side, x, y] of outside) {
    if (fits(x, y) && !covers(x, y, keepClear)) return { x, y, side }
  }
  // Inside the box: above the bottom grips (they sit on the edge and reach `reach` inwards).
  const inner: Array<[FloatingSide, number, number]> = [
    ['inside-bottom', clampInto(centreX, view.x, bar.w, view.w), Math.min(anchor.y + anchor.h - reach - gap - bar.h, view.y + view.h - bar.h - gap)],
    ['inside-top', clampInto(centreX, view.x, bar.w, view.w), Math.max(anchor.y + reach + gap, view.y + gap)],
  ]
  for (const [side, x, y] of inner) {
    const bounded = { x: clampInto(x, view.x, bar.w, view.w), y: clampInto(y, view.y, bar.h, view.h) }
    const insideBox = bounded.y >= anchor.y + reach - 0.5 && bounded.y + bar.h <= anchor.y + anchor.h - reach + 0.5
    if (insideBox && fits(bounded.x, bounded.y) && !covers(bounded.x, bounded.y, options.avoid ?? [])) return { ...bounded, side }
  }
  // Nothing is free: the corner of the view where the bar covers the least of the selection.
  const corners: Array<[number, number]> = [
    [view.x + (view.w - bar.w) / 2, view.y + view.h - bar.h - gap],
    [view.x + (view.w - bar.w) / 2, view.y + gap],
    [view.x + gap, view.y + view.h - bar.h - gap],
    [view.x + view.w - bar.w - gap, view.y + view.h - bar.h - gap],
  ]
  let best = corners[0]
  let bestCover = Number.POSITIVE_INFINITY
  for (const [x, y] of corners) {
    const cx = clampInto(x, view.x, bar.w, view.w)
    const cy = clampInto(y, view.y, bar.h, view.h)
    const cover = overlapArea({ x: cx, y: cy, w: bar.w, h: bar.h }, anchor)
    if (cover < bestCover) { bestCover = cover; best = [cx, cy] }
  }
  return { x: best[0], y: best[1], side: 'corner' }
}

/** True when the box lies inside the view (a hair of rounding allowed). */
export const boxInsideView = (box: ScreenBox, view: ScreenBox, margin = 0) => (
  box.x >= view.x + margin - 0.5 && box.y >= view.y + margin - 0.5
  && box.x + box.w <= view.x + view.w - margin + 0.5 && box.y + box.h <= view.y + view.h - margin + 0.5
)

/** The visible part of an element's rectangle inside the window. */
export const visibleBox = (rect: { left: number; top: number; width: number; height: number }, windowWidth: number, windowHeight: number): ScreenBox => {
  const x = Math.max(0, rect.left)
  const y = Math.max(0, rect.top)
  const right = Math.min(windowWidth, rect.left + rect.width)
  const bottom = Math.min(windowHeight, rect.top + rect.height)
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) }
}
