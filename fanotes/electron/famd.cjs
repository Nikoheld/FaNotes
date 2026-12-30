'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const v2codec = require('./famdV2.mjs')
const famdPack = require('./famdPack.mjs')
const { unknownFamdHeader } = require('./famdOwner.mjs')
const noteAnnotation = require('./noteAnnotation.mjs')
const { parseOfficeSource } = require('./officeSource.mjs')

const FAMD_SCHEMA = 'fanotes-famd-v1'
const FAMD_HEADER_AT = /^<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n/u
const WORKSHEET_MARKER = /<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->/gu
const MARKDOWN_NOTE_EXTENSIONS = Object.freeze(['.md', '.markdown', '.famd'])
const NOTE_FILE_EXTENSIONS = Object.freeze(['.md', '.markdown', '.famd', '.pdf'])
const PAPER_STYLES = Object.freeze(['blank', 'dots', 'squares', 'grid', 'lines', 'millimeter'])
const MAX_FAMD_JSON_CHARS = v2codec.MAX_PAYLOAD_CHARS

function isPaperStyle(value) {
  return typeof value === 'string' && PAPER_STYLES.includes(value)
}

function isMarkdownExtension(extension) {
  return MARKDOWN_NOTE_EXTENSIONS.includes(String(extension || '').toLocaleLowerCase('en-US'))
}

function isPdfNoteExtension(extension) {
  return String(extension || '').toLocaleLowerCase('en-US') === '.pdf'
}

function isNoteExtension(extension) {
  return NOTE_FILE_EXTENSIONS.includes(String(extension || '').toLocaleLowerCase('en-US'))
}

function noteStem(relativePath) {
  return String(relativePath || '').replace(/\.(md|markdown|famd|pdf)$/iu, '')
}

function companionNotePath(relativePath, extension) {
  return `${noteStem(relativePath)}${extension}`
}

const NOTE_LINK_ID = /^[a-zA-Z0-9._-]{1,96}$/u
const NOTE_LINK_STYLES = Object.freeze(['symbol', 'text', 'symbol-text'])

function isNoteLinkStyleId(value) {
  return NOTE_LINK_STYLES.includes(value)
}

function sanitizeNoteLinkPath(value) {
  if (typeof value !== 'string') return ''
  const path = value.replace(/\\/gu, '/').replace(/^[\s/]+/u, '').trim()
  if (!path || path.length > 500 || path.includes('..') || path.includes('\0')) return ''
  return path
}

function noteLinkAspect(value) {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) && number >= 0.05 && number <= 200 ? Math.round(number * 1e6) / 1e6 : undefined
}

function sanitizeNoteLink(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const sourcePath = sanitizeNoteLinkPath(value.sourcePath)
  const targetPath = sanitizeNoteLinkPath(value.targetPath)
  if (!sourcePath || !targetPath || sourcePath === targetPath || !/\.md$/iu.test(targetPath)) return null
  const page = Number(value.page)
  const x = Number(value.x)
  const y = Number(value.y)
  const label = typeof value.label === 'string' ? value.label.replace(/\s+/gu, ' ').trim().slice(0, 80) : ''
  const stem = targetPath.replace(/^.*\//u, '').replace(/\.(md|markdown)$/iu, '') || 'Notiz'
  return {
    id: typeof value.id === 'string' && NOTE_LINK_ID.test(value.id) ? value.id : `nl-${Date.now().toString(36)}`,
    sourcePath,
    targetPath,
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1,
    x: Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5,
    y: Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0.5,
    style: isNoteLinkStyleId(value.style) ? value.style : 'symbol',
    label: label || stem,
    ...(value.side === true ? { side: true } : {}),
    // Additive sheet basis of `y` on a typed note (see src/lib/noteLink.ts); older builds drop it.
    ...(noteLinkAspect(value.aspect) !== undefined ? { aspect: noteLinkAspect(value.aspect) } : {}),
    appearance: value.style === 'text' ? 'text' : value.style === 'symbol-text' ? 'symbol-text' : 'symbol',
  }
}

function parseNoteLinks(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const links = []
  for (const entry of value) {
    const link = sanitizeNoteLink(entry)
    if (!link || seen.has(link.id)) continue
    seen.add(link.id)
    links.push(link)
  }
  return links
}

const NOTE_BACKUP_ID = /^[a-zA-Z0-9._-]{1,96}$/u
const NOTE_BACKUP_LIMIT = 40
const NOTE_BACKUP_RESTORE_LIMIT = 20
const NOTE_BACKUP_BEFORE_RESTORE_LABEL = 'Vor Wiederherstellung'
const NOTE_BACKUP_MAX_CHARS = 2 * 1024 * 1024

function sanitizeNoteBackup(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const notePath = sanitizeNoteLinkPath(value.notePath)
  if (!notePath) return null
  const createdAt = typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))
    ? new Date(value.createdAt).toISOString()
    : new Date().toISOString()
  const content = typeof value.content === 'string' ? value.content.slice(0, NOTE_BACKUP_MAX_CHARS) : ''
  const label = typeof value.label === 'string' ? value.label.replace(/[\u0000-\u001f]/gu, ' ').trim().slice(0, 80) : ''
  return {
    id: typeof value.id === 'string' && NOTE_BACKUP_ID.test(value.id) ? value.id : `nb-${Date.now().toString(36)}`,
    notePath,
    createdAt,
    content,
    ...(label ? { label } : {}),
  }
}

function parseNoteBackups(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const snapshots = []
  for (const entry of value) {
    const snapshot = sanitizeNoteBackup(entry)
    if (!snapshot || seen.has(snapshot.id)) continue
    seen.add(snapshot.id)
    snapshots.push(snapshot)
  }
  // Manual backups keep their own cap; the copies made before a restore are capped separately (see src/lib/noteBackup.ts).
  const isRestore = (snapshot) => snapshot.label === NOTE_BACKUP_BEFORE_RESTORE_LABEL
  const drop = new Set([
    ...snapshots.filter(isRestore).slice(0, -NOTE_BACKUP_RESTORE_LIMIT).map((snapshot) => snapshot.id),
    ...snapshots.filter((snapshot) => !isRestore(snapshot)).slice(0, -NOTE_BACKUP_LIMIT).map((snapshot) => snapshot.id),
  ])
  return drop.size ? snapshots.filter((snapshot) => !drop.has(snapshot.id)) : snapshots
}

const TEXT_FIELD_ID = /^[a-zA-Z0-9._-]{1,96}$/u
const TEXT_FIELD_LIMIT = 200
const TEXT_FIELD_MAX_CHARS = 8000
/** Largest epoch millisecond a JS Date can hold; a stamp beyond it is junk. */
const TEXT_FIELD_STAMP_MAX = 8.64e15

/** Epoch milliseconds of an edit or delete. Anything that is not a positive finite number is "unknown". */
function sanitizeTextFieldStamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= TEXT_FIELD_STAMP_MAX
    ? Math.floor(value)
    : null
}

const TEXT_FIELD_FORM_KINDS = ['line', 'lines', 'box', 'comb', 'check']
const roundFormNumber = (value, digits) => { const factor = 10 ** digits; return Math.round(value * factor) / factor }

/**
 * The exact fit of a box to a form field of a PDF page ("Formularfelder"), or null when it is missing or not
 * usable. Mirrors `sanitizeNoteTextFieldForm` in `src/lib/noteTextField.ts`: the two must keep the same keys, or
 * a save through the main process would strip what the window wrote.
 */
function sanitizeNoteTextFieldForm(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const finite = (entry) => typeof entry === 'number' && Number.isFinite(entry)
  if (!TEXT_FIELD_FORM_KINDS.includes(value.kind)) return null
  if (![value.x, value.y, value.w, value.h, value.size].every(finite)) return null
  const { kind, x, y, w, h, size } = value
  if (x < 0 || x > 1 || y < 0 || y > 1 || !(w > 0) || w > 1 || !(h > 0) || h > 1) return null
  if (size < 4 || size > 96) return null
  const baseline = finite(value.baseline) && value.baseline >= 0 && value.baseline <= 1 ? roundFormNumber(value.baseline, 6) : null
  const gap = finite(value.gap) && value.gap >= 0.002 && value.gap <= 0.5 ? roundFormNumber(value.gap, 6) : null
  const count = Number.isSafeInteger(value.count) && value.count >= 1 && value.count <= 200 ? value.count : null
  const cells = Number.isSafeInteger(value.cells) && value.cells >= 1 && value.cells <= 60 ? value.cells : null
  if (kind === 'comb' && cells === null) return null
  if (kind === 'lines' && (gap === null || baseline === null)) return null
  if (kind === 'line' && baseline === null) return null
  const align = value.align === 'center' || value.align === 'right' ? value.align : null
  // eslint-disable-next-line no-control-regex
  const name = typeof value.name === 'string' && value.name ? value.name.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 200) : ''
  return {
    kind,
    x: roundFormNumber(x, 6),
    y: roundFormNumber(y, 6),
    w: roundFormNumber(w, 6),
    h: roundFormNumber(h, 6),
    size: roundFormNumber(size, 2),
    ...(baseline !== null ? { baseline } : {}),
    ...(gap !== null ? { gap } : {}),
    ...(count !== null ? { count } : {}),
    ...(cells !== null ? { cells } : {}),
    ...(align ? { align } : {}),
    ...(name ? { name } : {}),
  }
}

function sanitizeNoteTextField(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const page = Number(value.page)
  const x = Number(value.x)
  const y = Number(value.y)
  const width = Number(value.width)
  const fontSize = Number(value.fontSize)
  const color = typeof value.color === 'string' && /^#[0-9a-f]{6}$/iu.test(value.color) ? value.color.toLowerCase() : null
  const updatedAt = sanitizeTextFieldStamp(value.updatedAt)
  const aspectValue = Number(value.aspect)
  const aspect = value.aspect !== null && value.aspect !== undefined && Number.isFinite(aspectValue) && aspectValue >= 0.05 && aspectValue <= 200 ? Math.round(aspectValue * 1e6) / 1e6 : null
  const form = sanitizeNoteTextFieldForm(value.form)
  return {
    id: typeof value.id === 'string' && TEXT_FIELD_ID.test(value.id) ? value.id : `tf-${Date.now().toString(36)}`,
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1,
    x: Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5,
    y: Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0.5,
    width: Number.isFinite(width) ? Math.min(0.92, Math.max(0.12, width)) : 0.32,
    fontSize: Number.isSafeInteger(fontSize) && fontSize >= 10 && fontSize <= 48 ? fontSize : 16,
    text: typeof value.text === 'string' ? value.text.slice(0, TEXT_FIELD_MAX_CHARS) : '',
    ...(color ? { color } : {}),
    ...(value.bold === true ? { bold: true } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(aspect !== null ? { aspect } : {}),
    // On the blank side page of a PDF note ("Leere Seiten daneben").
    ...(value.side === true ? { side: true } : {}),
    // Fitted to a form field of the PDF page; older builds drop it and keep the box.
    ...(form ? { form } : {}),
  }
}

function parseNoteTextFields(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const fields = []
  for (const entry of value) {
    const field = sanitizeNoteTextField(entry)
    if (!field || seen.has(field.id)) continue
    seen.add(field.id)
    fields.push(field)
    if (fields.length === TEXT_FIELD_LIMIT) break
  }
  return fields
}

/**
 * Deleted boxes, `{ id, deletedAt }`, kept in their own payload key so older
 * builds (which read `textFields` as the list of live boxes) never see them.
 * Newest first, one entry per id.
 */
function parseNoteTextFieldTombstones(value) {
  if (!Array.isArray(value)) return []
  const latest = new Map()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    if (typeof entry.id !== 'string' || !TEXT_FIELD_ID.test(entry.id)) continue
    const deletedAt = sanitizeTextFieldStamp(entry.deletedAt)
    if (!deletedAt) continue
    latest.set(entry.id, Math.max(latest.get(entry.id) ?? 0, deletedAt))
  }
  return [...latest]
    .sort((left, right) => right[1] - left[1])
    .slice(0, TEXT_FIELD_LIMIT)
    .map(([id, deletedAt]) => ({ id, deletedAt }))
}

/**
 * The changes one window sends: boxes to add or replace and ids to delete.
 * An op without a valid id is dropped; inventing one would add a second copy.
 */
function parseNoteTextFieldOps(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const upserts = []
  const seen = new Set()
  for (const entry of Array.isArray(source.upserts) ? source.upserts.slice(0, TEXT_FIELD_LIMIT * 2) : []) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !TEXT_FIELD_ID.test(entry.id) || seen.has(entry.id)) continue
    const field = sanitizeNoteTextField(entry)
    if (!field) continue
    seen.add(field.id)
    upserts.push(field)
    if (upserts.length === TEXT_FIELD_LIMIT) break
  }
  // The copy each changed or deleted box was edited from (noteTextFieldMerge.mjs diffNoteTextFields), only for boxes sent here.
  const deletes = parseNoteTextFieldTombstones(Array.isArray(source.deletes) ? source.deletes.slice(0, TEXT_FIELD_LIMIT * 2) : [])
  const deleted = new Set(deletes.map((entry) => entry.id))
  const bases = []
  const based = new Set()
  for (const entry of Array.isArray(source.bases) ? source.bases.slice(0, TEXT_FIELD_LIMIT * 2) : []) {
    const field = sanitizeNoteTextField(entry)
    if (!field || !(seen.has(field.id) || deleted.has(field.id)) || based.has(field.id)) continue
    based.add(field.id)
    bases.push(field)
  }
  return bases.length ? { upserts, deletes, bases } : { upserts, deletes }
}

function emptyFamdPayload(updatedAt = new Date().toISOString()) {
  return { schema: FAMD_SCHEMA, updatedAt, ink: null, worksheets: [] }
}

function worksheetIdsFromMarkdown(markdown) {
  return [...String(markdown || '').matchAll(WORKSHEET_MARKER)].map((match) => match[1])
}

function isFamdSidecarJson(value) {
  const trimmed = String(value || '').trim()
  if (!trimmed.startsWith('{') || !trimmed.includes(FAMD_SCHEMA)) return false
  try {
    const parsed = JSON.parse(trimmed)
    return Boolean(parsed && parsed.schema === FAMD_SCHEMA)
  } catch {
    return false
  }
}

function parsePageStats(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const createdAt = typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))
    ? new Date(value.createdAt).toISOString()
    : undefined
  const modifiedAt = typeof value.modifiedAt === 'string' && Number.isFinite(Date.parse(value.modifiedAt))
    ? new Date(value.modifiedAt).toISOString()
    : createdAt
  if (!createdAt || !modifiedAt) return undefined
  const lastOpenedAt = typeof value.lastOpenedAt === 'string' && Number.isFinite(Date.parse(value.lastOpenedAt))
    ? new Date(value.lastOpenedAt).toISOString()
    : createdAt
  const dwell = Number(value.dwellMs)
  const opens = Number(value.openCount)
  // The editor stores typing, ink, and document counts beside the five
  // companion keys. Replacing the object dropped those counts on every save.
  return {
    ...value,
    createdAt,
    modifiedAt,
    lastOpenedAt,
    dwellMs: Number.isFinite(dwell) && dwell >= 0 ? Math.floor(dwell) : 0,
    openCount: Number.isFinite(opens) && opens >= 0 ? Math.floor(opens) : 0,
  }
}

function stripFamdPayload(source) {
  if (typeof source !== 'string' || !source) return ''
  let text = source
  const cut = v2codec.payloadCutIndexAny(text)
  if (cut >= 0) text = text.slice(0, cut)
  text = text.replace(/\s+$/u, '')
  if (isFamdSidecarJson(text)) return ''
  if (text.endsWith('}')) {
    // The legacy sidecar is the last JSON object that starts a line; earlier prose lines may start with `{` too.
    let from = text.length
    for (let tries = 0; tries < 64; tries += 1) {
      const at = text.lastIndexOf('\n{', from - 1)
      if (at < 0) break
      if (isFamdSidecarJson(text.slice(at + 1))) return text.slice(0, at).replace(/\s+$/u, '')
      from = at
    }
  }
  return text
}

function payloadFromParsed(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (parsed.schema !== FAMD_SCHEMA && parsed.schema !== v2codec.FAMD_V2_SCHEMA) return null
  const worksheets = Array.isArray(parsed.worksheets)
    ? parsed.worksheets.filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(id))
    : []
  const ink = parsed.ink && typeof parsed.ink === 'object' && !Array.isArray(parsed.ink) ? parsed.ink : null
  const updatedAt = typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt))
    ? new Date(parsed.updatedAt).toISOString()
    : new Date().toISOString()
  const paperStyle = isPaperStyle(parsed.paperStyle) ? parsed.paperStyle : undefined
  const noteLinks = parseNoteLinks(parsed.noteLinks)
  const noteBackups = parseNoteBackups(parsed.noteBackups)
  const pageStats = parsePageStats(parsed.pageStats)
  const textFields = parseNoteTextFields(parsed.textFields)
  const textFieldTombstones = parseNoteTextFieldTombstones(parsed.textFieldTombstones)
  const annotations = noteAnnotation.parseAnnotations(parsed.annotations)
  const officeSource = parseOfficeSource(parsed.officeSource)
  const pdfFrame = parsed.pdfFrame === 1 || parsed.pdfFrame === 2 ? parsed.pdfFrame : undefined
  return {
    schema: FAMD_SCHEMA,
    updatedAt,
    ink,
    worksheets,
    ...(paperStyle ? { paperStyle } : {}),
    ...(noteLinks.length ? { noteLinks } : {}),
    ...(noteBackups.length ? { noteBackups } : {}),
    ...(pageStats ? { pageStats } : {}),
    ...(textFields.length ? { textFields } : {}),
    ...(textFieldTombstones.length ? { textFieldTombstones } : {}),
    ...(annotations.length ? { annotations } : {}),
    ...(officeSource ? { officeSource } : {}),
    ...(pdfFrame ? { pdfFrame } : {}),
  }
}

/**
 * `unpack: false` keeps v2 ink in its stored columns. Only a caller that
 * writes the payload back with `famdEncodingForSave` of the same source may
 * use it: that is v2 again, and the packed strokes pass through unchanged.
 * Unpacking every sample to pack it again on each autosave held the Electron
 * main thread for about 0.7 s on a 320k-point note.
 * `raw: true` adds `stored`, the payload as it stands in the file, with what this version drops when it reads.
 */
function parseFamd(source, options = {}) {
  const markdown = stripFamdPayload(source)
  if (typeof source !== 'string' || !source) return { markdown: '', payload: null }
  if (v2codec.isActiveV2(source)) {
    const stored = v2codec.readV2Payload(source, options.unpack === false ? { unpack: false } : {})
    const payload = payloadFromParsed(stored)
    if (!payload) throw new v2codec.FamdCorruptError('famd v2 payload')
    return { markdown, payload, ...(options.raw ? { stored } : {}) }
  }
  // The same header strip cuts at: one rule for where the payload starts.
  const headerAt = v2codec.lastHeaderStart(source, 'v1')
  if (headerAt < 0) return { markdown, payload: null }
  const match = FAMD_HEADER_AT.exec(source.slice(headerAt, headerAt + 1024))
  // `damaged`: something is stored here, but it cannot be read (not the same as a note without it).
  if (!match) return { markdown, payload: null, damaged: true }
  const length = Number(match[1])
  if (!Number.isSafeInteger(length) || length < 2 || length > MAX_FAMD_JSON_CHARS) {
    return { markdown, payload: null, damaged: true }
  }
  const start = headerAt + match[0].length
  const json = source.slice(start, start + length)
  if (json.length !== length) return { markdown, payload: null, damaged: true }
  try {
    const stored = JSON.parse(json)
    const payload = payloadFromParsed(stored)
    return { markdown, payload, ...(payload ? {} : { damaged: true }), ...(options.raw ? { stored } : {}) }
  } catch {
    return { markdown, payload: null, damaged: true }
  }
}

/**
 * One read of a companion: the header JSON is parsed once, then ink, page
 * stats, links, paper style, backups, and text fields come from that object. Callers that
 * only need the visible note use `stripFamdPayload`, which does not parse it.
 */
function readFamdCompanion(source) {
  const parsed = parseFamd(source)
  return companionFromParsed(parsed)
}

function companionFromParsed(parsed) {
  const payload = parsed.payload
  const ink = payload?.ink ?? null
  const inkStyle = ink && isPaperStyle(ink.paperStyle) ? ink.paperStyle : null
  return {
    ...(parsed.damaged ? { damaged: true } : {}),
    markdown: parsed.markdown,
    updatedAt: payload?.updatedAt ?? null,
    ink,
    pageStats: payload?.pageStats ?? null,
    paperStyle: payload?.paperStyle || inkStyle,
    noteLinks: payload?.noteLinks ?? [],
    noteBackups: payload?.noteBackups ?? [],
    textFields: payload?.textFields ?? [],
    annotations: payload?.annotations ?? [],
  }
}

/**
 * One companion read for the window.
 * A heavy page keeps samples in columns and leaves the main thread free.
 * A short page stays the ordinary unpacked document.
 */
function openFamdFile(source) {
  const markdown = stripFamdPayload(source)
  if (v2codec.isActiveV2(source)) {
    const raw = v2codec.readV2Payload(source, { unpack: false })
    const companion = companionFromParsed({ markdown, payload: payloadFromParsed(raw) })
    const packed = famdPack.packInk(companion.ink)
    if (!packed) return { ...readFamdCompanion(source), packedInk: null }
    return { ...companion, ink: packed.slim, packedInk: packed.packedInk }
  }
  const companion = readFamdCompanion(source)
  const packed = famdPack.packInk(companion.ink)
  if (!packed) return { ...companion, packedInk: null }
  return { ...companion, ink: packed.slim, packedInk: packed.packedInk }
}

// A collapsed subsection parks its strokes eight levels under the famd payload.
function inkHasMarks(value, depth = 0) {
  if (!value || depth > 24) return false
  if (Array.isArray(value)) return value.some((item) => inkHasMarks(item, depth + 1))
  if (typeof value !== 'object') return false
  if (typeof value.famdPts === 'string' && value.famdPts.length > 0) return true
  if (Array.isArray(value.points) && value.points.length > 0) return true
  if (Array.isArray(value.figurePaths) && value.figurePaths.length > 0) return true
  if (Array.isArray(value.strokes) && value.strokes.some((stroke) => inkHasMarks(stroke, depth + 1))) return true
  return inkHasMarks(value.ink, depth + 1) || inkHasMarks(value.hidden, depth + 1) || inkHasMarks(value.sections, depth + 1)
}

function famdLooksStored(source) {
  return typeof source === 'string' && (source.includes('fanotes-famd:v1') || source.includes('fanotes-famd:v2') || unknownFamdHeader(source))
}

/**
 * True when a payload carries nothing a plain note needs a sidecar for: no ink,
 * worksheets, text boxes, links, backups, annotations or paper style. Page
 * statistics alone do not count; they are kept in the local store.
 */
function payloadIsStatsOnly(payload, body = '') {
  if (!payload) return true
  return !inkHasMarks(payload.ink)
    && !(payload.worksheets?.length)
    && worksheetIdsFromMarkdown(body).length === 0
    && !payload.paperStyle
    && !(payload.noteLinks?.length)
    && !(payload.noteBackups?.length)
    && !(payload.textFields?.length)
    && !(payload.textFieldTombstones?.length)
    && !(payload.annotations?.length)
}

/**
 * The text a companion write stores. `ink === undefined` keeps the ink already
 * in the file. Callers that already hold a large file run this off the UI thread.
 * `settingsPaperStyle`: the paper a note without one gets with its first edit. `null` when nobody edited it and only the
 * page statistics move on: then its paper stays as it is, also when it has none. Otherwise a note that was only looked at
 * is a changed note, on every device with the paper of that device.
 */
function composeFamdCompanion(existingSource, markdown, ink, settingsPaperStyle) {
  const encoding = v2codec.famdEncodingForSave(existingSource)
  // A v2 note is written back as v2: its stored ink stays packed, and new ink
  // is packed once. Comparing two unpacked copies as JSON was most of an ink save.
  const existing = existingSource ? parseFamd(existingSource, { unpack: false }) : { markdown: '', payload: emptyFamdPayload() }
  if (existingSource && famdLooksStored(existingSource) && !existing.payload) {
    throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
  }
  const incoming = parseFamd(typeof markdown === 'string' ? markdown : '')
  const body = incoming.markdown || stripFamdPayload(typeof markdown === 'string' ? markdown : '')
  const existingPayload = existing.payload || emptyFamdPayload()
  const inkDocument = ink === undefined
    ? existingPayload.ink
    : (encoding === 'v2' ? v2codec.packV2Ink(ink) : ink)
  const paperFromInk = inkDocument && typeof inkDocument === 'object' && isPaperStyle(inkDocument.paperStyle)
    ? inkDocument.paperStyle
    : undefined
  const textChanged = body !== stripFamdPayload(existing.markdown || '')
  const inkChanged = ink !== undefined && JSON.stringify(inkDocument ?? null) !== JSON.stringify(existingPayload.ink ?? null)
  const payload = {
    ...existingPayload,
    ...(incoming.payload || {}),
    updatedAt: textChanged || inkChanged ? new Date().toISOString() : (existingPayload.updatedAt || new Date().toISOString()),
    worksheets: worksheetIdsFromMarkdown(body),
    ink: inkDocument ?? null,
    paperStyle: settingsPaperStyle === null
      ? existingPayload.paperStyle
      : existingPayload.paperStyle || incoming.payload?.paperStyle || paperFromInk || (isPaperStyle(settingsPaperStyle) ? settingsPaperStyle : undefined),
    ...(incoming.payload?.pageStats ? { pageStats: incoming.payload.pageStats } : {}),
  }
  return serializeFamd(body, payload, encoding)
}

/**
 * The window grew the page of its ink, and the note's links and text boxes got new places with that (fractions of the page).
 * A version of another device that still has the page as it was can replace the file before the grown ink is saved. `marks`
 * comes with that ink: links and boxes that stand at a place from before get the one on the grown page, in the same write.
 * A mark that stands anywhere else was moved by somebody and is left alone. Returns the text itself when nothing is to do.
 */
function placeGrownMarks(source, marks) {
  const lists = [['noteLinks', marks?.links], ['textFields', marks?.fields]].map(([key, list]) => [key, (Array.isArray(list) ? list : []).filter((mark) => (
    typeof mark?.id === 'string' && Array.isArray(mark.from) && mark.from.every((place) => Number.isFinite(place?.x) && Number.isFinite(place?.y)) && Number.isFinite(mark.to?.x) && Number.isFinite(mark.to?.y)
  ))])
  // A large page is parsed only when one of the old places is in the text at all.
  if (!lists.some(([, list]) => list.some((mark) => mark.from.some((place) => source.includes(`"x":${place.x}`))))) return source
  const parsed = parseFamd(source, { unpack: false })
  if (!parsed.payload) return source
  const near = (left, right) => Math.abs(left.x - right.x) < 1e-6 && Math.abs(left.y - right.y) < 1e-6
  let changed = false
  const payload = { ...parsed.payload }
  for (const [key, list] of lists) {
    if (!Array.isArray(payload[key])) continue
    payload[key] = payload[key].map((stored) => {
      const mark = list.find((candidate) => candidate.id === stored.id)
      if (!mark || near(stored, mark.to) || !mark.from.some((place) => near(stored, place))) return stored
      changed = true
      return { ...stored, x: mark.to.x, y: mark.to.y, ...(Number.isFinite(mark.to.width) ? { width: mark.to.width } : {}), ...(Number.isFinite(mark.to.aspect) ? { aspect: mark.to.aspect } : {}) }
    })
  }
  return changed ? serializeFamd(parsed.markdown, payload, v2codec.famdEncodingForSave(source)) : source
}

function serializeFamd(markdown, payload, encoding) {
  const body = stripFamdPayload(markdown)
  const next = {
    schema: FAMD_SCHEMA,
    updatedAt: payload?.updatedAt || new Date().toISOString(),
    ink: payload?.ink && typeof payload.ink === 'object' ? payload.ink : null,
    worksheets: Array.isArray(payload?.worksheets) && payload.worksheets.length
      ? payload.worksheets
      : worksheetIdsFromMarkdown(body),
    ...(isPaperStyle(payload?.paperStyle) ? { paperStyle: payload.paperStyle } : {}),
  }
  const noteLinks = parseNoteLinks(payload?.noteLinks)
  if (noteLinks.length) next.noteLinks = noteLinks
  const noteBackups = parseNoteBackups(payload?.noteBackups)
  if (noteBackups.length) next.noteBackups = noteBackups
  const pageStats = parsePageStats(payload?.pageStats)
  if (pageStats) next.pageStats = pageStats
  const textFields = parseNoteTextFields(payload?.textFields)
  if (textFields.length) next.textFields = textFields
  const textFieldTombstones = parseNoteTextFieldTombstones(payload?.textFieldTombstones)
  if (textFieldTombstones.length) next.textFieldTombstones = textFieldTombstones
  const annotations = noteAnnotation.parseAnnotations(payload?.annotations)
  if (annotations.length) next.annotations = annotations
  const officeSource = parseOfficeSource(payload?.officeSource)
  if (officeSource) next.officeSource = officeSource
  if (payload?.pdfFrame === 1 || payload?.pdfFrame === 2) next.pdfFrame = payload.pdfFrame
  if (encoding === 'v2') return v2codec.encodeV2Document(body, next)
  const json = JSON.stringify(next)
  if (json.length > MAX_FAMD_JSON_CHARS) {
    // A v1 note whose page outgrew the v1 text (a v1 sample takes about 100 chars, a packed v2 one 45): it becomes
    // a v2 note rather than refusing to save. Every reader opens v2. Over the cap in v2 as well, the v1 error stands.
    try { return v2codec.encodeV2Document(body, next) } catch { /* too large either way */ }
  }
  v2codec.assertPayloadFits(json)
  return `${body ? `${body}\n\n` : ''}<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n`
}

const IDENTITY_STAMP = '1970-01-01T00:00:00.000Z'

/**
 * A note's text as sync and the `.fanote` sessions compare it: no page statistics (they change on every open and
 * close) and no timestamps. Twin of `identitySyncBytes` in src/lib/famd.ts. Two saves of the same strokes and prose
 * give the same text; anything that cannot be read is returned as it is.
 */
function famdLogicalText(source) {
  if (typeof source !== 'string' || !source) return source
  try {
    const parsed = parseFamd(source)
    if (!parsed.payload) return source
    const { pageStats: _pageStats, ink, ...rest } = parsed.payload
    return serializeFamd(parsed.markdown, {
      ...rest,
      updatedAt: IDENTITY_STAMP,
      ink: ink && typeof ink === 'object' ? { ...ink, updatedAt: IDENTITY_STAMP } : ink,
    }, v2codec.famdEncodingForSave(source))
  } catch {
    return source
  }
}

/** Whether two versions of a note's bytes are the same note (`famdLogicalText`). */
function sameFamdNote(left, right) {
  const textOf = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
  return famdLogicalText(textOf(left)) === famdLogicalText(textOf(right))
}

/**
 * The next bytes of a `.famd` note after a text save: the new markdown, the
 * stored payload, and the ink exactly as it is on disk. The main thread runs
 * this for a small note; the famd worker runs it for a large one.
 */
function rewriteFamdText(existingSource, markdownBody, now = new Date().toISOString()) {
  const parsedExisting = parseFamd(existingSource ?? '', { unpack: false })
  if (existingSource && famdLooksStored(existingSource) && !parsedExisting.payload) {
    throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
  }
  const previous = parsedExisting.payload || emptyFamdPayload()
  const textChanged = markdownBody !== stripFamdPayload(parsedExisting.markdown || '')
  return serializeFamd(markdownBody, {
    ...previous,
    updatedAt: textChanged ? now : (previous.updatedAt || now),
    worksheets: worksheetIdsFromMarkdown(markdownBody),
  }, v2codec.famdEncodingForSave(existingSource))
}

/** Bytes for a note that did not exist yet. New notes use the compact encoding. */
function createNoteCompanion(markdown, updatedAt) {
  return serializeFamd(markdown, emptyFamdPayload(updatedAt), 'v2')
}

const POINT_TOLERANCE = 1e-4

function samePoint(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return left === right
  if (Math.abs(Number(left.x) - Number(right.x)) > POINT_TOLERANCE) return false
  if (Math.abs(Number(left.y) - Number(right.y)) > POINT_TOLERANCE) return false
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) {
    if (key === 'x' || key === 'y') continue
    if (left[key] !== right[key]) return false
  }
  return true
}

function sameStroke(left, right) {
  if (!left || !right) return left === right
  const leftPoints = Array.isArray(left.points) ? left.points : []
  const rightPoints = Array.isArray(right.points) ? right.points : []
  if (leftPoints.length !== rightPoints.length) return false
  for (let index = 0; index < leftPoints.length; index += 1) {
    if (!samePoint(leftPoints[index], rightPoints[index])) return false
  }
  const leftKeys = Object.keys(left).filter((key) => key !== 'points').sort()
  const rightKeys = Object.keys(right).filter((key) => key !== 'points').sort()
  if (leftKeys.join('\0') !== rightKeys.join('\0')) return false
  for (const key of leftKeys) {
    if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) return false
  }
  return true
}

function sameInk(left, right) {
  if (left == null && right == null) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const leftKeys = Object.keys(left).filter((key) => key !== 'strokes').sort()
  const rightKeys = Object.keys(right).filter((key) => key !== 'strokes').sort()
  if (leftKeys.join('\0') !== rightKeys.join('\0')) return false
  for (const key of leftKeys) {
    if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) return false
  }
  const leftStrokes = Array.isArray(left.strokes) ? left.strokes : []
  const rightStrokes = Array.isArray(right.strokes) ? right.strokes : []
  if (leftStrokes.length !== rightStrokes.length) return false
  for (let index = 0; index < leftStrokes.length; index += 1) {
    if (!sameStroke(leftStrokes[index], rightStrokes[index])) return false
  }
  return true
}

function sameFamdPayload(left, right) {
  if (!left || !right) return false
  if (left.updatedAt !== right.updatedAt) return false
  if ((left.paperStyle || undefined) !== (right.paperStyle || undefined)) return false
  if (JSON.stringify(left.worksheets || []) !== JSON.stringify(right.worksheets || [])) return false
  if (JSON.stringify(left.noteLinks || []) !== JSON.stringify(right.noteLinks || [])) return false
  if (JSON.stringify(left.noteBackups || []) !== JSON.stringify(right.noteBackups || [])) return false
  if (JSON.stringify(left.pageStats || null) !== JSON.stringify(right.pageStats || null)) return false
  if (JSON.stringify(left.textFields || []) !== JSON.stringify(right.textFields || [])) return false
  if (JSON.stringify(left.annotations || []) !== JSON.stringify(right.annotations || [])) return false
  if (JSON.stringify(left.officeSource || null) !== JSON.stringify(right.officeSource || null)) return false
  if ((left.pdfFrame || 0) !== (right.pdfFrame || 0)) return false
  return sameInk(left.ink, right.ink)
}

/**
 * Logical conversion of one file's text. A failure returns the original
 * string so the caller can leave the bytes on disk alone.
 */
function convertFamdSource(source) {
  const original = typeof source === 'string' ? source : ''
  try {
    if (v2codec.isActiveV2(original)) {
      parseFamd(original)
      return { status: 'skipped', source: original }
    }
    if (!original.includes('fanotes-famd:v1')) return { status: 'skipped', source: original }
    const parsed = parseFamd(original)
    if (!parsed.payload) return { status: 'failed', source: original }
    const next = serializeFamd(parsed.markdown, parsed.payload, 'v2')
    const back = parseFamd(next)
    if (back.markdown !== parsed.markdown || !sameFamdPayload(parsed.payload, back.payload)) {
      return { status: 'failed', source: original }
    }
    return { status: 'converted', source: next }
  } catch {
    return { status: 'failed', source: original }
  }
}

const CONVERT_SKIP_DIRS = new Set(['.fanotes', '.git', 'node_modules'])

/**
 * Replace a note only after the new file reloads to the same markdown and
 * payload. A note that fails stays byte-identical.
 */
function convertFamdDirectory(root) {
  const counts = { converted: 0, skipped: 0, failed: 0 }
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      counts.failed += 1
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (CONVERT_SKIP_DIRS.has(entry.name)) continue
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      const extension = path.extname(entry.name).toLocaleLowerCase('en-US')
      if (extension !== '.famd' && extension !== '.md' && extension !== '.markdown') continue
      let bytes
      try {
        bytes = fs.readFileSync(full)
      } catch {
        counts.failed += 1
        continue
      }
      const text = bytes.toString('utf8')
      const result = convertFamdSource(text)
      if (result.status === 'skipped') {
        counts.skipped += 1
        continue
      }
      if (result.status !== 'converted') {
        counts.failed += 1
        continue
      }
      const temp = `${full}.${crypto.randomBytes(6).toString('hex')}.famd-new`
      try {
        // Flush before the rename: a crash must not leave a renamed but empty note in place of the original.
        const handle = fs.openSync(temp, 'wx', 0o600)
        try {
          fs.writeFileSync(handle, result.source)
          fs.fsyncSync(handle)
        } finally {
          fs.closeSync(handle)
        }
        const readBack = fs.readFileSync(temp, 'utf8')
        const originalParsed = parseFamd(text)
        const again = parseFamd(readBack)
        if (again.markdown !== originalParsed.markdown || !sameFamdPayload(originalParsed.payload, again.payload)) {
          throw new Error('famd conversion round-trip')
        }
        // Saved or synced since it was read: the newer note stays as it is.
        if (!fs.readFileSync(full).equals(bytes)) throw new Error('famd conversion: the note was changed meanwhile')
        fs.renameSync(temp, full)
        counts.converted += 1
      } catch {
        counts.failed += 1
        try { fs.rmSync(temp, { force: true }) } catch { /* the original file is still in place */ }
      }
    }
  }
  walk(root)
  return counts
}

module.exports = {
  FamdTooLargeError: v2codec.FamdTooLargeError,
  FAMD_SCHEMA,
  placeGrownMarks,
  MAX_FAMD_JSON_CHARS,
  MARKDOWN_NOTE_EXTENSIONS,
  NOTE_FILE_EXTENSIONS,
  PAPER_STYLES,
  companionNotePath,
  isPaperStyle,
  emptyFamdPayload,
  isMarkdownExtension,
  isNoteExtension,
  isPdfNoteExtension,
  noteStem,
  FamdCorruptError: v2codec.FamdCorruptError,
  convertFamdDirectory,
  convertFamdSource,
  createNoteCompanion,
  FAMD_ASYNC_CHARS: famdPack.FAMD_ASYNC_CHARS,
  composeFamdCompanion,
  payloadIsStatsOnly,
  famdLooksStored,
  inkHasMarks,
  famdEncodingForSave: v2codec.famdEncodingForSave,
  famdLogicalText,
  sameFamdNote,
  openFamdFile,
  parseFamd,
  readFamdCompanion,
  rewriteFamdText,
  parseNoteBackups,
  parseNoteLinks,
  parseNoteTextFields,
  parseNoteTextFieldOps,
  parseNoteTextFieldTombstones,
  parseAnnotations: noteAnnotation.parseAnnotations,
  sameFamdPayload,
  serializeFamd,
  stripFamdPayload,
  worksheetIdsFromMarkdown,
}
