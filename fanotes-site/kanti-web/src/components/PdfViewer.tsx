// A PDF of the vault, drawn page by page with pdf.js. The worker is a file of this site (same origin), so the
// strict CSP (script-src and worker-src 'self') holds; the PDF's bytes never leave the page. Pages are drawn on the
// main thread: pdf.js's separate renderer worker stays off as long as `rendererSrc` is not set.
import { useEffect, useMemo, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { renderPdfInkPage } from '../lib/inkRender'
import type { InkDoc } from '../lib/famd'
import { pdfFrameViewRotation, pdfNoteInkLayout, resolvePdfInkFrame, type PdfInkFrame, type PdfInkPage, type PdfPageGeometry } from '../lib/pdfInk'
import { useKanti } from '../state'
import { IconButton } from './ui'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
/** Where the build puts what pdf.js fetches for some PDFs only (vite.config.ts). */
const PDFJS_FILES = `/assets/pdfjs-${pdfjs.version}/`

const PageCanvas = ({ document, number, zoom, width, frame, ink, box }: { document: PDFDocumentProxy; number: number; zoom: number; width: number; frame: PdfInkFrame; ink?: InkDoc | null; box?: PdfInkPage | null }) => {
  const { t } = useKanti()
  const [pictureMissing, setPictureMissing] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(number <= 2)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    const node = holder.current
    if (!node || typeof IntersectionObserver === 'undefined') { setNear(true); return undefined }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true) }, { rootMargin: '600px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!near || !canvas.current || width <= 0) return undefined
    let cancelled = false
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null
    void (async () => {
      const page = await document.getPage(number)
      // The page is drawn the way the note's ink frame shows it: without its own /Rotate in the legacy frame.
      const rotation = pdfFrameViewRotation(page, frame)
      const base = page.getViewport({ scale: 1, rotation })
      const scale = (width * zoom) / base.width
      const viewport = page.getViewport({ scale, rotation })
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const target = canvas.current
      if (cancelled || !target) return
      target.width = Math.floor(viewport.width * ratio)
      target.height = Math.floor(viewport.height * ratio)
      target.style.width = `${Math.floor(viewport.width)}px`
      target.style.height = `${Math.floor(viewport.height)}px`
      setSize({ width: viewport.width, height: viewport.height })
      const context = target.getContext('2d')
      if (!context) return
      task = page.render({ canvas: target, canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] })
      try { await task.promise } catch { return /* cancelled by a zoom change */ }
      // pdf.js draws the page without a picture it cannot decode, and keeps null in its place. (A picture used as a
      // stencil or inside the page's content leaves nothing: those stay unnoticed.)
      if (!cancelled) setPictureMissing([...page.objs, ...page.commonObjs].some(([id, data]) => data === null && String(id).includes('img_')))
      // The handwriting goes over the page canvas, at the same size and pixel ratio.
      const top = overlay.current
      if (cancelled || !top || !ink || !box) return
      top.width = target.width
      top.height = target.height
      top.style.width = target.style.width
      top.style.height = target.style.height
      renderPdfInkPage(top, ink, box)
    })()
    return () => { cancelled = true; task?.cancel() }
  }, [document, number, zoom, width, near, frame, ink, box])
  return (
    <div ref={holder} className="pdf-page" style={size ? { width: size.width, height: size.height, position: 'relative' } : { minHeight: 200, position: 'relative' }}>
      <canvas ref={canvas} role="img" aria-label={`${number}`} />
      {ink && box ? <canvas ref={overlay} aria-hidden="true" style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} /> : null}
      {pictureMissing ? <p className="pdf-page-note" role="status">{t.pdfPictureFailed}</p> : null}
    </div>
  )
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

/** [payload] is the note's `.famd` payload (ink, `pdfFrame`, text boxes): it decides the ink frame. */
export const PdfViewer = ({ bytes, ink, payload }: { bytes: Uint8Array; ink?: InkDoc | null; payload?: Record<string, unknown> | null }) => {
  const { t } = useKanti()
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState(false)
  const [geometry, setGeometry] = useState<PdfPageGeometry[] | null>(null)
  const frame = useMemo(() => resolvePdfInkFrame(payload), [payload])
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const area = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    // pdf.js takes ownership of the buffer it is given: pass a copy.
    // No WebAssembly: the site's CSP does not allow it, and pdf.js would only fail and report it.
    const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false, useWasm: false, wasmUrl: `${PDFJS_FILES}wasm/`, cMapUrl: `${PDFJS_FILES}cmaps/` })
    task.promise.then((loaded) => { if (live) setDocument(loaded) }, () => { if (live) setError(true) })
    return () => { live = false; void task.destroy() }
  }, [bytes])
  useEffect(() => {
    // Every page's unrotated size and own /Rotate, needed to place the desktop ink; only read when there is ink.
    setGeometry(null)
    if (!document || !ink) return undefined
    let live = true
    void (async () => {
      const out: PdfPageGeometry[] = []
      for (let number = 1; number <= document.numPages; number += 1) {
        const page = await document.getPage(number)
        const view = page.getViewport({ scale: 1, rotation: 0 })
        out.push({ width: view.width, height: view.height, rotate: page.rotate })
      }
      if (live) setGeometry(out)
    })().catch(() => { /* the PDF shows without ink */ })
    return () => { live = false }
  }, [document, ink])
  const layout = useMemo(() => (ink && geometry ? pdfNoteInkLayout({ ...(payload ?? {}), ink }, geometry) : null), [ink, geometry, payload])
  const boxes = layout?.boxes ?? []
  // Ink an older tablet build wrote sits on the pages as that build drew them: with their own /Rotate.
  const shownFrame: PdfInkFrame = layout?.layout === 'legacy-tablet' ? 'page' : frame
  useEffect(() => {
    const node = area.current
    if (!node) return undefined
    const measure = () => setWidth(Math.max(240, node.clientWidth - 24))
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    return () => observer?.disconnect()
  }, [])
  const step = (direction: 1 | -1) => setZoom((current) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.findIndex((value) => value >= current - 0.001) + direction))] ?? current)
  return (
    <div className="pdf-viewer">
      <div className="pdf-tools" role="group" aria-label="Zoom">
        <IconButton icon="down" label={t.zoomOut} onClick={() => step(-1)} />
        <button type="button" className="nav-today" onClick={() => setZoom(1)} aria-label={t.zoomFit}>{Math.round(zoom * 100)}%</button>
        <IconButton icon="up" label={t.zoomIn} onClick={() => step(1)} />
        {document ? <span className="muted small">{t.pageCount(document.numPages)}</span> : null}
      </div>
      <div className="pdf-pages" ref={area}>
        {error ? <p className="field-error">{t.pdfFailed}</p> : !document ? <span className="spinner" aria-hidden="true" /> : Array.from({ length: document.numPages }, (_, index) => <PageCanvas key={index} document={document} number={index + 1} zoom={zoom} width={width} frame={shownFrame} ink={ink} box={boxes[index] ?? null} />)}
      </div>
    </div>
  )
}
