// One insertion, off the Electron main thread: reads and checks the source, puts both notes together, takes an
// insertion out again. The main process (host.cjs) resolves paths, writes files and ends this thread to cancel.
import { parentPort } from 'node:worker_threads'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  LIMITS, NoteInsertError, applyPlaced, beforeAgain, fitOf, fitPlaced, isFlowWorksheet, linkTargetsIn, movePlacedPart, partFromNote, partIsEmpty, placedWorksheets, planNoteInsert, removePlaced,
  retargetLinks, sheetOf, withoutOther, worksheetIdsIn,
} from './core.mjs'
import { keepsRecord, withoutPlacedStrokes } from './record.mjs'
import { withFittingInkHistory, withInkHistoryMark } from '../inkHistoryMark.mjs'
import { applyPages, notePartFromPages, pagesFromNote, partFromPdf, placedPageWorksheets, planPagesInsert, removePages } from './pages.mjs'

const require = createRequire(import.meta.url)
const famd = require('../famd.cjs')
const { toLf, stripBom } = require('../line-endings.cjs')
const { pageHasStrokes, pageOnlyInRecords, readRecord } = require('../ink-save-guard.cjs')

const MAX_SOURCE_NOTE = 256 * 1024 * 1024
const PICTURE = /^\.(?:png|jpe?g|webp|gif)$/u
const decoder = new TextDecoder('utf-8', { fatal: true })
const utf8 = (bytes) => { try { return decoder.decode(bytes) } catch { throw new NoteInsertError('damaged') } }
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

const readFile = (file, maxBytes = MAX_SOURCE_NOTE) => {
  const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const info = fs.fstatSync(handle)
    if (!info.isFile()) throw new NoteInsertError('damaged')
    if (info.size > maxBytes) throw new NoteInsertError('source-too-big')
    return fs.readFileSync(handle)
  } finally { fs.closeSync(handle) }
}

/** The payload of a companion text. A companion that is there but cannot be read is never taken for an empty one. */
const payloadOf = (text) => {
  if (!text) return famd.emptyFamdPayload()
  const { payload } = famd.parseFamd(text)
  if (!payload && famd.famdLooksStored(text)) throw new NoteInsertError('damaged')
  return payload ?? famd.emptyFamdPayload()
}
/**
 * The same with the handwriting an old note has only in its drawing record (`.fanotes/assets/<id>.json`), as the app shows
 * it: the vault's `record`, or `inner`, the copy the note's archive took along. One that is there but cannot be read stops the insertion: the note may have ink nobody sees here.
 */
const withRecordPage = (payload, record, inner) => {
  let page
  try {
    readRecord(record)
    page = pageOnlyInRecords(payload.ink, [record, inner])?.document
  } catch { throw new NoteInsertError('ink-record') }
  return page ? { ...payload, ink: page } : payload
}
const sideOf = (text) => {
  if (!text) return null
  const store = famd.parseFamd(text).payload?.ink
  return store && store.kind === 'fanotes-pdf-side-pages' && Array.isArray(store.ink) ? { ...store, ink: store.ink.filter((entry) => Number.isInteger(entry?.page) && entry.page >= 1 && Array.isArray(entry.ink?.strokes)) } : null
}
const sideText = (side, previous) => famd.serializeFamd('', {
  schema: 'fanotes-famd-v1',
  updatedAt: new Date().toISOString(),
  ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: '', ...side, updatedAt: new Date().toISOString() },
  worksheets: [],
}, famd.famdEncodingForSave(previous ?? ''))

// ---- the source -----------------------------------------------------------------------------------------------------

/** `{ kind, body, payload, side, pdf(), worksheets: [{ document, extension, read() }], entry(name) }` */
let source = null

const worksheetsFrom = (ids, read) => ids.flatMap((id) => {
  const json = read(`${id}.json`)
  if (!json) return []
  let document
  try { document = JSON.parse(utf8(json)) } catch { throw new NoteInsertError('damaged') }
  const extension = path.posix.extname(String(document?.sourceRelativePath ?? '')).toLowerCase()
  if (!document || document.id !== id || !(PICTURE.test(extension) || extension === '.pdf' || extension === '.html')) throw new NoteInsertError('damaged')
  return [{ document, extension, read: () => read(`${id}${extension}`) }]
})

const loadArchive = async (file) => {
  const store = require('../fanote-store.cjs')
  let archive
  let entries
  try {
    archive = (await store.readFanoteFile(file)).archive
    // Every entry is unpacked and checked against its hash before anything of the note is used.
    if (!archive.readOnly && archive.kind !== 'story') entries = await archive.readAll()
  } catch (error) {
    if (error?.code === 'ENOENT') throw new NoteInsertError('source-gone')
    throw new NoteInsertError(error?.code === 'encrypted' ? 'encrypted' : error?.code === 'too-large' ? 'source-too-big' : 'damaged')
  }
  if (archive.readOnly) throw new NoteInsertError('newer')
  const kind = archive.kind
  if (kind === 'story') throw new NoteInsertError('story')
  const get = (name) => entries.get(name) ?? null
  const companion = get('note.famd')
  const companionText = companion ? utf8(companion) : ''
  const body = kind === 'markdown' && archive.has('note.md') ? toLf(stripBom(utf8(get('note.md')))) : famd.stripFamdPayload(companionText)
  const inkId = /<!--\s*fanotes-ink:([A-Za-z0-9_-]{1,96})\s*-->/u.exec(body)?.[1]
  return {
    kind: kind === 'pdf' ? 'pdf' : 'note',
    body: famd.stripFamdPayload(body),
    payload: withRecordPage(payloadOf(companionText), null, inkId && get(`assets/${inkId}.json`) ? utf8(get(`assets/${inkId}.json`)) : null),
    side: get('side-pages.famd') ? sideOf(utf8(get('side-pages.famd'))) : null,
    pdf: () => get('document.pdf'),
    worksheets: worksheetsFrom(worksheetIdsIn(body), (name) => get(`pictures/${name}`)),
    entry: get,
  }
}

const loadFiles = ({ kind, text, companion, side, pdf, worksheets, record, innerRecord }) => {
  const companionText = companion ? readFile(companion).toString('utf8') : ''
  const body = famd.stripFamdPayload(text && text !== companion ? toLf(stripBom(readFile(text).toString('utf8'))) : companionText)
  const directories = new Map(worksheets ?? [])
  return {
    kind,
    body,
    // A Markdown note of an old version may hold its drawing in the text file itself.
    payload: withRecordPage(companionText ? payloadOf(companionText) : payloadOf(text && text !== companion ? readFile(text).toString('utf8') : ''), record ?? null, innerRecord ?? null),
    side: side ? sideOf(readFile(side).toString('utf8')) : null,
    pdf: () => (pdf ? readFile(pdf, 512 * 1024 * 1024) : null),
    worksheets: worksheetsFrom(worksheetIdsIn(body), (name) => {
      const directory = directories.get(name.slice(0, name.lastIndexOf('.')))
      if (!directory) return null
      try { return readFile(path.join(directory, name), 512 * 1024 * 1024) } catch (error) { if (error?.code === 'ENOENT') return null; throw error }
    }),
    entry: () => null,
  }
}

/** Pictures inside an archive its text points to: they go to the vault's shared picture folder, once per content. No app writes other files there yet. */
const embeddedFiles = () => {
  const found = []
  for (const target of sourceTargets()) {
    let name = target.replace(/^\/+/u, '').replace(/^\.\//u, '')
    try { name = decodeURIComponent(name) } catch { /* a bare % */ }
    const entry = [name, name.replace(/^\.fanotes\/assets\//u, 'assets/')].find((value) => /^(?:assets|files)\//u.test(value) && source.entry(value))
    if (!entry) continue
    const extension = path.posix.extname(entry).toLowerCase()
    if (!PICTURE.test(extension)) throw new NoteInsertError('attachment', { name: path.posix.basename(entry) })
    const bytes = source.entry(entry)
    found.push({ target, name: path.posix.basename(entry), extension, sha256: sha256(bytes), bytes })
  }
  return found
}

const sourceTargets = () => linkTargetsIn([source.body, ...(source.payload.textFields ?? []).map((box) => box.text ?? '')].join('\n\n'))

const describe = () => ({
  kind: source.kind,
  body: source.body,
  targets: sourceTargets(),
  noteLinks: (source.payload.noteLinks ?? []).map((link) => link.target).filter((target) => typeof target === 'string'),
  embedded: embeddedFiles().map(({ bytes, ...file }) => ({ ...file, size: bytes.length })),
  marks: source.kind === 'pdf',
  // The page frame the ink was written in (pdfFrame.ts): without a mark, a note that already holds something is in the old one.
  frame: source.payload.pdfFrame ?? (famd.inkHasMarks(source.payload.ink) || source.payload.textFields?.length || source.payload.annotations?.length || source.side?.ink.length ? 1 : 2),
  paperStyle: source.payload.ink?.paperStyle ?? source.payload.paperStyle ?? null,
  /** Something besides text that text must stay beside: its text is then kept in pieces at their own heights. */
  placed: famd.inkHasMarks(source.payload.ink) || Boolean(source.payload.textFields?.length || source.payload.noteLinks?.length || source.worksheets.length),
  hasFlow: source.worksheets.some((item) => item.document.kind !== 'image' || !item.document.placement),
  empty: source.kind === 'note' && partIsEmpty(partFromNote({ body: source.body, payload: source.payload, worksheets: source.worksheets.map((item) => item.document) })),
})

// ---- the target -----------------------------------------------------------------------------------------------------

const readTarget = (target) => {
  const payload = withRecordPage(payloadOf(target.companion), target.record ?? null, target.innerRecord ?? null)
  // Undo steps of other strokes are left out before their places are counted on.
  const ink = withFittingInkHistory(payload.ink)
  return {
    body: target.text,
    payload: ink === payload.ink ? payload : { ...payload, ink },
    side: sideOf(target.side),
    worksheets: target.worksheets ?? [],
  }
}

/** The note's files as text. Read back once: what the parser would silently drop is an error here, not a loss later. */
const writeTarget = (target, next) => {
  const payload = { ...next.payload, ...(next.payload.ink ? { ink: withInkHistoryMark(next.payload.ink) } : {}), updatedAt: new Date().toISOString(), worksheets: famd.worksheetIdsFromMarkdown(next.body) }
  if (Buffer.byteLength(next.body, 'utf8') > LIMITS.textBytes) throw new NoteInsertError('too-big')
  let companion
  try {
    companion = famd.serializeFamd(next.body, payload, famd.famdEncodingForSave(target.companion ?? ''))
  } catch (error) {
    if (error instanceof famd.FamdTooLargeError || error?.name === 'FamdTooLargeError') throw new NoteInsertError('too-big')
    throw error
  }
  const back = famd.parseFamd(companion).payload
  const count = (value) => (Array.isArray(value) ? value.length : 0)
  if (!back || count(back.textFields) !== count(payload.textFields) || count(back.noteLinks) !== count(payload.noteLinks)
    || count(back.annotations) !== count(payload.annotations) || count(back.ink?.strokes) !== count(payload.ink?.strokes)) throw new NoteInsertError('too-big')
  return { text: next.body, companion, drawing: payload.ink ? JSON.stringify(payload.ink) : null }
}

const INK_LINE = /<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->/u
const withInkLine = (body, line) => `${body}${body && !body.endsWith('\n') ? '\n' : ''}${line}\n`
const withInkMarker = (body, payload, placed) => {
  // Other readers find a note's handwriting by this hidden line; the app adds it with the first stroke.
  if (!payload.ink || placed.kind !== 'note' || INK_LINE.test(body)) return body
  placed.inkMarker = `<!-- fanotes-ink:${crypto.randomUUID()} -->`
  return withInkLine(body, placed.inkMarker)
}
const withoutInkMarker = (body, placed) => (placed.inkMarker ? body.replace(`${placed.inkMarker}\n`, '').replace(placed.inkMarker, '') : body)

/** Without this line the note has no handwriting; the app adds a new one with the next stroke. */
const withoutAnyInkMarker = (body) => body.replace(/<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->[ \t]*\n?/gu, '')

const insertInto = (target, placed, shown) => {
  const state = readTarget(target)
  const isPages = placed.kind === 'pages'
  const next = isPages ? applyPages(state, placed) : applyPlaced(state, placed, Date.now(), shown)
  const body = withInkMarker(next.body, next.payload, placed)
  const files = writeTarget(target, { body, payload: next.payload })
  const moved = isPages ? state.worksheets.filter((item) => next.moveWorksheet(item) !== item).map(next.moveWorksheet).filter((item) => state.worksheets.find((old) => old.id === item.id).placement.page !== item.placement.page) : []
  return { ...files, side: isPages && next.side && (placed.side.length || state.side) ? sideText(next.side, target.side) : null, moved, payload: next.payload }
}

const compose = ({ target, options }) => {
  const links = new Map(options.links ?? [])
  const withLinks = (text) => retargetLinks(text, links)
  const payload = {
    ...source.payload,
    textFields: (source.payload.textFields ?? []).map((box) => ({ ...box, text: withLinks(String(box.text ?? '')) })),
    noteLinks: (source.payload.noteLinks ?? []).map((link) => (links.has(`[[${link.target}`) ? { ...link, target: links.get(`[[${link.target}`) } : link)),
  }
  const worksheets = source.worksheets.map((item) => item.document)
  const textBlocks = options.textBlocks?.map((block) => ({ ...block, text: withLinks(block.text) })) ?? null
  let part
  let pdfDocument = null
  if (source.kind === 'pdf') {
    part = partFromPdf({ body: source.body, payload, worksheets, side: source.side, ratios: options.sourceRatios })
    if (options.mode === 'note') {
      pdfDocument = { schemaVersion: 1, id: 'document', title: options.title, kind: 'pdf', mimeType: 'application/pdf', textBoxes: [], highlights: [] }
      part = notePartFromPages(part, { documentId: 'document', document: pdfDocument, pane: options.geometry.pane, markRects: options.markRects ?? [] })
    }
  } else {
    part = partFromNote({ body: withLinks(source.body), payload, worksheets, pane: options.geometry?.pane, sheetHeight: options.sourceSheetHeight, column: options.geometry?.column })
    if (options.mode === 'pages') part = pagesFromNote(part, textBlocks ?? [], options.fontSize)
  }
  const state = readTarget(target)
  const worksheetIds = new Map(part.worksheets.map((item) => [item.document.id, crypto.randomUUID()]))
  const placed = options.mode === 'pages'
    ? planPagesInsert({ target: { ...state, ratios: options.targetRatios }, part, after: options.after, worksheetIds, frame: options.frame })
    : planNoteInsert({ target: state, part, geometry: options.geometry, worksheetIds, textBlocks, fontSize: options.fontSize, flowHeight: options.sourceFlowHeight, textBottom: options.sourceTextBottom })
  const result = insertInto(target, placed, options.geometry?.shown)
  const original = new Map([...worksheetIds].map(([from, to]) => [to, from]))
  const documents = (options.mode === 'pages' ? placedPageWorksheets(placed) : placedWorksheets(placed, result.payload)).map((document) => ({ document, from: original.get(document.id) }))
  return { result, placed, documents }
}

/** The files behind the new worksheets: a copy each, never shared with the source (deleting one must not break the other). */
const picture = ({ from }) => {
  const item = source.worksheets.find((entry) => entry.document.id === from)
  const bytes = item ? item.read() : from === 'document' ? source.pdf() : null
  if (!bytes) throw new NoteInsertError('missing-picture')
  const extension = item ? item.extension : '.pdf'
  let htmlSha256
  if (extension === '.html') {
    // A page from outside: the claimed hash proves nothing. It must carry the importer's guard, and is hashed here.
    const { hasImporterGuard, pageSha256 } = require('../onenote-page-guard.cjs')
    const html = utf8(bytes)
    if (!hasImporterGuard(html)) throw new NoteInsertError('damaged')
    htmlSha256 = pageSha256(html)
  }
  return { bytes, extension, htmlSha256 }
}

/** The blocks below the source's text, for the height they need: a PDF and a picture say it themselves, a web page has it noted. */
const flowBlocks = () => source.worksheets.filter((item) => isFlowWorksheet(item.document)).map((item) => {
  const { kind, pageWidth, pageHeight } = item.document
  return kind === 'html' ? { kind, ratio: pageWidth > 0 && pageHeight > 0 ? pageHeight / pageWidth : 1.5, bytes: null } : { kind, ratio: null, bytes: item.read() }
})
/** Px the note's ink page is stored high; null without one. */
const sheetStored = (payload) => (payload?.ink ? sheetOf(payload.ink).height : null)

const blankPagesOf = ({ options }) => {
  const worksheets = source.worksheets.map((item) => item.document)
  const part = pagesFromNote(partFromNote({ body: source.body, payload: source.payload, worksheets, pane: options.pane, sheetHeight: options.sourceSheetHeight, column: options.column }), options.textBlocks ?? [], options.fontSize)
  return { blank: part.blank, ratios: part.ratios }
}

const encodeStep = (placed) => Buffer.from(JSON.stringify(placed), 'utf8')
const decodeStep = (bytes) => JSON.parse(Buffer.from(bytes).toString('utf8'))

/** What the window needs to put the sheet right after an undo or redo, and the steps that were put on the sheet after this one. */
const afterStep = (message, placed, payload, back) => {
  if (placed.kind === 'pages') return {}
  const fit = fitOf(payload, placed)
  return { sheet: sheetStored(payload), fit: fit && encodeStep(fit), later: (message.later ?? []).map(({ id, step }) => ({ id, step: encodeStep(withoutOther(decodeStep(step), placed, back)) })) }
}

/** The last look before anything is written, whatever the steps above made of the record (record.mjs). */
const guarded = (message, result) => {
  const step = result?.step ?? message.step ?? message.fit
  const { record = null, companion } = message.target
  if (record === null || !result.files.drawing) return result
  const answer = keepsRecord({ record: readRecord(record), next: JSON.parse(result.files.drawing), placed: step ? decodeStep(step) : null, hadPage: pageHasStrokes(payloadOf(companion).ink) })
  if (answer === 'stop') throw new NoteInsertError('ink-record')
  return answer === 'write' ? result : { ...result, files: { ...result.files, drawing: null } }
}

const run = async (message) => (['compose', 'undo', 'redo', 'fit', 'adjust'].includes(message.op) ? guarded(message, await perform(message)) : perform(message))
const perform = async (message) => {
  switch (message.op) {
    case 'load':
      source = message.archive ? await loadArchive(message.archive) : loadFiles(message.files)
      return describe()
    case 'pdf': return source.pdf()
    case 'blank': return blankPagesOf(message)
    case 'embedded': return embeddedFiles()
    case 'blocks': return flowBlocks()
    case 'picture': return picture(message)
    case 'compose': {
      const { result, placed, documents } = compose(message)
      const { payload: _payload, ...files } = result
      return { files, documents, step: encodeStep(placed), info: { sheet: sheetStored(result.payload), id: placed.id, kind: placed.kind, anchor: placed.anchor ?? null, top: placed.top ?? null, after: placed.after ?? null, count: placed.count ?? null, worksheetIds: placed.worksheetIds } }
    }
    case 'redo': {
      const placed = decodeStep(message.step)
      const again = placed.kind === 'pages' ? placed : beforeAgain(readTarget(message.target), placed, message.sheet)
      const { payload, ...files } = insertInto(message.target, again, message.sheet?.shown)
      return { files, step: encodeStep(again), ...afterStep(message, again, payload, true) }
    }
    case 'undo': {
      const placed = decodeStep(message.step)
      const state = readTarget(message.target)
      const pages = placed.kind === 'pages'
      const bare = { ...state, body: withoutInkMarker(state.body, placed) }
      const next = pages ? removePages(bare, placed, state.worksheets) : removePlaced(bare, placed, Date.now(), message.sheet)
      let record = null
      if (!next.payload.ink && message.target.record != null) {
        // The note has no ink page any more, and the app would read the record as its page. What is not of this insertion stays in it.
        const rest = withoutPlacedStrokes(readRecord(message.target.record), placed)
        if (!pageHasStrokes(rest)) next.body = withoutAnyInkMarker(next.body)
        else {
          record = JSON.stringify(rest)
          if (!INK_LINE.test(next.body)) next.body = withInkLine(next.body, INK_LINE.exec(state.body)[0])
        }
      }
      const files = { ...writeTarget(message.target, next), ...(record ? { drawing: record } : {}) }
      const own = new Set(placed.worksheetIds)
      const moved = pages ? state.worksheets.filter((item) => !own.has(item.id)).map((item) => [item, next.moveWorksheet(item)]).filter(([old, item]) => old.placement?.page !== item.placement?.page).map(([, item]) => item) : []
      return { files: { ...files, side: pages && message.target.side ? sideText(next.side ?? { ink: [] }, message.target.side) : null, moved }, worksheetIds: placed.worksheetIds, ...afterStep(message, placed, next.payload, false) }
    }
    case 'fit': {
      const next = fitPlaced(readTarget(message.target), decodeStep(message.fit), message.sheet)
      if (!next) throw new NoteInsertError('changed')
      const placed = message.step ? decodeStep(message.step) : null
      if (placed) {
        // Known from now on: the next redo needs no correction.
        placed.needed = Math.max(placed.needed, message.sheet.height)
        if (placed.after) placed.after.height = Math.max(placed.after.height, message.sheet.height)
      }
      const { drawing, ...files } = writeTarget(message.target, next)
      return { files: { ...files, drawing }, sheet: sheetStored(next.payload), fit: encodeStep(fitOf(next.payload, decodeStep(message.fit))), step: placed && encodeStep(placed) }
    }
    case 'adjust': {
      // The sheet laid the part out `dy` paper px away from the plan: the same insertion, moved, in one go.
      const placed = decodeStep(message.step)
      const state = readTarget(message.target)
      const bare = removePlaced({ ...state, body: withoutInkMarker(state.body, placed) }, placed, Date.now(), message.sheet)
      const moved = movePlacedPart(placed, message.dy)
      moved.needed = Math.max(moved.needed, message.sheet?.height ?? 0)
      // The record still has the part from before: it is not the note's own page here.
      const files = insertInto({ ...message.target, text: bare.body, companion: writeTarget(message.target, bare).companion, record: null }, moved)
      const { payload, ...rest } = files
      return { files: rest, step: encodeStep(moved), sheet: sheetStored(payload), documents: placedWorksheets(moved, payload) }
    }
    default: throw new Error('Unbekannter Auftrag.')
  }
}

parentPort.on('message', (message) => {
  run(message).then((result) => {
    const transfer = []
    if (result instanceof Uint8Array && result.buffer instanceof ArrayBuffer && result.byteLength === result.buffer.byteLength) transfer.push(result.buffer)
    parentPort.postMessage({ id: message.id, ok: true, result }, transfer)
  }).catch((error) => {
    parentPort.postMessage({ id: message.id, ok: false, code: error?.name === 'NoteInsertError' ? error.code : 'failed', detail: error?.detail ?? null, message: String(error?.message ?? error) })
  })
})
