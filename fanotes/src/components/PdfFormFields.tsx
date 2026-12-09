/**
 * "Formularfelder" in a PDF note: the places of a page that are meant to be written in (answer lines, boxes,
 * table cells, character boxes, check boxes, real form fields) are found by lib/pdfForm and shown here.
 * Hovering a field shows where typed text will stand (outline, caret and a faint sample at the exact size and
 * baseline); a click puts a text box there.
 *
 * `usePdfFormFields` owns the detector of the open PDF; `PdfFormPageLayer` is the overlay of one mounted page.
 */
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { enqueuePdfRender } from '../lib/pdfDocument'
import { rasterizePdfPage } from '../lib/pdfiumRaster'
import { pdfiumRotation, pdfViewRotation } from '../lib/pdfViewRotation'
import { NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH, type NoteTextField } from '../lib/noteTextField'
import { createPdfFormDetector, type PdfFormBitmap, type PdfFormDetectorStats, type PdfFormPageEntry } from '../lib/pdfForm/client'
import { FORM_CHECK_MARK, fitFormField, layoutFormText, textBoxOfFormField } from '../lib/pdfForm/fit'
import { screenBaselineShift, screenFormMeasure } from '../lib/pdfForm/screen'
import { clearPdfFormSession, hitFormField, setPdfFormSessionPage, type PdfFormHit } from '../lib/pdfForm/session'

export type PdfFormHost = {
  page: (number: number) => PdfFormPageEntry | undefined
  /** The page is on screen: read it soon. */
  ensure: (number: number) => void
  subscribe: (number: number, listener: (entry: PdfFormPageEntry) => void) => () => void
  stats: () => PdfFormDetectorStats
}

export type PdfFormContextValue = {
  host: PdfFormHost
  /** The note's boxes that are fitted to a field; a field that has one shows no sample text. */
  boxes: readonly NoteTextField[]
  /** A click on a field places a box (reading mode). False while the pen writes or the text tool places. */
  clickable: boolean
  /** Something lies over the pages and takes the pointer (ink board, text tool): hover is worked out from the pointer position. */
  trackPointer: boolean
  onField: (hit: PdfFormHit) => void
}

/** Null while "Formularfelder" is off: no page reads its fields and nothing is shown. */
export const PdfFormContext = createContext<PdfFormContextValue | null>(null)

const BACKGROUND_DELAY_MS = 1400

type DebugWindow = Window & { __fanotesPdfForm?: { stats: () => PdfFormDetectorStats; page: (number: number) => PdfFormPageEntry | undefined } }

/** The detector of the open PDF while the feature is on; null otherwise. */
export const usePdfFormFields = (options: {
  enabled: boolean
  pdf: PDFDocumentProxy | null
  path: string
  /** Fingerprint of the PDF's bytes, read when the detector starts. */
  cacheKey: () => string
  rotation: number
  legacyFrame: boolean
  password?: string
  currentPage: () => number
}): PdfFormHost | null => {
  const { enabled, pdf, path, rotation, legacyFrame, password } = options
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [host, setHost] = useState<PdfFormHost | null>(null)

  useEffect(() => {
    if (!enabled || !pdf) { setHost(null); return undefined }
    const listeners = new Map<number, Set<(entry: PdfFormPageEntry) => void>>()
    let backgroundTimer = 0
    clearPdfFormSession(path)

    const raster = async (page: PDFPageProxy, pageNumber: number, quarter: number, width: number, height: number): Promise<PdfFormBitmap | null> => {
      // The PDFium sidecar paints off the window's thread; pdf.js is the fallback (and the only way without it).
      const pixels = await rasterizePdfPage({
        path, pageIndex: pageNumber - 1, pixelWidth: width, pixelHeight: height, pagePixelWidth: width, pagePixelHeight: height,
        originX: 0, originY: 0, rotation: pdfiumRotation(page, rotation, legacyFrame), password,
      }).catch(() => null)
      if (pixels && pixels.byteLength === width * height * 4) return { data: pixels.buffer, width, height, channels: 4 }
      return enqueuePdfRender(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) return null
        try {
          const viewport = page.getViewport({ scale: width / Math.max(1, page.getViewport({ scale: 1, rotation: quarter }).width), rotation: quarter })
          context.fillStyle = '#fff'
          context.fillRect(0, 0, width, height)
          await page.render({ canvasContext: context, viewport, canvas }).promise
          return { data: context.getImageData(0, 0, width, height).data.buffer as ArrayBuffer, width, height, channels: 4 as const }
        } finally {
          canvas.width = 0
          canvas.height = 0
        }
      }, 'thumbnail')
    }

    const detector = createPdfFormDetector({
      pdf,
      cacheKey: optionsRef.current.cacheKey(),
      quarterOf: (page) => pdfViewRotation(page, rotation, legacyFrame),
      raster,
      inUse: (number) => Boolean(document.querySelector(`[data-pdf-page="${number}"].is-visible`)),
      onPage: (number, entry) => {
        setPdfFormSessionPage(path, number, entry)
        for (const listener of listeners.get(number) ?? []) listener(entry)
      },
    })
    const next: PdfFormHost = {
      page: detector.page,
      ensure: (number) => {
        detector.ensure(number)
        if (!backgroundTimer) backgroundTimer = window.setTimeout(() => detector.startBackground(optionsRef.current.currentPage()), BACKGROUND_DELAY_MS)
      },
      subscribe: (number, listener) => {
        let set = listeners.get(number)
        if (!set) listeners.set(number, (set = new Set()))
        set.add(listener)
        return () => { set.delete(listener) }
      },
      stats: detector.stats,
    }
    // Read by the UI check (timings of the detection); holds no note content.
    ;(window as DebugWindow).__fanotesPdfForm = { stats: detector.stats, page: detector.page }
    setHost(next)
    return () => {
      if (backgroundTimer) window.clearTimeout(backgroundTimer)
      detector.dispose()
      listeners.clear()
      clearPdfFormSession(path)
      delete (window as DebugWindow).__fanotesPdfForm
    }
  }, [enabled, legacyFrame, password, path, pdf, rotation])

  return host
}

const UNIT = NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH
const percent = (value: number) => `${Math.round(value * 100000) / 1000}%`
/** Stored px as a share of the page width, for font sizes that follow the page (`cqw` of the layer). */
const cqw = (storedPx: number) => `${Math.round((storedPx / UNIT) * 100000) / 1000}cqw`

/** Outline, caret and faint sample text of the field under the pointer. */
function PdfFormGhost({ entry, index, filled }: { entry: PdfFormPageEntry; index: number; filled: boolean }) {
  const field = entry.fields[index]
  const view = field.view
  const page = { widthPt: entry.widthPt, heightPt: entry.heightPt }
  const aspect = entry.heightPt / Math.max(1, entry.widthPt)
  const fit = fitFormField(field, page)
  const mono = fit.kind === 'comb'
  const measure = screenFormMeasure()
  const sample = fit.kind === 'check' ? FORM_CHECK_MARK : fit.kind === 'comb' ? 'Abc'.slice(0, Math.max(1, fit.cells ?? 1)) : 'Abc'
  const laid = layoutFormText(fit, sample, aspect, measure, screenBaselineShift(mono))
  const spacing = mono && laid.cell ? laid.cell - measure('0', laid.size, true) : 0
  const textStyle: CSSProperties = {
    left: percent(laid.left / UNIT),
    top: percent(laid.top / (UNIT * aspect)),
    width: percent(laid.width / UNIT),
    fontSize: cqw(laid.size),
    lineHeight: cqw(laid.lineHeight),
    paddingLeft: cqw(mono ? Math.max(0, spacing / 2) : laid.padX),
    paddingRight: mono ? undefined : cqw(laid.padX),
    letterSpacing: mono ? cqw(spacing) : undefined,
    textAlign: fit.kind === 'check' ? 'center' : laid.align,
  }
  return (
    <div className={`pdf-form-ghost is-${fit.kind} ${filled ? 'is-filled' : ''}`} data-pdf-form-ghost={index} data-i18n-ignore aria-hidden="true">
      <div className="pdf-form-ghost-outline" style={{ left: percent(view.x), top: percent(view.y), width: percent(view.w), height: percent(view.h) }} />
      {!filled && (
        <div className={`pdf-form-ghost-text ${mono ? 'is-mono' : ''}`} style={textStyle}>
          {fit.kind !== 'check' && <i className="pdf-form-ghost-caret" />}
          <span>{sample}</span>
        </div>
      )}
    </div>
  )
}

/** The fields of one mounted PDF page: hit areas, and the ghost of the hovered one. */
export const PdfFormPageLayer = memo(function PdfFormPageLayer({ number }: { number: number }) {
  const context = useContext(PdfFormContext)
  const host = context?.host ?? null
  const rootRef = useRef<HTMLDivElement>(null)
  const [entry, setEntry] = useState<PdfFormPageEntry | undefined>(() => host?.page(number))
  const [hover, setHover] = useState<number | null>(null)
  const pressRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    setHover(null)
    if (!host) { setEntry(undefined); return undefined }
    setEntry(host.page(number))
    host.ensure(number)
    return host.subscribe(number, (next) => { setHover(null); setEntry(next) })
  }, [host, number])

  const trackPointer = Boolean(context?.trackPointer)
  const entryRef = useRef(entry)
  entryRef.current = entry

  // Under the ink board or the text tool the page gets no pointer events: the hovered field is worked out
  // from the pointer position. Only a pointer that is not pressed counts, so a stroke never shows a ghost.
  useEffect(() => {
    if (!trackPointer || !host) return undefined
    let frame = 0
    let last: { x: number; y: number } | null = null
    const clear = () => {
      last = null
      setHover((current) => current === null ? current : null)
    }
    const resolve = () => {
      frame = 0
      const root = rootRef.current
      const fields = entryRef.current
      if (!root || !fields || !last || root.closest('.is-view-rotated')) { clear(); return }
      const rect = root.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1 || last.x < rect.left || last.x > rect.right || last.y < rect.top || last.y > rect.bottom) { clear(); return }
      // Not through a toolbar, a dialog or a text box that lies over the page.
      const top = document.elementFromPoint(last.x, last.y)
      const paper = root.closest('.unified-paper')
      if (!top || (paper && !paper.contains(top)) || top.closest('.note-text-field, .note-link-layer button')) { clear(); return }
      const index = hitFormField(fields, (last.x - rect.left) / rect.width, (last.y - rect.top) / rect.height)
      setHover((current) => (index < 0 ? null : index) === current ? current : index < 0 ? null : index)
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.buttons !== 0 || event.pressure > 0) { clear(); return }
      last = { x: event.clientX, y: event.clientY }
      if (!frame) frame = requestAnimationFrame(resolve)
    }
    const onDown = () => clear()
    document.addEventListener('pointermove', onMove, { capture: true, passive: true })
    document.addEventListener('pointerdown', onDown, { capture: true, passive: true })
    window.addEventListener('blur', onDown)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      document.removeEventListener('pointermove', onMove, { capture: true })
      document.removeEventListener('pointerdown', onDown, { capture: true })
      window.removeEventListener('blur', onDown)
      setHover(null)
    }
  }, [host, trackPointer])

  const boxes = context?.boxes
  const filled = useMemo(() => {
    const set = new Set<number>()
    if (!entry || !boxes?.length) return set
    const onPage = boxes.filter((box) => box.page === number && !box.side)
    if (!onPage.length) return set
    const page = { widthPt: entry.widthPt, heightPt: entry.heightPt }
    entry.fields.forEach((field, index) => { if (textBoxOfFormField(onPage, field, page)) set.add(index) })
    return set
  }, [boxes, entry, number])

  if (!context || !entry || !entry.fields.length) return null

  const indexOf = (target: EventTarget | null) => {
    const node = target instanceof Element ? target.closest<HTMLElement>('[data-pdf-form-field]') : null
    const index = node ? Number(node.dataset.pdfFormField) : -1
    return Number.isSafeInteger(index) && index >= 0 && index < entry.fields.length ? index : -1
  }
  const onOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (trackPointer || event.pointerType === 'touch' || event.buttons !== 0) return
    const index = indexOf(event.target)
    setHover(index < 0 ? null : index)
  }
  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!context.clickable || event.button !== 0) return
    const index = indexOf(event.target)
    const press = pressRef.current
    pressRef.current = null
    if (index < 0) return
    // A drag (panning, selecting text) that ends on a field is not a click on it.
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6) return
    if (window.getSelection()?.toString()) return
    event.stopPropagation()
    setHover(null)
    context.onField({ field: entry.fields[index], page: { widthPt: entry.widthPt, heightPt: entry.heightPt } })
  }

  return (
    <div
      ref={rootRef}
      className={`pdf-form-layer ${context.clickable ? 'is-clickable' : ''}`}
      data-pdf-form-layer={number}
      data-pdf-form-count={entry.fields.length}
      onPointerOver={onOver}
      onPointerOut={(event) => { if (!trackPointer && indexOf(event.relatedTarget) < 0) setHover(null) }}
      onPointerDown={(event) => { pressRef.current = { x: event.clientX, y: event.clientY } }}
      onClick={onClick}
    >
      {entry.fields.map((field, index) => (
        <div
          key={index}
          className="pdf-form-field"
          data-pdf-form-field={index}
          data-kind={field.kind}
          data-source={field.source}
          style={{ left: percent(field.view.x), top: percent(field.view.y), width: percent(field.view.w), height: percent(field.view.h) }}
        />
      ))}
      {hover !== null && hover < entry.fields.length && <PdfFormGhost entry={entry} index={hover} filled={filled.has(hover)} />}
    </div>
  )
})
