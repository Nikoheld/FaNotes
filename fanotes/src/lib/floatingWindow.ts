import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { windowTop } from './windowTop'

/**
 * Floating windows (the AI result card, the AI action menu): they always open fully inside the visible window, can be
 * dragged by their header and remember where the user put them. Positions are CSS pixels of the current window, so
 * another monitor or a different display scale only changes the viewport the position is clamped to.
 */

export type Box = { left: number; top: number; width: number; height: number }
/** `top`: what is taken at the top (windowTop). */
export type Viewport = { width: number; height: number; top?: number }
export type Point = { left: number; top: number }

const MARGIN = 8

/** The position that puts `box` fully inside `viewport` (a box larger than the viewport sticks to the top-left margin). */
export const clampBox = (box: Box, viewport: Viewport, margin = MARGIN): Point => ({
  left: Math.max(margin, Math.min(viewport.width - box.width - margin, box.left)),
  top: Math.max(margin + (viewport.top ?? 0), Math.min(viewport.height - box.height - margin, box.top)),
})

export const currentViewport = (): Viewport => ({
  width: Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth),
  height: Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight),
  top: windowTop(),
})

const parsePoint = (raw: string | null): Point | null => {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<Point>
    return typeof value.left === 'number' && typeof value.top === 'number' && Number.isFinite(value.left) && Number.isFinite(value.top) ? { left: value.left, top: value.top } : null
  } catch { return null }
}

export const readWindowPosition = (key: string): Point | null => {
  try { return parsePoint(window.localStorage.getItem(key)) } catch { return null }
}

export const writeWindowPosition = (key: string, point: Point) => {
  try { window.localStorage.setItem(key, JSON.stringify({ left: Math.round(point.left), top: Math.round(point.top) })) } catch { /* not remembered */ }
}

/**
 * Position state of one floating window. `initial` is where it opens when nothing is remembered.
 * After every render and window resize the real box is measured and pulled back inside the window, so a result that
 * grows while it streams, a smaller window or a changed display scale never leaves it partly out of view.
 */
export function useFloatingWindow(ref: RefObject<HTMLElement | null>, initial: Point, storageKey?: string) {
  const [point, setPoint] = useState<Point>(() => (storageKey ? readWindowPosition(storageKey) : null) ?? initial)
  const drag = useRef<{ pointerId: number; dx: number; dy: number } | null>(null)
  // Until the user moves the window (or one is remembered) it follows its anchor, e.g. the selection it belongs to.
  const manual = useRef(Boolean(storageKey && readWindowPosition(storageKey)))
  useEffect(() => { if (!manual.current) setPoint(initial) }, [initial.left, initial.top]) // eslint-disable-line react-hooks/exhaustive-deps

  const fit = useCallback(() => {
    const element = ref.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const next = clampBox(rect, currentViewport())
    const dx = next.left - rect.left
    const dy = next.top - rect.top
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) setPoint((current) => ({ left: current.left + dx, top: current.top + dy }))
  }, [ref])

  useLayoutEffect(fit)
  useEffect(() => {
    window.addEventListener('resize', fit)
    window.visualViewport?.addEventListener('resize', fit)
    return () => { window.removeEventListener('resize', fit); window.visualViewport?.removeEventListener('resize', fit) }
  }, [fit])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button, input, textarea, select, a'))) return
    const element = ref.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    drag.current = { pointerId: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top }
    manual.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }, [ref])
  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const state = drag.current
    const element = ref.current
    if (!state || state.pointerId !== event.pointerId || !element) return
    const rect = element.getBoundingClientRect()
    setPoint(clampBox({ left: event.clientX - state.dx, top: event.clientY - state.dy, width: rect.width, height: rect.height }, currentViewport()))
  }, [ref])
  const finishDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return
    drag.current = null
    const element = ref.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    if (storageKey) writeWindowPosition(storageKey, { left: rect.left, top: rect.top })
  }, [ref, storageKey])

  return {
    style: { left: point.left, top: point.top },
    /** Spread on the header: dragging it moves the window. */
    dragHandlers: { onPointerDown, onPointerMove, onPointerUp: finishDrag, onPointerCancel: finishDrag, 'data-drag-handle': '' },
  }
}
