import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { dateLabel } from '../lib/i18n'
import { renderMarkdown, type MarkdownHooks } from '../lib/markdown'
import { collectPages, readFamd, type InkDoc } from '../lib/famd'
import { renderPage } from '../lib/inkRender'
import { readStoryText, type StoryText } from '../lib/story'
import { useKanti } from '../state'
import { Banner, Button, Card, Empty, Icon, IconButton } from '../components/ui'
import type { VaultBackend } from '../vault/backend'
import type { VaultEntry } from '../vault/client'
import { VaultError } from '../vault/client'
import { bytesOf, textOf } from '../vault/files'
import {
  buildTextIndex, bytesToDataUrl, countIn, folderContents, libraryNotes, mimeOf, readTrash, resolveVaultPath, resolveWikiLink, searchNotes, sortNotes,
  type LibNote, type NoteSort, type TrashItem,
} from '../vault/notes'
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

const StoryView = ({ backend, path }: { backend: VaultBackend; path: string }) => {
  const { t } = useKanti()
  const [story, setStory] = useState<StoryText | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    readStoryText(async (file) => textOf((await backend.read(`${path}/${file}`)).bytes)).then((value) => { if (live) setStory(value) }, () => { if (live) setStory(null) })
    return () => { live = false }
  }, [backend, path])
  if (story === undefined) return <span className="spinner" aria-hidden="true" />
  if (!story) return <Banner tone="warning" icon="warning">{t.noteFailed}</Banner>
  return (
    <article className="md story">
      <p className="muted small">{t.storyReadOnly}</p>
      <h1>{story.title || path}</h1>
      {story.subtitle ? <p className="muted">{story.subtitle}</p> : null}
      {story.author ? <p className="muted">{story.author}</p> : null}
      {story.blocks.map((block, index) => (block.kind === 'part' ? <h2 key={index}>{block.text}</h2> : block.kind === 'chapter' ? <h3 key={index}>{block.text}</h3> : block.kind === 'scene' ? <h4 key={index}>{block.text}</h4> : <p key={index} className={`story-${block.style}`}>{block.text}</p>))}
      {story.truncated ? <p className="muted small">{t.storyTruncated}</p> : null}
    </article>
  )
}

/** Unsaved text per note: it outlives the editor, which a reload of the list or of the vault can take away. */
type Drafts = Map<string, { draft: string; base: string }>
interface NoteProps { backend: VaultBackend; note: LibNote; notes: LibNote[]; paths: Set<string>; onOpen: (path: string) => void; writable: boolean; drafts: Drafts; onDiscarded: () => void }

const MarkdownNote = ({ backend, note, notes, paths, onOpen, writable, drafts, onDiscarded }: NoteProps) => {
  const { t } = useKanti()
  const [reloadKey, setReloadKey] = useState(0)
  const file = useBytes(backend, note.path, reloadKey)
  const [kept] = useState(() => drafts.get(note.path))
  const [editing, setEditing] = useState(Boolean(kept))
  useVaultHold(editing)
  const { reload } = useVault()
  const [draft, setDraft] = useState(kept?.draft ?? '')
  const [base, setBase] = useState(kept?.base ?? '')
  useEffect(() => {
    if (editing && draft !== base) drafts.set(note.path, { draft, base })
    // The page shows the note anew once the editor is closed (it may be gone from the list).
    else if (drafts.delete(note.path) && !editing) onDiscarded()
  }, [drafts, note.path, editing, draft, base, onDiscarded])
  const [status, setStatus] = useState<'' | 'saving' | 'saved' | 'conflict' | 'failed'>('')
  const [message, setMessage] = useState('')
  const text = textOf(file.bytes) ?? ''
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
  const startEditing = () => { setDraft(text); setBase(text); setStatus(''); setMessage(''); setEditing(true) }
  const save = async () => {
    setStatus('saving')
    try {
      // The change is "replace the text I started from". If the file is no longer what I started from, nothing is written.
      await backend.update(note.path, (current) => {
        // Nor is a note that was deleted elsewhere written again.
        if (current === null || textOf(current) !== base) throw new VaultError('conflict', t.noteChangedElsewhere)
        return bytesOf(draft)
      })
      setStatus('saved')
      setEditing(false)
      setReloadKey((value) => value + 1)
    } catch (problem) {
      const code = problem instanceof VaultError ? problem.code : ''
      setStatus(code === 'conflict' ? 'conflict' : 'failed')
      setMessage(code === 'conflict' ? t.noteChangedElsewhere : code === 'refused' ? t.vaultRefusedSave : code === 'too-large' ? t.vaultTooLargeSave : t.vaultSaveFailed(problem instanceof Error ? problem.message : String(problem)))
      // The page learns of the refusal; it switches once the editor is closed.
      if (code === 'refused') void reload()
    }
  }
  // An open editor stays, whatever the file does meanwhile.
  if (file.loading && !editing) return <span className="spinner" aria-hidden="true" />
  if (file.error && !editing) return <Banner tone="warning" icon="warning">{t.noteFailed}</Banner>
  return (
    <>
      {writable || editing ? (
        <div className="note-tools">
          {editing ? (
            <>
              <Button icon="check" disabled={status === 'saving' || draft === base} onClick={() => void save()}>{status === 'saving' ? t.vaultBusy : t.saveNote}</Button>
              <Button tone="quiet" onClick={() => setEditing(false)}>{t.cancel}</Button>
              {draft !== base ? <span className="muted small">{t.noteUnsaved}</span> : null}
            </>
          ) : <Button tone="outline" icon="edit" onClick={startEditing}>{t.editNote}</Button>}
          {status === 'saved' && !editing ? <span className="muted small" role="status">{t.noteSaved}</span> : null}
        </div>
      ) : null}
      {message && status !== 'saved' ? <Banner tone="danger" icon="warning" action={status === 'conflict' ? <Button tone="outline" onClick={() => { setEditing(false); setStatus(''); setMessage(''); setReloadKey((value) => value + 1) }}>{t.noteReload}</Button> : undefined}>{message}</Banner> : null}
      {editing ? <textarea className="note-editor" aria-label={t.editNote} value={draft} onChange={(event) => setDraft(event.target.value)} spellCheck /> : <article className="md">{body}</article>}
    </>
  )
}

const NoteBody = (props: NoteProps) => {
  const { backend, note, paths } = props
  const { t } = useKanti()
  if (note.kind === 'markdown') return <MarkdownNote {...props} />
  if (note.kind === 'story') return <StoryView backend={backend} path={note.path} />
  return <BinaryNote backend={backend} note={note} paths={paths} fallback={t.fileOpenFailed} />
}

/**
 * The desktop drawing over a PDF: the `.famd` next to it, when it holds a plain drawing (not side pages), with the
 * payload that decides the ink frame (`pdfFrame`, text boxes, annotations).
 */
const usePdfInk = (backend: VaultBackend, note: LibNote, paths: Set<string>): { ink: InkDoc | null; payload: Record<string, unknown> | null } => {
  const companion = note.kind === 'pdf' ? note.path.replace(/\.pdf$/iu, '.famd') : ''
  // An empty path reads nothing (no companion in the vault).
  const file = useBytes(backend, companion && paths.has(companion) ? companion : '')
  return useMemo(() => {
    if (!companion || !file.bytes) return { ink: null, payload: null }
    try {
      const payload = readFamd(textOf(file.bytes) ?? '').payload
      if ((payload?.ink as { kind?: unknown } | undefined)?.kind === 'fanotes-pdf-side-pages') return { ink: null, payload }
      return { ink: collectPages(payload)[0]?.doc ?? null, payload }
    } catch { return { ink: null, payload: null } }
  }, [companion, file.bytes])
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

const kindIcon = (kind: LibNote['kind']) => (kind === 'story' || kind === 'markdown' || kind === 'famd' ? 'note' : 'open')

/** The note library of the account's vault: folders, recently edited, search, and a reader for every kind of file. */
export const Notes = () => {
  const kanti = useKanti()
  const { t, language, route } = kanti
  const vault = useVault()
  const down = useVaultDown()
  const backend = vault.backend
  const reload = vault.reload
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
  if (vault.mode === 'off') drafts.current.clear()
  const folder = route.params.get('ordner') || ''
  const selectedPath = route.params.get('notiz') || ''

  const load = useCallback(async () => {
    if (!backend) return
    // A list that cannot be loaded may mean the account was converted meanwhile: the vault finds out.
    try { setEntries(await backend.list()); setFailed(false) } catch { setFailed(true); void reload() }
  }, [backend, reload])
  useEffect(() => { void load() }, [load])

  const upIn = useCallback(async (picked: File[], target: string) => {
    if (!backend || !picked.length) return
    setUpload({ busy: t.uploadBusy(0, picked.length), message: '' })
    try {
      // A fresh list, so a name another device just created is not overwritten or doubled.
      const existing = (await backend.list()).map((entry) => entry.path)
      const summary = await uploadFiles(backend, picked, target, existing, (done, total) => setUpload({ busy: t.uploadBusy(done, total), message: '' }))
      setUpload({ busy: '', message: uploadMessage(summary, t) })
    } catch { setUpload({ busy: '', message: t.vaultUnavailable }) }
    await load()
  }, [backend, load, t])

  const notes = useMemo(() => libraryNotes(entries || []), [entries])
  const paths = useMemo(() => new Set((entries || []).map((entry) => entry.path)), [entries])
  const found = notes.find((note) => note.path === selectedPath) || null
  if (found) shown.current = found
  // A note with unsaved text stays open when a new list no longer has it.
  const gone = !found && entries !== null && drafts.current.has(selectedPath) && shown.current?.path === selectedPath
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
      <span className="note-row-main"><span className="note-row-title">{note.name}</span><small className="muted">{[note.folder, note.kind === 'markdown' ? '' : kindName(note.kind, t), note.mtimeMs ? dateLabel(new Date(note.mtimeMs).toISOString().slice(0, 10), language, { day: 'numeric', month: 'short', year: 'numeric' }) : ''].filter(Boolean).join(' · ')}</small></span>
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
              <NoteBody key={selected.path} backend={backend} note={selected} notes={notes} paths={paths} onOpen={openNote} writable={vault.actions.writable} drafts={drafts.current} onDiscarded={onDiscarded} />
            </>
          ) : <Empty icon="note">{t.pickNote}</Empty>}
        </Card>
      </div>
    </div>
  )
}

const kindName = (kind: LibNote['kind'], t: ReturnType<typeof useKanti>['t']): ReactNode =>
  ({ markdown: t.kindNote, famd: t.noteHandwriting, pdf: t.kindPdf, image: t.kindImage, audio: t.kindAudio, video: t.kindVideo, story: t.kindStory, other: t.kindFile })[kind]
