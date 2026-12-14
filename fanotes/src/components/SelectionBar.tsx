// The floating bar of an ink selection (and the side of its rotate handle).
// The bar lives on the document, not inside the zoomed sheet: it keeps one on-screen size at every page zoom (during a
// zoom gesture too), stays upright on a turned sheet, never leaves the visible part of the sheet area and is put on the
// side of the selection that has room (below, above, beside, else inside). See lib/floatingBar.
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { boxInsideView, placeFloatingBar, visibleBox, type ScreenBox } from '../lib/floatingBar'

const toBox = (rect: DOMRect): ScreenBox => ({ x: rect.left, y: rect.top, w: rect.width, h: rect.height })

/** Space kept between the chrome and the edge of the visible area. */
const EDGE = 6

/** Turn of the sheet the box sits in (degrees) and the layout px one screen px is worth (1 / zoom, also mid-gesture). */
const sheetFrame = (box: HTMLElement) => {
  const plane = box.closest<HTMLElement>('.paper-sheet-plane, .unified-paper')
  const angle = Number(/rotate\((-?[\d.]+)deg\)/.exec(plane?.style.transform ?? '')?.[1] ?? 0)
  const zoom = Number.parseFloat(plane?.style.getPropertyValue('--view-zoom') ?? '') || 1
  const live = Number.parseFloat(plane?.style.getPropertyValue('--view-live') ?? '') || 1
  return { angle: Number.isFinite(angle) ? angle : 0, perPixel: 1 / Math.max(0.01, zoom * live) }
}

/**
 * Puts the rotate handle on the first side of the box where it is fully visible: above, below, else inside the top edge,
 * pushed along the edge into the visible part when the box reaches past the view (a selection bigger than the window).
 */
const placeRotateHandle = (box: HTMLElement, view: ScreenBox) => {
  const handle = box.querySelector<HTMLElement>('.lw-selection-rotate')
  if (!handle) return null
  const shown = () => toBox(handle.getBoundingClientRect())
  const fits = () => boxInsideView(shown(), view)
  const put = (side: string) => {
    if (side === 'top') delete box.dataset.rotateSide
    else box.dataset.rotateSide = side
    if (side !== 'inside') pin(0, 0)
  }
  const pin = (dx: number, dy: number) => {
    const value = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`
    if (box.dataset.rotatePin !== value) {
      box.dataset.rotatePin = value
      box.style.setProperty('--turn-shift', value)
    }
  }
  if ((box.dataset.rotateSide ?? 'top') === 'top' && fits()) return shown()
  for (const side of ['top', 'bottom']) {
    put(side)
    if (fits()) return shown()
  }
  put('inside')
  const at = shown()
  const need = {
    x: Math.max(view.x - at.x, Math.min(0, view.x + view.w - (at.x + at.w))),
    y: Math.max(view.y - at.y, Math.min(0, view.y + view.h - (at.y + at.h))),
  }
  if (need.x || need.y) {
    // Screen pixels to the box's own (turned and zoomed) frame.
    const { angle, perPixel } = sheetFrame(box)
    const radians = -angle * Math.PI / 180
    pin((need.x * Math.cos(radians) - need.y * Math.sin(radians)) * perPixel, (need.x * Math.sin(radians) + need.y * Math.cos(radians)) * perPixel)
  }
  return shown()
}

/**
 * Whether the selection box can be seen right now: on screen with a real size, not in a hidden tab or pane (display
 * none, inert, aria-hidden), at least partly inside the visible part of its sheet area and not covered by another
 * layer (a dialog, another pane, a full-screen view). A bar for a box nobody sees would act on invisible ink.
 */
const boxIsSeen = (box: HTMLElement, host: HTMLElement | null, rect: DOMRect, area: ScreenBox) => {
  if (!box.isConnected || rect.width < 1 || rect.height < 1 || area.w < 1 || area.h < 1) return false
  if (typeof box.checkVisibility === 'function' && !box.checkVisibility({ visibilityProperty: true })) return false
  if (box.closest('[inert], [aria-hidden="true"]')) return false
  const x0 = Math.max(rect.left, area.x)
  const y0 = Math.max(rect.top, area.y)
  const x1 = Math.min(rect.right, area.x + area.w)
  const y1 = Math.min(rect.bottom, area.y + area.h)
  if (x1 <= x0 || y1 <= y0) return false
  if (!host) return true
  const top = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2)
  return top === null || host.contains(top) || top.contains(host)
}

export function SelectionBar({ box, children }: { box: HTMLElement | null; children: ReactNode }) {
  const anchorRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!box || !anchor) return undefined
    let frame = 0
    const run = () => {
      frame = 0
      if (!box.isConnected) return
      const host = box.closest<HTMLElement>('.paper-view, .unified-note-view')
      const hostRect = host ? host.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
      const area = visibleBox(hostRect, window.innerWidth, window.innerHeight)
      const boxRect = box.getBoundingClientRect()
      const busy = 'turning' in box.dataset || 'dragging' in box.dataset
      const hidden = busy || !boxIsSeen(box, host, boxRect, area)
      anchor.toggleAttribute('data-hidden', hidden)
      if (hidden) return
      const view: ScreenBox = { x: area.x + EDGE, y: area.y + EDGE, w: Math.max(0, area.w - EDGE * 2), h: Math.max(0, area.h - EDGE * 2) }
      const handle = placeRotateHandle(box, view)
      const bar = anchor.getBoundingClientRect()
      const grip = box.querySelector<HTMLElement>('.lw-selection-scale')?.getBoundingClientRect()
      const placed = placeFloatingBar(toBox(boxRect), { w: bar.width, h: bar.height }, view, {
        avoid: handle ? [handle] : [],
        reach: grip ? grip.width / 2 : 14,
      })
      anchor.style.transform = `translate(${Math.round(placed.x)}px, ${Math.round(placed.y)}px)`
      anchor.dataset.side = placed.side
      anchor.setAttribute('data-placed', '')
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(run) }
    run()
    schedule()
    const observers: Array<{ disconnect: () => void }> = []
    const watch = new MutationObserver(schedule)
    watch.observe(box, { attributes: true, attributeFilter: ['style', 'data-turning', 'data-dragging'] })
    observers.push(watch)
    // The sheet's zoom, pan and turn are style and class changes of the plane the box sits in.
    const plane = box.closest<HTMLElement>('.paper-sheet-plane, .unified-paper')
    if (plane) {
      const sheet = new MutationObserver(schedule)
      sheet.observe(plane, { attributes: true, attributeFilter: ['style', 'class'] })
      observers.push(sheet)
    }
    // Tabs, panes and views that hide the box without moving it are caught by the intersection and a slow check.
    const seen = new IntersectionObserver(schedule, { threshold: [0, 0.01, 1] })
    seen.observe(box)
    observers.push(seen)
    const poll = window.setInterval(() => { if (!document.hidden) schedule() }, 400)
    const sizes = new ResizeObserver(schedule)
    sizes.observe(box)
    sizes.observe(anchor)
    observers.push(sizes)
    document.addEventListener('scroll', schedule, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    window.visualViewport?.addEventListener('resize', schedule)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.clearInterval(poll)
      for (const observer of observers) observer.disconnect()
      document.removeEventListener('scroll', schedule, { capture: true })
      window.removeEventListener('resize', schedule)
      window.visualViewport?.removeEventListener('resize', schedule)
    }
  }, [box])

  return createPortal(<div ref={anchorRef} className="lw-selection-bar-anchor">{children}</div>, document.body)
}
