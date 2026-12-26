import { useId, useMemo, useRef, useState } from 'react'
import { FileInput, FileText } from 'lucide-react'
import { DialogFrame } from './DialogFrame'
import { uiText, uiFormat } from '../i18n'
import type { InsertPosition } from '../lib/noteInsert/run'
import './organise.css'
import './insertNote.css'

export type InsertNoteChoice = { path: string; title: string; folder: string }

type InsertNoteDialogProps = {
  /** The open note's title. */
  title: string
  /** A `.fanote` file dropped on the page: insert it or open it. Null: pick a note. */
  dropped: string | null
  notes: readonly InsertNoteChoice[]
  openPath: string
  /** Page the PDF note shows now; null for every other note, where the part always goes below the content. */
  page: number | null
  busy: boolean
  progress: number
  error: string | null
  onInsert: (notePath: string | null, position: InsertPosition) => void
  onPickFile: (position: InsertPosition) => void
  onOpenFile: () => void
  onCancel: () => void
}

const SHOWN = 200
const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase()

/** "Notiz einfügen": a searchable list of the vault's notes, or a .fanote file from anywhere. */
export function InsertNoteDialog({ title, dropped, notes, openPath, page, busy, progress, error, onInsert, onPickFile, onOpenFile, onCancel }: InsertNoteDialogProps) {
  const titleId = useId()
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [position, setPosition] = useState<InsertPosition>('end')
  const listRef = useRef<HTMLUListElement>(null)
  const found = useMemo(() => {
    const words = fold(query).split(/\s+/u).filter(Boolean)
    return words.length ? notes.filter((note) => { const text = fold(note.path); return words.every((word) => text.includes(word)) }) : notes
  }, [notes, query])
  const shown = found.slice(0, SHOWN)
  const index = Math.min(cursor, Math.max(0, shown.length - 1))
  const picked = shown[index]
  const move = (delta: number) => {
    setCursor(Math.max(0, Math.min(shown.length - 1, index + delta)))
    window.requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
  }
  const insert = () => {
    if (busy) return
    if (dropped !== null) onInsert(null, position)
    else if (picked) onInsert(picked.path, position)
  }
  return (
    <DialogFrame
      icon={<FileInput size={18} />}
      eyebrow="Notiz einfügen"
      title={title}
      dynamicTitle
      titleId={titleId}
      onClose={onCancel}
      size="sm"
      className="move-to-dialog insert-note-dialog"
      footer={<>
        {dropped === null && <button type="button" className="secondary-button insert-note-file" disabled={busy} onClick={() => onPickFile(position)}>Aus Datei …</button>}
        <button type="button" className="secondary-button" onClick={onCancel}>Abbrechen</button>
        {dropped !== null && <button type="button" className="secondary-button" disabled={busy} onClick={onOpenFile}>Als Notiz öffnen</button>}
        <button type="button" className="primary-button" disabled={busy || (dropped === null && !picked)} data-autofocus={dropped !== null ? '' : undefined} onClick={insert}>Hier einfügen</button>
      </>}
    >
      {dropped !== null
        ? <p className="insert-note-text"><strong data-i18n-ignore="">{dropped}</strong></p>
        : <>
            <input
              className="move-to-dialog__search"
              type="search"
              autoFocus
              data-autofocus=""
              disabled={busy}
              value={query}
              placeholder={uiText('Notiz suchen …', 'Search notes …')}
              aria-label={uiText('Notiz suchen …', 'Search notes …')}
              aria-controls={`${titleId}-list`}
              onChange={(event) => { setQuery(event.target.value); setCursor(0) }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
                else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
                // A held Enter that opened the dialog must not also insert the first note.
                else if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) insert() }
              }}
            />
            <ul className="move-to-dialog__list" id={`${titleId}-list`} role="listbox" aria-label={uiText('Notizen', 'Notes')} ref={listRef}>
              {shown.map((note, at) => (
                <li key={note.path} role="option" aria-selected={at === index} className={at === index ? 'is-active' : ''} data-i18n-ignore-attrs="title" title={note.path} onClick={() => setCursor(at)} onDoubleClick={() => { if (!busy) onInsert(note.path, position) }}>
                  <FileText size={14} aria-hidden="true" />
                  <span className="move-to-dialog__name" data-i18n-ignore="">{note.title}</span>
                  <small data-i18n-ignore={note.path === openPath ? undefined : ''}>{note.path === openPath ? uiText('diese Notiz', 'this note') : note.folder}</small>
                </li>
              ))}
              {!shown.length && <li className="move-to-dialog__empty">{uiText('Keine Notiz gefunden.', 'No note found.')}</li>}
            </ul>
          </>}
      {page !== null && (
        <fieldset className="insert-note-position" disabled={busy} aria-label={uiText('Wohin', 'Where')}>
          <label><input type="radio" name={`${titleId}-position`} checked={position === 'end'} onChange={() => setPosition('end')} />{uiText('Nach der letzten Seite', 'After the last page')}</label>
          <label><input type="radio" name={`${titleId}-position`} checked={position === 'current'} onChange={() => setPosition('current')} />{uiFormat('Nach Seite {p1}', 'After page {p1}', { p1: page })}</label>
        </fieldset>
      )}
      {busy && <div className="insert-note-progress" role="progressbar" aria-label={uiText('Notiz wird eingefügt …', 'Inserting note …')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
      <p className={`insert-note-status ${error && !busy ? 'is-error' : ''}`} role="status" aria-live="polite">
        {busy ? uiText('Notiz wird eingefügt …', 'Inserting note …')
          : error ?? (page === null ? uiText('Kommt unter den bisherigen Inhalt. Die andere Notiz bleibt unverändert.', 'Goes below the existing content. The other note stays unchanged.') : uiText('Die andere Notiz bleibt unverändert.', 'The other note stays unchanged.'))}
      </p>
    </DialogFrame>
  )
}

export default InsertNoteDialog
