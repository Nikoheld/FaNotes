import { CircleAlert, File, FileText, Highlighter, LoaderCircle, PenLine, Pin, PinOff, Search, SquareArrowOutDownLeft, X, ZoomIn, ZoomOut } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import './notePopout.css'
import { InkPreviewLayer } from './components/InkPreviewLayer'
import type { MarkdownEditorHandle } from './components/MarkdownEditor'
import { NoteLinkLayer } from './components/NoteLinkLayer'
import { NoteTextFieldLayer } from './components/NoteTextFieldLayer'
import { PaperView } from './components/PaperView'
import { SafeBoundary } from './components/SafeBoundary'
import { StudyAnnotationLayer } from './components/StudyAnnotationLayer'
import { defaultSettingsForPlatform } from './defaults'
import { getUiLocale, setUiLanguage, uiText } from './i18n'
import { appCssVars, effectiveTheme, useSystemDark } from './lib/appTheme'
import { sanitizeCustomCss } from './lib/customCss'
import { useDesktopTheme } from './lib/desktopTheme'
import { requestPdfReveal } from './lib/docSearch/reveal'
import { isExternalNotePath } from './lib/externalNote'
import { headingLineForAnchor, pageFromAnchor, parseHyperlink, pdfPageLinkMarkdown } from './lib/hyperlinks'
import { shortcutLetter } from './lib/shortcutGuards'
import { isPrimaryModifier } from './lib/shortcutModifiers'
import { activateNoteLink, type NoteLinkRecord } from './lib/noteLink'
import type { NotePopoutApi, NotePopoutRequest, NotePopoutState } from './lib/notePopout'
import { parseNoteTextFields, type NoteTextField } from './lib/noteTextField'
import { normalizePaperStyle } from './lib/paperStyles'
import { announcePaperCameraMoved, loadPaperViewMemory, paperViewMemoryKey, recallPaperView } from './lib/paperViewMemory'
import { clampViewZoom, sharedPaperViewStore, writeSharedZoomMaxPercent, writeSharedZoomSpeed, zoomStepFromSpeed } from './lib/paperView'
import { readPdfMarks } from './lib/pdfTextMarks'
import { splitFitZoom } from './lib/workspaceNav'
import type { AppSettings, DrawingLibraryDocument, PaperStyle, WorksheetDocument } from './types'

const MarkdownEditor = lazy(() => import('./components/MarkdownEditor').then((module) => ({ default: module.MarkdownEditor })))
const PdfNoteView = lazy(() => import('./components/PdfNoteView').then((module) => ({ default: module.PdfNoteView })))
const DrawingBoard = lazy(() => import('./components/DrawingBoard').then((module) => ({ default: module.DrawingBoard })))
const WorksheetLayer = lazy(() => import('./components/WorksheetLayer').then((module) => ({ default: module.WorksheetLayer })))

const PDF_SLOT_ID = 'fanotes-popout-pdf-toolbar-slot'
const INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const WORKSHEET_MARKER = /<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->/gu
const NOTICE_MS = 5000
/** Paper above the first line when a note opens here for the first time, in screen px. */
const FIRST_LINE_GAP = 28

type Layers = {
  ink: DrawingLibraryDocument | null
  links: NoteLinkRecord[]
  fields: NoteTextField[]
  paper: PaperStyle | null
  worksheets: WorksheetDocument[]
  /** Which read this is: the ink board takes a newer page in place. */
  seq: number
}

const nothing = () => undefined
/** The board of this window only shows ink; it must never reach a file from here. */
const neverSave = async () => undefined

/** Handwriting, text boxes, links and pictures of the note, read again whenever the main window says they changed. */
const useNoteLayers = (state: NotePopoutState | null) => {
  const [layers, setLayers] = useState<Layers | null>(null)
  const path = state?.path
  const rev = state?.rev
  const markers = state ? `${INK_MARKER.exec(state.content)?.[1] ?? ''}|${[...state.content.matchAll(WORKSHEET_MARKER)].map((match) => match[1]).join()}` : ''
  const seqRef = useRef(0)
  useEffect(() => {
    if (!path) return undefined
    // A file outside the vault has no layers, whatever its text says.
    if (isExternalNotePath(path)) { setLayers({ ink: null, links: [], fields: [], paper: null, worksheets: [], seq: ++seqRef.current }); return undefined }
    let alive = true
    void (async () => {
      const [inkId, worksheetIds] = markers.split('|')
      const [companion, sheets] = await Promise.all([
        window.fanotes.readNoteCompanion?.(path).catch(() => undefined),
        Promise.allSettled((worksheetIds ? worksheetIds.split(',') : []).map((id) => window.fanotes.readWorksheet(id))),
      ])
      // The note's own companion first; the drawing library holds the ink of notes without one.
      const ink = companion?.ink ?? (inkId ? await window.fanotes.readFamdInk(path).catch(() => null) ?? await window.fanotes.readDrawing(inkId).catch(() => null) : null)
      if (!alive) return
      setLayers((current) => {
        // A read that failed says nothing about the note: what is shown stays.
        if (companion === undefined && current) return current
        return {
          ink: ink ?? null,
          links: Array.isArray(companion?.noteLinks) ? companion.noteLinks : [],
          fields: parseNoteTextFields(companion?.textFields),
          paper: companion?.paperStyle ?? null,
          worksheets: sheets.flatMap((sheet) => (sheet.status === 'fulfilled' ? [sheet.value] : [])),
          seq: ++seqRef.current,
        }
      })
    })()
    return () => { alive = false }
  }, [markers, path, rev])
  return layers
}

/**
 * A note or PDF in a window of its own: reading, searching, copying, marking and links. It never writes to the note;
 * marks go to the main window, which owns every open note (lib/notePopout.ts).
 */
export default function NotePopoutWindow() {
  const api = window.fanotes.notePopout as NotePopoutApi
  const [state, setState] = useState<NotePopoutState | null>(null)
  const [given, setGiven] = useState<Partial<AppSettings> | null>(null)
  const [onTop, setOnTop] = useState(false)
  const [notice, setNotice] = useState<{ text: string; at: number } | null>(null)
  const [boardKey, setBoardKey] = useState(0)
  const editorRef = useRef<MarkdownEditorHandle>(null)
  const paperRef = useRef<HTMLElement>(null)
  const stateRef = useRef(state)
  stateRef.current = state
  const settings = useMemo<AppSettings>(() => ({ ...defaultSettingsForPlatform(window.fanotes.platform), ...given }), [given])
  const systemDark = useSystemDark()
  const desktopTheme = useDesktopTheme(settings.theme === 'hyprland')
  const say = useCallback((text: string) => setNotice({ text, at: Date.now() }), [])

  useEffect(() => {
    document.documentElement.dataset.window = 'note-popout'
    let alive = true
    const take = (view: Awaited<ReturnType<NotePopoutApi['read']>>) => {
      if (!alive || !view) return
      const next = view.state
      if (next) setState((current) => (current && current.seq > next.seq ? current : next))
      if (view.settings) setGiven(view.settings)
      if (view.onTop !== undefined) setOnTop(view.onTop)
    }
    const off = api.onView(take)
    void api.read().then(take).catch(nothing)
    return () => { alive = false; off(); delete document.documentElement.dataset.window }
  }, [api])

  const theme = effectiveTheme(settings, systemDark, desktopTheme)
  const desktopVars = theme === 'hyprland' ? desktopTheme?.vars ?? null : null
  const cssVars = useMemo(() => appCssVars(settings, theme, desktopVars, false), [settings, theme, desktopVars])
  // Same as the main window: the theme class and tokens live on <body> so portaled menus are themed too.
  useLayoutEffect(() => {
    const { body, documentElement: root } = document
    const themeClass = `app-theme-${theme}`
    body.classList.add(themeClass)
    const names = Object.keys(cssVars)
    for (const name of names) body.style.setProperty(name, String((cssVars as Record<string, unknown>)[name]))
    const scheme = getComputedStyle(body).colorScheme.includes('light') ? 'light' : 'dark'
    root.dataset.theme = scheme
    root.style.colorScheme = scheme
    root.classList.toggle('motion-off', settings.reduceMotion)
    return () => {
      body.classList.remove(themeClass)
      for (const name of names) body.style.removeProperty(name)
      // Else the next theme would read this one's scheme back.
      root.style.colorScheme = ''
    }
  }, [theme, cssVars, settings.reduceMotion])
  useEffect(() => { if (given?.uiLanguage) void setUiLanguage(given.uiLanguage) }, [given?.uiLanguage])
  useEffect(() => {
    writeSharedZoomSpeed(settings.viewZoomSpeed)
    writeSharedZoomMaxPercent(settings.viewZoomMax ?? 800)
  }, [settings.viewZoomMax, settings.viewZoomSpeed])
  useEffect(() => {
    if (!notice) return undefined
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [notice])

  const ask = useCallback(async (request: NotePopoutRequest) => {
    const taken = await api.ask(request).catch(() => false)
    if (!taken) say(uiText('Das Hauptfenster antwortet gerade nicht.', 'The main window is not answering right now.'))
    return taken
  }, [api, say])
  const togglePin = useCallback(async () => setOnTop(await api.setOnTop(!onTop).catch(() => onTop)), [api, onTop])

  const reveal = useCallback((anchor: string) => {
    const current = stateRef.current
    if (!current) return
    if (current.pdf) {
      const page = pageFromAnchor(anchor)
      if (page) requestPdfReveal(current.path, page, '')
      return
    }
    const line = headingLineForAnchor(current.content, anchor)
    if (line) editorRef.current?.showLine(line)
  }, [])
  useEffect(() => api.onMessage((message) => {
    if (message.type === 'reveal') reveal(message.anchor)
    else say(uiText('Die Notiz hat sich gerade geändert. Markiere die Stelle noch einmal.', 'The note has just changed. Select the passage again.'))
  }), [api, reveal, say])

  const openLink = useCallback((href: string) => {
    const link = parseHyperlink(href)
    if (!link) { say(uiText('Der Link konnte nicht geöffnet werden.', 'The link could not be opened.')); return }
    if (link.kind === 'external') {
      void window.fanotes.openExternal(link.url).catch(() => say(uiText('Der Link konnte nicht geöffnet werden.', 'The link could not be opened.')))
      return
    }
    if (!link.target) { reveal(link.anchor); return }
    void ask({ type: 'link', href })
  }, [ask, reveal, say])

  const held = Boolean(state?.hold)
  const markText = useCallback(() => {
    const current = stateRef.current
    if (!current || current.hold) return
    const changes = editorRef.current?.highlightChanges()
    if (!changes?.length) { say(uiText('Wähle zuerst Text aus.', 'Select some text first.')); return }
    // The editor may be a moment behind what arrived: then its positions belong to the older text.
    if (editorRef.current?.getText() !== current.content) { say(uiText('Die Notiz hat sich gerade geändert. Markiere die Stelle noch einmal.', 'The note has just changed. Select the passage again.')); return }
    void ask({ type: 'mark-text', changes, seq: current.seq })
  }, [ask, say])

  const zoom = useSyncExternalStore(sharedPaperViewStore.subscribe, () => sharedPaperViewStore.read().zoom)
  const setZoom = useCallback((next: number) => sharedPaperViewStore.write({ ...sharedPaperViewStore.read(), zoom: clampViewZoom(next) }), [])
  const zoomStep = zoomStepFromSpeed(settings.viewZoomSpeed)

  const pdf = Boolean(state?.pdf)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isPrimaryModifier(event) || event.altKey) return
      const letter = shortcutLetter(event)
      if (letter === 'w' && !event.shiftKey) { event.preventDefault(); window.close() }
      else if (letter === 'o' && event.shiftKey) { event.preventDefault(); void ask({ type: 'return' }) }
      else if (!pdf && letter === 'f' && !event.shiftKey) { event.preventDefault(); editorRef.current?.openFind() }
      else if (!pdf && letter === 'h') { event.preventDefault(); if (event.shiftKey) markText() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [ask, markText, pdf])

  const layers = useNoteLayers(state)
  // The place in the note is kept per note; a rename while it is open must not lose it.
  const viewKeyRef = useRef('')
  if (!viewKeyRef.current && state) viewKeyRef.current = `window:${state.path}`
  // The paper has room to write above the text. A reader starts at the first line, unless something stands up there.
  const placedRef = useRef(false)
  useEffect(() => {
    if (placedRef.current || !state || pdf || !layers) return
    placedRef.current = true
    if (layers.ink || layers.fields.length || layers.links.length || layers.worksheets.length) return
    if (recallPaperView(loadPaperViewMemory(), paperViewMemoryKey(viewKeyRef.current))) return
    const until = performance.now() + 3000
    const place = () => {
      const scroller = document.querySelector('.note-popout-view')
      const first = scroller?.querySelector('.cm-line')
      if (!scroller || !first) {
        if (performance.now() < until) window.requestAnimationFrame(place)
        return
      }
      const gap = first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - FIRST_LINE_GAP
      if (gap <= 1) return
      scroller.scrollTop += gap
      announcePaperCameraMoved(scroller)
    }
    // After the sheet has placed itself in its first frames. Not cancelled by the next state: this runs once.
    window.requestAnimationFrame(() => window.requestAnimationFrame(place))
  }, [layers, pdf, state])
  const inkId = layers?.ink?.id
  const loadInk = useCallback(async () => layers?.ink ?? null, [layers])
  const sheets = useMemo(() => (layers?.worksheets ?? []).filter((sheet) => !pdf || sheet.kind === 'image'), [layers, pdf])
  // On the element, not in className: the ink and the PDF view keep classes of their own there.
  useLayoutEffect(() => { paperRef.current?.classList.toggle('has-worksheet', sheets.length > 0) })
  const marks = useMemo(() => (state?.pdf ? readPdfMarks(state.content) : []), [state?.content, state?.pdf])
  const copyPageLink = useCallback((page: number) => {
    const current = stateRef.current
    if (!current) return
    void navigator.clipboard.writeText(pdfPageLinkMarkdown(current.path, page, getUiLocale().startsWith('de') ? 'S.' : 'p.'))
      .then(() => say(uiText('Link zur Seite kopiert.', 'Link to this page copied.')), () => say(uiText('Kopieren hat nicht geklappt.', 'Copying did not work.')))
  }, [say])

  if (!state) return <div className="note-popout"><div className="note-popout-wait"><LoaderCircle className="spin" size={18} /></div></div>
  const { path, title } = state
  const paper = normalizePaperStyle(state.paper ?? layers?.paper ?? settings.paperStyle)
  const customCss = sanitizeCustomCss(settings.customCss)
  return (
    <div className={`note-popout theme-${theme}${settings.compactMode ? ' compact' : ''}${settings.reduceMotion ? ' no-motion' : ''}`} data-note-path={path}>
      {customCss && <style>{customCss}</style>}
      <header className="note-popout-bar">
        <span className="note-popout-title" data-i18n-ignore="" title={path}>
          {pdf ? <File aria-hidden="true" size={14} /> : <FileText aria-hidden="true" size={14} />}
          <strong>{title}</strong>
        </span>
        {pdf ? <div id={PDF_SLOT_ID} className="note-popout-pdf subject-book-pdf-toolbar" /> : (
          <div className="note-popout-tools" role="toolbar" aria-label="Ansicht">
            <button type="button" className="note-popout-step" title="Verkleinern (Strg+−)" aria-label="Verkleinern" onClick={() => setZoom(zoom - zoomStep)}><ZoomOut aria-hidden="true" size={15} /></button>
            <button type="button" className="note-popout-zoom" title="Blatt auf 100 % zurücksetzen" aria-label="Blatt auf 100 % zurücksetzen" onClick={() => setZoom(1)}>{Math.round(zoom * 100)} %</button>
            <button type="button" className="note-popout-step" title="Vergrößern (Strg++)" aria-label="Vergrößern" onClick={() => setZoom(zoom + zoomStep)}><ZoomIn aria-hidden="true" size={15} /></button>
            <button type="button" title="In der Notiz suchen (Strg+F)" aria-label="In der Notiz suchen" onClick={() => editorRef.current?.openFind()}><Search aria-hidden="true" size={15} /></button>
            <button type="button" title="Auswahl markieren (Strg+Umschalt+H)" aria-label="Auswahl markieren" disabled={held} onPointerDown={(event) => event.preventDefault()} onClick={markText}><Highlighter aria-hidden="true" size={15} /></button>
          </div>
        )}
        <div className="note-popout-tools">
          <button type="button" title="Im Hauptfenster bearbeiten" aria-label="Im Hauptfenster bearbeiten" onClick={() => void ask({ type: 'edit' })}><PenLine aria-hidden="true" size={15} /></button>
          <button type="button" className={onTop ? 'is-active' : ''} aria-pressed={onTop} title={onTop ? 'Nicht mehr im Vordergrund halten' : 'Im Vordergrund halten'} aria-label="Im Vordergrund halten" onClick={() => void togglePin()}>{onTop ? <PinOff aria-hidden="true" size={15} /> : <Pin aria-hidden="true" size={15} />}</button>
          <button type="button" title="Zurück ins Hauptfenster (Strg+Umschalt+O)" aria-label="Zurück ins Hauptfenster" onClick={() => void ask({ type: 'return' })}><SquareArrowOutDownLeft aria-hidden="true" size={15} /></button>
        </div>
      </header>
      {held && state.hold !== 'resolving' && (
        <div className="note-popout-hold" role="status">
          <CircleAlert aria-hidden="true" size={14} />
          <span>{state.hold === 'deleted' ? 'Diese Datei wurde ausserhalb von FaNotes gelöscht.' : 'Diese Notiz wurde ausserhalb von FaNotes geändert.'}</span>
          <button type="button" onClick={() => void ask({ type: 'edit' })}>Im Hauptfenster entscheiden</button>
        </div>
      )}
      <PaperView
        className={`unified-note-view note-popout-view is-main-pane paper-${pdf ? 'blank' : paper} ${pdf ? 'is-pdf-note' : ''}`}
        viewKey={viewKeyRef.current}
        showHud={false}
        openZoom={pdf ? undefined : splitFitZoom}
      >
        <article ref={paperRef} className={`unified-paper ${pdf ? 'is-pdf-note' : ''}`} data-i18n-ignore-attrs="aria-label" aria-label={title}>
          <Suspense fallback={<div className="pdf-note-status"><LoaderCircle className="spin" size={18} /></div>}>
            {pdf ? (
              <SafeBoundary name="PDF-Notiz" fallbackTitle="Der PDF-Viewer ist abgestürzt">
                <PdfNoteView
                  path={path}
                  title={title}
                  toolbarSlotId={PDF_SLOT_ID}
                  inputDisabled={held}
                  recordFrame={false}
                  quotes={marks}
                  onEditMarks={(edit) => { void ask({ type: 'mark-pdf', edit }) }}
                  textFields={layers?.fields}
                  onOpenUrl={openLink}
                  onCopyPageLink={copyPageLink}
                />
              </SafeBoundary>
            ) : (
              <div className="editor-pane">
                <SafeBoundary name="Notiz" fallbackTitle="Der Editor ist abgestürzt">
                  <MarkdownEditor
                    ref={editorRef}
                    content={state.content}
                    onChange={nothing}
                    onSave={nothing}
                    settings={settings}
                    notePath={path}
                    onOpenLink={openLink}
                    ariaLabel={title}
                    paperMode
                    readOnly
                  />
                </SafeBoundary>
              </div>
            )}
          </Suspense>
          {sheets.map((sheet) => (
            <Suspense key={`${sheet.id}:${layers?.seq}`} fallback={null}>
              <SafeBoundary name={`Arbeitsblatt ${sheet.title}`} fallbackTitle="Das Arbeitsblatt ist abgestürzt">
                <WorksheetLayer document={sheet} inputDisabled onSave={async (document) => document} pdfPages={pdf} />
              </SafeBoundary>
            </Suspense>
          ))}
          {!pdf && layers && (
            <SafeBoundary name="Handschrift" fallbackTitle="Die Handschrift-Vorschau ist abgestürzt">
              <InkPreviewLayer load={loadInk} initial={layers.ink} smoothing={settings.smoothing} />
            </SafeBoundary>
          )}
          {pdf && layers?.ink && (
            <Suspense fallback={null}>
              <SafeBoundary name="Handschrift" fallbackTitle="Die Handschrift-Vorschau ist abgestürzt">
                <DrawingBoard
                  key={`${inkId}:${boardKey}`}
                  settings={settings}
                  drawingId={inkId}
                  initialDrawingJson={layers.ink.drawingJson}
                  packedInk={layers.ink.packedInk}
                  externalInkSeq={layers.seq}
                  onExternalInkRefused={() => setBoardKey((value) => value + 1)}
                  inline
                  inputActive={false}
                  sectionsEnabled={false}
                  onSaveDrawing={neverSave}
                  onInsertMarkdown={() => false}
                />
              </SafeBoundary>
            </Suspense>
          )}
          {layers && (
            <>
              <NoteLinkLayer
                links={layers.links}
                placing={false}
                pdf={pdf}
                sidePages={pdf ? false : undefined}
                inkPage={!pdf && Boolean(layers.ink)}
                noteKey={path}
                onPlace={nothing}
                onActivate={(link) => { const target = activateNoteLink(link); if (target) void ask({ type: 'open', path: target }) }}
                onSelect={nothing}
              />
              {/* The boxes show their text for reading and copying. */}
              <div className="note-popout-fields" onBeforeInputCapture={(event) => event.preventDefault()}>
                <NoteTextFieldLayer
                  fields={layers.fields}
                  placing={false}
                  pdf={pdf}
                  sidePages={pdf ? false : undefined}
                  inkPage={!pdf && Boolean(layers.ink)}
                  noteKey={path}
                  settings={settings}
                  readOnly
                  onPlace={nothing}
                  onText={nothing}
                  onGeometry={nothing}
                  onStyle={nothing}
                  onRemove={nothing}
                  onOpenLink={openLink}
                />
              </div>
              <StudyAnnotationLayer path={path} pdf={pdf} open={false} onClose={nothing} />
            </>
          )}
        </article>
      </PaperView>
      {notice && (
        <div className="note-popout-notice" role="status" key={notice.at}>
          <span>{notice.text}</span>
          <button type="button" aria-label="Hinweis schließen" onClick={() => setNotice(null)}><X aria-hidden="true" size={13} /></button>
        </div>
      )}
    </div>
  )
}
