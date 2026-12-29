import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { dateLabel } from '../lib/i18n'
import { renderMarkdown, type MarkdownHooks } from '../lib/markdown'
import { collectPages, readFamd, splitPayload, type InkDoc } from '../lib/famd'
import { holdReload } from '../lib/update'
import { renderPage } from '../lib/inkRender'
import { readStoryText, type StoryText } from '../lib/story'
import { useKanti } from '../state'
import { Banner, Button, Card, Empty, Icon, IconButton } from '../components/ui'
import type { VaultBackend } from '../vault/backend'
import type { VaultEntry } from '../vault/client'
import { VaultError } from '../vault/client'
import { openArchiveView, type ArchivePictures, type ArchiveView } from '../vault/archiveView'
import { textOf } from '../vault/files'
import { editableText, saveNoteText } from '../vault/noteSave'
import {
  buildTextIndex, bytesToDataUrl, countIn, folderContents, libraryNotes, mimeOf, readTrash, resolveVaultPath, resolveWikiLink, searchNotes, sortNotes,
  type LibNote, type NoteSort, type TrashItem, fileDay } from '../vault/notes'
import { useVault, useVaultHold } from '../vault/store'
import { uploadFiles, uploadMessage } from '../vault/upload'
import { VaultHint, useVaultDown } from '../vault/ui'

const PdfViewer = lazy(() => import('../components/PdfViewer').then((module) => ({ default: module.PdfViewer })))

const useBytes = (backend: VaultBackend, path: string, reloadKey = 0) => {
  const [state, setState] = useState<{ path: string; bytes: Uint8Array | null; error: boolean; loading: boolean }>({ path, bytes: null, error: false, loading: true })
  useEffect(() => {
    let live = true
    if (!path) { setState({ path, bytes: null, error: false, loading: false }); return undefined }
    setState({ path, bytes: null, error: false, loading: true })
    backend.read(path).then((file) => { if (live) setState({ path, bytes: file.bytes, error: file.bytes === null, loading: false }) }, () => { if (live) setState({ path, bytes: null, error: true, loading: false }) })
    return () => { live = false }
  }, [backend, path, reloadKey])
  return state
}

/** True once the element of `ref` has come near the screen. */
const useSeen = () => {
  const ref = useRef<HTMLSpanElement>(null)
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (seen || !ref.current) return undefined
    const observer = new IntersectionObserver((found) => { if (found.some((item) => item.isIntersecting)) setSeen(true) }, { rootMargin: '200px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [seen])
  return { ref, seen }
}

/** An image of the vault as a data: URL (the CSP allows img-src data:), read when it scrolls into view. */
const VaultImage = ({ backend, path, alt }: { backend: VaultBackend; path: string; alt: string }) => {
  const { ref, seen } = useSeen()
  const file = useBytes(backend, seen ? path : '')
  const url = useMemo(() => (file.bytes ? bytesToDataUrl(file.bytes, mimeOf(path)) : ''), [file.bytes, path])
  if (!seen) return <span ref={ref} className="muted">{alt || '…'}</span>
  if (file.loading) return <span className="spinner spinner-small" aria-hidden="true" />
  return url ? <img className="md-image" src={url} alt={alt} /> : <span className="muted">{alt}</span>
}

const MediaPlayer = ({ bytes, path, kind }: { bytes: Uint8Array; path: string; kind: 'audio' | 'video' }) => {
  const { t } = useKanti()
  // Playback needs a blob: URL (CSP media-src 'self' blob:); images and PDFs never do.
  const url = useMemo(() => URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOf(path) })), [bytes, path])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return kind === 'audio' ? <audio controls src={url} className="note-media">{t.mediaUnsupported}</audio> : <video controls src={url} className="note-media">{t.mediaUnsupported}</video>
}

const InkPages = ({ source }: { source: string }) => {
  const { t } = useKanti()
  const parsed = useMemo(() => readFamd(source), [source])
  const pages = useMemo(() => collectPages(parsed.payload), [parsed])
  const refs = useRef<(HTMLCanvasElement | null)[]>([])
  useEffect(() => {
    pages.forEach((page, index) => {
      const canvas = refs.current[index]
      if (canvas) renderPage(canvas, page.doc, { cssWidth: Math.min(820, Math.max(280, (canvas.parentElement?.clientWidth || 820) - 8)), paper: page.paper, dpr: Math.min(window.devicePixelRatio || 1, 2) })
    })
  }, [pages])
  return (
    <>
      {parsed.error || (parsed.version && !parsed.payload) ? <Banner tone="warning" icon="warning">{t.noteHandwritingPending}</Banner> : null}
      {pages.length ? <p className="muted small">{t.noteHandwritingReadOnly}</p> : null}
      <div className="ink-pages">
        {pages.map((page, index) => <figure key={index}>{page.label ? <figcaption>{page.label}</figcaption> : null}<canvas ref={(node) => { refs.current[index] = node }} role="img" aria-label={t.noteHandwriting} /></figure>)}
      </div>
    </>
  )
}

/** `read` gives a file of the project by its path inside it; it must be stable between renders. */
const StoryView = ({ name, read }: { name: string; read: (file: string) => Promise<string | null> }) => {
  const { t } = useKanti()
  const [story, setStory] = useState<StoryText | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    readStoryText(read).then((value) => { if (live) setStory(value) }, () => { if (live) setStory(null) })
    return () => { live = false }
  }, [read])
  if (story === undefined) return <span className="spinner" aria-hidden="true" />
  if (!story) return <Banner tone="warning" icon="warning">{t.noteFailed}</Banner>
  return (
    <article className="md story">
      <p className="muted small">{t.storyReadOnly}</p>
      <h1>{story.title || name}</h1>
      {story.subtitle ? <p className="muted">{story.subtitle}</p> : null}
      {story.author ? <p className="muted">{story.author}</p> : null}
      {story.blocks.map((block, index) => (block.kind === 'part' ? <h2 key={index}>{block.text}</h2> : block.kind === 'chapter' ? <h3 key={index}>{block.text}</h3> : block.kind === 'scene' ? <h4 key={index}>{block.text}</h4> : <p key={index} className={`story-${block.style}`}>{block.text}</p>))}
      {story.truncated ? <p className="muted small">{t.storyTruncated}</p> : null}
    </article>
  )
}

/** Unsaved text per note: it outlives the editor, which a reload of the list or of the vault can take away. */
type Drafts = Map<string, { draft: string; base: string }>
interface NoteProps { backend: VaultBackend; note: LibNote; notes: LibNote[]; paths: Set<string>; onOpen: (path: string) => void; writable: boolean; drafts: Drafts; editorFor: { current: string }; onDiscarded: () => void }

const MarkdownNote = ({ backend, note, notes, paths, onOpen, writable, drafts, editorFor, onDiscarded }: NoteProps) => {
  const { t } = useKanti()
  const [reloadKey, setReloadKey] = useState(0)
  const file = useBytes(backend, note.path, reloadKey)
  const [kept] = useState(() => drafts.get(note.path))
  const [editing, setEditing] = useState(Boolean(kept))
  useVaultHold(editing)
  const { reload, own, saved } = useVault()
  // While the editor is open the note stays, also when a new list no longer has it.
  useEffect(() => {
    if (!editing) return undefined
    editorFor.current = note.path
    return () => { editorFor.current = ''; onDiscarded() }
  }, [editing, editorFor, note.path, onDiscarded])
  const [draft, setDraft] = useState(kept?.draft ?? '')
  // The whole file the edit started from, and what the editor showed of it.
  const [base, setBase] = useState(kept?.base ?? '')
  const started = useMemo(() => editableText(base), [base])
  const changed = draft !== started
  useEffect(() => {
    if (editing && changed) drafts.set(note.path, { draft, base })
    // The page shows the note anew once the editor is closed (it may be gone from the list).
    else if (drafts.delete(note.path) && !editing) onDiscarded()
  }, [drafts, note.path, editing, changed, draft, base, onDiscarded])
  const [status, setStatus] = useState<'' | 'saving' | 'saved' | 'conflict' | 'failed'>('')
  const [message, setMessage] = useState('')
  const source = textOf(file.bytes) ?? ''
  // An old note can hold its drawing in the file itself: it is shown as a drawing, and the editor leaves it alone.
  const { text, drawing } = useMemo(() => splitPayload(source), [source])
  const hooks = useMemo<MarkdownHooks>(() => ({
    image: (src, alt) => {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(src)) return <span className="muted">{alt || src}</span>
      const path = resolveVaultPath(src, note.path, paths)
      return path ? <VaultImage backend={backend} path={path} alt={alt} /> : <span className="muted">{alt || src}</span>
    },
    openNote: (target) => {
      const found = resolveWikiLink(target, notes) || notes.find((item) => item.path === resolveVaultPath(target, note.path, paths))
      if (found) onOpen(found.path)
    },
    noteExists: (target) => resolveWikiLink(target, notes) !== null,
  }), [backend, note.path, notes, paths, onOpen])
  const body = useMemo(() => renderMarkdown(text, hooks), [text, hooks])
  const startEditing = () => { setDraft(editableText(source)); setBase(source); setStatus(''); setMessage(''); setEditing(true) }
  const save = async () => {
    setStatus('saving')
    try {
      await saveNoteText(backend, note.path, base, draft)
      setStatus('saved')
      setEditing(false)
      saved()
      // It saves again: the warning goes.
      if (own.savingBlocked) void reload()
      setReloadKey((value) => value + 1)
    } catch (problem) {
      const code = problem instanceof VaultError ? problem.code : ''
      setStatus(code === 'conflict' || code === 'gone' ? 'conflict' : 'failed')
      setMessage(code === 'conflict' ? t.noteChangedElsewhere : code === 'gone' ? t.noteGone : code === 'refused' ? t.vaultRefusedSave : code === 'converting' ? t.vaultConvertingSave : code === 'unconfirmed' ? t.vaultSavingOffSave : code === 'too-large' ? t.vaultTooLargeSave
        : t.vaultSaveFailed(problem instanceof Error ? problem.message : String(problem)))
      // The page learns of it; it switches once the editor is closed.
      if (code === 'refused' || code === 'converting' || code === 'unconfirmed') void reload()
    }
  }
  // An open editor stays, whatever the file does meanwhile.
  if (file.loading && !editing) return <span className="spinner" aria-hidden="true" />
  if (file.error && !editing) return <Banner tone="warning" icon="warning">{t.noteFailed}</Banner>
  return (
    <>
      {writable || editing || status === 'saved' ? (
        <div className="note-tools">
          {editing ? (
            <>
              <Button icon="check" disabled={status === 'saving' || !changed} onClick={() => void save()}>{status === 'saving' ? t.vaultBusy : t.saveNote}</Button>
              <Button tone="quiet" onClick={() => setEditing(false)}>{t.cancel}</Button>
              {changed ? <span className="muted small">{t.noteUnsaved}</span> : null}
            </>
          ) : writable ? <Button tone="outline" icon="edit" onClick={startEditing}>{t.editNote}</Button> : null}
          {status === 'saved' && !editing ? <span className="muted small" role="status">{t.noteSaved}</span> : null}
        </div>
      ) : null}
      {message && status !== 'saved' ? <Banner tone="danger" icon="warning" action={status === 'conflict' ? <Button tone="outline" onClick={() => { setEditing(false); setStatus(''); setMessage(''); setReloadKey((value) => value + 1) }}>{t.noteReload}</Button> : undefined}>{message}</Banner> : null}
      {editing ? <textarea className="note-editor" aria-label={t.editNote} value={draft} onChange={(event) => setDraft(event.target.value)} spellCheck /> : <><article className="md">{body}</article>{drawing ? <InkPages source={source} /> : null}</>}
    </>
  )
}

const ArchivePicture = ({ pictures, entry, alt }: { pictures: ArchivePictures; entry: string; alt: string }) => {
  const { ref, seen } = useSeen()
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!seen) return undefined
    let live = true
    pictures.read(entry).then((bytes) => { if (live) setUrl(bytesToDataUrl(bytes, mimeOf(entry))) }, () => { if (live) setUrl('') })
    return () => { live = false }
  }, [pictures, entry, seen])
  if (!seen) return <span ref={ref} className="muted">{alt || '…'}</span>
  if (url === null) return <span className="spinner spinner-small" aria-hidden="true" />
  return url ? <img className="md-image" src={url} alt={alt} /> : <span className="muted">{alt}</span>
}

/** The text of a markdown note in an archive, its handwriting and the pictures the text does not show itself. */
const ArchiveMarkdown = ({ view, backend, note, notes, paths, onOpen }: { view: Extract<ArchiveView, { kind: 'markdown' }>; backend: VaultBackend; note: LibNote; notes: LibNote[]; paths: Set<string>; onOpen: (path: string) => void }) => {
  const { pictures, text, famd } = view
  const shown = useMemo(() => {
    const used = new Set<string>()
    const body = renderMarkdown(text, {
      image: (src, alt) => {
        const entry = pictures.find(src)
        if (entry) { used.add(entry); return <ArchivePicture pictures={pictures} entry={entry} alt={alt} /> }
        if (/^[a-z][a-z0-9+.-]*:/iu.test(src)) return <span className="muted">{alt || src}</span>
        const path = resolveVaultPath(src, note.path, paths)
        return path ? <VaultImage backend={backend} path={path} alt={alt} /> : <span className="muted">{alt || src}</span>
      },
      openNote: (target) => {
        const found = resolveWikiLink(target, notes) || notes.find((item) => item.path === resolveVaultPath(target, note.path, paths))
        if (found) onOpen(found.path)
      },
      noteExists: (target) => resolveWikiLink(target, notes) !== null,
    })
    return { body, rest: pictures.names.filter((entry) => !used.has(entry)) }
  }, [text, pictures, backend, note.path, notes, paths, onOpen])
  return (
    <>
      <article className="md">{shown.body}</article>
      {famd ? <InkPages source={famd} /> : null}
      {shown.rest.map((entry) => <ArchivePicture key={entry} pictures={pictures} entry={entry} alt={entry.slice(entry.indexOf('/') + 1)} />)}
    </>
  )
}

/** A `.fanote` note: shown, never written. */
const ArchiveNote = ({ backend, note, notes, paths, onOpen }: { backend: VaultBackend; note: LibNote; notes: LibNote[]; paths: Set<string>; onOpen: (path: string) => void }) => {
  const { t } = useKanti()
  const file = useBytes(backend, note.path)
  const [view, setView] = useState<ArchiveView | null>(null)
  useEffect(() => {
    if (!file.bytes) return undefined
    let live = true
    setView(null)
    void openArchiveView(file.bytes).then((value) => { if (live) setView(value) })
    return () => { live = false }
  }, [file.bytes])
  const ink = useMemo(() => pdfInkOf(view?.kind === 'pdf' ? view.famd : null), [view])
  if (file.error) return <Banner tone="warning" icon="warning">{t.noteFailed}</Banner>
  if (!view) return <span className="spinner" aria-hidden="true" />
  const pdf = (bytes: Uint8Array) => <Suspense fallback={<span className="spinner" aria-hidden="true" />}><PdfViewer bytes={bytes} ink={ink.ink} payload={ink.payload} /></Suspense>
  if (view.kind === 'damaged') return <Banner tone="warning" icon="warning">{t.archiveNoteDamaged}</Banner>
  if (view.kind === 'newer') return <><Banner tone="warning" icon="warning">{t.archiveNoteNewer}</Banner>{view.preview ? pdf(view.preview) : null}</>
  return (
    <>
      <p className="muted small">{t.archiveNoteReadOnly}</p>
      {view.more || (view.kind === 'pdf' && ink.payload && !ink.ink && (ink.payload.ink as { kind?: unknown } | undefined)?.kind === 'fanotes-pdf-side-pages') ? <p className="muted small">{t.archiveNoteHasMore}</p> : null}
      {view.kind === 'markdown' ? <ArchiveMarkdown view={view} backend={backend} note={note} notes={notes} paths={paths} onOpen={onOpen} /> : null}
      {view.kind === 'famd' ? <InkPages source={view.source} /> : null}
      {view.kind === 'famd' ? view.pictures.names.map((entry) => <ArchivePicture key={entry} pictures={view.pictures} entry={entry} alt={entry.slice(entry.indexOf('/') + 1)} />) : null}
      {view.kind === 'pdf' ? pdf(view.pdf) : null}
      {view.kind === 'story' ? <StoryView name={note.name} read={view.read} /> : null}
    </>
  )
}

/** A writing project of plain files. */
const FolderStory = ({ backend, note }: { backend: VaultBackend; note: LibNote }) => {
  const read = useCallback(async (file: string) => textOf((await backend.read(`${note.path}/${file}`)).bytes), [backend, note.path])
  return <StoryView name={note.path} read={read} />
}

const NoteBody = (props: NoteProps) => {
  const { backend, note, notes, paths, onOpen } = props
  const { t } = useKanti()
  if (note.kind === 'markdown') return <MarkdownNote {...props} />
  if (note.kind === 'story') return <FolderStory backend={backend} note={note} />
  if (note.kind === 'fanote') return <ArchiveNote backend={backend} note={note} notes={notes} paths={paths} onOpen={onOpen} />
  return <BinaryNote backend={backend} note={note} paths={paths} fallback={t.fileOpenFailed} />
}

/** The drawing of a PDF's `.famd` and the payload that decides its frame; side pages are no drawing over the PDF. */
const pdfInkOf = (source: string | null): { ink: InkDoc | null; payload: Record<string, unknown> | null } => {
  if (!source) return { ink: null, payload: null }
  try {
    const payload = readFamd(source).payload
    if ((payload?.ink as { kind?: unknown } | undefined)?.kind === 'fanotes-pdf-side-pages') return { ink: null, payload }
    return { ink: collectPages(payload)[0]?.doc ?? null, payload }
  } catch { return { ink: null, payload: null } }
}

/**
 * The desktop drawing over a PDF: the `.famd` next to it, when it holds a plain drawing (not side pages), with the
 * payload that decides the ink frame (`pdfFrame`, text boxes, annotations).
 */
const usePdfInk = (backend: VaultBackend, note: LibNote, paths: Set<string>): { ink: InkDoc | null; payload: Record<string, unknown> | null } => {
  const companion = note.kind === 'pdf' ? note.path.replace(/\.pdf$/iu, '.famd') : ''
  // An empty path reads nothing (no companion in the vault).
  const file = useBytes(backend, companion && paths.has(companion) ? companion : '')
  return useMemo(() => pdfInkOf(companion ? textOf(file.bytes) : null), [companion, file.bytes])
}

const BinaryNote = ({ backend, note, paths, fallback }: { backend: VaultBackend; note: LibNote; paths: Set<string>; fallback: string }) => {
  const { t } = useKanti()
  const file = useBytes(backend, note.path)
  const { ink, payload } = usePdfInk(backend, note, paths)
  const text = useMemo(() => (note.kind === 'famd' ? textOf(file.bytes) ?? '' : ''), [note.kind, file.bytes])
  const image = useMemo(() => (note.kind === 'image' && file.bytes ? bytesToDataUrl(file.bytes, mimeOf(note.path)) : ''), [note.kind, note.path, file.bytes])
  if (file.loading) return <span className="spinner" aria-hidden="true" />
  if (!file.bytes) return <Banner tone="warning" icon="warning">{fallback}</Banner>
  if (note.kind === 'famd') return <InkPages source={text} />
  if (note.kind === 'pdf') return <Suspense fallback={<span className="spinner" aria-hidden="true" />}><PdfViewer bytes={file.bytes} ink={ink} payload={payload} /></Suspense>
  if (note.kind === 'image') return <img className="md-image note-image" src={image} alt={note.name} />
  if (note.kind === 'audio' || note.kind === 'video') return <MediaPlayer bytes={file.bytes} path={note.path} kind={note.kind} />
  return (
    <div className="note-tools">
      <span className="muted">{t.kindFile}: {note.name}</span>
      <Button tone="outline" icon="download" onClick={() => downloadBytes(file.bytes as Uint8Array, note.name, mimeOf(note.path))}>{t.downloadFile}</Button>
    </div>
  )
}

/** Hands bytes to the browser as a download (a blob: link, which the CSP allows). */
const downloadBytes = (bytes: Uint8Array, name: string, type: string) => {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const kindIcon = (kind: LibNote['kind']) => (kind === 'story' || kind === 'markdown' || kind === 'famd' || kind === 'fanote' ? 'note' : 'open')

/** The note library of the account's vault: folders, recently edited, search, and a reader for every kind of file. */
export const Notes = () => {
  const kanti = useKanti()
  const { t, language, route } = kanti
  const vault = useVault()
  const down = useVaultDown()
  const backend = vault.backend
  const reload = vault.reload
  const saved = vault.saved
  const [entries, setEntries] = useState<VaultEntry[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [sort, setSort] = useState<NoteSort>('recent')
  const [query, setQuery] = useState('')
  const [trash, setTrash] = useState<TrashItem[] | null>(null)
  const [indexing, setIndexing] = useState(false)
  const [upload, setUpload] = useState<{ busy: string; message: string }>({ busy: '', message: '' })
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const texts = useRef(new Map<string, string>())
  const [textVersion, setTextVersion] = useState(0)
  const drafts = useRef<Drafts>(new Map())
  const shown = useRef<LibNote | null>(null)
  const [, setDiscarded] = useState(0)
  const onDiscarded = useCallback(() => setDiscarded((count) => count + 1), [])
  const editorFor = useRef('')
  if (vault.mode === 'off') drafts.current.clear()
  // Unsaved text of a note that is not on screen right now.
  useEffect(() => holdReload(() => drafts.current.size > 0), [])
  const folder = route.params.get('ordner') || ''
  const selectedPath = route.params.get('notiz') || ''

  /** The conversion stamp the shown list was taken under, and which load is the latest. */
  const listedUnder = useRef('')
  const loads = useRef(0)
  const load = useCallback(async () => {
    if (!backend) return
    const turn = ++loads.current
    // A list that cannot be loaded may mean the account was converted meanwhile: the vault finds out.
    try {
      const listed = await backend.list()
      const stamp = await backend.formatStamp?.() ?? ''
      if (turn !== loads.current) return
      // Converted or converted back: the same name may stand for another file now.
      if (stamp !== listedUnder.current) texts.current.clear()
      listedUnder.current = stamp
      setEntries(listed)
      setFailed(false)
    } catch { if (turn === loads.current) { setFailed(true); void reload() } }
  }, [backend, reload])
  useEffect(() => { void load() }, [load])
  // The vault learned that the account was converted, or converted back, since the list was taken.
  useEffect(() => { if (vault.stamp && vault.stamp !== listedUnder.current) void load() }, [vault.stamp, load])
  // The tab comes back: another device may have changed what is there.
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [load])

  const upIn = useCallback(async (picked: File[], target: string) => {
    if (!backend || !picked.length) return
    setUpload({ busy: t.uploadBusy(0, picked.length), message: '' })
    // Held for the whole upload, also when the notes page is left meanwhile.
    const release = holdReload()
    try {
      // A fresh list, so a name another device just created is not overwritten or doubled.
      const existing = (await backend.list()).map((entry) => entry.path)
      const summary = await uploadFiles(backend, picked, target, existing, (done, total) => setUpload({ busy: t.uploadBusy(done, total), message: '' }))
      setUpload({ busy: '', message: uploadMessage(summary, t) })
      if (summary.uploaded > 0) saved()
      // A failed upload may mean the account is being converted: the vault finds out.
      if (summary.failed.length) void reload()
    } catch { setUpload({ busy: '', message: t.vaultUnavailable }) } finally { release() }
    await load()
  }, [backend, load, reload, saved, t])

  const { tasksProblem, calendarProblem } = vault.own
  // A note of another kind under the name of the task list or calendar is opened here, as its own pages cannot.
  const notes = useMemo(() => libraryNotes(entries || [], [...(tasksProblem === 'other' ? ['Hausaufgaben.fanote'] : []), ...(calendarProblem === 'other' ? ['Kalender.fanote'] : [])]), [entries, tasksProblem, calendarProblem])
  const paths = useMemo(() => new Set((entries || []).map((entry) => entry.path)), [entries])
  const found = notes.find((note) => note.path === selectedPath) || null
  if (found) shown.current = found
  // A note with unsaved text stays open when a new list no longer has it.
  const gone = !found && entries !== null && (drafts.current.has(selectedPath) || editorFor.current === selectedPath) && shown.current?.path === selectedPath
  const selected = found ?? (gone ? shown.current : null)
  const go = useCallback((patch: { ordner?: string; notiz?: string }, replace = false) => kanti.navigate('notes', { ordner: patch.ordner ?? folder, notiz: patch.notiz ?? '' }, replace), [kanti, folder])
  const openNote = useCallback((path: string) => kanti.navigate('notes', { ordner: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', notiz: path }), [kanti])

  // The text of the notes is read (and decrypted) once, when the first search needs it.
  useEffect(() => {
    if (!backend || query.trim().length < 2 || !entries) return undefined
    let cancelled = false
    setIndexing(true)
    void buildTextIndex(backend, notes, texts.current, () => cancelled).then(() => { if (!cancelled) { setIndexing(false); setTextVersion((value) => value + 1) } })
    return () => { cancelled = true }
  }, [backend, query, entries, notes])
  const hits = useMemo(() => searchNotes(notes, query, texts.current), [notes, query, textVersion])

  // VaultNotice says why there is nothing here.
  if (down) return <div className="view view-notes" />
  if (vault.mode !== 'ready' || !backend) {
    return <div className="view view-notes"><VaultHint />{vault.mode === 'pair' || vault.mode === 'locked' ? null : <Card><Empty icon="note">{vault.mode === 'off' ? t.notesNeedAccount : t.noteOpening}</Empty></Card>}</div>
  }
  const here = folderContents(notes, folder)
  const listed = sortNotes(here.notes, sort)
  const crumbs = folder ? folder.split('/') : []
  const row = (note: LibNote) => (
    <button type="button" key={note.path} className={`note-row${note.path === selectedPath ? ' selected' : ''}`} onClick={() => go({ notiz: note.path }, false)}>
      <Icon name={kindIcon(note.kind)} size={18} />
      <span className="note-row-main"><span className="note-row-title">{note.name}</span><small className="muted">{[note.folder, note.kind === 'markdown' || note.kind === 'fanote' ? '' : kindName(note.kind, t), fileDay(note.mtimeMs) ? dateLabel(fileDay(note.mtimeMs), language, { day: 'numeric', month: 'short', year: 'numeric' }) : ''].filter(Boolean).join(' · ')}</small></span>
    </button>
  )
  const searching = query.trim().length >= 2
  const canUpload = vault.actions.writable && !upload.busy
  const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  return (
    <div className="view view-notes">
      <div className="columns columns-notes">
        <Card className="notes-library">
          <div className="notes-search">
            <label className="field"><span className="sr-only">{t.searchAllNotes}</span><input type="search" placeholder={t.searchAllNotes} value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t.searchAllNotes} /></label>
            {!searching ? (
              <div className="segments" role="group" aria-label={t.library}>
                <button type="button" className={sort === 'recent' ? 'active' : ''} aria-pressed={sort === 'recent'} onClick={() => setSort('recent')}>{t.recentlyEdited}</button>
                <button type="button" className={sort === 'name' ? 'active' : ''} aria-pressed={sort === 'name'} onClick={() => setSort('name')}>{t.sortName}</button>
              </div>
            ) : null}
          </div>
          {vault.actions.writable ? (
            <div className="note-tools">
              <Button tone="outline" icon="upload" disabled={!canUpload} onClick={() => picker.current?.click()}>{t.uploadFiles}</Button>
              <input ref={picker} type="file" multiple hidden onChange={(event) => { const picked = Array.from(event.target.files ?? []); event.target.value = ''; void upIn(picked, folder) }} />
              {upload.busy ? <span className="muted small" role="status">{upload.busy}</span> : null}
            </div>
          ) : null}
          {upload.message ? <Banner>{upload.message}</Banner> : null}
          {failed ? <Banner tone="warning" icon="warning" action={<Button tone="outline" onClick={() => void load()}>{t.vaultRetry}</Button>}>{t.vaultUnavailable}</Banner> : null}
          {entries === null && !failed ? <span className="spinner" aria-hidden="true" /> : null}
          {searching ? (
            <div className="note-list" aria-label={t.searchAllNotes}>
              {indexing ? <span className="spinner spinner-small" aria-hidden="true" /> : null}
              {hits.length ? hits.map((hit) => <div key={hit.note.path}>{row(hit.note)}{hit.excerpt ? <p className="note-excerpt">{hit.excerpt}</p> : null}</div>) : <Empty icon="search">{t.noMatchingNotes}</Empty>}
            </div>
          ) : (
            <div
              className={`note-list${dragging ? ' drop-target' : ''}`}
              onDragOver={(event) => { if (canUpload && hasFiles(event)) { event.preventDefault(); setDragging(true) } }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => { setDragging(false); if (canUpload && hasFiles(event)) { event.preventDefault(); void upIn(Array.from(event.dataTransfer.files), folder) } }}
            >
              <nav className="crumbs" aria-label={t.library}>
                <button type="button" onClick={() => go({ ordner: '' })}>{t.myNotes}</button>
                {crumbs.map((part, index) => <button type="button" key={index} onClick={() => go({ ordner: crumbs.slice(0, index + 1).join('/') })}>/ {part}</button>)}
              </nav>
              {folder ? <button type="button" className="note-row" onClick={() => go({ ordner: crumbs.slice(0, -1).join('/') })}><Icon name="left" size={18} /><span className="note-row-main"><span className="note-row-title">{t.notesFolderUp}</span></span></button> : null}
              {here.folders.map((name) => {
                const path = folder ? `${folder}/${name}` : name
                return <button type="button" key={path} className="note-row" onClick={() => go({ ordner: path })}><Icon name="folder" size={18} /><span className="note-row-main"><span className="note-row-title">{name}</span><small className="muted">{t.notesCount(countIn(notes, path))}</small></span></button>
              })}
              {listed.map(row)}
              {entries && !here.folders.length && !listed.length ? <Empty icon="note">{folder ? t.nothingHere : t.notesEmptyBody}</Empty> : null}
              <button type="button" className="note-row trash-row" onClick={() => { setTrash(null); void readTrash(backend).then(setTrash) }}><Icon name="delete" size={18} /><span className="note-row-main"><span className="note-row-title">{t.recentlyDeleted}</span></span></button>
              {trash ? (
                <div className="trash-list">
                  <p className="muted small">{t.trashNote}</p>
                  {trash.length ? trash.map((item) => <div key={item.id} className="note-row"><Icon name={item.folder ? 'folder' : 'note'} size={18} /><span className="note-row-main"><span className="note-row-title">{item.name}</span><small className="muted">{item.path}</small></span></div>) : <p className="muted">{t.trashEmpty}</p>}
                </div>
              ) : null}
            </div>
          )}
        </Card>
        <Card className="note-reader">
          {selected ? (
            <>
              <header className="note-head">
                <div><h2>{selected.name}</h2><p className="muted small">{[selected.folder, kindName(selected.kind, t)].filter(Boolean).join(' · ')}</p></div>
                <IconButton icon="close" label={t.close} onClick={() => go({ notiz: '' }, true)} />
              </header>
              {gone ? <Banner tone="warning" icon="warning">{t.noteGoneTextKept}</Banner> : null}
              <NoteBody key={selected.path} backend={backend} note={selected} notes={notes} paths={paths} onOpen={openNote} writable={vault.actions.writable} drafts={drafts.current} editorFor={editorFor} onDiscarded={onDiscarded} />
            </>
          ) : <Empty icon="note">{t.pickNote}</Empty>}
        </Card>
      </div>
    </div>
  )
}

const kindName = (kind: LibNote['kind'], t: ReturnType<typeof useKanti>['t']): ReactNode =>
  ({ markdown: t.kindNote, famd: t.noteHandwriting, pdf: t.kindPdf, fanote: t.kindNote, image: t.kindImage, audio: t.kindAudio, video: t.kindVideo, story: t.kindStory, other: t.kindFile })[kind]
