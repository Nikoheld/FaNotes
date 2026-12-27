import { readableError } from '../lib/fileErrors'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Copy, FilePlus2, LoaderCircle, RotateCcw, RotateCw, Trash2, Undo2, X } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { enqueuePdfRender, renderLivePdfPage, loadVaultPdfBytes } from '../lib/pdfDocument'
import { buildPdfFromEntries, insertAfter, moveEntry, rotateEntry, type BlankPageStyle, type OrganizerEntry } from '../lib/pdfPageOrder'
import { keyOf } from '../lib/shortcutGuards'
import { useModalFocus } from '../lib/useModalFocus'

const TILE_WIDTH = 110

function PageTile({ pdf, number, rot, blank }: { pdf: PDFDocumentProxy; number: number; rot: number; blank?: BlankPageStyle }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  // Only tiles near the visible part of the grid hold a bitmap: 2000 pages at once cost about 550 MB.
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const host = hostRef.current
    if (!host || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setNear(entry.isIntersecting)
    }, { rootMargin: '800px 0px' })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const canvas = canvasRef.current
    if (number === 0) return undefined
    if (!near) {
      if (canvas) { canvas.width = 0; canvas.height = 0 }
      return undefined
    }
    let alive = true
    const closing = new AbortController()
    void enqueuePdfRender(async () => {
      if (!alive || !canvasRef.current) return
      const page = await pdf.getPage(number)
      try {
        const rotation = (page.rotate + rot) % 360
        const base = page.getViewport({ scale: 1, rotation })
        const viewport = page.getViewport({ scale: (TILE_WIDTH * 2) / Math.max(1, base.width), rotation })
        const canvas = canvasRef.current
        if (!alive || !canvas) return
        canvas.width = Math.round(viewport.width)
        canvas.height = Math.round(viewport.height)
        const context = canvas.getContext('2d', { alpha: false })
        if (!context) return
        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        await renderLivePdfPage(page, { canvas, canvasContext: context, viewport, intent: 'display' }, closing.signal).promise
      } finally {
        page.cleanup()
      }
    }, 'thumbnail', { signal: closing.signal }).catch(() => undefined)
    return () => { alive = false; closing.abort() }
  }, [near, number, pdf, rot])
  // The host keeps a page-shaped box while the bitmap is released, so the grid does not jump.
  if (number === 0) {
    return <div ref={hostRef} className={`pdf-organizer__blank is-${blank ?? 'plain'}`} style={{ width: TILE_WIDTH, height: Math.round(TILE_WIDTH * 1.41) }} />
  }
  return <div ref={hostRef} style={{ width: TILE_WIDTH, minHeight: Math.round(TILE_WIDTH * 1.41) }}><canvas ref={canvasRef} style={{ width: TILE_WIDTH, display: 'block' }} /></div>
}

/**
 * Delete and rearrange the pages of a PDF note. The result is saved as a new
 * PDF note; the original (and its ink) stays untouched.
 */
export function PdfPageOrganizer({
  pdf,
  path,
  title,
  currentPage = 1,
  onClose,
  onCreated,
}: {
  pdf: PDFDocumentProxy
  path: string
  title: string
  currentPage?: number
  onClose: () => void
  onCreated: (relativePath: string) => void
}) {
  const initial = useMemo<OrganizerEntry[]>(() => Array.from({ length: pdf.numPages }, (_, index) => ({ id: index + 1, src: index + 1, rot: 0 })), [pdf])
  // Entries and their undo history live in one state so the updaters stay pure (StrictMode runs them twice).
  const [doc, setDoc] = useState<{ entries: OrganizerEntry[]; history: OrganizerEntry[][] }>({ entries: initial, history: [] })
  const { entries, history } = doc
  const nextId = useRef(pdf.numPages + 1)
  const [blankStyle, setBlankStyle] = useState<BlankPageStyle>('plain')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const changed = entries.length !== initial.length || entries.some((entry, index) => entry.src !== initial[index].src || entry.rot !== 0)
  // Every edit goes through here so Ctrl+Z can step back (deleting a page by mistake is the common case).
  const edit = useCallback((change: (current: OrganizerEntry[]) => OrganizerEntry[]) => {
    setDoc((current) => {
      const next = change(current.entries)
      return next === current.entries ? current : { entries: next, history: [...current.history.slice(-49), current.entries] }
    })
  }, [])
  const undo = useCallback(() => {
    setDoc((current) => (current.history.length ? { entries: current.history[current.history.length - 1], history: current.history.slice(0, -1) } : current))
  }, [])
  const resetAll = () => setDoc((current) => ({ entries: initial, history: [...current.history, current.entries] }))

  // Closing with unsaved page edits asks first; the arrangement is not stored anywhere else.
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const dialogRef = useRef<HTMLElement>(null)
  const requestClose = () => {
    if (busy) return
    if (changed) setConfirmDiscard(true)
    else onClose()
  }
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (confirmDiscard) keepEditingRef.current?.focus() }, [confirmDiscard])
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose
  useModalFocus(dialogRef, { onEscape: () => { if (confirmDiscard) setConfirmDiscard(false); else requestCloseRef.current() } })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (busy) return
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && keyOf(event).toLowerCase() === 'z') { event.preventDefault(); undo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, undo])

  // Open on the page the user was reading.
  useEffect(() => {
    gridRef.current?.querySelector<HTMLElement>(`[data-organizer-page="${currentPage}"]`)?.scrollIntoView({ block: 'center' })
  }, [currentPage])

  const save = async () => {
    const create = window.fanotes.createPdfNoteFromBytes
    if (!create || !entries.length) return
    setBusy(true)
    setError('')
    try {
      const bytes = await buildPdfFromEntries(await loadVaultPdfBytes(path), entries)
      const slash = path.lastIndexOf('/')
      const base = path.slice(slash + 1).replace(/\.pdf$/iu, '')
      const result = await create({ bytes, name: `${base} (bearbeitet).pdf`, parentPath: slash > 0 ? path.slice(0, slash) : '' })
      onCreated(result.relativePath)
    } catch (caught) {
      setError(readableError(caught, 'Die Seiten konnten nicht gespeichert werden.'))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop confirm-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) requestClose() }}>
      <section ref={dialogRef} className="confirm-dialog pdf-organizer" role="dialog" aria-modal="true" aria-label="Seiten verwalten" onPointerDown={(event) => event.stopPropagation()}>
        <header className="confirm-dialog-header">
          <div>
            <p className="eyebrow">PDF</p>
            <h3 data-i18n-ignore>{title}</h3>
          </div>
          <button type="button" className="icon-button pdf-organizer__close" aria-label="Schließen" disabled={busy} onClick={requestClose}><X size={16} /></button>
        </header>
        <p className="pdf-organizer__hint">Seiten löschen, duplizieren, drehen, leere Seiten einfügen oder per Ziehen bzw. Pfeil neu anordnen. Das Ergebnis wird als neue PDF-Notiz gespeichert; das Original bleibt unverändert. Handschrift, Markierungen und Textfelder bleiben im Original und kommen nicht mit.</p>
        <div className="pdf-organizer__grid" ref={gridRef}>
          {entries.map((entry, index) => (
            <div
              key={entry.id}
              data-organizer-page={entry.src === 0 ? undefined : entry.src}
              className={`pdf-organizer__tile ${dragIndex === index ? 'is-dragging' : ''}`}
              draggable={!busy}
              onDragStart={() => setDragIndex(index)}
              onDragEnd={() => setDragIndex(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault()
                if (dragIndex !== null) { const from = dragIndex; edit((current) => moveEntry(current, from, index)) }
                setDragIndex(null)
              }}
            >
              <PageTile pdf={pdf} number={entry.src} rot={entry.rot} blank={entry.blank} />
              <small>{index + 1}{entry.src === 0 ? ' (leer)' : entry.src !== index + 1 ? ` (alt ${entry.src})` : ''}</small>
              <span className="pdf-organizer__actions">
                <button type="button" title="Nach vorn" aria-label="Nach vorn" disabled={busy || index === 0} onClick={() => edit((current) => moveEntry(current, index, index - 1))}><ArrowLeft size={13} /></button>
                <button type="button" title="Drehen" aria-label="Seite drehen" disabled={busy} onClick={() => edit((current) => rotateEntry(current, index, 90))}><RotateCw size={13} /></button>
                <button type="button" title="Seite duplizieren" aria-label="Seite duplizieren" disabled={busy || entry.src === 0} onClick={() => edit((current) => insertAfter(current, index, { ...entry, id: nextId.current++ }))}><Copy size={13} /></button>
                <button type="button" title="Leere Seite danach einfügen" aria-label="Leere Seite danach einfügen" disabled={busy} onClick={() => edit((current) => insertAfter(current, index, { id: nextId.current++, src: 0, rot: 0, blank: blankStyle }))}><FilePlus2 size={13} /></button>
                <button type="button" title="Seite löschen" aria-label="Seite löschen" disabled={busy || entries.length <= 1} onClick={() => edit((current) => current.filter((_, at) => at !== index))}><Trash2 size={13} /></button>
                <button type="button" title="Nach hinten" aria-label="Nach hinten" disabled={busy || index === entries.length - 1} onClick={() => edit((current) => moveEntry(current, index, index + 1))}><ArrowRight size={13} /></button>
              </span>
            </div>
          ))}
        </div>
        {error ? <p className="pdf-organizer__error" role="alert">{error}</p> : null}
        {confirmDiscard ? (
          <div className="pdf-organizer__discard" role="alertdialog" aria-labelledby="pdf-organizer-discard">
            <span id="pdf-organizer-discard">Änderungen an den Seiten verwerfen?</span>
            <button ref={keepEditingRef} type="button" className="secondary-button" onClick={() => setConfirmDiscard(false)}>Weiter bearbeiten</button>
            <button type="button" className="danger-button" onClick={onClose}>Verwerfen</button>
          </div>
        ) : null}
        <footer className="pdf-organizer__footer">
          <button type="button" className="secondary-button" disabled={busy || !history.length} title="Rückgängig (Strg+Z)" onClick={undo}><Undo2 size={14} /> Rückgängig</button>
          <button type="button" className="secondary-button" disabled={busy || !changed} onClick={resetAll}><RotateCcw size={14} /> Zurücksetzen</button>
          <label className="pdf-organizer__blank-style">
            <span>Leere Seite</span>
            <select value={blankStyle} aria-label="Muster neuer leerer Seiten" onChange={(event) => setBlankStyle(event.target.value as BlankPageStyle)}>
              <option value="plain">Leer</option>
              <option value="lined">Liniert</option>
              <option value="grid">Kariert</option>
            </select>
          </label>
          <span className="pdf-organizer__count">{`${entries.length} ${entries.length === 1 ? 'Seite' : 'Seiten'}`}</span>
          <button type="button" className="primary-button" disabled={busy || !changed} onClick={() => void save()}>
            {busy ? <LoaderCircle className="spin" size={14} /> : null} Als neue PDF-Notiz speichern
          </button>
        </footer>
      </section>
    </div>
  )
}
