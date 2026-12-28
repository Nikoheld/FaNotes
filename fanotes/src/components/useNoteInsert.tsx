import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { uiText } from '../i18n'
import { isModalOpen, isTextEntryTarget } from '../lib/keyboardContext'
import { isPdfNotePath } from '../lib/famd'
import { leastPart, strokeRhythm } from '../../electron/note-insert/core.mjs'
import { insertStep, lastPenStroke } from '../lib/carriedInk'
import { measureAnchor, textColumn } from '../lib/noteInsert/measure'
import { holdLive } from '../lib/noteInsert/liveGate'
import { NoteInsertProblem, noteInsertMessage } from '../lib/noteInsert/messages'
import type { InsertPosition, InsertResult, InsertRun } from '../lib/noteInsert/run'
import { endRedo, nextInsertStep, setStepState, withNewStep, type InsertStep, type NoteDepths } from '../lib/noteInsert/steps'
import type { AppSettings, VaultEntry } from '../types'
import type { InsertNoteChoice } from './InsertNoteDialog'
import type { DrawingBoardHandle } from './DrawingBoard'
import type { MarkdownEditorHandle } from './MarkdownEditor'
import type { SheetJob } from './NoteInsertSheet'

const InsertNoteDialog = lazy(() => import('./InsertNoteDialog').then((module) => ({ default: module.InsertNoteDialog })))
const NoteInsertSheet = lazy(() => import('./NoteInsertSheet').then((module) => ({ default: module.NoteInsertSheet })))

type Action = { label: string; run: () => void }

/** What "insert a note" uses of the app. Read at the moment it is needed, never kept. */
export type NoteInsertApp = {
  path: string | null
  title: string
  /** A file outside the vault, a paused or locked note, a note open together with others. */
  locked: 'held' | 'live' | null
  /** The open note's live document is there (`locked` is 'live' already while it is being joined). */
  joined: boolean
  /** The same for any note, also one that was only just left. */
  isLive: (path: string) => boolean
  /** Shared for editing, by a link or with a person, also while the other one has not accepted yet. */
  isShared: (path: string) => boolean
  tree: readonly VaultEntry[]
  settings: AppSettings
  square: number
  maxBytes?: number
  inkOpen: boolean
  paperRef: RefObject<HTMLElement | null>
  editorRef: RefObject<MarkdownEditorHandle | null>
  boardRef: RefObject<DrawingBoardHandle | null>
  toast: (message: string, kind?: 'success' | 'error' | 'info', action?: Action) => void
  ensureNoteFormat: () => Promise<boolean>
  save: () => Promise<boolean>
  /**
   * Saves everything and keeps the open board from writing until the returned function is called: the files are about to be
   * written by the main process, and a save from before must not come after that. Null when something could not be saved.
   */
  hold: () => Promise<(() => void) | null>
  text: (path: string) => string
  /** The note was rewritten on disk: text, ink, text boxes, links and pictures are read again. */
  show: (path: string, text: string) => Promise<void>
  /** The same for a note in a tab that is not the open one: only its text is held. */
  refreshTab: (path: string, text: string) => Promise<unknown>
  /** A PDF note whose PDF changed is closed and opened again at `page`. */
  reopenPdf: (path: string, page: number) => Promise<void>
  /** The step is written and the sheet stands still: strokes drawn meanwhile join the new board. */
  joinCarried: () => void
  /** Waits for the running step (`step`). False: it takes too long. */
  stepDone: () => Promise<boolean>
  /** The pictures and documents of the open note are read; until then nothing on the sheet says that they are still to come. */
  worksheetsRead: () => boolean
  openFile: (file: File) => void
}

type Request = { path: string; title: string; dropped: File | null; page: number | null }

const notesOf = (entries: readonly VaultEntry[], into: InsertNoteChoice[] = []) => {
  for (const entry of entries) {
    if (entry.kind === 'folder') notesOf(entry.children ?? [], into)
    else if (/\.(?:md|markdown|famd|pdf)$/iu.test(entry.relativePath)) {
      const parts = entry.relativePath.split('/')
      into.push({ path: entry.relativePath, title: (parts.pop() ?? '').replace(/\.(?:md|markdown|famd|pdf)$/iu, ''), folder: parts.join('/') })
    }
  }
  return into
}

const frame = () => new Promise<void>((resolve) => { window.requestAnimationFrame(() => resolve()) })
const until = async (done: () => boolean, ms: number) => {
  const end = performance.now() + ms
  while (!done() && performance.now() < end) await frame()
  return done()
}

/** The page a PDF note shows in the middle of the window. */
const shownPage = (paper: HTMLElement | null) => {
  const pages = [...(paper?.querySelectorAll<HTMLElement>('.pdf-note-page') ?? [])]
  const middle = window.innerHeight / 2
  let best = 1
  let distance = Infinity
  pages.forEach((page, index) => {
    const box = page.getBoundingClientRect()
    const away = box.top <= middle && box.bottom >= middle ? 0 : Math.min(Math.abs(box.top - middle), Math.abs(box.bottom - middle))
    if (away < distance) { distance = away; best = index + 1 }
  })
  return best
}

export function useNoteInsert(app: NoteInsertApp): {
  start: () => void
  /** A `.fanote` dropped on the page of the open note; false when there is no note to insert it into. */
  drop: (file: File) => boolean
  historyStep: (direction: 'undo' | 'redo') => boolean
  /** The user wrote, drew or erased something in the note (no undo, no redo). */
  newWork: (path: string) => void
  /** Settled once the running step is through, with what was drawn meanwhile on the new board. Null: no step. */
  step: () => Promise<void> | null
  /** Someone waits for the running step: once it is written it is measured as the sheet stands, still moving or not. */
  hurry: () => void
  /** Other work that rewrites the open note's file, as a step of its own: never together with another step or an insertion. */
  alone: <T>(work: () => Promise<T>) => Promise<T>
  element: ReactNode
} {
  const appRef = useRef(app)
  appRef.current = app
  const [request, setRequest] = useState<Request | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [job, setJob] = useState<SheetJob | null>(null)
  const runRef = useRef<{ cancelled: boolean; sessionId: string | null } | null>(null)
  const stepsRef = useRef<InsertStep[]>([])
  const steppingRef = useRef<{ done: Promise<void>; end: () => void } | null>(null)
  /** `hurry` was called during the running step. */
  const hurryRef = useRef(false)
  /** Undo and redo keys pressed while a step was still being written; they follow it in order. */
  const waitingRef = useRef<Array<{ direction: 'undo' | 'redo'; path: string; at: number }>>([])
  /** The notes whose page an undo or redo wrote and that were not yet measured on their sheet, by path. */
  const unmeasuredRef = useRef(new Map<string, { stepId: string; stored: number; release: () => void }>())
  const setUnmeasured = useCallback((path: string, stepId: string, stored: number | null) => {
    const release = unmeasuredRef.current.get(path)?.release
    if (stored) unmeasuredRef.current.set(path, { stepId, stored, release: release ?? holdLive(path) })
    else { unmeasuredRef.current.delete(path); release?.() }
    insertStep.unmeasured = unmeasuredRef.current.size > 0
  }, [])
  /**
   * While the note is shared for editing an insertion is neither taken back nor brought back: the files would be written
   * behind the live document. That one need not be open here: the other person can have made it while another note was open,
   * and it stays until the share ends. A join that begins during a step waits for it (liveGate.ts).
   */
  const isTogether = useCallback((step: InsertStep) => {
    const { path, locked, isLive, isShared } = appRef.current
    return (path === step.path && locked === 'live') || isLive(step.path) || isShared(step.path)
  }, [])

  const beginStep = useCallback(() => {
    if (!unmeasuredRef.current.size) insertStep.drawn.clear()
    let end = () => {}
    const done = new Promise<void>((resolve) => { end = resolve })
    const letJoin = holdLive()
    hurryRef.current = false
    steppingRef.current = { done, end: () => { letJoin(); end() } }
    insertStep.running = true
  }, [])

  const depths = useCallback((): NoteDepths => ({
    text: appRef.current.editorRef.current?.historyDepth() ?? null,
    ink: appRef.current.boardRef.current?.historyDepth() ?? null,
  }), [])
  /** The same right after a step was written and shown on a new board: what is drawn since comes after it. */
  const depthsAfterStep = useCallback((): NoteDepths => ({ ...depths(), ink: appRef.current.boardRef.current?.loadedDepth() ?? null }), [depths])

  /** The open sheet now: how much of it the stored ink page covers (0: unknown), and its height. */
  const sheetNow = useCallback(() => {
    const { boardRef: { current: board }, paperRef: { current: paper } } = appRef.current
    return { shown: board?.storedPageHeight() ?? 0, height: paper?.offsetHeight ?? 0, column: paper ? textColumn(paper) : 0 }
  }, [])

  /**
   * Waits until the sheet stands still: text, pictures and ink of the note as it is on disk are laid out. `hurries`: not once
   * someone waits for the step. The board has its page by then in any case: what is drawn next belongs on it.
   */
  const settled = useCallback(async (hurries = false) => {
    let last = ''
    let calm = 0
    let ready = 0
    await until(() => {
      ready = appRef.current.boardRef.current && !appRef.current.boardRef.current.historyDepth() ? 0 : ready + 1
      if (hurries && hurryRef.current && ready >= 6) return true
      const paper = appRef.current.paperRef.current
      // `has-worksheet` comes and goes a moment after its blocks, and moves everything (styles.css: the writing room below the text).
      const loading = !appRef.current.worksheetsRead() || Boolean(paper?.querySelector('.worksheet-skeleton, .pdf-note-status')) || Boolean(paper && !paper.classList.contains('is-pdf-note') && Boolean(paper.querySelector('.worksheet-layer')) !== paper.classList.contains('has-worksheet')) || Boolean(appRef.current.boardRef.current && !appRef.current.boardRef.current.historyDepth())
      const now = `${paper?.offsetHeight}:${paper?.offsetWidth}:${paper?.querySelectorAll('.worksheet-layer, .note-text-field').length}`
      calm = !loading && now === last ? calm + 1 : 0
      last = now
      return calm >= 6
    }, 6_000)
  }, [])

  /** A sheet that became higher than its stored ink page allows for shows the ink in another part than it was planned in. */
  const isStretched = useCallback((paper: HTMLElement, stored: number | null) => {
    const { shown } = sheetNow()
    return Boolean(stored && shown && paper.classList.contains('has-worksheet') && Math.abs(shown - stored * (paper.dataset.sheetImages ? leastPart(textColumn(paper)) : 1)) > 1.5)
  }, [sheetNow])

  /** The correction in the main process, and its result on the page. Null: not now. */
  const adjust = useCallback(async (path: string, stepId: string, dy: number) => {
    // Saved before, never after: the sheet just grew, and a pen layer that still has that to save would otherwise write
    // its ink from before the correction over the corrected one.
    const release = await appRef.current.hold()
    if (!release) return null
    try {
      const answer = await window.fanotes.noteInsert!.adjust(stepId, dy, { ...sheetNow(), drawn: [...insertStep.drawn].filter(({ points }) => points.length).map(strokeRhythm) })
      if (!answer.ok) return null
      await appRef.current.show(path, answer.value.text)
      return answer.value
    } finally { release() }
  }, [sheetNow])

  /**
   * The text is laid out anew after an undo or redo and can come out a little higher than its ink page: nothing may be
   * drawn, moved or taken back while the page is shown stretched. What cannot be measured now (the note was left, its page
   * could not be saved) is when the note is laid out next; until then its ink stays as it was written.
   */
  const measureStep = useCallback(async () => {
    for (let round = 0; round < 4; round += 1) {
      const { paperRef: { current: paper }, path, locked, joined } = appRef.current
      const wanted = path ? unmeasuredRef.current.get(path) : null
      if (!path || !wanted || !paper || locked === 'held' || joined) return
      if (paper.classList.contains('has-worksheet')) {
        if (!sheetNow().shown) return
        if (isStretched(paper, wanted.stored)) {
          const value = round < 3 ? await adjust(path, wanted.stepId, 0) : null
          if (!value) return
          setUnmeasured(path, wanted.stepId, value.sheet ?? wanted.stored)
          await settled(true)
          continue
        }
      }
      setUnmeasured(path, wanted.stepId, null)
      return
    }
  }, [adjust, isStretched, setUnmeasured, settled, sheetNow])

  const begin = useCallback(async (dropped: File | null) => {
    if (runRef.current) return
    if (!window.fanotes.noteInsert) return
    if (!appRef.current.path) { appRef.current.toast('Öffne zuerst eine Notiz, dann eine andere einfügen.', 'info'); return }
    if (!await appRef.current.ensureNoteFormat()) return
    await frame()
    const now = appRef.current
    if (!now.path) return
    if (now.locked) {
      now.toast(now.locked === 'live' ? noteInsertMessage('live') : 'Diese Notiz ist gerade gesperrt. Versuche es gleich noch einmal.', 'info')
      return
    }
    setError(null)
    setProgress(0)
    setRequest({ path: now.path, title: now.title, dropped, page: isPdfNotePath(now.path) ? shownPage(now.paperRef.current) : null })
  }, [])

  const cancel = useCallback(() => {
    const run = runRef.current
    if (!run) { setRequest(null); return }
    run.cancelled = true
    if (run.sessionId) void window.fanotes.noteInsert?.close(run.sessionId)
    void import('../lib/pdfInsertJob').then((module) => module.cancelPdfInsertJobs())
  }, [])

  /** A step is done: the keys pressed meanwhile come now, as if pressed now (the next may be the editor's own step). */
  const finishStep = useCallback(() => {
    const step = steppingRef.current
    steppingRef.current = null
    appRef.current.joinCarried()
    insertStep.running = false
    step?.end()
    // A key pressed before a stroke meant the page without it: it must not take the stroke back.
    waitingRef.current = waitingRef.current.filter((key) => key.at > lastPenStroke.at)
    while (waitingRef.current.length && !steppingRef.current) {
      const { direction, path } = waitingRef.current.shift()!
      if (path !== appRef.current.path || isModalOpen()) { waitingRef.current = []; return }
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: direction === 'undo' ? 'z' : 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: direction === 'redo', bubbles: true, cancelable: true }))
    }
  }, [])

  /** Takes the inserted part back or brings it back (`undo`, `redo` of the whole note). */
  const change = useCallback(async (step: InsertStep, direction: 'undo' | 'redo') => {
    const api = window.fanotes.noteInsert
    if (!api) return
    // The button of the message, pressed while another step runs. A key waits in `historyStep`.
    while (steppingRef.current) if (!await appRef.current.stepDone()) { appRef.current.toast(noteInsertMessage('unsaved'), 'info'); return }
    if (step.state !== (direction === 'undo' ? 'in' : 'out')) return
    if (isTogether(step)) { appRef.current.toast(noteInsertMessage('live'), 'info'); return }
    beginStep()
    let release: (() => void) | null = null
    try {
      const { current } = appRef
      const open = current.path === step.path
      if (open && !(release = await current.hold())) throw new NoteInsertProblem('unsaved')
      const answer = await api[direction](step.id, open ? sheetNow() : undefined)
      if (!answer.ok) {
        if (answer.code === 'step-gone') stepsRef.current = stepsRef.current.filter((item) => item.id !== step.id)
        current.toast(noteInsertMessage(answer.code), 'info')
        return
      }
      setStepState(step, direction === 'undo' ? 'out' : 'in')
      setUnmeasured(step.path, step.id, isPdfNotePath(step.path) ? null : answer.value.sheet)
      if (appRef.current.path !== step.path) {
        // Its tab still has the text from before: opened with that, the sheet would be laid out for it and keep that height.
        if (!isPdfNotePath(step.path)) await appRef.current.refreshTab(step.path, answer.value.text)
        return
      }
      if (isPdfNotePath(step.path)) await appRef.current.reopenPdf(step.path, shownPage(appRef.current.paperRef.current))
      else await appRef.current.show(step.path, answer.value.text)
      release?.()
      release = null
      await settled(true)
      const { ink } = depthsAfterStep()
      await measureStep()
      if (appRef.current.path === step.path) step.depths = { ...depths(), ink }
    } catch (problem) {
      appRef.current.toast(noteInsertMessage(problem instanceof NoteInsertProblem ? problem.code : 'failed'), 'error')
    } finally { release?.(); finishStep() }
  }, [beginStep, depths, depthsAfterStep, finishStep, isTogether, measureStep, setUnmeasured, settled, sheetNow])

  // Taken out by the message's button while another note was open, or left before it was measured.
  useEffect(() => {
    let tries = 0
    let timer = 0
    const measure = async () => {
      if (!app.path || !unmeasuredRef.current.has(app.path) || app.locked === 'held' || app.joined || runRef.current) return
      if (steppingRef.current) { if ((tries += 1) < 20) timer = window.setTimeout(() => { void measure() }, 500); return }
      beginStep()
      try {
        await settled(true)
        await measureStep()
      } finally { finishStep() }
    }
    const again = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { void measure() }, 300) }
    void measure()
    window.addEventListener('resize', again)
    return () => { window.clearTimeout(timer); window.removeEventListener('resize', again) }
  }, [app.inkOpen, app.joined, app.locked, app.path, beginStep, finishStep, measureStep, settled])

  const historyStep = useCallback((direction: 'undo' | 'redo') => {
    const path = appRef.current.path
    // A key pressed while a step is being written waits for it: it must not reach an older step.
    if (steppingRef.current) {
      if (path) waitingRef.current.push({ direction, path, at: window.event?.timeStamp ?? performance.now() })
      return true
    }
    if (!path || !stepsRef.current.length) return false
    const now = depths()
    const step = nextInsertStep(stepsRef.current, path, direction, now)
    const log = (window as unknown as { __noteInsertTrace?: unknown }).__noteInsertTrace // test-only
    if (Array.isArray(log)) log.push(`${direction}: ${step ? 'taken' : 'not next'}; now ${JSON.stringify(now)}; steps ${JSON.stringify(stepsRef.current.map(({ path: of, state, depths: known }) => [of, state, known]))}`)
    if (!step) return false
    void change(step, direction)
    return true
  }, [change, depths])

  // Ctrl+Z with the focus on neither the text nor the pen layer (both answer first): a PDF note that is being read, the
  // toolbar right after the pen was picked.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || isModalOpen() || isTextEntryTarget(event.target)) return
      const key = event.key.toLowerCase()
      const direction = key === 'y' || (key === 'z' && event.shiftKey) ? 'redo' : key === 'z' ? 'undo' : null
      if (direction && historyStep(direction)) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [historyStep])

  useEffect(() => window.fanotes.noteInsert?.onProgress(({ sessionId, value }) => {
    if (runRef.current?.sessionId === sessionId) setProgress(0.45 + value * 0.5)
  }), [])

  /** The note shows the result; what the sheet laid out differently than planned is put right, then the steps are counted. */
  const arrive = useCallback(async (target: { path: string; pdf: boolean }, result: InsertResult, release: () => void) => {
    if (target.pdf) {
      await appRef.current.reopenPdf(target.path, (result.info.after ?? 0) + 1)
      release()
      await settled()
      return depthsAfterStep().ink
    }
    await appRef.current.show(target.path, result.text)
    release()
    const { anchor } = result.info
    if (anchor?.kind === 'flow') await until(() => Boolean(appRef.current.paperRef.current?.querySelector(`.worksheet-layer[data-worksheet-id="${CSS.escape(anchor.id)}"]`)), 5_000)
    await settled()
    const { ink } = depthsAfterStep()
    // Measured again after a correction: a sheet that was still moving the first time is put right by the second.
    let planned = anchor?.y ?? 0
    let stored = result.info.sheet
    for (let round = 0; round < 3; round += 1) {
      const paper = appRef.current.paperRef.current
      if (!paper || appRef.current.path !== target.path) break
      const real = anchor ? measureAnchor(paper, anchor) : planned
      if (real === null || (Math.abs(real - planned) <= 0.5 && !isStretched(paper, stored))) break
      const value = await adjust(target.path, result.stepId, real - planned)
      if (!value) break
      stored = value.sheet
      planned = real
      await settled()
    }
    if (anchor?.kind === 'text' && !appRef.current.inkOpen) appRef.current.editorRef.current?.showLine(result.text.slice(0, anchor.offset).split('\n').length)
    return ink
  }, [adjust, depthsAfterStep, isStretched, settled])

  const insert = useCallback(async (source: InsertRun['source'], position: InsertPosition) => {
    if (!request || runRef.current) return
    const run = { cancelled: false, sessionId: null as string | null }
    runRef.current = run
    setBusy(true)
    setError(null)
    setProgress(0.02)
    const target = { path: request.path, pdf: isPdfNotePath(request.path) }
    const held = { release: () => {} }
    const letJoin = holdLive()
    try {
      while (steppingRef.current) if (!await appRef.current.stepDone()) throw new NoteInsertProblem('unsaved')
      if (appRef.current.path !== target.path) throw new NoteInsertProblem('switched')
      // Opened by the other person while the dialog was there.
      if (appRef.current.locked === 'live') throw new NoteInsertProblem('live')
      const { runNoteInsert } = await import('../lib/noteInsert/run')
      const result = await runNoteInsert({
        source, target, position,
        currentPage: request.page ?? 1,
        settings: appRef.current.settings,
        square: appRef.current.square,
        maxBytes: appRef.current.maxBytes,
        tree: () => appRef.current.tree,
        paper: () => (appRef.current.path === target.path ? appRef.current.paperRef.current : null),
        shown: () => appRef.current.boardRef.current?.storedPageHeight() ?? null,
        save: () => appRef.current.save(),
        hold: async () => {
          const release = await appRef.current.hold()
          if (release) held.release = release
          return release
        },
        text: () => appRef.current.text(target.path),
        settled,
        layOut: (opened, pictures, maxHeight) => new Promise((resolve) => {
          const id = opened.sessionId
          setJob({ id, text: opened.body, notePath: opened.notePath ?? `einfuegen:${id}.md`, pictures, maxHeight, done: (blocks) => { setJob(null); resolve(blocks) } })
        }),
        progress: (value) => setProgress(value),
        cancelled: () => run.cancelled,
        onSession: (sessionId) => { run.sessionId = sessionId },
      })
      const step: InsertStep = { id: result.stepId, path: target.path, state: 'in', depths: { text: null, ink: null } }
      beginStep()
      try {
        const ink = await arrive(target, result, () => held.release())
        step.depths = { ...depths(), ink }
      } catch (problem) { finishStep(); throw problem }
      const next = withNewStep(stepsRef.current, step)
      stepsRef.current = next.steps
      if (next.dropped.length) void window.fanotes.noteInsert?.forget(next.dropped)
      // In one go: a Ctrl+Z between the dialog and the end of the step would wait for it, and the next stroke would drop it.
      flushSync(() => setRequest(null))
      finishStep()
      appRef.current.toast(uiText('Notiz eingefügt.', 'Note inserted.'), 'success', { label: 'Rückgängig', run: () => { if (step.state === 'in') void change(step, 'undo') } })
    } catch (problem) {
      const code = problem instanceof NoteInsertProblem ? problem.code : 'failed'
      if (!(problem instanceof NoteInsertProblem)) console.warn('FaNotes: note insert:', problem)
      if (run.cancelled || code === 'cancelled') setRequest(null)
      else setError(noteInsertMessage(code))
    } finally {
      held.release()
      letJoin()
      if (run.sessionId) void window.fanotes.noteInsert?.close(run.sessionId)
      runRef.current = null
      setJob(null)
      setBusy(false)
    }
  }, [arrive, beginStep, change, depths, finishStep, request, settled])

  const notes = useMemo(() => (request ? notesOf(app.tree) : []), [app.tree, request])
  const start = useCallback(() => { void begin(null) }, [begin])
  const drop = useCallback((file: File) => {
    if (!window.fanotes.noteInsert || !appRef.current.path) return false
    void begin(file)
    return true
  }, [begin])

  const element = request && (
    <Suspense fallback={null}>
      <InsertNoteDialog
        title={request.title}
        dropped={request.dropped?.name ?? null}
        notes={notes}
        openPath={request.path}
        page={request.page}
        busy={busy}
        progress={progress}
        error={error}
        onInsert={(notePath, position) => {
          const file = request.dropped ? window.fanotes.noteInsert?.pathOf(request.dropped) ?? null : null
          if (notePath) void insert({ notePath }, position)
          else if (file) void insert({ file }, position)
          else setError(noteInsertMessage('source-gone'))
        }}
        onPickFile={(position) => {
          void window.fanotes.noteInsert?.pick().then((answer) => {
            if (!answer.ok) setError(noteInsertMessage(answer.code))
            else if (answer.value) void insert({ file: answer.value }, position)
          })
        }}
        onOpenFile={() => { const file = request.dropped; setRequest(null); if (file) appRef.current.openFile(file) }}
        onCancel={cancel}
      />
      {job && <NoteInsertSheet job={job} settings={app.settings} />}
    </Suspense>
  )
  const step = useCallback(() => steppingRef.current?.done ?? null, [])
  const hurry = useCallback(() => { hurryRef.current = true }, [])
  const alone = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    while (steppingRef.current && !runRef.current) if (!await appRef.current.stepDone()) break
    if (steppingRef.current || runRef.current) throw new Error('Diese Notiz ist gerade gesperrt. Versuche es gleich noch einmal.')
    beginStep()
    try { return await work() } finally { finishStep() }
  }, [beginStep, finishStep])
  const newWork = useCallback((path: string) => endRedo(stepsRef.current, path), [])
  return { start, drop, historyStep, newWork, step, hurry, alone, element }
}
