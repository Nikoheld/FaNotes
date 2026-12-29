/**
 * "Formularfelder" in a PDF note: the places of a page that are meant to be written in (answer lines, boxes,
 * table cells, character boxes, check boxes, real form fields) are found by lib/pdfForm and shown here.
 * Hovering a field shows where typed text will stand (outline, caret and a faint sample at the exact size and
 * baseline); a click puts a text box there.
 *
 * `usePdfFormFields` owns the detector of the open PDF; `PdfFormPageLayer` is the overlay of one mounted page.
 */
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { enqueuePdfRender, renderLivePdfPage } from '../lib/pdfDocument'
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
  /** The page's layer unmounted: it no longer counts as visible, so no urgent read is kept for it. */
  release: (number: number) => void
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

type DebugWindow = Window & { __fanotesPdfForm?: { stats: () => PdfFormDetectorStats; page: (number: number) => PdfFormPageEntry | undefined; urgent: () => number[] } }

/** The detector of the open PDF while the feature is on; null otherwise. */
export const usePdfFormFields = (options: {
  enabled: boolean
  pdf: PDFDocumentProxy | null
  path: string
  /**
   * Fingerprint of the PDF's bytes, read when the detector starts. The sampled byte stamp alone can miss an edit
   * in place, so the file's modification time belongs in it; may be async (the mtime comes from the host).
   */
  cacheKey: () => string | Promise<string>
  rotation: number
  legacyFrame: boolean
  password?: string
  currentPage: () => number
}): PdfFormHost | null => {
  const { enabled, pdf, path, rotation, legacyFrame, password } = options
  const optionsRef = useRef(options)
  optionsRef.current = options
  // The host is stored with the PDF (and turn) it belongs to: after a PDF switch the old (disposed) host is never returned,
  // not even for the one render before the effect below has replaced it.
  const hostKey = `${path}|${rotation}|${legacyFrame ? 1 : 0}|${password ?? ''}`
  const [hosted, setHosted] = useState<{ pdf: PDFDocumentProxy; key: string; host: PdfFormHost } | null>(null)

  useEffect(() => {
    if (!enabled || !pdf) { setHosted(null); return undefined }
    const openDocument = pdf
    let cancelled = false
    let cleanup: (() => void) | null = null
    void Promise.resolve().then(() => optionsRef.current.cacheKey()).catch(() => '').then((cacheKey) => {
      if (!cancelled) cleanup = start(cacheKey)
    })
    return () => { cancelled = true; cleanup?.() }

    function start(cacheKey: string): () => void {
    const listeners = new Map<number, Set<(entry: PdfFormPageEntry) => void>>()
    let backgroundTimer = 0
    let settleTimer = 0
    const pending = new Set<number>()
    // The raster job of this PDF leaves the shared paint queue the moment the PDF closes.
    const closing = new AbortController()
    clearPdfFormSession(path)

    const raster = async (page: PDFPageProxy, pageNumber: number, quarter: number, width: number, height: number): Promise<PdfFormBitmap | null> => {
      // The PDFium sidecar paints off the window's thread; pdf.js is the fallback (and the only way without it).
      const pixels = await rasterizePdfPage({
        path, pageIndex: pageNumber - 1, pixelWidth: width, pixelHeight: height, pagePixelWidth: width, pagePixelHeight: height,
        originX: 0, originY: 0, rotation: pdfiumRotation(page, rotation, legacyFrame), password,
      }).catch(() => null)
      if (closing.signal.aborted) return null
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
          await renderLivePdfPage(page, { canvasContext: context, viewport, canvas }, closing.signal).promise
          return { data: context.getImageData(0, 0, width, height).data.buffer as ArrayBuffer, width, height, channels: 4 as const }
        } finally {
          canvas.width = 0
          canvas.height = 0
        }
      }, 'thumbnail', { signal: closing.signal })
    }

    const detector = createPdfFormDetector({
      pdf: openDocument,
      cacheKey,
      quarterOf: (page) => pdfViewRotation(page, rotation, legacyFrame),
      raster,
      inUse: (number) => Boolean(document.querySelector(`[data-pdf-page="${number}"].is-visible`)),
      onPage: (number, entry) => {
        setPdfFormSessionPage(path, number, entry)
        for (const listener of listeners.get(number) ?? []) listener(entry)
      },
    })
    const readMounted = () => {
      for (const number of pending) detector.ensure(number)
      pending.clear()
      if (!backgroundTimer) backgroundTimer = window.setTimeout(() => detector.startBackground(optionsRef.current.currentPage()), BACKGROUND_DELAY_MS)
    }
    const next: PdfFormHost = {
      page: detector.page,
      ensure: (number) => {
        // Let the viewer paint first. During fast scrolling, only read pages still mounted at rest.
        pending.add(number)
        window.clearTimeout(settleTimer)
        settleTimer = window.setTimeout(readMounted, 220)
      },
      subscribe: (number, listener) => {
        let set = listeners.get(number)
        if (!set) listeners.set(number, (set = new Set()))
        set.add(listener)
        return () => { set.delete(listener) }
      },
      release: (number) => { pending.delete(number); detector.release(number) },
      stats: detector.stats,
    }
    // Read by the UI check (timings of the detection); holds no note content.
    ;(window as DebugWindow).__fanotesPdfForm = { stats: detector.stats, page: detector.page, urgent: detector.urgentPages }
    setHosted({ pdf: openDocument, key: hostKey, host: next })
    return () => {
      window.clearTimeout(settleTimer)
      if (backgroundTimer) window.clearTimeout(backgroundTimer)
      detector.dispose()
      closing.abort()
      listeners.clear()
      clearPdfFormSession(path)
      delete (window as DebugWindow).__fanotesPdfForm
    }
    }
  }, [enabled, legacyFrame, password, path, pdf, rotation])

  return enabled && pdf && hosted?.pdf === pdf && hosted.key === hostKey ? hosted.host : null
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

/** What a click or hover must leave alone: links, buttons, boxes that lie over the page. */
const INTERACTIVE = 'a, button, input, textarea, select, [contenteditable], .pdf-page-link, .note-text-field, .note-link-layer'

/**
 * The field under a screen point, or -1. The field elements never take the pointer (they would lie over PDF
 * links and the text layer and block selecting text), so they are switched on for one synchronous hit test:
 * the browser then answers with its own geometry, which stays right under zoom and a turned sheet. The
 * smallest field wins (a check box inside a table cell).
 */
const probeField = (root: HTMLElement, fields: readonly PdfFormPageEntry['fields'][number][], x: number, y: number): number => {
  root.classList.add('is-probing')
  let stack: Element[] = []
  try { stack = document.elementsFromPoint(x, y) } finally { root.classList.remove('is-probing') }
  let best = -1
  let bestArea = Infinity
  for (const node of stack) {
    if (!(node instanceof HTMLElement) || node.parentElement !== root || node.dataset.pdfFormField === undefined) continue
    const index = Number(node.dataset.pdfFormField)
    const view = Number.isSafeInteger(index) ? fields[index]?.view : undefined
    if (view && view.w * view.h < bestArea) { best = index; bestArea = view.w * view.h }
  }
  return best
}

/**
 * The fields of one mounted PDF page: the ghost of the hovered one and the click that places a box.
 *
 * Pointer rule (least surprise): the fields never take the pointer themselves. Links, text selection and the
 * text layer keep working exactly as without the toggle. Hover and click are worked out from the pointer
 * position instead, and a click places a box only when it is a plain click: left button, a single click, not
 * on a link, button or box, not the end of a drag (panning, selecting text) and no text newly selected by it.
 */
export const PdfFormPageLayer = memo(function PdfFormPageLayer({ number }: { number: number }) {
  const context = useContext(PdfFormContext)
  const contextRef = useRef(context)
  contextRef.current = context
  const host = context?.host ?? null
  const rootRef = useRef<HTMLDivElement>(null)
  // The entry is kept with the host and page it was read from: a switch to another PDF never shows the old fields.
  const [state, setState] = useState<{ host: PdfFormHost | null; number: number; entry: PdfFormPageEntry | undefined }>(() => ({ host, number, entry: host?.page(number) }))
  const entry = host ? (state.host === host && state.number === number ? state.entry : host.page(number)) : undefined
  const [hover, setHover] = useState<number | null>(null)
  const pressRef = useRef<{ x: number; y: number; selection: string } | null>(null)

  useEffect(() => {
    setHover(null)
    if (!host) { setState({ host: null, number, entry: undefined }); return undefined }
    setState({ host, number, entry: host.page(number) })
    host.ensure(number)
    const off = host.subscribe(number, (next) => { setHover(null); setState({ host, number, entry: next }) })
    // Scrolled away: nothing stays queued for a page that is not shown.
    return () => { off(); host.release(number) }
  }, [host, number])

  const hasFields = Boolean(entry?.fields.length)
  const entryRef = useRef(entry)
  entryRef.current = entry

  useEffect(() => {
    if (!host || !hasFields) return undefined
    let frame = 0
    let last: { x: number; y: number } | null = null
    const clear = () => {
      last = null
      setHover((current) => current === null ? current : null)
    }
    const inside = (root: HTMLElement, x: number, y: number) => {
      const rect = root.getBoundingClientRect()
      return rect.width >= 1 && rect.height >= 1 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    }
    const resolve = () => {
      frame = 0
      const root = rootRef.current
      const fields = entryRef.current
      if (!root || !fields || !last || !inside(root, last.x, last.y)) { clear(); return }
      // Not through a toolbar, a dialog, a link or a text box that lies over the page.
      const top = document.elementFromPoint(last.x, last.y)
      const paper = root.closest('.unified-paper')
      if (!top || (paper && !paper.contains(top)) || top.closest(INTERACTIVE)) { clear(); return }
      const index = probeField(root, fields.fields, last.x, last.y)
      setHover((current) => (index < 0 ? null : index) === current ? current : index < 0 ? null : index)
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.buttons !== 0 || event.pressure > 0) { clear(); return }
      last = { x: event.clientX, y: event.clientY }
      if (!frame) frame = requestAnimationFrame(resolve)
    }
    const onDown = (event: PointerEvent) => {
      pressRef.current = { x: event.clientX, y: event.clientY, selection: window.getSelection()?.toString() ?? '' }
      clear()
    }
    const onClick = (event: MouseEvent) => {
      const current = contextRef.current
      const root = rootRef.current
      const fields = entryRef.current
      if (!current?.clickable || current.trackPointer || event.button !== 0 || event.detail > 1 || !root || !fields?.fields.length) return
      const target = event.target instanceof Element ? event.target : null
      const press = pressRef.current
      pressRef.current = null
      // Only a click on this page, and never one that belongs to a link, a button or a box.
      if (!target || !root.parentElement?.contains(target) || target.closest(INTERACTIVE)) return
      // A drag (panning, selecting text) that ends here is not a click on a field.
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6) return
      // Text selected by this very gesture (a double click, a drag) is not a click on a field; an older selection is.
      const selected = window.getSelection()?.toString() ?? ''
      if (selected && selected !== (press?.selection ?? '')) return
      if (!inside(root, event.clientX, event.clientY)) return
      const index = probeField(root, fields.fields, event.clientX, event.clientY)
      if (index < 0) return
      event.stopPropagation()
      setHover(null)
      current.onField({ field: fields.fields[index], page: { widthPt: fields.widthPt, heightPt: fields.heightPt } })
    }
    document.addEventListener('pointermove', onMove, { capture: true, passive: true })
    document.addEventListener('pointerdown', onDown, { capture: true, passive: true })
    document.addEventListener('click', onClick, { capture: true })
    window.addEventListener('blur', clear)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      document.removeEventListener('pointermove', onMove, { capture: true })
      document.removeEventListener('pointerdown', onDown, { capture: true })
      document.removeEventListener('click', onClick, { capture: true })
      window.removeEventListener('blur', clear)
      setHover(null)
    }
  }, [host, hasFields])

  // The text cursor over a field (the field elements cannot show it, they take no pointer).
  const hoverKind = hover !== null && entry ? entry.fields[hover]?.kind : undefined
  const clickable = Boolean(context?.clickable)
  useEffect(() => {
    const page = rootRef.current?.parentElement
    if (!page || !hoverKind || !clickable) return undefined
    const name = hoverKind === 'checkbox' ? 'is-form-hover-check' : 'is-form-hover'
    page.classList.add(name)
    return () => page.classList.remove(name)
  }, [hoverKind, clickable])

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

  return (
    <div
      ref={rootRef}
      className={`pdf-form-layer ${context.clickable ? 'is-clickable' : ''}`}
      data-pdf-form-layer={number}
      data-pdf-form-count={entry.fields.length}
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
