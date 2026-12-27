import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Trash2 } from 'lucide-react'
import { selectionIsMarkedIn } from '../lib/pdfMarkEdit'
import type { PdfNoteMarkRequest } from '../lib/pdfMarkHistory'
import { pageSelections } from '../lib/pdfSelectionMarks'
import { PDF_MARK_COLORS, PDF_MARK_DEFAULT_COLOR, effectiveMarkColor, pdfMarksHaveRoom, type PdfTextMark } from '../lib/pdfTextMarks'
import { windowTop } from '../lib/windowTop'

const COLOR_NAMES: Record<string, string> = {
  '#facc15': 'Gelb', '#f97316': 'Orange', '#22c55e': 'Hellgrün', '#38bdf8': 'Hellblau', '#e879f9': 'Pink',
}
const COLOR_KEY = 'fanotes.pdfMarkColor'
const MOVE_LIMIT = 5

const readColor = () => {
  try {
    const value = window.localStorage.getItem(COLOR_KEY)
    return value && (PDF_MARK_COLORS as readonly string[]).includes(value) ? value : PDF_MARK_DEFAULT_COLOR
  } catch {
    return PDF_MARK_DEFAULT_COLOR
  }
}

type PaletteState =
  | { kind: 'selection'; x: number; y: number; marked: boolean }
  | { kind: 'mark'; id: string; x: number; y: number; color: string }

/**
 * Colours for PDF text marks. After a selection a small row of colours appears at its end; the highlighter button
 * and its shortcut use the colour picked last. A click on a mark opens the same row for that mark, with a button
 * that takes the mark off; Delete does the same. `step` undoes and redoes these edits.
 */
export function usePdfMarkTools({ rootRef, quotes, onEditMarks, enabled, onShowPage }: {
  rootRef: RefObject<HTMLElement | null>
  quotes: readonly PdfTextMark[]
  onEditMarks?: (edit: PdfNoteMarkRequest) => boolean | void
  enabled: boolean
  /** An undone or redone mark is on this page. */
  onShowPage?: (page: number) => void
}) {
  const [color, setColor] = useState(readColor)
  const [palette, setPalette] = useState<PaletteState | null>(null)
  const paletteRef = useRef(palette)
  paletteRef.current = palette
  const [notice, setNotice] = useState(false)
  useEffect(() => {
    if (!notice) return undefined
    const timer = window.setTimeout(() => setNotice(false), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const quotesRef = useRef(quotes)
  quotesRef.current = quotes
  const editRef = useRef(onEditMarks)
  editRef.current = onEditMarks
  const colorRef = useRef(color)
  colorRef.current = color

  const rememberColor = useCallback((value: string) => {
    setColor(value)
    colorRef.current = value
    try { window.localStorage.setItem(COLOR_KEY, value) } catch { /* a colour that is not remembered is only a convenience lost */ }
  }, [])

  /** Marks the selection in `value` (the remembered colour by default); a selection that is marked in it already is unmarked. */
  const markSelection = useCallback((value?: string) => {
    const edit = editRef.current
    if (!edit) return
    const picked = value ?? colorRef.current
    const pages = pageSelections(window.getSelection(), rootRef.current ?? document)
    if (!pages.length) return
    if (value) rememberColor(value)
    if (selectionIsMarkedIn(quotesRef.current, pages, picked)) edit({ kind: 'unmark', pages })
    else {
      const inputs = pages.flatMap((entry) => entry.marks)
      if (!pdfMarksHaveRoom(quotesRef.current, inputs)) {
        // A full note refuses the new mark; no mark is ever deleted to make room.
        setNotice(true)
        setPalette(null)
        return
      }
      edit({ kind: 'mark', inputs, color: picked })
    }
    // The blue selection would cover the new highlight.
    window.getSelection()?.removeAllRanges()
    setPalette(null)
  }, [rememberColor, rootRef])

  const unmarkSelection = useCallback(() => {
    const pages = pageSelections(window.getSelection(), rootRef.current ?? document)
    if (pages.length) editRef.current?.({ kind: 'unmark', pages })
    window.getSelection()?.removeAllRanges()
    setPalette(null)
  }, [rootRef])

  const showPageRef = useRef(onShowPage)
  showPageRef.current = onShowPage
  /** The marks before a step back or forward, until the changed ones arrive. */
  const steppedRef = useRef<{ marks: readonly PdfTextMark[]; until: number } | null>(null)
  const step = useCallback((direction: 'undo' | 'redo') => {
    if (!editRef.current) return false
    steppedRef.current = { marks: quotesRef.current, until: Date.now() + 2000 }
    const done = editRef.current({ kind: direction }) !== false
    if (done) setPalette(null)
    else steppedRef.current = null
    return done
  }, [])
  // What came back or went is brought into view: it may be many pages away.
  useEffect(() => {
    const stepped = steppedRef.current
    if (!stepped) return
    const known = (marks: readonly PdfTextMark[]) => new Set(marks.map((mark) => `${mark.id} ${mark.color ?? ''} ${mark.quote}`))
    const [before, after] = [known(stepped.marks), known(quotes)]
    const changed = quotes.find((mark) => !before.has(`${mark.id} ${mark.color ?? ''} ${mark.quote}`))
      ?? stepped.marks.find((mark) => !after.has(`${mark.id} ${mark.color ?? ''} ${mark.quote}`))
    if (changed || Date.now() > stepped.until) steppedRef.current = null
    if (changed && Date.now() <= stepped.until) showPageRef.current?.(changed.page)
  }, [quotes])

  useEffect(() => {
    const root = rootRef.current
    if (!root || !enabled) return undefined
    let down: { x: number; y: number } | null = null
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.pdf-mark-palette')) return
      down = { x: event.clientX, y: event.clientY }
      setPalette(null)
    }
    const onUp = (event: PointerEvent) => {
      if (event.button !== 0 || !editRef.current) return
      if (event.target instanceof Element && event.target.closest('.pdf-mark-palette')) return
      const start = down
      down = null
      const x = event.clientX
      const y = event.clientY
      // The selection settles after the pointer is released.
      window.setTimeout(() => {
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && selection.rangeCount) {
          const range = selection.getRangeAt(0)
          const anchor = range.commonAncestorContainer
          const element = anchor instanceof Element ? anchor : anchor.parentElement
          if (!element || !root.contains(element)) return
          const pages = pageSelections(selection, root)
          if (!pages.length) return
          const rects = range.getClientRects()
          const last = rects.length ? rects[rects.length - 1] : null
          setPalette({
            kind: 'selection',
            x: last ? last.right : x,
            y: last ? last.bottom + 6 : y + 10,
            marked: selectionIsMarkedIn(quotesRef.current, pages),
          })
          return
        }
        const moved = start ? Math.hypot(x - start.x, y - start.y) : 0
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-pdf-mark]') : null
        const id = target?.dataset.pdfMark
        const mark = id ? quotesRef.current.find((entry) => entry.id === id) : undefined
        if (mark && moved <= MOVE_LIMIT) setPalette({ kind: 'mark', id: mark.id, x, y: y + 12, color: effectiveMarkColor(mark.color) })
      }, 0)
    }
    const onSelection = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) setPalette((current) => (current?.kind === 'selection' ? null : current))
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setPalette(null); return }
      const open = paletteRef.current
      if (open?.kind !== 'mark' || (event.key !== 'Delete' && event.key !== 'Backspace') || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      editRef.current?.({ kind: 'change', id: open.id, change: { remove: true } })
      setPalette(null)
    }
    const onScroll = () => setPalette(null)
    root.addEventListener('pointerdown', onDown, true)
    root.addEventListener('pointerup', onUp, true)
    document.addEventListener('selectionchange', onSelection)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('wheel', onScroll, { passive: true, capture: true })
    return () => {
      root.removeEventListener('pointerdown', onDown, true)
      root.removeEventListener('pointerup', onUp, true)
      document.removeEventListener('selectionchange', onSelection)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('wheel', onScroll, true)
    }
  }, [enabled, rootRef])

  let element: ReactNode = null
  if (palette && enabled && typeof document !== 'undefined') {
    const active = palette.kind === 'mark' ? palette.color : color
    const removable = palette.kind === 'mark' || palette.marked
    const left = Math.max(8, Math.min(palette.x, window.innerWidth - 8) - 120)
    const top = Math.max(8 + windowTop(), Math.min(palette.y, window.innerHeight - 48))
    element = createPortal(
      <div
        className="pdf-mark-palette"
        role="group"
        aria-label="Markierungsfarbe"
        style={{ left, top }}
        // Keeps the text selection alive while a colour is picked.
        onPointerDown={(event) => { event.preventDefault(); event.stopPropagation() }}
        onMouseDown={(event) => event.preventDefault()}
      >
        {PDF_MARK_COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            className={`study-swatch ${active === swatch ? 'is-active' : ''}`}
            style={{ background: swatch }}
            aria-label={`Farbe ${COLOR_NAMES[swatch]}`}
            aria-pressed={active === swatch}
            onClick={() => {
              if (palette.kind === 'mark') {
                rememberColor(swatch)
                editRef.current?.({ kind: 'change', id: palette.id, change: { color: swatch } })
                setPalette(null)
              } else {
                markSelection(swatch)
              }
            }}
          />
        ))}
        {removable ? (
          <button
            type="button"
            className="pdf-mark-palette__remove"
            aria-label="Markierung entfernen"
            title="Markierung entfernen"
            onClick={() => {
              if (palette.kind === 'mark') {
                editRef.current?.({ kind: 'change', id: palette.id, change: { remove: true } })
                setPalette(null)
              } else {
                unmarkSelection()
              }
            }}
          >
            <Trash2 size={14} />
          </button>
        ) : null}
      </div>,
      document.body,
    )
  }
  const message = notice && typeof document !== 'undefined'
    ? createPortal(<div className="pdf-mark-notice" role="status">In einer Notiz sind höchstens 300 Markierungen möglich. Entferne zuerst einige.</div>, document.body)
    : null
  return { color, markSelection, step, palette: <>{element}{message}</> }
}
