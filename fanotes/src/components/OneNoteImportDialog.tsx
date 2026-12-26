import { readableError } from '../lib/fileErrors'
import { DialogFrame } from './DialogFrame'
import { uiFormat, uiText } from '../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, FolderPlus, ImageIcon, LoaderCircle, NotebookTabs, PenLine } from 'lucide-react'
import type { OneNoteImportProgress, OneNoteImportResult, OneNoteScan } from '../types'

type Stage = 'opening' | 'pick' | 'importing' | 'done' | 'error'

type Props = {
  /** Vault-relative folders the notes can go into. */
  folders: string[]
  onClose: () => void
  /** Called once after pages were written, so the app can refresh the tree and open the first note. */
  onImported: (result: OneNoteImportResult) => void
}

const ROOT = ''
const NEW_FOLDER = '\u0000new'

const safeFolderName = (value: string) => value
  .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, ' ')
  .replace(/\s+/gu, ' ')
  .replace(/[. ]+$/u, '')
  .trim()
  .slice(0, 120)


/** "Handschrift: 12 Striche auf 2 Seiten als .famd übernommen." with the four singular and plural forms as catalog keys. */
const inkSavedText = (strokes: number, pages: number) => {
  if (strokes === 1) {
    return pages === 1
      ? uiText('Handschrift: 1 Strich auf 1 Seite übernommen.', 'Handwriting: 1 stroke on 1 page imported.')
      : uiFormat('Handschrift: 1 Strich auf {p2} Seiten übernommen.', 'Handwriting: 1 stroke on {p2} pages imported.', { p2: pages })
  }
  return pages === 1
    ? uiFormat('Handschrift: {p1} Striche auf 1 Seite übernommen.', 'Handwriting: {p1} strokes on 1 page imported.', { p1: strokes })
    : uiFormat('Handschrift: {p1} Striche auf {p2} Seiten übernommen.', 'Handwriting: {p1} strokes on {p2} pages imported.', { p1: strokes, p2: pages })
}

export function OneNoteImportDialog({ folders, onClose, onImported }: Props) {
  const [stage, setStage] = useState<Stage>('opening')
  const [scan, setScan] = useState<OneNoteScan | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [folder, setFolder] = useState(ROOT)
  const [newFolderName, setNewFolderName] = useState('OneNote')
  const [sectionFolders, setSectionFolders] = useState(true)
  const [progress, setProgress] = useState<OneNoteImportProgress | null>(null)
  const [result, setResult] = useState<OneNoteImportResult | null>(null)
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const sessionRef = useRef<string | null>(null)
  const closedRef = useRef(false)
  const stageRef = useRef<Stage>('opening')
  stageRef.current = stage

  const closeSession = useCallback(() => {
    const id = sessionRef.current
    sessionRef.current = null
    if (id) void window.fanotes.closeOneNote(id).catch(() => undefined)
  }, [])

  const close = useCallback(() => {
    closedRef.current = true
    closeSession()
    onClose()
  }, [closeSession, onClose])

  useEffect(() => {
    let live = true
    void window.fanotes.importOneNote().then((value) => {
      if (!live || closedRef.current) {
        if (value) void window.fanotes.closeOneNote(value.sessionId).catch(() => undefined)
        return
      }
      if (!value) { close(); return }
      sessionRef.current = value.sessionId
      setScan(value)
      // Pages imported earlier start unchecked: importing again would only skip them.
      setSelected(new Set(value.sections.flatMap((section) => section.pages.filter((page) => !page.alreadyImported).map((page) => page.id))))
      setStage('pick')
    }).catch((reason) => {
      if (!live) return
      setError(readableError(reason, 'Das OneNote-Notizbuch konnte nicht gelesen werden.'))
      setStage('error')
    })
    return () => { live = false }
    // The file dialog opens exactly once per mounted dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => window.fanotes.onOneNoteProgress((value) => setProgress(value)), [])
  useEffect(() => () => { closeSession() }, [closeSession])

  const toggle = (ids: string[], on: boolean) => setSelected((current) => {
    const next = new Set(current)
    for (const id of ids) { if (on) next.add(id); else next.delete(id) }
    return next
  })
  const allIds = useMemo(() => scan?.sections.flatMap((section) => section.pages.map((page) => page.id)) ?? [], [scan])

  const destination = useMemo(() => {
    if (folder !== NEW_FOLDER) return folder
    return newFolderName.split('/').map(safeFolderName).filter((segment) => segment && segment !== '.' && segment !== '..').join('/')
  }, [folder, newFolderName])
  const destinationInvalid = folder === NEW_FOLDER && !destination

  const start = async () => {
    if (!scan || !selected.size || destinationInvalid) return
    setStage('importing')
    setProgress({ done: 0, total: selected.size, title: '', status: 'working' })
    setCancelling(false)
    try {
      const outcome = await window.fanotes.importOneNotePages({ sessionId: scan.sessionId, pageIds: allIds.filter((id) => selected.has(id)), destination, sectionFolders })
      setResult(outcome)
      setStage('done')
      if (outcome.imported.length) onImported(outcome)
    } catch (reason) {
      setError(readableError(reason, 'Der OneNote-Import ist fehlgeschlagen.'))
      setStage('error')
    }
  }

  const cancel = () => {
    if (!scan) return
    setCancelling(true)
    void window.fanotes.cancelOneNoteImport(scan.sessionId).catch(() => undefined)
  }

  const folderOptions = useMemo(() => [...new Set(folders)].sort((left, right) => left.localeCompare(right, 'de', { numeric: true })), [folders])

  const target = <small className="onenote-dialog-target">{destination ? <>Ziel: <span data-i18n-ignore="">{destination}</span></> : 'Ziel: oberste Ebene des Vaults'}</small>
  const footer = stage === 'pick' && scan ? (
    <>
      {target}
      <button type="button" className="secondary-button" onClick={close}>Abbrechen</button>
      <button type="button" className="primary-button" disabled={!selected.size || destinationInvalid} onClick={() => void start()}>Importieren ({selected.size})</button>
    </>
  ) : stage === 'importing' ? (
    <>
      <small className="onenote-dialog-target">Bereits geschriebene Seiten bleiben erhalten.</small>
      <button type="button" className="secondary-button" disabled={cancelling} onClick={cancel}>Abbrechen</button>
    </>
  ) : stage === 'done' && result ? (
    <>
      {target}
      <button type="button" className="primary-button" onClick={close}>Fertig</button>
    </>
  ) : stage === 'error' ? <button type="button" className="primary-button" onClick={close}>Schließen</button> : undefined

  return (
    <DialogFrame
      icon={<NotebookTabs size={18} />}
      eyebrow="Microsoft OneNote"
      title={scan ? scan.notebookName : 'Notizbuch importieren'}
      dynamicTitle={Boolean(scan)}
      titleId="onenote-import-title"
      className="onenote-dialog"
      locked={stage === 'importing'}
      onClose={close}
      footer={footer}
    >
        {stage === 'opening' && <div className="onenote-dialog-state"><LoaderCircle className="spin" size={22} /><strong>Notizbuch wird gelesen …</strong><small>Wähle zuerst die Datei. Große Notizbücher brauchen einen Moment.</small></div>}

        {stage === 'error' && <div className="onenote-dialog-state is-error" role="alert"><AlertTriangle size={22} /><strong>Das hat nicht geklappt</strong><small>{error}</small></div>}

        {stage === 'pick' && scan && <>
          <div className="onenote-dialog-body">
            <div className="onenote-dialog-toolbar">
              <span><b>{selected.size}</b> / <span>{scan.pageCount === 1 ? '1 Seite ausgewählt' : `${scan.pageCount} Seiten ausgewählt`}</span></span>
              <button type="button" className="secondary-button" onClick={() => toggle(allIds, true)}>Alle</button>
              <button type="button" className="secondary-button" onClick={() => setSelected(new Set())}>Keine</button>
            </div>
            <div className="onenote-dialog-tree" role="tree" aria-label="Abschnitte und Seiten">
              {scan.sections.map((section) => {
                const key = section.path.join('/')
                const ids = section.pages.map((page) => page.id)
                const count = ids.filter((id) => selected.has(id)).length
                const open = !collapsed.has(key)
                return (
                  <div key={key || 'root'} className="onenote-dialog-section" role="group">
                    <div className="onenote-dialog-section-head">
                      <button type="button" className="icon-button" aria-label={open ? 'Abschnitt einklappen' : 'Abschnitt ausklappen'} aria-expanded={open} onClick={() => setCollapsed((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })}>
                        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>
                      <label>
                        <input type="checkbox" checked={count === ids.length} ref={(input) => { if (input) input.indeterminate = count > 0 && count < ids.length }} onChange={(event) => toggle(ids, event.target.checked)} />
                        <strong data-i18n-ignore>{section.name}</strong>
                        <small>{count}/{ids.length}</small>
                      </label>
                      <button type="button" className="onenote-dialog-link" onClick={() => toggle(ids, true)}>Alle</button>
                      <button type="button" className="onenote-dialog-link" onClick={() => toggle(ids, false)}>Keine</button>
                    </div>
                    {open && section.pages.map((page) => (
                      <label key={page.id} className={`onenote-dialog-page${page.alreadyImported ? ' is-imported' : ''}`} style={{ paddingLeft: 46 + page.depth * 16 }} role="treeitem" aria-selected={selected.has(page.id)}>
                        <input type="checkbox" checked={selected.has(page.id)} onChange={(event) => toggle([page.id], event.target.checked)} />
                        <span className="onenote-dialog-page-title" data-i18n-ignore>{page.title}</span>
                        {page.hasInk && <em title="Enthält Handschrift"><PenLine size={12} />Handschrift</em>}
                        {page.imageCount > 0 && <em title="Enthält Bilder"><ImageIcon size={12} />{page.imageCount}</em>}
                        {page.alreadyImported && <em className="is-done"><Check size={12} />Bereits importiert</em>}
                      </label>
                    ))}
                  </div>
                )
              })}
            </div>
            {scan.inkPageCount === 0 && <p className="onenote-dialog-note">Diese Datei enthält keine Handschrift.</p>}
            {scan.warnings.map((warning) => <p key={warning} className="onenote-dialog-note">{warning}</p>)}
            <div className="onenote-dialog-destination">
              <label>
                <span>Zielordner</span>
                <select value={folder} onChange={(event) => setFolder(event.target.value)}>
                  <option value={ROOT}>Vault (oberste Ebene)</option>
                  {folderOptions.map((entry) => <option key={entry} value={entry} data-i18n-ignore>{entry}</option>)}
                  <option value={NEW_FOLDER}>Neuer Ordner …</option>
                </select>
              </label>
              {folder === NEW_FOLDER && <label>
                <span><FolderPlus size={12} /> Name oder Pfad des neuen Ordners</span>
                <input type="text" value={newFolderName} maxLength={120} onChange={(event) => setNewFolderName(event.target.value)} aria-invalid={destinationInvalid} />
              </label>}
              <label className="onenote-dialog-check">
                <input type="checkbox" checked={sectionFolders} onChange={(event) => setSectionFolders(event.target.checked)} />
                <span>Abschnitte als Unterordner anlegen</span>
              </label>
            </div>
          </div>
        </>}

        {stage === 'importing' && <>
          <div className="onenote-dialog-state" role="status" aria-live="polite">
            <LoaderCircle className="spin" size={22} />
            <strong>{cancelling ? 'Wird abgebrochen …' : 'Seiten werden importiert …'}</strong>
            <div className="onenote-dialog-progress" aria-hidden><i style={{ width: `${progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} /></div>
            <small data-i18n-ignore>{progress ? `${progress.done} ${uiText('von', 'of')} ${progress.total}${progress.title && progress.status === 'working' ? ` · ${progress.title}` : ''}` : ''}</small>
          </div>
        </>}

        {stage === 'done' && result && <>
          <div className="onenote-dialog-body onenote-dialog-summary" role="status">
            <div className="onenote-dialog-counts">
              <div><b>{result.imported.length}</b><small>importiert</small></div>
              <div><b>{result.skipped.length}</b><small>übersprungen</small></div>
              <div className={result.failed.length ? 'is-bad' : ''}><b>{result.failed.length}</b><small>fehlgeschlagen</small></div>
            </div>
            {result.cancelled && <p className="onenote-dialog-note">Der Import wurde abgebrochen. Die bis dahin geschriebenen Seiten sind im Vault.</p>}
            <p className="onenote-dialog-note" data-i18n-ignore>
              {result.inkPages
                ? inkSavedText(result.strokeCount, result.inkPages)
                : scan && scan.inkPageCount === 0 ? uiText('Diese Datei enthält keine Handschrift-Daten.', 'This file contains no handwriting data.') : uiText('In den gewählten Seiten wurde keine Handschrift gefunden.', 'No handwriting was found in the selected pages.')}
              {result.layoutPages ? ` ${result.layoutPages === 1 ? uiText('1 Seite mit Handschrift behält das OneNote-Layout.', '1 page with handwriting keeps the OneNote layout.') : uiFormat('{p1} Seiten mit Handschrift behalten das OneNote-Layout.', '{p1} pages with handwriting keep the OneNote layout.', { p1: result.layoutPages })}` : ''}{result.imageCount ? ` ${uiFormat('Bilder: {p1}.', 'Images: {p1}.', { p1: result.imageCount })}` : ''}
            </p>
            {result.skipped.length > 0 && <details><summary>{result.skipped.length === 1 ? '1 bereits importierte Seite übersprungen' : `${result.skipped.length} bereits importierte Seiten übersprungen`}</summary><ul>{result.skipped.map((item) => <li key={item.id} data-i18n-ignore>{item.title}</li>)}</ul></details>}
            {result.failed.length > 0 && <div className="onenote-dialog-errors" role="alert"><strong>Fehler pro Seite</strong><ul>{result.failed.map((item) => <li key={item.id}><b data-i18n-ignore>{item.title}</b>: {item.error}</li>)}</ul></div>}
            {result.warnings.length > 0 && <details><summary>{result.warnings.length === 1 ? '1 Hinweis' : `${result.warnings.length} Hinweise`}</summary><ul>{result.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></details>}
          </div>
        </>}

    </DialogFrame>
  )
}
