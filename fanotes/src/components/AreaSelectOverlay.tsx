import { X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { uiText } from '../i18n'
import { dragBox, intersect, type Box } from '../lib/areaCapture/geometry'
import './aiArea.css'

/**
 * Drag a rectangle over a note. The layer lies above the sheet, so mouse, finger and pen only draw the rectangle: the
 * note below gets no pointer event, no ink and no selection. A tap does nothing, Escape cancels.
 */

/** A smaller drag is a slip, not a selection. */
const MIN_SIDE = 10

type Pane = { element: HTMLElement; box: Box }

/** The sheets on screen (two in a split view), each cut to what is visible of it. */
export const visiblePanes = (): Pane[] => [...document.querySelectorAll<HTMLElement>('.paper-view')].flatMap((element) => {
  if (!element.querySelector('.paper-sheet-plane')) return []
  const bounds = element.getBoundingClientRect()
  // Without the scroll bars.
  const inner = { left: bounds.left + element.clientLeft, top: bounds.top + element.clientTop, width: element.clientWidth, height: element.clientHeight }
  const box = intersect(inner, { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight })
  if (!box || box.width < 40 || box.height < 40) return []
  // Left out only when it is covered everywhere (a dialog); a small notice over a part of it does not count.
  const covered = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].every(([x, y]) => {
    const hit = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y)
    return hit !== null && !element.contains(hit) && hit.closest('[role="dialog"], .modal-backdrop') !== null
  })
  if (covered) return []
  return [{ element, box }]
})

export function AreaSelectOverlay({ panes: initial, onSelect, onCancel }: {
  panes: Pane[]
  onSelect: (pane: HTMLElement, box: Box) => void
  onCancel: () => void
}) {
  const [panes, setPanes] = useState(initial)
  const [drag, setDrag] = useState<{ pane: number; box: Box } | null>(null)
  const dragRef = useRef<{ pane: number; pointerId: number; x: number; y: number } | null>(null)
  const firstRef = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onSelect, onCancel })
  callbacks.current = { onSelect, onCancel }

  useEffect(() => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    firstRef.current?.focus({ preventScroll: true })
    const measure = () => {
      dragRef.current = null
      setDrag(null)
      setPanes((current) => current.flatMap((pane) => visiblePanes().find((next) => next.element === pane.element) ?? []))
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Enter' && event.key !== 'Tab') return
      if (event.key === 'Tab') return
      if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Escape') {
        callbacks.current.onCancel()
        focused?.focus({ preventScroll: true })
        return
      }
      // Without a pointer: everything that is visible of the first sheet.
      const [first] = visiblePanes()
      if (first && !dragRef.current) callbacks.current.onSelect(first.element, first.box)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', measure)
    }
  }, [])

  const boxAt = (pane: number, event: ReactPointerEvent) => dragBox(dragRef.current!, { x: event.clientX, y: event.clientY }, panes[pane].box)

  const begin = (pane: number, event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (event.target instanceof Element && event.target.closest('button')) return
    event.preventDefault()
    if (dragRef.current || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { pane, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    setDrag({ pane, box: boxAt(pane, event) })
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    const current = dragRef.current
    if (current && current.pointerId === event.pointerId) setDrag({ pane: current.pane, box: boxAt(current.pane, event) })
  }
  const end = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const box = boxAt(current.pane, event)
    dragRef.current = null
    setDrag(null)
    if (box.width >= MIN_SIDE && box.height >= MIN_SIDE) onSelect(panes[current.pane].element, box)
  }
  const abort = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setDrag(null)
  }

  return createPortal(<>{panes.map((pane, index) => (
    <div
      key={index}
      ref={index === 0 ? firstRef : undefined}
      tabIndex={-1}
      className={`ai-area-overlay ${drag ? 'is-dragging' : ''}`}
      style={{ left: pane.box.left, top: pane.box.top, width: pane.box.width, height: pane.box.height }}
      aria-label={uiText('Bereich für die AI auswählen', 'Select an area for the AI')}
      onPointerDown={(event) => begin(index, event)}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={abort}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}
      onWheel={(event) => { event.stopPropagation(); if (!dragRef.current && !event.ctrlKey) pane.element.scrollBy({ left: event.deltaX, top: event.deltaY }) }}
    >
      {drag?.pane === index && <div className="ai-area-box" style={{ left: drag.box.left - pane.box.left, top: drag.box.top - pane.box.top, width: drag.box.width, height: drag.box.height }} />}
      {index === 0 && <div className="ai-area-hint" role="status">
        <span>{uiText('Rahmen um den Bereich ziehen', 'Drag a frame around the area')}</span>
        <button type="button" onClick={onCancel} title={uiText('Abbrechen (Esc)', 'Cancel (Esc)')} aria-label={uiText('Auswahl abbrechen', 'Cancel the selection')}><X size={15} /></button>
      </div>}
    </div>
  ))}</>, document.querySelector('.app-shell') ?? document.body)
}
