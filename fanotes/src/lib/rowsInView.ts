import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Rows are drawn this far above and below the visible part of the list, so scrolling does not outrun them. */
const MARGIN_PX = 500

/**
 * Tells each row of a long list whether it is in or near the visible part, so that only those rows draw their content
 * (FN-10: 500 rows with icons and buttons were styled again at every note switch). Every row keeps its element, its
 * height and its button: scroll positions, focus, keys and drag and drop do not depend on what is drawn.
 */
export class RowsInView {
  private readonly rows = new Map<Element, (near: boolean) => void>()
  private fresh = new Set<Element>()
  private observer: IntersectionObserver | null = null
  private scroller: Element | null = null

  watch(row: Element, show: (near: boolean) => void) {
    this.rows.set(row, show)
    this.fresh.add(row)
    this.observer?.observe(row)
    return () => {
      this.rows.delete(row)
      this.fresh.delete(row)
      this.observer?.unobserve(row)
    }
  }

  start(scroller: Element | null) {
    this.scroller = scroller
    if (!scroller || typeof IntersectionObserver !== 'function') return undefined
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) this.rows.get(entry.target)?.(entry.isIntersecting)
    }, { root: scroller, rootMargin: `${MARGIN_PX}px 0px` })
    this.observer = observer
    for (const row of this.rows.keys()) observer.observe(row)
    return () => { observer.disconnect(); if (this.observer === observer) this.observer = null }
  }

  /** New rows are placed before the first paint; the observer would only answer a frame later. */
  placeFresh() {
    if (!this.fresh.size) return
    const rows = [...this.fresh]
    this.fresh = new Set()
    if (!this.observer || !this.scroller) { for (const row of rows) this.rows.get(row)?.(true); return }
    const frame = this.scroller.getBoundingClientRect()
    const near = rows.map((row) => { const box = row.getBoundingClientRect(); return box.bottom >= frame.top - MARGIN_PX && box.top <= frame.bottom + MARGIN_PX })
    rows.forEach((row, index) => { if (near[index]) this.rows.get(row)?.(true) })
  }
}

/** For the list: starts watching, and places the rows of every render before it is painted. */
export function useRowsInView(findScroller: () => Element | null) {
  const [view] = useState(() => new RowsInView())
  const find = useRef(findScroller)
  useLayoutEffect(() => view.start(find.current()), [view])
  useLayoutEffect(() => view.placeFresh())
  return view
}

/** For one row: false while it is far out of view. */
export function useRowInView(view: RowsInView, row: RefObject<HTMLElement | null>) {
  const [near, setNear] = useState(false)
  const show = useCallback((next: boolean) => {
    // A row the keyboard is in (one of its small buttons) keeps its content: focus must not vanish while scrolling.
    if (!next && row.current?.contains(document.activeElement)) return
    setNear(next)
  }, [row])
  useLayoutEffect(() => row.current ? view.watch(row.current, show) : undefined, [row, show, view])
  return near
}
