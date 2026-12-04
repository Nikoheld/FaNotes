import { useMemo, useRef, useState } from 'react'
import { FileUp, X } from 'lucide-react'
import { useModalFocus } from '../lib/useModalFocus'
import { PDF_INSERT_MAX_IMAGE_PAGES, formatPageRange, parsePageRange } from '../lib/pdfInsertCore'
import './insertPdf.css'

export type InsertPdfChoice = { pages: number[]; mode: 'pages' | 'images' }

type InsertPdfDialogProps = {
  name: string
  pageCount: number
  /** A PDF note takes the pages at the end of its own PDF; every other note keeps them as pages of the note. */
  target: 'note' | 'pdf-note'
  busy: boolean
  /** 0..1 while the pages are being stored. */
  progress: number | null
  error: string | null
  onConfirm: (choice: InsertPdfChoice) => void
  onCancel: () => void
}

/** The small dialog of "PDF einfügen": all pages or a range, as pages (default) or as pictures. */
export function InsertPdfDialog({ name, pageCount, target, busy, progress, error, onConfirm, onCancel }: InsertPdfDialogProps) {
  const dialogRef = useRef<HTMLElement>(null)
  const [scope, setScope] = useState<'all' | 'range'>('all')
  const [rangeText, setRangeText] = useState('')
  const [mode, setMode] = useState<'pages' | 'images'>('pages')
  useModalFocus(dialogRef, { onEscape: busy ? undefined : onCancel })

  const parsed = useMemo(() => parsePageRange(scope === 'all' ? '' : rangeText, pageCount), [pageCount, rangeText, scope])
  const pages = parsed.ok ? parsed.pages : []
  const imagesAllowed = target === 'note'
  const effectiveMode = imagesAllowed ? mode : 'pages'
  const tooManyImages = effectiveMode === 'images' && pages.length > PDF_INSERT_MAX_IMAGE_PAGES
  const problem = !parsed.ok
    ? parsed.reason === 'too-many'
      ? 'Höchstens 500 Seiten auf einmal. Wähle einen kleineren Bereich.'
      : parsed.reason === 'range'
        ? `Seitenzahlen von 1 bis ${pageCount} sind möglich.`
        : parsed.reason === 'empty'
          ? 'Gib mindestens eine Seite an.'
          : 'Bitte so schreiben: 1-3, 5, 8-'
    : tooManyImages
      ? 'Als Bilder höchstens 40 Seiten. Wähle „Als Seiten“ oder einen kleineren Bereich.'
      : null
  const canConfirm = !busy && !problem && pages.length > 0
  const summary = !parsed.ok ? ''
    : pageCount === 1 ? '1 von 1 Seite'
      : pages.length < pageCount ? `${pages.length} von ${pageCount} Seiten (${formatPageRange(pages)})` : `${pages.length} von ${pageCount} Seiten`

  return (
    <div className="modal-backdrop worksheet-import-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel() }}>
      <section
        ref={dialogRef}
        className="worksheet-import-dialog insert-pdf-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="insert-pdf-title"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && canConfirm && !(event.target instanceof HTMLButtonElement)) {
            event.preventDefault()
            onConfirm({ pages, mode: effectiveMode })
          }
        }}
      >
        <header>
          <div>
            <span><FileUp size={19} /></span>
            <div><small data-i18n-ignore>{name}</small><h2 id="insert-pdf-title">PDF einfügen</h2></div>
          </div>
          <button type="button" aria-label="Schließen" disabled={busy} onClick={onCancel}><X size={17} /></button>
        </header>
        <div className="insert-pdf-body">
          <p>
            {target === 'pdf-note'
              ? 'Die Seiten werden hinter der letzten Seite dieser PDF angehängt. Alle bisherigen Seiten, Handschrift, Textfelder und Markierungen bleiben genau, wo sie sind.'
              : 'Die Seiten werden Teil dieser Notiz. Du kannst mit dem Stift darauf schreiben, Textfelder setzen und eigene Handschrift löschen, ohne das PDF zu verändern.'}
          </p>
          <fieldset disabled={busy}>
            <legend>Seiten</legend>
            <label className="insert-pdf-choice">
              <input type="radio" name="insert-pdf-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
              <span><strong>Alle Seiten</strong><small>{pageCount === 1 ? '1 Seite' : `${pageCount} Seiten`}</small></span>
            </label>
            <label className="insert-pdf-choice">
              <input type="radio" name="insert-pdf-scope" checked={scope === 'range'} onChange={() => setScope('range')} />
              <span>
                <strong>Seitenbereich</strong>
                <input
                  className="insert-pdf-range"
                  type="text"
                  inputMode="numeric"
                  value={rangeText}
                  placeholder="z. B. 1-3, 5, 8-"
                  aria-label="Seitenbereich"
                  aria-invalid={scope === 'range' && !parsed.ok}
                  data-autofocus={scope === 'range' ? '' : undefined}
                  onFocus={() => setScope('range')}
                  onChange={(event) => { setRangeText(event.target.value); setScope('range') }}
                />
              </span>
            </label>
          </fieldset>
          {imagesAllowed && (
            <fieldset disabled={busy}>
              <legend>Einfügen als</legend>
              <label className="insert-pdf-choice">
                <input type="radio" name="insert-pdf-mode" checked={mode === 'pages'} onChange={() => setMode('pages')} />
                <span><strong>Als Seiten</strong><small>Gestochen scharf bei jedem Zoom, Text bleibt durchsuchbar.</small></span>
              </label>
              <label className="insert-pdf-choice">
                <input type="radio" name="insert-pdf-mode" checked={mode === 'images'} onChange={() => setMode('images')} />
                <span><strong>Als Bilder</strong><small>Jede Seite wird ein Bild der Notiz, höchstens 40 Seiten.</small></span>
              </label>
            </fieldset>
          )}
          {progress !== null && <div className="insert-pdf-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
          <div className={`insert-pdf-note ${error || problem ? 'is-error' : ''}`} role="status" aria-live="polite">{busy ? 'Seiten werden eingefügt …' : error || problem || summary}</div>
        </div>
        <footer>
          <small>PDF</small>
          <div className="insert-pdf-actions">
            <button type="button" className="secondary-button" disabled={busy} onClick={onCancel}>Abbrechen</button>
            <button type="button" className="primary-button" disabled={!canConfirm} onClick={() => onConfirm({ pages, mode: effectiveMode })}>Seiten einfügen</button>
          </div>
        </footer>
      </section>
    </div>
  )
}

export default InsertPdfDialog
