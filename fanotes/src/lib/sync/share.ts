// Public note and folder links. This is not vault sync: encrypted device sync
// stays on /api/v1/sync. A share uploads the readable title, the markdown, and
// a public drawing of the handwriting. Undo history stays in the vault.
// Collapsed sections are opened first so the page matches the sheet with every
// band open: hidden ink comes back, and the text column uses the editor's pad.

import { deserializeSections, expandSection, readSectionTitle, sectionPoint, sortSections, type InkSection } from '../inkSections'
import { keepMarkOnPage } from '../noteCanvas'
import type { StrokePoint } from '../../../../src/types'
import { chosenShareSource, isSourceAt, judgeShareSource, lookAtShareSource, movedSource, parseSharePause, parseShareSource, pickedShareSource, readShareSource, shareSourceLookup, type ChosenShareSource, type SharePause, type ShareSource } from './shareSource'

export const SHARE_HOST = 'fanotes.fasrv.ch'
export const SHARE_ORIGIN = `https://${SHARE_HOST}`
export const SHARE_API_PATH = '/api/v1/share'
export const SHARE_VIEW_PATH = '/share/'

export type ShareMode = 'copy' | 'live' | 'edit'

export type ShareInkPoint = { x: number; y: number }

export type ShareInkStroke = {
  color: string
  width: number
  opacity: number
  points: ShareInkPoint[]
}

/**
 * One open band on the public sheet. `top` and `bodyTop` are 0–1 of the page.
 * `width` is the right edge, 0–1, and is omitted when it is the sheet edge.
 * Every band is open: a collapsed body was expanded before upload.
 */
export type ShareInkSection = {
  id: string
  parentId?: string
  title?: string
  top: number
  bodyTop: number
  left?: number
  width?: number
}

/**
 * Where typed lines sit on the sheet, in the same pixels as the editor.
 * `column` is the text pane width. The pad is inside that pane.
 */
export type ShareTextColumn = {
  originX: number
  originY: number
  column: number
  padX: number
  padY: number
  fontSize: number
  lineHeight: number
}

/** Font size, line height, and content width from the settings that wrote the note. */
export type ShareTextLayout = {
  fontSize?: number
  lineHeight?: number
  contentWidth?: number
  readable?: boolean
}

/** 0–1 strokes on the saved page. Pressure samples and undo history are omitted. */
export type ShareInk = {
  width: number
  height: number
  strokes: ShareInkStroke[]
  sections?: ShareInkSection[]
}

export type ShareTextField = {
  page: number
  x: number
  y: number
  width: number
  fontSize: number
  text: string
}

/** What a shared note is. Missing means markdown (every share made before PDFs could be shared). */
export type ShareNoteType = 'markdown' | 'pdf' | 'handwriting' | 'image'

/** A PDF or picture of a shared note, uploaded once by the SHA-256 of its bytes (fanotes-site/share-files.mjs). */
export type ShareFileRef = { hash: string; mime: string; size: number; name?: string }

/** Where a PDF page (or a blank side page) sits on the note's page, 0-1 of its width and height. */
export type SharePageBox = { page: number; side?: boolean; left: number; top: number; width: number; height: number; rotation?: number }

/** What a note is beyond its text: its file, the geometry of its handwriting page, its PDF pages. */
export type ShareNoteExtras = {
  type?: ShareNoteType
  file?: ShareFileRef
  /** The handwriting page without strokes (page size, PDF frame, blank side pages), so a joiner's page matches. */
  sheet?: Record<string, unknown>
  pages?: SharePageBox[]
}

export type ShareEntry = {
  path: string
  kind: 'file' | 'folder'
  content?: string
  ink?: ShareInk
  textFields?: ShareTextField[]
  textColumn?: ShareTextColumn
} & ShareNoteExtras

export type ShareVaultNode = {
  relativePath: string
  kind: 'file' | 'folder'
  extension?: string
  children?: ShareVaultNode[]
}

export type ShareNote = {
  path: string
  title: string
  content: string
  ink?: ShareInk
  textFields?: ShareTextField[]
  textColumn?: ShareTextColumn
} & ShareNoteExtras

export type SharePayload = {
  schemaVersion: 1
  id: string
  mode: ShareMode
  kind: 'note' | 'folder'
  rootPath: string
  title: string
  notes: ShareNote[]
  updatedAt: string
  stopped?: boolean
  /** People who joined an editable share. Copy and live shares leave this empty. */
  editors?: { name: string; account?: string }[]
  revision?: number
}

export type ShareLinkRecord = {
  id: string
  link: string
  title: string
  rootPath: string
  mode: ShareMode
  kind: 'note' | 'folder'
  createdAt: string
  stopped: boolean
  /** Names the sharer can see. Empty until someone joins an editable share. */
  editors?: string[]
  /**
   * The desktop vault the share was made from (sync vault id). The list is app-wide, so a live upload or a live
   * session only follows the share in that vault: another vault may hold an unrelated note at the same path.
   * Missing on shares made before 2026.11.6 until matchShareToVault finds their vault.
   */
  vaultId?: string
  /**
   * The owner key the share was made with (X-FaNotes-Share-Owner): only it replaces, stops or adds files to the
   * share. Shares made before have none and keep working without one.
   */
  ownerKey?: string
  /** Which note this is, for the uploads that happen by themselves (shareSource.ts). Missing on shares made before 2026.12.2. */
  source?: ShareSource
  /** Why the last such upload sent nothing; the page keeps the last version. */
  paused?: SharePause
}

export type ShareDirectory = { shares: ShareLinkRecord[] }

const VAULT_ID = /^[a-f0-9]{16,64}$/u

/**
 * The vault shares belong to here: desktop vaults have a sync vault id; the web app has a single vault and
 * none (null: nothing to tell apart). Throws when the desktop cannot tell, so callers upload nothing.
 */
export const currentShareVaultId = async (): Promise<string | null> => {
  const sync = typeof window !== 'undefined' ? window.fanotes?.sync : undefined
  if (!sync?.vaultId) return null
  const id = await sync.vaultId()
  if (!VAULT_ID.test(id)) throw new Error('Der Tresor ist nicht bekannt.')
  return id
}

/** Whether a share entry belongs to the vault `vaultId` (null: no vaults to tell apart). */
export const shareInVault = (share: ShareLinkRecord, vaultId: string | null) => vaultId === null || share.vaultId === vaultId

const meaningfulLines = (text: string) => text.replace(/\r\n?/gu, '\n').split('\n').map((line) => line.trim()).filter(Boolean)

/**
 * Whether a local note is the note a share holds: the same text, or (from three lines on) a local copy that
 * still has at least 80 % of the share's lines (it was edited or grew since the last upload). A short or
 * different note is not taken for it: unsure means no.
 */
export const sharedTextMatches = (shared: string, local: string) => {
  if (shared.trimEnd() === local.trimEnd()) return true
  const sharedLines = meaningfulLines(shared)
  if (sharedLines.length < 3) return false
  const localLines = new Set(meaningfulLines(local))
  const hits = sharedLines.filter((line) => localLines.has(line)).length
  return hits >= Math.ceil(sharedLines.length * 0.8)
}

/**
 * Whether two texts are one note when only the text can tell (shareSource.ts `ask`): alike in both directions, so a new note
 * from the same template with much of its own in it is not taken for the shared one.
 */
export const sameNoteText = (shared: string, local: string) => sharedTextMatches(shared, local) && sharedTextMatches(local, shared)

/**
 * Which notes of a share made before vault ids (no `vaultId`) are in this vault: `matched` lists the share
 * paths whose local note exists and matches. The share belongs here (`claim`) when more than half of the
 * notes that exist here match. `readLocal` returns the note's visible text or null.
 */
export async function matchShareToVault(input: {
  payload: Pick<SharePayload, 'kind' | 'notes'>
  rootPath: string
  readLocal: (vaultPath: string) => Promise<string | null>
}): Promise<{ matched: { sharePath: string; vaultPath: string }[]; claim: boolean }> {
  const matched: { sharePath: string; vaultPath: string }[] = []
  let existing = 0
  for (const note of input.payload.notes) {
    const vaultPath = input.payload.kind === 'note' ? input.rootPath : note.path
    if (!vaultPath) continue
    const local = await input.readLocal(vaultPath).catch(() => null)
    if (local === null) continue
    existing += 1
    if (sharedTextMatches(String(note.content ?? ''), local)) matched.push({ sharePath: note.path, vaultPath })
  }
  return { matched, claim: matched.length > 0 && matched.length * 2 > existing }
}

/** The directory with `vaultId` recorded on the given shares. */
export const assignShareVault = (directory: ShareDirectory, ids: readonly string[], vaultId: string): ShareDirectory => ({
  shares: directory.shares.map((share) => (ids.includes(share.id) && !share.vaultId ? { ...share, vaultId } : share)),
})

export type ShareHttpRequest = {
  method: 'PUT' | 'GET' | 'DELETE' | 'POST'
  url: string
  headers: Record<string, string>
  body: string
}

export type ShareHttpResponse = { status: number; body: string }

/** Narrow upload/fetch boundary. The client builds the request; the port only sends it. */
export type SharePort = {
  exchange(request: ShareHttpRequest): Promise<ShareHttpResponse>
}

const normalizePath = (path: string) => path.replace(/\\/gu, '/').replace(/^\/+/u, '').replace(/\/+$/u, '')

const isInsideFolder = (path: string, folder: string) => {
  const note = normalizePath(path)
  const root = normalizePath(folder)
  return note === root || note.startsWith(`${root}/`)
}

export const shareNoteTitle = (path: string, content: string) => {
  for (const line of content.split(/\r?\n/u)) {
    const heading = /^#{1,6}\s+(.+?)\s*$/u.exec(line)
    if (heading) return heading[1].trim()
  }
  const base = normalizePath(path).split('/').pop() || path
  return base.replace(/\.md$/iu, '')
}

export const shareViewUrl = (id: string, origin = SHARE_ORIGIN) => (
  `${origin.replace(/\/$/u, '')}${SHARE_VIEW_PATH}?id=${encodeURIComponent(id)}`
)

export const shareApiUrl = (id: string, origin = SHARE_ORIGIN) => (
  `${origin.replace(/\/$/u, '')}${SHARE_API_PATH}/${encodeURIComponent(id)}`
)

export const resolveShareOrigin = () => {
  const platform = typeof window !== 'undefined' ? window.fanotes?.platform : undefined
  if ((platform === 'web' || platform === 'browser-preview') && typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
    return window.location.origin
  }
  return SHARE_ORIGIN
}

export const createShareId = () => {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const SHARE_INK_STROKES = 2500
const SHARE_INK_POINTS = 40_000

const finiteNumber = (value: unknown) => {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}

const roundUnit = (value: number) => Math.round(Math.max(-0.25, Math.min(1.25, value)) * 10000) / 10000

const drawingRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.drawingJson !== 'string') return record
  try {
    const parsed = JSON.parse(record.drawingJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

const thinPoints = (points: ShareInkPoint[], budget: number) => {
  if (points.length <= budget) return points
  const step = Math.ceil(points.length / budget)
  const next: ShareInkPoint[] = []
  for (let index = 0; index < points.length; index += step) next.push(points[index])
  const last = points[points.length - 1]
  if (next[next.length - 1] !== last) next.push(last)
  return next
}

/** Editor column. Matches `--paper-width` (at most 900) and the text pad. */
const SHARE_COLUMN_MAX = 900
const SHARE_COLUMN_MIN = 540
const SHARE_COLUMN = 820
const SHARE_PAD_X = 72
const SHARE_PAD_Y = 78
const SHARE_TEXT_SLACK = 144
const SHARE_FONT_SIZE = 16
const SHARE_LINE_HEIGHT = 1.72
const SHARE_SECTIONS = 80

type ShareStrokeDraft = {
  color?: unknown
  width?: unknown
  baseWidth?: unknown
  opacity?: unknown
  points: StrokePoint[]
}

const readOrigin = (value: unknown) => {
  const number = finiteNumber(value)
  if (number === null || number < 0) return 0
  return Math.min(20000, Math.round(number))
}

const readSheetExtent = (record: Record<string, unknown>) => {
  const widthNumber = finiteNumber(record.width ?? record.sourceWidth)
  const heightNumber = finiteNumber(record.height ?? record.sourceHeight)
  return {
    width: widthNumber !== null && widthNumber >= 200 && widthNumber <= 24000 ? Math.round(widthNumber) : 900,
    height: heightNumber !== null && heightNumber >= 200 && heightNumber <= 80000 ? Math.round(heightNumber) : 1273,
  }
}

const penPoint = (x: number, y: number): StrokePoint => sectionPoint(x, y)

const draftStrokes = (value: unknown): ShareStrokeDraft[] => {
  if (!Array.isArray(value)) return []
  const strokes: ShareStrokeDraft[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const raw = entry as { color?: unknown; width?: unknown; baseWidth?: unknown; opacity?: unknown; points?: unknown }
    if (!Array.isArray(raw.points)) continue
    const points: StrokePoint[] = []
    for (const point of raw.points) {
      if (!point || typeof point !== 'object') continue
      const sample = point as { x?: unknown; y?: unknown }
      const x = finiteNumber(sample.x)
      const y = finiteNumber(sample.y)
      if (x === null || y === null) continue
      points.push(penPoint(x, y))
    }
    if (!points.length) continue
    strokes.push({ color: raw.color, width: raw.width, baseWidth: raw.baseWidth, opacity: raw.opacity, points })
  }
  return strokes
}

const publishStrokes = (drafts: readonly ShareStrokeDraft[]): ShareInkStroke[] => {
  const strokes: ShareInkStroke[] = []
  let pointsUsed = 0
  for (const raw of drafts) {
    if (strokes.length >= SHARE_INK_STROKES || pointsUsed >= SHARE_INK_POINTS) break
    const points = raw.points.map((point) => ({ x: roundUnit(point.x), y: roundUnit(point.y) }))
    if (!points.length) continue
    const budget = Math.min(500, SHARE_INK_POINTS - pointsUsed)
    const kept = thinPoints(points, budget)
    if (!kept.length) continue
    const widthValue = finiteNumber(raw.width ?? raw.baseWidth)
    const opacityValue = finiteNumber(raw.opacity)
    strokes.push({
      color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/u.test(raw.color) ? raw.color : '#20222b',
      width: widthValue !== null ? Math.max(0.5, Math.min(48, widthValue)) : 3.5,
      opacity: opacityValue !== null ? Math.max(0.08, Math.min(1, opacityValue)) : 1,
      points: kept,
    })
    pointsUsed += kept.length
  }
  return strokes
}

const publishSections = (sections: readonly InkSection<ShareStrokeDraft>[]): ShareInkSection[] => {
  const list: ShareInkSection[] = []
  for (const section of sortSections(sections)) {
    if (section.collapsed) continue
    const top = roundUnit(section.top.y)
    const bodyTop = roundUnit(section.bodyTop.y)
    if (!(bodyTop > top)) continue
    const title = readSectionTitle(section.title)
    const left = section.left > 0 ? roundUnit(section.left) : 0
    const right = section.width < 1 ? roundUnit(section.width) : 1
    if (!(right > left)) continue
    list.push({
      id: section.id.slice(0, 64),
      ...(section.parentId ? { parentId: section.parentId.slice(0, 64) } : {}),
      ...(title ? { title } : {}),
      top,
      bodyTop,
      ...(left ? { left } : {}),
      ...(right !== 1 ? { width: right } : {}),
    })
    if (list.length >= SHARE_SECTIONS) break
  }
  return list
}

/** Grow the bottom of the sheet and keep every mark on the same pixel. Hidden ink stays in its own box. */
const growShareSheet = (
  height: number,
  addPx: number,
  strokes: readonly ShareStrokeDraft[],
  sections: readonly InkSection<ShareStrokeDraft>[],
  fields: unknown,
) => {
  const next = height + addPx
  if (!(addPx > 0) || !(next > height)) return { height, fields }
  const move = (point: { y: number }) => {
    point.y = keepMarkOnPage(point.y, height, next, 0)
  }
  for (const stroke of strokes) for (const point of stroke.points) move(point)
  for (const section of sections) {
    move(section.top)
    move(section.bodyTop)
  }
  const remapped = Array.isArray(fields)
    ? fields.map((field) => {
      if (!field || typeof field !== 'object' || Array.isArray(field)) return field
      const y = finiteNumber((field as { y?: unknown }).y)
      if (y === null) return field
      return { ...(field as Record<string, unknown>), y: keepMarkOnPage(y, height, next, 0) }
    })
    : fields
  return { height: next, fields: remapped }
}

/**
 * Opens every collapsed band the way the board does: grow by the hidden body,
 * then put that ink and its subsections back. The result is the open sheet.
 */
const openShareDrawing = (record: Record<string, unknown>, fieldsValue: unknown) => {
  const extent = readSheetExtent(record)
  let height = extent.height
  let fields = fieldsValue
  const live = { strokes: draftStrokes(record.strokes) }
  const sections = deserializeSections<ShareStrokeDraft>(record.sections, draftStrokes)
  const visit = (fn: (stroke: ShareStrokeDraft) => void) => {
    for (const stroke of live.strokes) fn(stroke)
  }
  for (let guard = 0; guard < SHARE_SECTIONS && height < 80000; guard += 1) {
    const section = sections.find((entry) => entry.collapsed)
    if (!section) break
    const hiddenPx = Math.max(0, section.hidden?.heightPx ?? 0)
    const room = Math.max(0, 80000 - height)
    // The expand shifts by the whole hidden body. A partial grow would overlap the ink below it.
    if (hiddenPx > room) break
    const growPx = hiddenPx
    if (growPx > 0) {
      const grown = growShareSheet(height, growPx, live.strokes, sections, fields)
      height = grown.height
      fields = grown.fields
    }
    live.strokes = expandSection(
      live.strokes,
      sections,
      section,
      { width: extent.width, height },
      visit,
      (stroke, points) => ({ ...stroke, points }),
    )
  }
  return { width: extent.width, height, strokes: live.strokes, sections, fields, originX: readOrigin(record.sourceOriginX), originY: readOrigin(record.sourceOriginY) }
}

export const shareSourceLineCount = (content: string) => (
  String(content ?? '').replace(/\r\n/g, '\n').split('\n').length
)

export const shareTextColumnFor = (
  originX: number,
  originY: number,
  layout?: ShareTextLayout,
): ShareTextColumn => {
  const content = finiteNumber(layout?.contentWidth)
  const fontSize = finiteNumber(layout?.fontSize)
  const lineHeight = finiteNumber(layout?.lineHeight)
  const readable = layout?.readable !== false
  const column = readable
    ? Math.min(SHARE_COLUMN_MAX, Math.max(SHARE_COLUMN_MIN, content !== null ? Math.round(content) : SHARE_COLUMN))
    : SHARE_COLUMN_MAX
  return {
    originX: readOrigin(originX),
    originY: readOrigin(originY),
    column,
    padX: SHARE_PAD_X,
    padY: SHARE_PAD_Y,
    fontSize: fontSize !== null ? Math.max(12, Math.min(26, Math.round(fontSize))) : SHARE_FONT_SIZE,
    lineHeight: lineHeight !== null ? Math.max(1.3, Math.min(2.2, Math.round(lineHeight * 100) / 100)) : SHARE_LINE_HEIGHT,
  }
}

const sanitizeTextColumn = (value: unknown): ShareTextColumn | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Partial<ShareTextColumn>
  return shareTextColumnFor(readOrigin(raw.originX), readOrigin(raw.originY), {
    contentWidth: raw.column,
    fontSize: raw.fontSize,
    lineHeight: raw.lineHeight,
    readable: true,
  })
}

const shareInkFromOpen = (
  width: number,
  height: number,
  strokes: readonly ShareStrokeDraft[],
  sections: readonly InkSection<ShareStrokeDraft>[],
): ShareInk | undefined => {
  const published = publishStrokes(strokes)
  const bands = publishSections(sections)
  if (!published.length && !bands.length) return undefined
  return {
    width,
    height: Math.max(200, Math.min(80000, Math.round(height))),
    strokes: published,
    ...(bands.length ? { sections: bands } : {}),
  }
}

/**
 * Public ink for one note. A vault drawing is opened so collapsed handwriting
 * is on the sheet. A page that was already opened stays as it is.
 */
export const publicShareInk = (value: unknown): ShareInk | undefined => {
  const record = drawingRecord(value)
  if (!record || (!Array.isArray(record.strokes) && !Array.isArray(record.sections))) return undefined
  const opened = openShareDrawing(record, undefined)
  return shareInkFromOpen(opened.width, opened.height, opened.strokes, opened.sections)
}

/** Ink, text fields, and the text column for one companion, on the open sheet. */
export const sharePageFromCompanion = (
  inkValue: unknown,
  fieldsValue: unknown,
  content: string,
  layout?: ShareTextLayout,
): { ink?: ShareInk; textFields: ShareTextField[]; textColumn?: ShareTextColumn } => {
  const record = drawingRecord(inkValue)
  if (!record) {
    const textFields = publicShareTextFields(fieldsValue)
    return { textFields, ...(textFields.length ? { textColumn: shareTextColumnFor(0, 0, layout) } : {}) }
  }
  const opened = openShareDrawing(record, fieldsValue)
  let { height, fields } = opened
  const textColumn = shareTextColumnFor(opened.originX, opened.originY, layout)
  const textBottom = textColumn.originY + textColumn.padY + shareSourceLineCount(content) * textColumn.fontSize * textColumn.lineHeight + SHARE_TEXT_SLACK
  const needed = Math.ceil(textBottom)
  if (needed > height && height < 80000) {
    const grown = growShareSheet(height, Math.min(needed, 80000) - height, opened.strokes, opened.sections, fields)
    height = grown.height
    fields = grown.fields
  }
  const ink = shareInkFromOpen(opened.width, height, opened.strokes, opened.sections)
  const textFields = publicShareTextFields(fields)
  return {
    ...(ink ? { ink } : {}),
    textFields,
    ...((ink || textFields.length) ? { textColumn } : {}),
  }
}

export const publicShareTextFields = (value: unknown): ShareTextField[] => {
  if (!Array.isArray(value)) return []
  const fields: ShareTextField[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const raw = entry as { page?: unknown; x?: unknown; y?: unknown; width?: unknown; fontSize?: unknown; text?: unknown }
    const text = typeof raw.text === 'string' ? raw.text.slice(0, 8000) : ''
    if (!text.trim()) continue
    const page = finiteNumber(raw.page)
    const x = finiteNumber(raw.x)
    const y = finiteNumber(raw.y)
    const width = finiteNumber(raw.width)
    const fontSize = finiteNumber(raw.fontSize)
    fields.push({
      page: page !== null && Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
      x: x !== null ? Math.max(0, Math.min(1, x)) : 0.5,
      y: y !== null ? Math.max(0, Math.min(1, y)) : 0.5,
      width: width !== null ? Math.max(0.12, Math.min(0.92, width)) : 0.32,
      fontSize: fontSize !== null && Number.isInteger(fontSize) && fontSize >= 10 && fontSize <= 48 ? fontSize : 16,
      text,
    })
    if (fields.length >= 200) break
  }
  return fields
}

const FILE_HASH = /^[a-f0-9]{64}$/u
const SHARE_FILE_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const OWNER_KEY = /^[A-Za-z0-9_-]{32,64}$/u

/** The extras of a note as the share record holds them (fanotes-site/share-api.mjs noteExtras). */
export const shareNoteExtras = (value: unknown): ShareNoteExtras => {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  const type = raw.type === 'pdf' || raw.type === 'handwriting' || raw.type === 'image' ? raw.type : undefined
  const fileRaw = raw.file as Record<string, unknown> | undefined
  const file = fileRaw && typeof fileRaw.hash === 'string' && FILE_HASH.test(fileRaw.hash) && typeof fileRaw.mime === 'string' && SHARE_FILE_MIMES.has(fileRaw.mime)
    && typeof fileRaw.size === 'number' && Number.isFinite(fileRaw.size) && fileRaw.size > 0
    ? { hash: fileRaw.hash, mime: fileRaw.mime, size: Math.round(fileRaw.size), ...(typeof fileRaw.name === 'string' && fileRaw.name ? { name: fileRaw.name.slice(0, 200) } : {}) }
    : undefined
  if ((type === 'pdf' || type === 'image') && !file) return {}
  const pages = type === 'pdf' && Array.isArray(raw.pages)
    ? raw.pages.flatMap((box): SharePageBox[] => {
      if (!box || typeof box !== 'object') return []
      const item = box as Record<string, unknown>
      const numbers = [item.page, item.left, item.top, item.width, item.height]
      if (!numbers.every((number) => typeof number === 'number' && Number.isFinite(number))) return []
      return [{
        page: item.page as number,
        ...(item.side === true ? { side: true } : {}),
        left: item.left as number,
        top: item.top as number,
        width: item.width as number,
        height: item.height as number,
        ...(item.rotation === 90 || item.rotation === 180 || item.rotation === 270 ? { rotation: item.rotation } : {}),
      }]
    }).slice(0, 3000)
    : []
  const sheet = type !== 'image' && raw.sheet && typeof raw.sheet === 'object' && !Array.isArray(raw.sheet) ? raw.sheet as Record<string, unknown> : undefined
  return {
    ...(type ? { type } : {}),
    ...(file ? { file } : {}),
    ...(pages.length ? { pages } : {}),
    ...(sheet ? { sheet } : {}),
  }
}

/** A new owner key (32 random bytes, base64url). */
export const createShareOwnerKey = () => {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

/**
 * Links made before owner keys (no `ownerKey`) get one. The server refuses changes without a key and stores the
 * first key sent with a change or stop of such a link. Returns the same directory when every open link has a key.
 */
export const withShareOwnerKeys = (directory: ShareDirectory, newKey: () => string = createShareOwnerKey): ShareDirectory => {
  if (directory.shares.every((share) => share.stopped || (share.ownerKey && OWNER_KEY.test(share.ownerKey)))) return directory
  return {
    shares: directory.shares.map((share) => (share.stopped || (share.ownerKey && OWNER_KEY.test(share.ownerKey)) ? share : { ...share, ownerKey: newKey() })),
  }
}

const shareNoteFrom = (path: string, content: string, entry: ShareEntry): ShareNote => {
  // A companion that loadShareEntries already opened carries its text column.
  // A raw drawing still opens here, so a direct publish keeps hidden ink.
  const prepared = entry.textColumn
    ? null
    : sharePageFromCompanion(entry.ink, entry.textFields, content)
  const ink = prepared ? prepared.ink : publicShareInk(entry.ink)
  const textFields = prepared ? prepared.textFields : publicShareTextFields(entry.textFields)
  const textColumn = sanitizeTextColumn(entry.textColumn) ?? prepared?.textColumn
  const extras = shareNoteExtras(entry)
  return {
    path,
    title: extras.type === 'pdf' || extras.type === 'image' ? shareFileTitle(path) : shareNoteTitle(path, content),
    content,
    ...(ink ? { ink } : {}),
    ...(textFields.length ? { textFields } : {}),
    ...(textColumn && (ink || textFields.length) ? { textColumn } : {}),
    ...extras,
  }
}

/** The title of a PDF or picture: its file name without the extension. */
export const shareFileTitle = (path: string) => (normalizePath(path).split('/').pop() || path).replace(/\.[a-z0-9]{2,5}$/iu, '')

/** One note, or every markdown note under a folder, including nested folders. */
export const collectShareNotes = (entries: readonly ShareEntry[], rootPath: string) => {
  const root = normalizePath(rootPath)
  const match = entries.find((entry) => normalizePath(entry.path) === root)
  const nested = entries.some((entry) => entry.kind !== 'folder' && isInsideFolder(entry.path, root) && normalizePath(entry.path) !== root)
  const kind: 'note' | 'folder' = match?.kind === 'folder' || (!match && nested) ? 'folder' : 'note'
  if (kind === 'note') {
    const file = entries.find((entry) => normalizePath(entry.path) === root && entry.kind !== 'folder' && typeof entry.content === 'string')
    if (!file || typeof file.content !== 'string') {
      return { kind, title: shareNoteTitle(root, ''), rootPath: root, notes: [] as ShareNote[] }
    }
    const title = shareNoteTitle(root, file.content)
    return { kind, title, rootPath: root, notes: [shareNoteFrom(root, file.content, file)] }
  }
  const notes = entries
    .filter((entry) => entry.kind !== 'folder' && typeof entry.content === 'string' && isInsideFolder(entry.path, root))
    .map((entry) => shareNoteFrom(normalizePath(entry.path), entry.content ?? '', entry))
    .sort((left, right) => left.path.localeCompare(right.path, 'de'))
  const title = root.split('/').pop() || root
  return { kind, title, rootPath: root, notes }
}

/**
 * The part of the vault tree that a share of `rootPath` is made of: the note itself, or the folder with everything in
 * it. Reading the whole vault to share one note made any unreadable or vanished note anywhere fail every share
 * ("Die Datei wurde nicht gefunden."). An empty root (the whole vault) and an unknown path keep the whole tree.
 */
export const shareScopeNodes = (nodes: readonly ShareVaultNode[], rootPath: string): ShareVaultNode[] => {
  const root = normalizePath(rootPath)
  if (!root) return [...nodes]
  const find = (list: readonly ShareVaultNode[]): ShareVaultNode | null => {
    for (const node of list) {
      if (normalizePath(node.relativePath) === root) return node
      if (node.kind === 'folder' && node.children?.length && root.startsWith(`${normalizePath(node.relativePath)}/`)) {
        const found = find(node.children)
        if (found) return found
      }
    }
    return null
  }
  const match = find(nodes)
  return match ? [match] : [...nodes]
}

export const flattenShareVault = (nodes: readonly ShareVaultNode[]): Array<{ path: string; kind: 'file' | 'folder'; extension?: string }> => {
  const flat: Array<{ path: string; kind: 'file' | 'folder'; extension?: string }> = []
  const walk = (list: readonly ShareVaultNode[]) => {
    for (const node of list) {
      flat.push({ path: node.relativePath, kind: node.kind, extension: node.extension })
      if (node.children?.length) walk(node.children)
    }
  }
  walk(nodes)
  return flat
}

const isMarkdownPath = (path: string, extension?: string) => extension === 'md' || path.toLowerCase().endsWith('.md')

type ShareFileHooks = {
  /** `strict`: a file that cannot be read throws instead of being described without its text or handwriting. */
  describe: (path: string, layout?: ShareTextLayout, strict?: boolean) => Promise<ShareEntry | null>
  /** Forgets what was remembered of files by their path: another file may be there now. */
  forget?: () => void
  upload: (payload: SharePayload, ownerKey: string, origin: string) => Promise<void>
}
let shareFileHooks: ShareFileHooks | null = null

/** The desktop registers how PDF notes, handwriting pages and pictures are read and uploaded (shareFiles.ts). */
export const registerShareFiles = (hooks: ShareFileHooks | null) => { shareFileHooks = hooks }

/**
 * A read that failed because the file is not there: ENOENT, or the exact text of tree-files.cjs for a path that is no
 * file. Not a linked folder that is unplugged (EUNAVAILABLE), a permission error or any other text.
 */
export const isMissingFileError = (error: unknown) => {
  const record = error as { code?: unknown; message?: unknown } | null
  const message = typeof record?.message === 'string' ? record.message : typeof error === 'string' ? error : ''
  if (record?.code === 'EUNAVAILABLE') return false
  return record?.code === 'ENOENT' || /\bENOENT\b/u.test(message) || /^(?:Error: )?Die Datei wurde nicht gefunden\.?$/u.test(message.trim())
}

export const loadShareEntries = async (
  nodes: readonly ShareVaultNode[],
  readFile: (path: string) => Promise<string>,
  readCompanion?: (path: string) => Promise<{ ink?: unknown; textFields?: unknown } | null>,
  layout?: ShareTextLayout,
  /** PDF notes, handwriting pages and pictures (shareFiles.ts describeShareFile); left out, only markdown is shared. */
  describe?: (path: string) => Promise<ShareEntry | null>,
  /**
   * Only the first publish of a share passes this: a note that vanished from the disk since the tree was read is left out and
   * reported here. Without it any read error fails the call, so a refresh of a published share never drops a note because a
   * file could not be read for a moment.
   */
  onSkip?: (path: string, error: unknown) => void,
  /**
   * Uploads that happen by themselves pass this: a note of which anything (text, handwriting, file) could not be read is left out
   * and reported, never taken as an empty one. The caller then decides whether the share may still be sent.
   */
  onFail?: (path: string, error: unknown) => void,
): Promise<ShareEntry[]> => {
  const entries: ShareEntry[] = []
  const hooks = shareFileHooks
  const describeFile = describe ?? (hooks ? (path: string) => hooks.describe(path, layout, Boolean(onFail)) : null)
  for (const node of flattenShareVault(nodes)) {
    if (node.kind === 'folder') {
      entries.push({ path: node.path, kind: 'folder' })
      continue
    }
    if (!isMarkdownPath(node.path, node.extension)) {
      const described = describeFile ? await describeFile(node.path).catch((error) => { onFail?.(node.path, error); return null }) : null
      if (described) entries.push(described)
      continue
    }
    // One note that is gone must not fail the whole share of a folder ("Die Datei wurde nicht gefunden.").
    let content: string
    let companion: { ink?: unknown; textFields?: unknown } | null = null
    try {
      content = await readFile(node.path)
      if (typeof content !== 'string') throw new Error('The note cannot be read.')
      if (readCompanion) companion = onFail ? await readCompanion(node.path) : await readCompanion(node.path).catch(() => null)
    } catch (error) {
      if (onFail) { onFail(node.path, error); continue }
      if (!onSkip || !isMissingFileError(error)) throw error
      onSkip(node.path, error)
      continue
    }
    const page = sharePageFromCompanion(companion?.ink, companion?.textFields, content, layout)
    entries.push({
      path: node.path,
      kind: 'file',
      content,
      ...(page.ink ? { ink: page.ink } : {}),
      ...(page.textFields.length ? { textFields: page.textFields } : {}),
      ...(page.textColumn ? { textColumn: page.textColumn } : {}),
    })
  }
  return entries
}

export const buildShareUpload = (payload: SharePayload, origin = SHARE_ORIGIN, ownerKey = ''): ShareHttpRequest => ({
  method: 'PUT',
  url: shareApiUrl(payload.id, origin),
  headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-FaNotes-Share': '1', ...(ownerKey ? { 'X-FaNotes-Share-Owner': ownerKey } : {}) },
  body: JSON.stringify(payload),
})

export const buildShareFetch = (id: string, origin = SHARE_ORIGIN): ShareHttpRequest => ({
  method: 'GET',
  url: shareApiUrl(id, origin),
  headers: { Accept: 'application/json', 'X-FaNotes-Share': '1' },
  body: '',
})

export const buildShareRevoke = (id: string, origin = SHARE_ORIGIN, ownerKey = ''): ShareHttpRequest => ({
  method: 'DELETE',
  url: shareApiUrl(id, origin),
  headers: { Accept: 'application/json', 'X-FaNotes-Share': '1', ...(ownerKey ? { 'X-FaNotes-Share-Owner': ownerKey } : {}) },
  body: '',
})

export const parseSharePayload = (body: string): SharePayload | null => {
  try {
    const parsed = JSON.parse(body) as Partial<SharePayload>
    if (parsed.schemaVersion !== 1 || typeof parsed.id !== 'string' || !Array.isArray(parsed.notes)) return null
    if (parsed.mode !== 'copy' && parsed.mode !== 'live' && parsed.mode !== 'edit') return null
    const notes = parsed.notes.flatMap((note) => {
      if (!note || typeof note.content !== 'string' || typeof note.path !== 'string') return []
      const ink = publicShareInk((note as { ink?: unknown }).ink)
      const textFields = publicShareTextFields((note as { textFields?: unknown }).textFields)
      const textColumn = sanitizeTextColumn((note as { textColumn?: unknown }).textColumn)
      return [{
        path: note.path,
        title: typeof note.title === 'string' ? note.title : shareNoteTitle(note.path, note.content),
        content: note.content,
        ...(ink ? { ink } : {}),
        ...(textFields.length ? { textFields } : {}),
        ...(textColumn && (ink || textFields.length) ? { textColumn } : {}),
        ...shareNoteExtras(note),
      }]
    })
    return {
      schemaVersion: 1,
      id: parsed.id,
      mode: parsed.mode,
      kind: parsed.kind === 'folder' ? 'folder' : 'note',
      rootPath: typeof parsed.rootPath === 'string' ? parsed.rootPath : '',
      title: typeof parsed.title === 'string' ? parsed.title : '',
      notes,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      stopped: Boolean(parsed.stopped),
      ...(Number.isInteger(parsed.revision) ? { revision: parsed.revision } : {}),
      ...(Array.isArray((parsed as { editors?: unknown }).editors) ? { editors: (parsed as { editors: { name?: unknown; account?: unknown }[] }).editors.flatMap((editor) => {
        if (!editor || typeof editor.name !== 'string' || !editor.name.trim()) return []
        const name = editor.name.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80)
        if (!name) return []
        const account = typeof editor.account === 'string' ? editor.account.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80) : ''
        return [{ name, ...(account ? { account } : {}) }]
      }) } : {}),
    }
  } catch {
    return null
  }
}

export const emptyShareDirectory = (): ShareDirectory => ({ shares: [] })

export const parseShareDirectory = (raw: string | null | undefined): ShareDirectory => {
  if (!raw) return emptyShareDirectory()
  try {
    const parsed = JSON.parse(raw) as { shares?: unknown }
    if (!parsed || !Array.isArray(parsed.shares)) return emptyShareDirectory()
    const shares = parsed.shares.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Partial<ShareLinkRecord>
      if (typeof record.id !== 'string' || typeof record.link !== 'string') return []
      const source = parseShareSource(record.source)
      const paused = parseSharePause(record.paused)
      return [{
        id: record.id,
        link: record.link,
        title: typeof record.title === 'string' ? record.title : record.id,
        rootPath: typeof record.rootPath === 'string' ? record.rootPath : '',
        mode: record.mode === 'live' ? 'live' as const : record.mode === 'edit' ? 'edit' as const : 'copy' as const,
        ...(Array.isArray((record as { editors?: unknown }).editors)
          ? { editors: (record as { editors: unknown[] }).editors.filter((name): name is string => typeof name === 'string' && name.trim().length > 0).slice(0, 80) }
          : {}),
        kind: record.kind === 'folder' ? 'folder' as const : 'note' as const,
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
        stopped: Boolean(record.stopped),
        ...(typeof record.vaultId === 'string' && VAULT_ID.test(record.vaultId) ? { vaultId: record.vaultId } : {}),
        ...(typeof record.ownerKey === 'string' && OWNER_KEY.test(record.ownerKey) ? { ownerKey: record.ownerKey } : {}),
        ...(source ? { source } : {}),
        ...(paused ? { paused } : {}),
      }]
    })
    return { shares }
  } catch {
    return emptyShareDirectory()
  }
}

export const serializeShareDirectory = (directory: ShareDirectory) => JSON.stringify(directory)

const SHARE_LIST_CAP = 30

/**
 * Newest first. The list is capped, but only stopped links fall off: a live link's owner key lives in this list, and
 * without it the link could no longer be stopped from the app.
 */
export const rememberShare = (directory: ShareDirectory, record: ShareLinkRecord): ShareDirectory => {
  const all = [record, ...directory.shares.filter((share) => share.id !== record.id)]
  let room = Math.max(0, SHARE_LIST_CAP - all.filter((share) => !share.stopped).length)
  return { shares: all.filter((share) => !share.stopped || (room > 0 && room--)) }
}

export const markShareStopped = (directory: ShareDirectory, id: string): ShareDirectory => ({
  shares: directory.shares.map((share) => share.id === id ? { ...share, stopped: true } : share),
})

/**
 * A stop (or a removal) is built from the list as it was when the button was pressed, and answers seconds later.
 * Only what it changed against that `base` is applied to the list as it is now, so a link published meanwhile stays.
 */
export const rebaseShareDirectory = (latest: ShareDirectory, base: ShareDirectory, next: ShareDirectory): ShareDirectory => {
  const before = new Map(base.shares.map((share) => [share.id, JSON.stringify(share)]))
  const after = new Map(next.shares.map((share) => [share.id, share]))
  const kept = latest.shares.flatMap((share) => {
    if (!before.has(share.id)) return [share]
    const changed = after.get(share.id)
    if (!changed) return []
    return [JSON.stringify(changed) === before.get(share.id) ? share : changed]
  })
  const known = new Set(latest.shares.map((share) => share.id))
  return { shares: [...kept, ...next.shares.filter((share) => !before.has(share.id) && !known.has(share.id))] }
}

export const listRecentShares = (directory: ShareDirectory) => directory.shares

export function createFetchSharePort(fetchImpl: typeof fetch = fetch): SharePort {
  return {
    async exchange(request) {
      let response: Response
      try {
        response = await fetchImpl(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.method === 'GET' || request.method === 'DELETE' ? undefined : request.body,
          cache: 'no-store',
        })
      } catch (error) {
        const aborted = error instanceof Error && error.name === 'AbortError'
        throw new Error(aborted ? 'Die Freigabe-Anfrage wurde abgebrochen.' : 'Der Freigabe-Server ist nicht erreichbar.')
      }
      return { status: response.status, body: await response.text() }
    },
  }
}

export async function publishShare(input: {
  entries: readonly ShareEntry[]
  rootPath: string
  mode: ShareMode
  port: SharePort
  origin?: string
  id?: string
  now?: string
  directory?: ShareDirectory
  /** The vault the notes come from; read from the desktop when left out. */
  vaultId?: string | null
  /** The note that was picked, looked at before `entries` were read (chooseShareSource). */
  source?: ChosenShareSource
  /** Uploads the PDFs and pictures the notes name (shareFiles.ts); without it a share has text and ink only. */
  uploadFiles?: (payload: SharePayload, ownerKey: string) => Promise<void>
}): Promise<{ record: ShareLinkRecord; directory: ShareDirectory; request: ShareHttpRequest; payload: SharePayload }> {
  const origin = input.origin ?? resolveShareOrigin()
  const vaultId = input.vaultId !== undefined ? input.vaultId : input.source ? input.source.vaultId : await currentShareVaultId().catch(() => null)
  if (input.source && !await stillChosen(input.rootPath, input.source)) throw new Error('Die Notiz hat sich gerade geändert. Bitte erneut teilen.')
  const collected = collectShareNotes(input.entries, input.rootPath)
  const payload: SharePayload = {
    schemaVersion: 1,
    id: input.id ?? createShareId(),
    mode: input.mode,
    kind: collected.kind,
    rootPath: collected.rootPath,
    title: collected.title,
    notes: collected.notes,
    updatedAt: input.now ?? new Date().toISOString(),
  }
  const ownerKey = createShareOwnerKey()
  const request = buildShareUpload(payload, origin, ownerKey)
  const response = await input.port.exchange(request)
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Freigabe wurde nicht angenommen (${response.status}).`)
  }
  const upload = input.uploadFiles ?? (shareFileHooks ? (shared: SharePayload, key: string) => shareFileHooks!.upload(shared, key, origin) : null)
  if (upload && payload.notes.some((note) => note.file)) {
    try {
      await upload(payload, ownerKey)
    } catch (error) {
      // The record is stored but its owner key is only kept after this returns: nobody could stop the share,
      // and a retry would make a second one. Take it back while the key is at hand.
      const revoked = await input.port.exchange(buildShareRevoke(payload.id, origin, ownerKey)).then((answer) => answer.status < 400, () => false)
      const reason = error instanceof Error && error.message ? error.message : 'Die Dateien konnten nicht hochgeladen werden.'
      throw new Error(revoked ? reason : 'Die Dateien konnten nicht hochgeladen werden und die Freigabe konnte nicht zurückgenommen werden.')
    }
  }
  const record: ShareLinkRecord = {
    id: payload.id,
    link: shareViewUrl(payload.id, origin),
    title: payload.title,
    rootPath: payload.rootPath,
    mode: payload.mode,
    kind: payload.kind,
    createdAt: payload.updatedAt,
    stopped: false,
    ...(vaultId ? { vaultId } : {}),
    ownerKey,
    ...(input.source ? { source: input.source.source } : {}),
  }
  return { record, directory: rememberShare(input.directory ?? emptyShareDirectory(), record), request, payload }
}

/** A copy returns the uploaded snapshot. A live share resolves the same paths against the current notes. */
export async function readShare(input: {
  id: string
  port: SharePort
  origin?: string
  entries?: readonly ShareEntry[]
}): Promise<SharePayload | null> {
  const origin = input.origin ?? resolveShareOrigin()
  const response = await input.port.exchange(buildShareFetch(input.id, origin))
  if (response.status === 404 || response.status === 410 || !response.body) return null
  const payload = parseSharePayload(response.body)
  if (!payload || payload.stopped) return null
  if (payload.mode === 'live' && input.entries) {
    const fresh = collectShareNotes(input.entries, payload.rootPath)
    return { ...payload, kind: fresh.kind, title: fresh.title, notes: fresh.notes }
  }
  return payload
}

export async function stopShare(input: {
  id: string
  port: SharePort
  origin?: string
  directory?: ShareDirectory
}): Promise<ShareDirectory> {
  // A save may already have queued a live upload. Drop it before the revoke
  // so that upload cannot put the notes back on this link.
  cancelQueuedLiveShareRefresh()
  const origin = input.origin ?? resolveShareOrigin()
  // A link made before owner keys: a fresh key adopts it on the server and ends it at once.
  const ownerKey = input.directory?.shares.find((share) => share.id === input.id)?.ownerKey || createShareOwnerKey()
  const response = await input.port.exchange(buildShareRevoke(input.id, origin, ownerKey))
  if (response.status >= 400) throw new Error(`Freigabe konnte nicht beendet werden (${response.status}).`)
  return markShareStopped(input.directory ?? emptyShareDirectory(), input.id)
}

/** Reads the notes of a live upload: the given part of the tree, or (web) everything. `onFail`: see loadShareEntries. */
export type LiveShareLoader = (nodes?: readonly ShareVaultNode[], onFail?: (path: string, error: unknown) => void) => Promise<readonly ShareEntry[]>

/** The loader of the app (note saves, the settings page): the notes as the main process reads them. */
export const liveShareLoader = (tree: () => readonly ShareVaultNode[] | Promise<readonly ShareVaultNode[]>, layout: () => ShareTextLayout): LiveShareLoader => (
  async (nodes, onFail) => loadShareEntries(
    nodes ?? await tree(),
    (path) => window.fanotes.readFile(path),
    async (path) => (window.fanotes.readNoteCompanion ? window.fanotes.readNoteCompanion(path) : null),
    layout(),
    undefined,
    undefined,
    onFail,
  )
)

const inkMarks = (note: ShareNote) => (note.ink?.strokes ?? []).map((stroke) => JSON.stringify([stroke.color, stroke.points]))

/** Whether a local note is the one the server has: the same file, enough of the same text, or (without text) of the same strokes. */
export const sharedNoteMatches = (shared: ShareNote, local: ShareNote) => {
  if (shared.type !== local.type) return false
  if (shared.file || local.file) return shared.file?.hash === local.file?.hash
  if (shared.content.trim()) return sameNoteText(shared.content, local.content)
  const strokes = inkMarks(shared)
  const here = new Set(inkMarks(local))
  return !local.content.trim() && strokes.length > 0 && strokes.filter((mark) => here.has(mark)).length >= Math.ceil(strokes.length * 0.8)
}

/** More than half of the notes that are in both are the same. */
const sharedNotesMatch = (payload: SharePayload, notes: readonly ShareNote[]) => {
  if (payload.kind === 'note') return payload.notes.length === 1 && notes.length === 1 && sharedNoteMatches(payload.notes[0], notes[0])
  const here = new Map(notes.map((note) => [note.path, note]))
  const both = payload.notes.flatMap((note) => { const local = here.get(note.path); return local ? [sharedNoteMatches(note, local)] : [] })
  return both.filter(Boolean).length * 2 > both.length
}

/** What a look at a share's note found out: applied to the list as it is then (applyShareSources). */
export type ShareSourceChange = { id: string; before: ShareSource | undefined; source: ShareSource | undefined; paused: SharePause | undefined }

/** The list with what the last looks found out. A share whose note was moved or deleted in the app meanwhile keeps that. */
export const applyShareSources = (directory: ShareDirectory, changes: readonly ShareSourceChange[]): ShareDirectory => {
  let changed = false
  const shares = directory.shares.map((share) => {
    const change = changes.find((item) => item.id === share.id)
    if (!change || share.stopped || JSON.stringify(share.source) !== JSON.stringify(change.before)) return share
    if (JSON.stringify(share.source) === JSON.stringify(change.source) && share.paused === change.paused) return share
    changed = true
    const { source: _source, paused: _paused, ...rest } = share
    return { ...rest, ...(change.source ? { source: change.source } : {}), ...(change.paused ? { paused: change.paused } : {}) }
  })
  return changed ? { shares } : directory
}

/** Whether the share's note is, or lies under, the tree entry `path` of this vault (`file`: that entry on disk). Copies follow nothing. */
const shareIsAt = (share: ShareLinkRecord, vaultId: string | null, path: string, file: string) => (
  !share.stopped && share.mode !== 'copy' && shareInVault(share, vaultId) && isSourceAt(share.rootPath, share.source, path, file)
)

/** A note or folder was renamed or moved in the app: its live links follow it. */
export const moveShareSources = (directory: ShareDirectory, change: { from: string; file: string; to: string; vaultId: string | null }): ShareDirectory => {
  let changed = false
  const shares = directory.shares.map((share) => {
    if (!shareIsAt(share, change.vaultId, change.from, change.file)) return share
    // Not certain to be the shared note where it was: not certain at its new place either.
    if (share.paused === 'other' && !share.source?.archive) return share
    changed = true
    const moved = movedSource(share.rootPath, share.source, change)
    const { paused: _paused, source: _source, ...rest } = share
    return { ...rest, rootPath: moved.path, ...(moved.source ? { source: moved.source } : {}) }
  })
  return changed ? { shares } : directory
}

/** A note or folder went to the trash: a new one of that name must not follow its live links. `ids`: for restoreShareSources. */
export const loseShareSources = (directory: ShareDirectory, change: { path: string; file: string; vaultId: string | null }): { directory: ShareDirectory; ids: string[] } => {
  const ids = directory.shares.filter((share) => !share.source?.gone && shareIsAt(share, change.vaultId, change.path, change.file)).map((share) => share.id)
  if (!ids.length) return { directory, ids }
  return { directory: { shares: directory.shares.map((share) => (ids.includes(share.id) ? { ...share, source: { ...share.source, gone: true }, paused: 'missing' as const } : share)) }, ids }
}

/** The trashed notes came back (undo). */
export const restoreShareSources = (directory: ShareDirectory, ids: readonly string[]): ShareDirectory => ({
  shares: directory.shares.map((share) => {
    if (!ids.includes(share.id) || !share.source?.gone) return share
    const { gone: _gone, ...source } = share.source
    const { paused: _paused, source: _source, ...rest } = share
    return { ...rest, ...(Object.keys(source).length ? { source } : {}) }
  }),
})

/** The same for a path of the tree, before it is read. */
export const chooseShareSource = async (path: string, tree: readonly ShareVaultNode[]) => chosenShareSource(path, pickedShareSource(tree, path).archive)

const stillChosen = async (path: string, chosen: ChosenShareSource) => {
  const answer = await shareSourceLookup()?.(path, chosen.source.archive).catch(() => null)
  if (!answer) return false
  const verdict = judgeShareSource(chosen.source, answer)
  return answer.vaultId === chosen.vaultId && verdict.go === 'send'
}

type LiveRefresh = {
  /** What the notes are, read beforehand: only without the desktop's lookup (the web app). */
  entries?: readonly ShareEntry[]
  loadEntries?: LiveShareLoader
  directory: ShareDirectory
  port: SharePort
  origin?: string
  now?: string
  /** Only shares of this vault are uploaded (another vault may hold an unrelated note at the same path); null: no vaults. */
  vaultId?: string | null
  uploadFiles?: (payload: SharePayload, ownerKey: string) => Promise<void>
  /** What was found out about the shares' notes, for the list in the settings. */
  onSources?: (changes: ShareSourceChange[]) => void
}

/** The notes of one live share for an upload (shareSource.ts decides), or null: nothing may be sent. */
const collectLiveShare = async (share: ShareLinkRecord, input: LiveRefresh, vaultId: string | null, origin: string, change: (item: ShareSourceChange) => void) => {
  if (!shareSourceLookup()) return collectShareNotes(input.entries ?? await input.loadEntries?.() ?? [], share.rootPath)
  let published: Promise<SharePayload | null> | null = null
  const onServer = () => (published ??= readShare({ id: share.id, port: input.port, origin }))
  const outcome = await readShareSource({
    path: share.rootPath,
    known: share.source,
    vaultId,
    read: async (readPath, doubt) => {
      if (doubt) shareFileHooks?.forget?.()
      const failed: string[] = []
      const nodes = share.kind === 'folder'
        ? shareScopeNodes(await window.fanotes.getTree(), readPath).filter((node) => normalizePath(node.relativePath) === normalizePath(readPath))
        : [{ relativePath: readPath, kind: 'file' as const, extension: /\.([^./]+)$/u.exec(readPath)?.[1]?.toLowerCase() }]
      const entries = await input.loadEntries?.(nodes, (path) => { failed.push(path) }) ?? []
      if (failed.length) {
        // A folder goes on without a note that was never on the page. Dropping one that is on it, or its text, is not for an upload to decide.
        const page = share.kind === 'folder' ? await onServer() : null
        if (!page || page.notes.some((note) => failed.includes(note.path))) throw new Error(`Not readable: ${failed.length}`)
      }
      // A note keeps its path on the page, whatever its archive is called.
      return collectShareNotes(share.kind === 'folder' ? entries : entries.map((entry) => ({ ...entry, path: share.rootPath })), share.rootPath)
    },
    proves: async (collected) => {
      const page = await onServer()
      return Boolean(page) && sharedNotesMatch(page!, collected.notes)
    },
  })
  if (outcome.ok) change({ id: share.id, before: share.source, source: outcome.source, paused: undefined })
  else if ('source' in outcome) change({ id: share.id, before: share.source, source: outcome.source, paused: outcome.why })
  return outcome.ok ? outcome.value : null
}

/**
 * Push the current notes for every live share. Copies stay as they were uploaded. A stop ends this refresh before the next upload.
 * On the desktop each share's note is looked up and read on its own (collectLiveShare): one that is unknown or unreadable sends nothing.
 */
export async function refreshLiveShares(input: LiveRefresh): Promise<void> {
  const origin = input.origin ?? resolveShareOrigin()
  const revision = liveRefreshGeneration
  const vaultId = input.vaultId !== undefined ? input.vaultId : await currentShareVaultId()
  const changes: ShareSourceChange[] = []
  let failure: Error | null = null
  try {
    for (const share of input.directory.shares) {
      if (revision !== liveRefreshGeneration) return
      if (share.stopped || share.mode !== 'live' || !shareInVault(share, vaultId)) continue
      const collected = await collectLiveShare(share, input, vaultId, origin, (item) => { changes.push(item) })
      // The note is not in the vault tree right now (renamed, moved, folder unreachable): keep the page as it is instead of emptying it.
      if (!collected?.notes.length) continue
      const payload: SharePayload = {
        schemaVersion: 1,
        id: share.id,
        mode: 'live',
        kind: collected.kind,
        rootPath: collected.rootPath,
        title: collected.title,
        notes: collected.notes,
        updatedAt: input.now ?? new Date().toISOString(),
      }
      if (revision !== liveRefreshGeneration) return
      const response = await input.port.exchange(buildShareUpload(payload, origin, share.ownerKey ?? ''))
      if (revision !== liveRefreshGeneration) return
      if (response.status === 410) continue
      if (response.status < 200 || response.status >= 300) {
        failure ??= new Error(`Live-Freigabe wurde nicht aktualisiert (${response.status}).`)
        continue
      }
      const upload = input.uploadFiles ?? (shareFileHooks ? (shared: SharePayload, key: string) => shareFileHooks!.upload(shared, key, origin) : null)
      if (share.ownerKey && upload && payload.notes.some((note) => note.file)) await upload(payload, share.ownerKey)
    }
  } finally {
    if (changes.length) input.onSources?.(changes)
  }
  if (failure) throw failure
}

/**
 * Looks at the notes of the live shares without sending anything: after a start, a conversion or any change of the tree. A share
 * made before notes were remembered learns its note here, while the text is still the one on the page, and the settings show at
 * once when a share stands still.
 */
export async function settleShareSources(input: Pick<LiveRefresh, 'directory' | 'port' | 'origin' | 'loadEntries' | 'onSources'>): Promise<void> {
  if (!shareSourceLookup()) return
  const origin = input.origin ?? resolveShareOrigin()
  const vaultId = await currentShareVaultId()
  const changes: ShareSourceChange[] = []
  for (const share of input.directory.shares) {
    if (share.stopped || share.mode !== 'live' || !shareInVault(share, vaultId)) continue
    // Known and still there: nothing is read, one look at the disk is enough.
    const verdict = await lookAtShareSource({ path: share.rootPath, known: share.source, vaultId })
    if (!verdict) continue
    if (verdict.go === 'ask' || share.paused === 'unreadable') await collectLiveShare(share, input, vaultId, origin, (item) => { changes.push(item) })
    else changes.push({ id: share.id, before: share.source, source: verdict.source, paused: verdict.go === 'stop' ? verdict.why : undefined })
  }
  if (changes.length) input.onSources?.(changes)
}

export function liveShareRevision(): number {
  return liveRefreshGeneration
}

/** The Teilen page reads the vault, then uploads live shares. Stop cancels it, including while the vault is still being read. */
export async function refreshSharesOpenedInSettings(input: {
  loadEntries: LiveShareLoader
  readDirectory: () => string
  port: SharePort
  origin?: string
  onEntries?: (entries: readonly ShareEntry[]) => void
  onSources?: (changes: ShareSourceChange[]) => void
}): Promise<'ok' | 'skipped' | 'read-failed' | 'upload-failed'> {
  const revision = liveRefreshGeneration
  let entries: readonly ShareEntry[]
  try {
    // On the desktop this list is only for picking a note: one that cannot be read must not hold up the shares.
    entries = await input.loadEntries(undefined, shareSourceLookup() ? () => undefined : undefined)
  } catch {
    return revision === liveRefreshGeneration ? 'read-failed' : 'skipped'
  }
  if (revision !== liveRefreshGeneration) return 'skipped'
  input.onEntries?.(entries)
  const directory = readShareDirectorySetting(input.readDirectory)
  if (!directoryHasLiveShare(directory) || revision !== liveRefreshGeneration) return 'ok'
  try {
    await refreshLiveShares({ entries, loadEntries: input.loadEntries, directory, port: input.port, origin: input.origin, onSources: input.onSources })
  } catch {
    return revision === liveRefreshGeneration ? 'upload-failed' : 'skipped'
  }
  return revision === liveRefreshGeneration ? 'ok' : 'skipped'
}

let liveRefreshTimer: ReturnType<typeof setTimeout> | null = null
let liveRefreshGeneration = 0

const readShareDirectorySetting = (settingsRecent: string | (() => string)) => (
  parseShareDirectory(typeof settingsRecent === 'function' ? settingsRecent() : settingsRecent)
)

const directoryHasLiveShare = (directory: ShareDirectory) => (
  directory.shares.some((share) => share.mode === 'live' && !share.stopped)
)

/** Drop a pending live upload, including one whose request has not been sent yet. */
export function cancelQueuedLiveShareRefresh() {
  liveRefreshGeneration += 1
  if (liveRefreshTimer !== null) {
    clearTimeout(liveRefreshTimer)
    liveRefreshTimer = null
  }
}

/** Debounced push after a local save. No-op when nothing is shared live. Never throws into the save path. */
export function queueLiveShareRefresh(input: {
  settingsRecent: string | (() => string)
  loadEntries: LiveShareLoader
  port?: SharePort
  origin?: string
  onSources?: (changes: ShareSourceChange[]) => void
}) {
  const directory = readShareDirectorySetting(input.settingsRecent)
  if (!directoryHasLiveShare(directory)) {
    cancelQueuedLiveShareRefresh()
    return
  }
  cancelQueuedLiveShareRefresh()
  const generation = liveRefreshGeneration
  const loadEntries = input.loadEntries
  const port = input.port
  const origin = input.origin
  liveRefreshTimer = setTimeout(() => {
    if (generation !== liveRefreshGeneration) return
    liveRefreshTimer = null
    // On the desktop every share reads its own note (collectLiveShare); the web app reads its vault here once.
    void (shareSourceLookup() ? Promise.resolve(undefined) : loadEntries())
      .then((entries) => {
        if (generation !== liveRefreshGeneration) return
        const current = readShareDirectorySetting(input.settingsRecent)
        if (!directoryHasLiveShare(current)) return
        return refreshLiveShares({
          entries,
          loadEntries,
          directory: current,
          port: port ?? createFetchSharePort(),
          origin,
          onSources: input.onSources,
        })
      })
      .catch(() => undefined)
  }, 1500)
}
