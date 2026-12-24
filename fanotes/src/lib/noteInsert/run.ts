import { insertionOffset, worksheetIdsIn } from '../../../electron/note-insert/core.mjs'
import type { AppSettings, VaultEntry } from '../../types'
import { paperSheetPx } from '../paperSquare'
import { sha256Hex } from '../pdfInsertCore'
import { readPdfMarks } from '../pdfTextMarks'
import type { NoteInsertInfo, NoteInsertOptions, NoteInsertSource, NoteTextBlock } from './api'
import { linksFromOtherFolder } from './links'
import { measureSheet } from './measure'
import { sourceContentHeight, sourceFlowHeight } from './sheetHeight'
import { NoteInsertProblem, valueOf } from './messages'

export type InsertPosition = 'current' | 'end'

/** What one insertion needs from the open note and the window. */
export type InsertRun = {
  source: { notePath: string } | { file: string }
  target: { path: string; pdf: boolean }
  position: InsertPosition
  currentPage: number
  settings: Pick<AppSettings, 'editorFontSize' | 'contentWidth' | 'readableLineLength'>
  square: number
  maxBytes?: number
  tree: () => readonly VaultEntry[]
  paper: () => HTMLElement | null
  /** Px of the sheet the stored ink page covers now; null without a pen layer. */
  shown: () => number | null
  /** Every change of the open note on disk; false when that failed. */
  save: () => Promise<boolean>
  /** `save`, and from then on the open board writes nothing until the returned function is called; null when that failed. */
  hold: () => Promise<(() => void) | null>
  /** The open note's text as saved now. */
  text: () => string
  /** Waits until the sheet is laid out with what the note holds now. */
  settled: () => Promise<void>
  /** The source's text laid out on a sheet of its own, in boxes with their places. */
  layOut: (source: NoteInsertSource, pictures: Array<{ target: string; url: string }>, maxHeight: number) => Promise<NoteTextBlock[]>
  progress: (value: number) => void
  cancelled: () => boolean
  onSession: (sessionId: string) => void
}

export type InsertResult = { stepId: string; text: string; info: NoteInsertInfo }

const asBytes = (value: Uint8Array | ArrayBuffer) => (value instanceof Uint8Array ? value : new Uint8Array(value))
/** Typed lines with something beside them are kept in short pieces, so a line never drifts far from its ink. */
const PLACED_BOX = 360
const PLAIN_BOX = 1000
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

const dataUrl = (bytes: Uint8Array, extension: string) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(reader.error ?? new Error('read'))
  reader.readAsDataURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: MIME[extension] ?? 'application/octet-stream' }))
})

/** Reads, measures, puts together and writes. The note is untouched until the last step, which is done whole or not at all. */
export const runNoteInsert = async (run: InsertRun): Promise<InsertResult> => {
  const api = window.fanotes.noteInsert
  if (!api) throw new NoteInsertProblem('failed')
  const step = (value: number) => {
    if (run.cancelled()) throw new NoteInsertProblem('cancelled')
    run.progress(value)
  }
  // First what is being written in the open note: it may be the source too.
  if (!await run.save()) throw new NoteInsertProblem('unsaved')
  step(0.04)
  const source = valueOf(await api.open(run.source))
  run.onSession(source.sessionId)
  if (source.empty) throw new NoteInsertProblem('empty')
  step(0.12)

  const blocks = async (maxHeight: number) => {
    const pictures = valueOf(await api.sourcePictures(source.sessionId))
    const urls = await Promise.all(pictures.map(async (picture) => ({ target: picture.target, url: await dataUrl(asBytes(picture.bytes), picture.extension) })))
    step(0.15)
    return run.layOut(source, urls, source.placed ? Math.min(maxHeight, PLACED_BOX) : maxHeight)
  }
  const options: NoteInsertOptions = {
    mode: run.target.pdf ? 'pages' : 'note',
    links: linksFromOtherFolder(source.targets, source.noteLinks, source.notePath, run.target.path, run.tree()),
    fontSize: run.settings.editorFontSize,
  }
  // A sheet with a picture or a page shows its ink by the height of its content, which only a laid-out source tells.
  const sizeSource = async (pane: number) => {
    if (source.kind !== 'note' || options.sourceSheetHeight !== undefined) return
    const typed = Boolean(source.body.replace(/<!--[^>]*-->/gu, '').trim())
    const laid = typed ? options.textBlocks ?? await blocks(PLAIN_BOX) : []
    options.sourceTextBottom = Math.max(0, ...laid.map((block) => block.top + block.height))
    options.sourceFlowHeight = source.hasFlow ? await sourceFlowHeight(valueOf(await api.sourceBlocks(source.sessionId)), pane, run.cancelled) : 0
    options.sourceSheetHeight = sourceContentHeight(options.sourceTextBottom, options.sourceFlowHeight)
  }
  let sourcePdf: Uint8Array | null = null
  let sourceTurned = false
  if (source.kind === 'pdf') {
    const bytes = valueOf(await api.sourcePdf(source.sessionId))
    if (!bytes?.length) throw new NoteInsertProblem('damaged')
    sourcePdf = asBytes(bytes)
    const { readPdfFacts } = await import('./pdf')
    const facts = await readPdfFacts(sourcePdf, { legacy: source.frame === 1, marks: run.target.pdf ? [] : readPdfMarks(source.body), cancelled: run.cancelled })
    options.sourceRatios = facts.ratios
    options.markRects = facts.markRects
    sourceTurned = facts.turned
    step(0.25)
  }

  if (!run.target.pdf) {
    // The block would show the pages turned, the ink was written on them unturned.
    if (sourceTurned && source.frame === 1) throw new NoteInsertProblem('turned-pages')
    // Text cannot go below the blocks of PDF or web pages the note ends with: it becomes text boxes there.
    for (let attempt = 0; ; attempt += 1) {
      await run.settled()
      const paper = run.paper()
      const text = run.text()
      if (!paper) throw new NoteInsertProblem('switched')
      const hasBlocks = worksheetIdsIn(text).length > 0 && Boolean(paper.querySelector('.worksheet-layer:not(.is-floating)'))
      if (hasBlocks && source.kind === 'note' && !options.textBlocks) options.textBlocks = await blocks(PLAIN_BOX)
      if (worksheetIdsIn(source.body).length || worksheetIdsIn(text).length) await sizeSource(paper.offsetWidth)
      const geometry = measureSheet(paper, insertionOffset(text), run.shown())
      if (!geometry) throw new NoteInsertProblem('switched')
      step(0.35)
      const release = await run.hold()
      if (!release) throw new NoteInsertProblem('unsaved')
      const answer = await api.apply({ sessionId: source.sessionId, notePath: run.target.path, text, options: { ...options, geometry }, maxBytes: run.maxBytes })
      // Held until the board shows what was written.
      if (answer.ok) return answer.value
      release()
      // A sync wrote the note meanwhile: its version is taken over first, then measured again. Nothing was written yet.
      if (answer.code !== 'note-changed' || attempt >= 3) throw new NoteInsertProblem(answer.code)
      if (!await run.save()) throw new NoteInsertProblem('unsaved')
    }
  }

  const column = paperSheetPx(run.settings.contentWidth, run.settings.readableLineLength)
  const { readPdfFacts } = await import('./pdf')
  const { insertPagesOffThread } = await import('../pdfInsertJob')
  for (let attempt = 0; ; attempt += 1) {
    const current = asBytes(await window.fanotes.readAssetBytes(run.target.path))
    const { frame } = await window.fanotes.resolvePdfFrame?.(run.target.path) ?? { frame: 'page' as const }
    const facts = await readPdfFacts(current, { legacy: frame === 'legacy', cancelled: run.cancelled })
    options.targetRatios = facts.ratios
    options.frame = frame === 'legacy' ? 1 : 2
    options.after = run.position === 'end' ? facts.ratios.length : Math.min(facts.ratios.length, Math.max(1, run.currentPage))
    step(0.35)
    let bytes: Uint8Array
    try {
      if (sourcePdf) {
        // Here pages are shown without their own rotation, there the ink was written on turned ones.
        if (sourceTurned && options.frame === 1 && source.frame === 2) throw new NoteInsertProblem('turned-pages')
        bytes = await insertPagesOffThread(current, { source: sourcePdf, unturned: source.frame === 1 && sourceTurned }, options.after)
      } else {
        options.textBlocks ??= await blocks(PLAIN_BOX)
        if (worksheetIdsIn(source.body).length) await sizeSource(900)
        const pages = valueOf(await api.blankPages(source.sessionId, { pane: 900, column, sourceSheetHeight: options.sourceSheetHeight, textBlocks: options.textBlocks, fontSize: run.settings.editorFontSize }))
        options.geometry = { pane: 900, column, sheetHeight: 0, lineHeight: 0, textBottom: 0, contentBottom: 0 }
        bytes = await insertPagesOffThread(current, { blank: pages.blank, ruling: source.paperStyle ?? 'blank', square: run.square }, options.after)
      }
    } catch (error) {
      if (error instanceof NoteInsertProblem) throw error
      if (run.cancelled()) throw new NoteInsertProblem('cancelled')
      throw new NoteInsertProblem(/Passwort/u.test(error instanceof Error ? error.message : '') ? 'protected-pdf' : 'failed')
    }
    step(0.45)
    const release = await run.hold()
    if (!release) throw new NoteInsertProblem('unsaved')
    const answer = await api.apply({ sessionId: source.sessionId, notePath: run.target.path, text: run.text(), options, pdf: { bytes, expectedSha256: await sha256Hex(current) }, maxBytes: run.maxBytes })
    if (answer.ok) return answer.value
    release()
    if (answer.code !== 'note-changed' || attempt >= 2) throw new NoteInsertProblem(answer.code)
    if (!await run.save()) throw new NoteInsertProblem('unsaved')
  }
}
