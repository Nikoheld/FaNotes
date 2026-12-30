import { readableError } from '../lib/fileErrors'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Archive, ChevronLeft, FilePlus2, LoaderCircle, RotateCcw, Save, Search, Trash2 } from 'lucide-react'
import { DialogFrame } from './DialogFrame'
import type { OtherNoteHistory } from '../types'
import { getUiDateLocale, getUiLocale, uiText, uiFormat } from '../i18n'
import { companionNotePath, inkHasMarks, isPdfNotePath, parseFamd, stripFamdPayload } from '../lib/famd'
import { diffNoteLines } from '../lib/markdownDiff'
import { NOTE_BACKUP_BEFORE_RESTORE_LABEL, type NoteBackupSnapshot, type NoteBackupSummary } from '../lib/noteBackup'
import {
  backupCopyName,
  filterNotes,
  filterTimeline,
  formatEntrySize,
  groupByDay,
  mergeTimeline,
  noteFolderOf,
  noteTitleOf,
  sameNoteText,
  isBackupNotePath,
  summarizeDiff,
  summarizeNotes,
  type NoteRow,
  type TimelineEntry,
  type TimelineFilter,
  type VersionListing,
} from '../lib/backupBrowser'

export type BackupBrowserProps = {
  /** Every note path of the vault (the same flat list the statistics use). */
  notePaths: string[]
  /** The note open in the editor: pinned on top and the only one that can be backed up from here. */
  activePath: string | null
  initialFilter?: TimelineFilter
  onClose: () => void
  /** The note as it is right now (live editor text for the open note). */
  readCurrent: (path: string) => Promise<string>
  /** Back up the open note. Throws a readable error on failure. */
  onSnapshotActive: () => Promise<void>
  /** Restore one entry; the current text is backed up first. Throws a readable error on failure. */
  /** `shown` is the text the dialog compared against (what the user saw as "current"). */
  onRestore: (path: string, kind: 'backup' | 'version', id: string, shown: string | null) => Promise<void>
  onDeleteBackup: (path: string, id: string) => Promise<void>
  /** The note is shared with somebody who accepted: restoring a version of it changes it for them too. */
  isShared: (path: string) => boolean
  /** Save the text as a new note next to `path`. Throws a readable error on failure. */
  onCopyAsNote: (path: string, name: string, content: string) => Promise<void>
  /** A kept version as a new note with everything it held (desktop). */
  onCopyVersion?: (path: string, id: string, createdAt: string) => Promise<void>
}

type Pane = 'notes' | 'timeline' | 'preview'
type PreviewTab = 'preview' | 'diff'
type Confirm = 'restore' | 'delete' | null
type Preview = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; content: string; ink: boolean; copyOnly?: boolean; parts?: boolean }

const CONCURRENCY = 6
const historyPathFor = (path: string) => (isPdfNotePath(path) ? companionNotePath(path, '.famd') : path)
/** The automatic safety backup carries a German label in the data; show it in the UI language. */
const labelText = (label: string) => (label === NOTE_BACKUP_BEFORE_RESTORE_LABEL ? uiText(label, 'Before restore') : label)
const message = (error: unknown, fallback: string) => readableError(error, fallback)

const formatClock = (value: string) => {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString(getUiDateLocale(), { hour: '2-digit', minute: '2-digit' }) : ''
}

const formatFull = (value: string) => {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString(getUiDateLocale(), { dateStyle: 'full', timeStyle: 'short' }) : value
}

const relativeLatest = (value: string, now = new Date()) => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000)
  if (days <= 0) return uiText('zuletzt heute', 'last today')
  if (days === 1) return uiText('zuletzt gestern', 'last yesterday')
  return uiFormat('zuletzt {p1}', 'last {p1}', { p1: date.toLocaleDateString(getUiDateLocale(), { dateStyle: 'medium' }) })
}

const summaryOf = (path: string, backups: NoteBackupSnapshot[]): NoteBackupSummary | null => (
  backups.length
    ? { notePath: path, entries: backups.map((item) => ({ id: item.id, createdAt: item.createdAt, ...(item.label ? { label: item.label } : {}), chars: item.content.length })) }
    : null
)

export function BackupBrowser({ notePaths, activePath: openPath, initialFilter = 'all', onClose, readCurrent, onSnapshotActive, onRestore, onDeleteBackup, onCopyAsNote, onCopyVersion, isShared }: BackupBrowserProps) {
  const [summaries, setSummaries] = useState<Map<string, NoteBackupSummary>>(() => new Map())
  const [scanning, setScanning] = useState(true)
  const [query, setQuery] = useState('')
  // A `.fanote` (ZIP) or any other non-text note is never listed, backed up or restored here.
  const activePath = isBackupNotePath(openPath) ? openPath : null
  const [selectedPath, setSelectedPath] = useState<string | null>(activePath)
  /** Kept versions without a note; one of them is chosen instead of a note. */
  const [otherHistories, setOtherHistories] = useState<OtherNoteHistory[]>([])
  const [othersFailed, setOthersFailed] = useState(false)
  const [other, setOther] = useState<OtherNoteHistory | null>(null)
  const [snapshots, setSnapshots] = useState<NoteBackupSnapshot[]>([])
  const [versions, setVersions] = useState<VersionListing[]>([])
  const [timelineLoading, setTimelineLoading] = useState(false)
  const [timelineFailed, setTimelineFailed] = useState(false)
  const [filter, setFilter] = useState<TimelineFilter>(initialFilter)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview>({ status: 'loading' })
  const [current, setCurrent] = useState<string | null>(null)
  const [tab, setTab] = useState<PreviewTab>('preview')
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pane, setPane] = useState<Pane>(activePath ? 'timeline' : 'notes')
  const [reload, setReload] = useState(0)
  const timelineRef = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const updateSummary = useCallback((path: string, summary: NoteBackupSummary | null) => {
    setSummaries((previous) => {
      const next = new Map(previous)
      if (summary && summary.entries.length) next.set(path, summary)
      else next.delete(path)
      return next
    })
  }, [])

  const querySummary = useCallback(async (path: string): Promise<NoteBackupSummary | null> => {
    const api = window.fanotes
    if (api.readNoteBackupSummary) return api.readNoteBackupSummary(path)
    // Hosts without the cheap listing can still show the open note.
    if (api.readNoteBackups) return summaryOf(path, await api.readNoteBackups(path))
    return null
  }, [])

  // Vault-wide scan: a few notes at a time, results shown while it runs.
  useEffect(() => {
    let cancelled = false
    const paths = [...new Set(notePaths.filter(isBackupNotePath))]
    const found = new Map<string, NoteBackupSummary>()
    let timer: ReturnType<typeof setTimeout> | null = null
    const flush = () => { timer = null; if (!cancelled) setSummaries(new Map(found)) }
    let next = 0
    const worker = async () => {
      while (!cancelled) {
        const index = next
        next += 1
        if (index >= paths.length) return
        try {
          const summary = window.fanotes.readNoteBackupSummary
            ? await window.fanotes.readNoteBackupSummary(paths[index])
            : paths[index] === activePath ? await querySummary(paths[index]) : null
          if (summary && summary.entries.length) {
            found.set(paths[index], summary)
            if (!timer) timer = setTimeout(flush, 120)
          }
        } catch {
          // One unreadable companion must not hide the others.
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, paths.length)) }, worker)).then(() => {
      if (cancelled) return
      if (timer) clearTimeout(timer)
      flush()
      setScanning(false)
    })
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
    // The scan runs once per opening; later changes update single notes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rows = useMemo(() => summarizeNotes([...summaries.values()], activePath), [summaries, activePath])
  const visibleRows = useMemo(() => filterNotes(rows, query), [rows, query])
  const selectedRow = rows.find((row) => row.path === selectedPath) ?? null

  useEffect(() => {
    if (selectedPath || other || !rows.length) return
    setSelectedPath(rows[0].path)
  }, [other, rows, selectedPath])

  useEffect(() => {
    let cancelled = false
    void Promise.resolve(window.fanotes.listOtherNoteHistories?.() ?? []).then(
      (list) => { if (!cancelled) setOtherHistories(list) },
      () => { if (!cancelled) setOthersFailed(true) },
    )
    return () => { cancelled = true }
  }, [])

  // Timeline of the selected note: manual backups plus automatic versions.
  useEffect(() => {
    if (other) { setSnapshots([]); setVersions(other.versions); setTimelineFailed(false); setTimelineLoading(false); return undefined }
    if (!selectedPath) { setSnapshots([]); setVersions([]); return undefined }
    let cancelled = false
    setTimelineLoading(true)
    setTimelineFailed(false)
    void (async () => {
      let nextSnapshots: NoteBackupSnapshot[] = []
      let nextVersions: VersionListing[] = []
      // A failed read is not "no backups": show the error and leave the note's backup count alone.
      let failed = false
      try { nextSnapshots = window.fanotes.readNoteBackups ? await window.fanotes.readNoteBackups(selectedPath) : [] } catch { nextSnapshots = []; failed = true }
      try { nextVersions = window.fanotes.listNoteHistory ? await window.fanotes.listNoteHistory(historyPathFor(selectedPath), { archive: true }) : [] } catch { nextVersions = []; failed = true }
      if (cancelled) return
      setSnapshots(nextSnapshots)
      setVersions(nextVersions)
      setTimelineFailed(failed)
      setTimelineLoading(false)
      if (!failed) updateSummary(selectedPath, summaryOf(selectedPath, nextSnapshots))
    })()
    return () => { cancelled = true }
  }, [other, selectedPath, reload, updateSummary])

  const timeline = useMemo(() => mergeTimeline(
    snapshots.map((item) => ({ id: item.id, createdAt: item.createdAt, label: item.label, chars: item.content.length })),
    versions,
  ), [snapshots, versions])
  const shown = useMemo(() => filterTimeline(timeline, filter), [timeline, filter])
  const groups = useMemo(() => groupByDay(shown), [shown])
  const selected = shown.find((entry) => entry.key === selectedKey) ?? null

  // Keep a valid selection when the list changes (note switch, filter, reload).
  useEffect(() => {
    if (timelineLoading) return
    if (selectedKey && shown.some((entry) => entry.key === selectedKey)) return
    setSelectedKey(shown[0]?.key ?? null)
  }, [shown, selectedKey, timelineLoading])

  useEffect(() => { setConfirm(null); setError(''); setTab('preview') }, [other, selectedKey, selectedPath])

  // The entry's text, loaded when it is selected.
  useEffect(() => {
    if (!selected || (!selectedPath && !other)) { setPreview({ status: 'loading' }); return undefined }
    let cancelled = false
    if (selected.kind === 'backup') {
      const snapshot = snapshots.find((item) => item.id === selected.id)
      setPreview(snapshot ? { status: 'ready', content: snapshot.content, ink: false } : { status: 'error', message: uiText('Dieses Backup gibt es nicht mehr.', 'This backup no longer exists.') })
      return undefined
    }
    setPreview({ status: 'loading' })
    void (async () => {
      try {
        if (!window.fanotes.readNoteHistory) throw new Error(uiText('Der Verlauf ist hier nicht verfügbar.', 'History is not available here.'))
        const loaded = await window.fanotes.readNoteHistory(selectedPath ? historyPathFor(selectedPath) : '', selected.id)
        const raw = typeof loaded.content === 'string' ? loaded.content : ''
        const companion = typeof loaded.companion === 'string' ? loaded.companion : ''
        // The handwriting of this name is the PDF's or another note's: a restore brings back the text only (App.tsx, readHistoryVersion).
        const foreign = selectedPath ? (await window.fanotes.famdOwner?.(selectedPath))?.says : null
        const ink = foreign ? null : parseFamd(companion || raw).payload?.ink
        if (!cancelled) setPreview({ status: 'ready', content: stripFamdPayload(raw), ink: Boolean(ink && typeof ink === 'object' && inkHasMarks(ink)), copyOnly: loaded.copyOnly, parts: loaded.parts })
      } catch (cause) {
        if (!cancelled) setPreview({ status: 'error', message: message(cause, uiText('Die Version konnte nicht geladen werden.', 'The version could not be loaded.')) })
      }
    })()
    return () => { cancelled = true }
  }, [other, selected, selectedPath, snapshots])

  // The note as it is now, for the comparison.
  useEffect(() => {
    if (!selectedPath) { setCurrent(null); return undefined }
    let cancelled = false
    setCurrent(null)
    void readCurrent(selectedPath).then((text) => { if (!cancelled) setCurrent(text) }, () => { if (!cancelled) setCurrent(null) })
    return () => { cancelled = true }
  }, [selectedPath, reload, readCurrent])

  const diff = useMemo(() => {
    if (preview.status !== 'ready' || current === null) return null
    const rowsOfDiff = diffNoteLines(preview.content, current)
    return { rows: rowsOfDiff, ...summarizeDiff(rowsOfDiff), identical: sameNoteText(preview.content, current) }
  }, [preview, current])

  const run = async (work: () => Promise<void>, after?: () => void) => {
    setBusy(true)
    setError('')
    try {
      await work()
      if (!mounted.current) return
      after?.()
    } catch (cause) {
      if (mounted.current) setError(message(cause, uiText('Das hat nicht geklappt.', 'That did not work.')))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const refreshAll = () => setReload((value) => value + 1)

  const chooseNote = (row: NoteRow) => {
    setOther(null)
    setSelectedPath(row.path)
    setSelectedKey(null)
    setPane('timeline')
  }

  const chooseOther = (row: OtherNoteHistory) => {
    setOther(row)
    setSelectedPath(null)
    setSelectedKey(null)
    setPane('timeline')
  }
  const otherTitle = (row: OtherNoteHistory) => (row.path ? noteTitleOf(row.path) : uiText('Ohne Namen', 'No name'))
  const visibleOthers = otherHistories.filter((row) => !query.trim() || otherTitle(row).concat(' ', noteFolderOf(row.path)).toLocaleLowerCase('de').includes(query.trim().toLocaleLowerCase('de')))

  const chooseEntry = (entry: TimelineEntry) => {
    setSelectedKey(entry.key)
    setPane('preview')
  }

  const onTimelineKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const index = shown.findIndex((entry) => entry.key === selectedKey)
    const target = shown[Math.min(shown.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]
    if (!target) return
    event.preventDefault()
    setSelectedKey(target.key)
    window.requestAnimationFrame(() => timelineRef.current?.querySelector<HTMLElement>(`[data-entry-key="${CSS.escape(target.key)}"]`)?.focus())
  }

  const title = selectedPath ? (selectedRow?.title ?? selectedPath) : other ? otherTitle(other) : ''
  const isActive = Boolean(selectedPath && selectedPath === activePath)
  const canAct = Boolean(selected && (selectedPath || other) && preview.status === 'ready' && !busy)
  const sizeUnit = uiText('Zeichen', 'chars')
  const now = new Date()

  const dayLabel = (group: { relative: 'today' | 'yesterday' | 'date'; date: Date }) => (
    group.relative === 'today' ? uiText('Heute', 'Today')
      : group.relative === 'yesterday' ? uiText('Gestern', 'Yesterday')
        : new Intl.DateTimeFormat(getUiDateLocale(), { dateStyle: 'full' }).format(group.date)
  )

  return (
    <DialogFrame
      icon={<Archive size={18} />}
      eyebrow="Sicherungen"
      title="Backups & Versionen"
      titleId="backup-browser-title"
      onClose={onClose}
      size="xl"
      className="backup-browser"
    >
      <div className="backup-browser__grid" data-pane={pane}>
        <div role="group" className="bb-pane bb-pane--notes" aria-label="Notizen">
          <div className="bb-search">
            <Search size={14} aria-hidden="true" />
            <input type="text" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Notiz suchen" aria-label="Notiz suchen" />
          </div>
          <div className="bb-scroll">
            {scanning && <p className="bb-hint"><LoaderCircle className="spin" size={14} /> Backups werden gesucht …</p>}
            {!scanning && rows.every((row) => row.count === 0) && !query && (
              <p className="bb-hint">Noch keine Backups. Mit „Backup“ in der Notizleiste sicherst du eine Notiz.</p>
            )}
            {!scanning && query && visibleRows.length === 0 && <p className="bb-hint">Keine passende Notiz.</p>}
            <ul className="bb-list">
              {visibleRows.map((row) => (
                <li key={row.path}>
                  <button type="button" className={`bb-note${row.path === selectedPath ? ' is-selected' : ''}`} aria-current={row.path === selectedPath ? 'true' : undefined} onClick={() => chooseNote(row)}>
                    {row.active && <small className="bb-eyebrow">Geöffnete Notiz</small>}
                    <strong data-i18n-ignore="">{row.title}</strong>
                    {row.folder && <small className="bb-folder" data-i18n-ignore="">{row.folder}</small>}
                    <span className="bb-meta">
                      <span className="bb-pill">{row.count === 0 ? uiText('Keine Backups', 'No backups') : row.count === 1 ? uiText('1 Backup', '1 backup') : uiFormat('{p1} Backups', '{p1} backups', { p1: row.count })}</span>
                      {row.latest && <small>{relativeLatest(row.latest, now)}</small>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {othersFailed && <p className="bb-hint" role="alert">Versionen gelöschter Notizen konnten nicht gelesen werden.</p>}
            {visibleOthers.length > 0 && (
              <div className="bb-day bb-others">
                <h3 className="bb-day-title">Versionen ohne Notiz</h3>
                <p className="bb-hint">Von Notizen, die gelöscht wurden oder heute anders heissen. Du kannst sie als neue Notiz öffnen.</p>
                <ul className="bb-list">
                  {visibleOthers.map((row) => (
                    <li key={row.key}>
                      <button type="button" className={`bb-note${row.key === other?.key ? ' is-selected' : ''}`} aria-current={row.key === other?.key ? 'true' : undefined} onClick={() => chooseOther(row)}>
                        <strong data-i18n-ignore="">{otherTitle(row)}</strong>
                        {noteFolderOf(row.path) && <small className="bb-folder" data-i18n-ignore="">{noteFolderOf(row.path)}</small>}
                        <span className="bb-meta">
                          <span className="bb-pill">{row.versions.length === 1 ? uiText('1 Version', '1 version') : uiFormat('{p1} Versionen', '{p1} versions', { p1: row.versions.length })}</span>
                          <small>{relativeLatest(row.versions[0].createdAt, now)}</small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>

        <div role="group" className="bb-pane bb-pane--timeline" aria-label="Verlauf">
          <div className="bb-pane-head">
            <button type="button" className="icon-button bb-back" aria-label="Zurück zu den Notizen" onClick={() => setPane('notes')}><ChevronLeft size={16} /></button>
            <div className="bb-head-title">
              <strong key={title ? 'note' : 'none'} data-i18n-ignore={title ? '' : undefined}>{title || 'Verlauf'}</strong>
            </div>
            {isActive && (
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void run(onSnapshotActive, refreshAll)}>
                <Save size={14} /> Jetzt sichern
              </button>
            )}
          </div>
          <div className="bb-chips" role="group" aria-label="Filter">
            {([['all', 'Alle'], ['backup', 'Backups'], ['version', 'Automatisch']] as const).map(([id, label]) => (
              <button key={id} type="button" className={`bb-chip${filter === id ? ' is-active' : ''}`} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
            ))}
          </div>
          <div className="bb-scroll" ref={timelineRef} onKeyDown={onTimelineKey}>
            {!selectedPath && !other && <p className="bb-hint">Wähle links eine Notiz.</p>}
            {selectedPath && timelineLoading && <p className="bb-hint"><LoaderCircle className="spin" size={14} /> Verlauf wird geladen …</p>}
            {selectedPath && !timelineLoading && timelineFailed && (
              <p className="bb-hint" role="alert">Die Backups dieser Notiz konnten nicht gelesen werden. Bitte versuche es noch einmal.</p>
            )}
            {(selectedPath || other) && !timelineLoading && !timelineFailed && shown.length === 0 && (
              <p className="bb-hint">{filter === 'version' ? 'Noch keine automatischen Versionen. Nach dem nächsten Speichern erscheint hier der vorherige Stand.' : 'Für diese Notiz gibt es noch nichts in dieser Ansicht.'}</p>
            )}
            {groups.map((group) => (
              <div key={group.day} className="bb-day">
                <h3 className="bb-day-title">{dayLabel(group)}</h3>
                <ul className="bb-list">
                  {group.entries.map((entry) => (
                    <li key={entry.key}>
                      <button
                        type="button"
                        className={`bb-entry${entry.key === selectedKey ? ' is-selected' : ''}`}
                        data-entry-key={entry.key}
                        aria-current={entry.key === selectedKey ? 'true' : undefined}
                        tabIndex={entry.key === selectedKey || (!selectedKey && entry === shown[0]) ? 0 : -1}
                        onClick={() => chooseEntry(entry)}
                      >
                        <span className="bb-entry-line">
                          <strong className="bb-time">{formatClock(entry.createdAt)}</strong>
                          <span className={`bb-pill${entry.kind === 'backup' ? ' is-accent' : ''}`}>{entry.kind === 'backup' ? 'Backup' : 'Automatisch'}</span>
                          {entry.label && <span className="bb-label" data-i18n-ignore="">{labelText(entry.label)}</span>}
                          {entry.former && <span className="bb-label" data-i18n-ignore="">{uiFormat('früher „{p1}“', 'formerly “{p1}”', { p1: entry.former })}</span>}
                        </span>
                        <small>{formatEntrySize(entry, getUiLocale(), sizeUnit)}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        <div role="group" className="bb-pane bb-pane--preview" aria-label="Vorschau">
          <div className="bb-pane-head">
            <button type="button" className="icon-button bb-back" aria-label="Zurück zum Verlauf" onClick={() => setPane('timeline')}><ChevronLeft size={16} /></button>
            <div className="bb-head-title">
              {selected ? <>
                <strong>{formatFull(selected.createdAt)}</strong>
                <small>{selected.kind === 'backup' ? 'Backup' : 'Automatische Version'}{selected.label ? <> · <span data-i18n-ignore="">{labelText(selected.label)}</span></> : null}</small>
              </> : <strong>Vorschau</strong>}
            </div>
          </div>
          {!selected && <div className="bb-scroll"><p className="bb-hint">Wähle einen Stand, um ihn anzusehen.</p></div>}
          {selected && (
            <>
              <div className="bb-segment" role="tablist" aria-label="Ansicht">
                <button type="button" role="tab" aria-selected={tab === 'preview'} className={tab === 'preview' ? 'is-active' : ''} onClick={() => setTab('preview')}>Vorschau</button>
                {!other && <button type="button" role="tab" aria-selected={tab === 'diff'} className={tab === 'diff' ? 'is-active' : ''} onClick={() => setTab('diff')}>Änderungen</button>}
              </div>
              <div className="bb-scroll bb-body">
                {preview.status === 'loading' && <p className="bb-hint"><LoaderCircle className="spin" size={14} /> Wird geladen …</p>}
                {preview.status === 'error' && <div className="backup-notice is-error" role="alert">{preview.message}</div>}
                {preview.status === 'ready' && preview.ink && <p className="bb-ink">Enthält Handschrift.</p>}
                {preview.status === 'ready' && preview.copyOnly && !other && <p className="bb-hint">Diese Version lässt sich nur als neue Notiz öffnen.</p>}
                {preview.status === 'ready' && preview.parts && <p className="bb-hint">Das PDF, Zusatzseiten oder Bilder waren damals anders. „Wiederherstellen“ holt nur Text und Handschrift zurück, „Als neue Notiz“ die ganze Version.</p>}
                {preview.status === 'ready' && tab === 'preview' && (
                  <pre className="bb-text" data-i18n-ignore="">{preview.content || ' '}</pre>
                )}
                {preview.status === 'ready' && tab === 'diff' && (
                  current === null ? <p className="bb-hint"><LoaderCircle className="spin" size={14} /> Aktueller Stand wird gelesen …</p>
                    : diff?.identical ? (preview.status === 'ready' && preview.ink ? <p className="bb-hint">Der Text ist gleich. Handschrift wird hier nicht verglichen.</p> : <p className="bb-hint">Identisch mit dem aktuellen Stand.</p>)
                      : diff && (
                        <>
                          <p className="bb-caption">Grün: kam seit diesem Stand dazu. Rot: wird mit der Wiederherstellung zurückgeholt.</p>
                          <p className="bb-diff-summary"><span className="is-add">+{diff.added}</span> / <span className="is-del">−{diff.removed}</span> {uiText('Zeilen', 'lines')}</p>
                          {diff.rows.length === 0
                            ? <p className="bb-hint">Der Text unterscheidet sich nur in der Reihenfolge oder weit unten in der Notiz.</p>
                            : (
                              <div className="bb-diff" data-i18n-ignore="">
                                {diff.rows.map((row, index) => (
                                  <div key={`${index}-${row.kind}`} className={`bb-diff-line is-${row.kind}`}>
                                    <span aria-hidden="true">{row.kind === 'added' ? '+' : '−'}</span>
                                    <span>{row.text || ' '}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                        </>
                      )
                )}
              </div>
              {error && <div className="backup-notice is-error bb-notice" role="alert">{error}</div>}
              <footer className="bb-footer">
                {confirm === 'restore' && (
                  <div className="backup-inline-confirm" role="group" aria-label="Wiederherstellen bestätigen">
                    <span data-i18n-ignore="">{uiFormat('Den aktuellen Stand von „{p1}“ ersetzen? Der aktuelle Stand wird vorher als Backup „Vor Wiederherstellung“ gesichert.', 'Replace the current version of “{p1}”? The current version is saved first as a backup “Before restore”.', { p1: title })}</span>
                    {selected?.kind === 'version' && selectedPath && isShared(selectedPath) && <span>Die Notiz ist geteilt: Alle sehen danach diese Version. Was seitdem dazugekommen ist, bleibt im Versionsverlauf.</span>}
                    <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(null)}>Abbrechen</button>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={!canAct}
                      onClick={() => selected && selectedPath && void run(() => onRestore(selectedPath, selected.kind, selected.id, current), () => { setConfirm(null); setFilter('all'); refreshAll() })}
                    >
                      {busy && <LoaderCircle className="spin" size={14} />} Ja, wiederherstellen
                    </button>
                  </div>
                )}
                {confirm === 'delete' && (
                  <div className="backup-inline-confirm is-danger" role="group" aria-label="Löschen bestätigen">
                    <span>Dieses Backup endgültig löschen?</span>
                    <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(null)}>Abbrechen</button>
                    <button
                      type="button"
                      className="danger-button"
                      disabled={busy || !selected || !selectedPath}
                      onClick={() => selected && selectedPath && void run(() => onDeleteBackup(selectedPath, selected.id), () => { setConfirm(null); setSelectedKey(null); refreshAll() })}
                    >
                      {busy && <LoaderCircle className="spin" size={14} />} Ja, löschen
                    </button>
                  </div>
                )}
                {!confirm && (
                  <div className="bb-actions">
                    {!other && (
                      <button type="button" className="primary-button" disabled={!canAct || Boolean(preview.status === 'ready' && preview.copyOnly) || Boolean(diff?.identical && !(preview.status === 'ready' && preview.ink))} onClick={() => setConfirm('restore')}>
                        <RotateCcw size={14} /> Wiederherstellen…
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!canAct}
                      onClick={() => {
                        if (!selected || preview.status !== 'ready') return
                        if (selected.kind === 'version' && onCopyVersion) {
                          void run(() => onCopyVersion(selectedPath ?? other?.path ?? '', selected.id, selected.createdAt))
                          return
                        }
                        if (!selectedPath) return
                        const content = preview.content
                        void run(() => onCopyAsNote(selectedPath, backupCopyName(title, selected.createdAt), content))
                      }}
                    >
                      <FilePlus2 size={14} /> Als neue Notiz
                    </button>
                    {selected.kind === 'backup' && (
                      <button type="button" className="backup-delete-button" disabled={busy} onClick={() => setConfirm('delete')}>
                        <Trash2 size={13} /> Backup löschen
                      </button>
                    )}
                  </div>
                )}
              </footer>
            </>
          )}
        </div>
      </div>
    </DialogFrame>
  )
}

export default BackupBrowser
