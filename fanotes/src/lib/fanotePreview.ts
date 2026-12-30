import { originalName } from '../../electron/windowsNames.mjs'
/**
 * Renderer side of `preview.pdf` for .fanote notes (docs/FANOTE_FORMAT.md 6). The main process asks when a note's
 * preview is stale and the note has been idle; the answer is a PDF made by the existing export code, or null.
 *
 * - Text notes without handwriting or pictures render headless from their Markdown (any note, open or not).
 * - Handwriting notes, text notes with ink or pictures, and marked PDF notes need the open sheet: they render only
 *   while the note is the active one and the window is in the background, so the export never disturbs the view.
 * Unmarked PDF notes never reach the renderer: their preview is the document itself.
 */
import type { FanotePreviewRequest } from '../types'

export type FanotePreviewDeps = {
  /** Logical path of the note open in the editor, or null. */
  activePath: () => string | null
  /** Renders the active note with the open sheet (the export dialog's code path). */
  renderActive: (path: string) => Promise<Uint8Array | null>
  /** How long one render may hold the queue (tests shorten it). */
  renderLimitMs?: number
}

/** A render that never ends lets the next one go on after this long. */
const RENDER_LIMIT_MS = 90_000

const withinLimit = <T,>(work: Promise<T>, limitMs: number): Promise<T | null> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve(null), limitMs)
  work.then(resolve, reject).finally(() => clearTimeout(timer))
})

const INK_OR_PICTURE = /<!--\s*fanotes-(?:ink|worksheet):/u

const titleOf = (path: string) => originalName(path.split('/').pop() ?? path).replace(/\.(?:md|markdown|famd|pdf)$/iu, '')

const windowInBackground = () => typeof document !== 'undefined' && (document.hidden || !document.hasFocus())

/** A text note's PDF from its Markdown alone (the same export the dialog uses with default options). */
export const renderTextNotePreview = async (path: string, text?: string): Promise<Uint8Array | null> => {
  const note = typeof text === 'string' ? text : await window.fanotes.readFile(path)
  if (INK_OR_PICTURE.test(note)) return null
  const { exportTextNote, createVaultImageResolver } = await import('./noteExport')
  const { DEFAULT_NOTE_EXPORT_OPTIONS } = await import('./noteExport/types')
  // The note is not laid out here, so its text boxes follow after the text. When they cannot be read, there is no preview rather than one without them.
  const boxes = (await window.fanotes.readNoteCompanion?.(path))?.textFields ?? []
  const markdown = boxes.length ? (await import('./noteExport/worksheetExport')).noteWithTextBoxes(note, boxes) : note
  const file = await exportTextNote({
    markdown,
    title: titleOf(path),
    resolveImage: createVaultImageResolver(path, (relativePath) => window.fanotes.readAssetBytes(relativePath)),
  }, { ...DEFAULT_NOTE_EXPORT_OPTIONS, format: 'pdf' })
  return new Uint8Array(await file.blob.arrayBuffer())
}

export const renderFanotePreview = async (request: FanotePreviewRequest, deps: FanotePreviewDeps): Promise<Uint8Array | null> => {
  if (request.kind === 'markdown') {
    const headless = await renderTextNotePreview(request.path, request.markdown)
    if (headless) return headless
    // A note being converted renders from its own text only: the open sheet may show another file.
    if (typeof request.markdown === 'string') return null
  }
  if (request.kind === 'story') return null
  if (deps.activePath() !== request.path || !windowInBackground()) return null
  return deps.renderActive(request.path)
}

/** Answers the main process's preview requests until the returned function is called. */
export const installFanotePreviewRenderer = (deps: FanotePreviewDeps): (() => void) => {
  const api = window.fanotes
  if (!api?.onFanotePreviewRequest || !api.fanotePreviewResult) return () => {}
  let busy = Promise.resolve()
  /** False when the main process no longer waits for this request. */
  const acknowledge = async (requestId: number) => {
    try {
      return await api.fanotePreviewAck?.(requestId) !== false
    } catch {
      return true
    }
  }
  return api.onFanotePreviewRequest((request) => {
    // At once, before the queue: the main process stops waiting for a request nobody took (it waits 30 s for a render).
    void acknowledge(request.requestId)
    // One render at a time: printToPDF and the sheet export are heavy.
    busy = busy.then(async () => {
      // Asked again at its turn: what the main process gave up meanwhile is not rendered.
      if (!await acknowledge(request.requestId)) return
      let bytes: Uint8Array | null = null
      try {
        bytes = await withinLimit(renderFanotePreview(request, deps), deps.renderLimitMs ?? RENDER_LIMIT_MS)
      } catch (error) {
        console.warn('FaNotes: Vorschau konnte nicht erstellt werden:', error instanceof Error ? error.message : error)
      }
      // A throw here (also a synchronous one from the bridge) must not reject `busy`: every later render chains on it.
      try {
        await api.fanotePreviewResult?.(request.requestId, bytes)
      } catch {
        // The main process times the request out on its own.
      }
    })
  })
}
