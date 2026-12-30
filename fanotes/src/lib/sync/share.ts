import { originalPath } from '../../../electron/windowsNames.mjs'
// Public note and folder links. This is not vault sync: encrypted device sync
// stays on /api/v1/sync. A share uploads the readable title, the markdown, and
// a public drawing of the handwriting. Undo history stays in the vault.
// Collapsed sections are opened first so the page matches the sheet with every
// band open: hidden ink comes back, and the text column uses the editor's pad.

import { expandSection, leftoversHoldInk, readSections, readSectionTitle, sectionPoint, sortSections, type InkSection } from '../inkSections'
import { keepMarkOnPage } from '../noteCanvas'
import { sha256Hex } from './crypto'
import { noteInkMarkerId } from '../noteInkLink'
import { isUnreadableInkRecord } from '../overlayInteract'
import { inkJsonForRewrite } from '../packedInk'
import type { DrawingLibraryDocument, PackedInk } from '../../types'
import type { StrokePoint } from '../../../../src/types'
import { chosenShareSource, isDoubt, isSourceAt, judgeShareSource, lookAtShareSource, movedInFolder, movedSource, PAGE_KNOWN_MS, parseSharePause, parseShareSource, pauseOfError, pickedShareSource, readShareSource, remembersArchive, SHARE_CHANGED_MESSAGE, ShareIncompleteError, SharePageGone, shareSourceLookup, type ChosenShareSource, type FolderMemory, type FoldersThere, type SharePause, type ShareSource } from './shareSource'
import { readOwnInk } from './shareOwner'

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
  /** A part of the note is not in this entry: it could not be read, or is more than a share holds. Never uploaded by itself. */
  cut?: 'unreadable' | 'large'
} & ShareNoteExtras

export type ShareVaultNode = {
  relativePath: string
  kind: 'file' | 'folder'
  extension?: string
  children?: ShareVaultNode[]
  /** The archive behind it; one that cannot be read, or is of a newer app, has no note to show (electron/fanote-mount.cjs). */
  archivePath?: string
  fanoteError?: string
  fanoteReadOnly?: boolean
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
  /**
   * The ids of the last changes of the note this link means (`rootPath`, `source`). Of two copies of a record the one that has the
   * other's last change is newer (mergeNote, electron/share-list.cjs): an older copy never brings an old note back.
   */
  noteLog?: string[]
  /** The page is behind the note: an upload found no connection, or the link stood still. It is sent as soon as possible. */
  unsent?: true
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
  if (!VAULT_ID.test(id)) throw new Error('Der Vault ist nicht bekannt.')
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

/** Whether a text can tell its note from another: more than a title, empty lines, rules and boxes, or the place of the handwriting. */
export const hasOwnText = (text: string) => meaningfulLines(text.replace(/<!--[\s\S]*?-->/gu, '')).some((line) => !/^#{1,6}(?:\s|$)/u.test(line) && /[\p{L}\p{N}]/u.test(line))

/**
 * The fingerprint that tells a note from every other: its text, its handwriting and its file, all of them exactly. '' when it has
 * nothing of its own to tell it by: a title or an empty form is in many notes. Notes from one form are alike, so alike is no proof.
 */
export const notePrint = async (note: { path?: string; type?: string; file?: string; text: string; strokes?: readonly string[] }): Promise<string> => {
  if (!hasOwnText(note.text) && !note.strokes?.length && !note.file) return ''
  return exactPrint(note)
}

/** The same also for a note with nothing of its own: whether exactly this is at that place of a page, not which note it is. */
const exactPrint = async (note: { path?: string; type?: string; file?: string; text: string; strokes?: readonly string[] }): Promise<string> => {
  const strokes = [...note.strokes ?? []].sort()
  return (await sha256Hex(new TextEncoder().encode(JSON.stringify([note.path ?? '', note.type ?? '', note.file ?? '', note.text.trim(), strokes])))).slice(0, 32)
}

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

/** The directory with `vaultId` recorded on the given shares. Alike is enough for the vault; each note still has to prove itself. */
export const assignShareVault = (directory: ShareDirectory, ids: readonly string[], vaultId: string): ShareDirectory => ({
  shares: directory.shares.map((share) => (ids.includes(share.id) && !share.vaultId
    ? { ...(share.source || !shareSourceLookup() ? share : withNote(share, { ...share, source: { gone: true } })), vaultId } : share)),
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
  const base = originalPath(normalizePath(path)).split('/').pop() || path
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

// How much one note of a link may hold: the same numbers as fanotes-site/share-limits.mjs (its test compares them).
const SHARE_INK_STROKES = 20_000
const SHARE_INK_POINTS = 240_000
const SHARE_INK_POINTS_PER_STROKE = 500
const SHARE_TEXT_FIELDS = 200
const SHARE_TEXT_FIELD_CHARS = 8000
/** What a server from before takes (it cuts more without a word), and what an editable link holds for good. */
const SHARE_INK_STROKES_V1 = 2500
const SHARE_INK_POINTS_V1 = 40_000
type ShareInkLimits = { strokes: number; points: number }
const SHARE_INK_FULL: ShareInkLimits = { strokes: SHARE_INK_STROKES, points: SHARE_INK_POINTS }
const SHARE_INK_V1: ShareInkLimits = { strokes: SHARE_INK_STROKES_V1, points: SHARE_INK_POINTS_V1 }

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
    // A page with many points comes from the desktop with its points beside the JSON.
    const parsed = JSON.parse(inkJsonForRewrite(record as { drawingJson: string; packedInk?: PackedInk | null })) as unknown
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
  // The end of a stroke stays, within the budget.
  if (next[next.length - 1] !== last) next.splice(budget - 1, 1, last)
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

/** `onLost`: called for a stroke that is there but whose points cannot be read. */
const draftStrokes = (value: unknown, onLost?: () => void): ShareStrokeDraft[] => {
  if (!Array.isArray(value)) return []
  const strokes: ShareStrokeDraft[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { onLost?.(); continue }
    const raw = entry as { color?: unknown; width?: unknown; baseWidth?: unknown; opacity?: unknown; points?: unknown }
    if (!Array.isArray(raw.points)) { onLost?.(); continue }
    const points: StrokePoint[] = []
    for (const point of raw.points) {
      if (!point || typeof point !== 'object') continue
      const sample = point as { x?: unknown; y?: unknown }
      const x = finiteNumber(sample.x)
      const y = finiteNumber(sample.y)
      if (x === null || y === null) continue
      points.push(penPoint(x, y))
    }
    if (!points.length) { if (raw.points.length) onLost?.(); continue }
    strokes.push({ color: raw.color, width: raw.width, baseWidth: raw.baseWidth, opacity: raw.opacity, points })
  }
  return strokes
}

/** How many points `thinPoints` leaves. */
const thinnedLength = (length: number, budget: number) => {
  if (length <= budget) return length
  const step = Math.ceil(length / budget)
  return Math.min(budget, Math.ceil(length / step) + ((length - 1) % step ? 1 : 0))
}

/** The most points one stroke may keep so that all strokes of the page go out: a full page gets coarser, no stroke is left off. */
const pointBudget = (drafts: readonly { points: readonly unknown[] }[], limits: ShareInkLimits) => {
  const fits = (budget: number) => drafts.reduce((sum, stroke) => sum + thinnedLength(stroke.points.length, budget), 0) <= limits.points
  let budget = SHARE_INK_POINTS_PER_STROKE
  while (budget > 2 && !fits(budget)) budget = Math.max(2, Math.floor(budget * 0.9))
  return budget
}

const publishStrokes = (drafts: readonly (Omit<ShareStrokeDraft, 'points'> & { points: readonly ShareInkPoint[] })[], limits: ShareInkLimits): ShareInkStroke[] => {
  const strokes: ShareInkStroke[] = []
  const budget = pointBudget(drafts.slice(0, limits.strokes), limits)
  for (const raw of drafts) {
    if (strokes.length >= limits.strokes) break
    const points = raw.points.map((point) => ({ x: roundUnit(point.x), y: roundUnit(point.y) }))
    if (!points.length) continue
    const kept = thinPoints(points, budget)
    const widthValue = finiteNumber(raw.width ?? raw.baseWidth)
    const opacityValue = finiteNumber(raw.opacity)
    strokes.push({
      color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/u.test(raw.color) ? raw.color : '#20222b',
      width: widthValue !== null ? Math.max(0.5, Math.min(48, widthValue)) : 3.5,
      opacity: opacityValue !== null ? Math.max(0.08, Math.min(1, opacityValue)) : 1,
      points: kept,
    })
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
  let lost = 0
  const readStrokes = (value: unknown) => draftStrokes(value, () => { lost += 1 })
  const live = { strokes: readStrokes(record.strokes) }
  const { sections, leftovers } = readSections<ShareStrokeDraft>(record.sections, readStrokes)
  // Handwriting of a section that nobody can open is not on the share.
  if (leftoversHoldInk(leftovers)) lost += 1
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
  const cut: ShareEntry['cut'] = lost ? 'unreadable'
    // A band that is still closed keeps its handwriting to itself.
    : live.strokes.length > SHARE_INK_STROKES || sections.length > SHARE_SECTIONS || sections.some((section) => section.collapsed) ? 'large' : undefined
  return { width: extent.width, height, strokes: live.strokes, sections, fields, cut, originX: readOrigin(record.sourceOriginX), originY: readOrigin(record.sourceOriginY) }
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
  limits: ShareInkLimits,
): ShareInk | undefined => {
  const published = publishStrokes(strokes, limits)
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
 * is on the sheet. A page that was already opened stays as it is. Without `limits` it is for an editable link.
 */
export const publicShareInk = (value: unknown, limits = SHARE_INK_V1): ShareInk | undefined => {
  const record = drawingRecord(value)
  if (!record || (!Array.isArray(record.strokes) && !Array.isArray(record.sections))) return undefined
  const opened = openShareDrawing(record, undefined)
  return shareInkFromOpen(opened.width, opened.height, opened.strokes, opened.sections, limits)
}

/** Ink, text fields, and the text column for one companion, on the open sheet. */
export const sharePageFromCompanion = (
  inkValue: unknown,
  fieldsValue: unknown,
  content: string,
  layout?: ShareTextLayout,
): Pick<ShareEntry, 'ink' | 'textColumn' | 'cut'> & { textFields: ShareTextField[] } => {
  const record = drawingRecord(inkValue)
  const fieldsCut = textFieldsAreCut(fieldsValue)
  if (!record) {
    const textFields = publicShareTextFields(fieldsValue)
    const cut = inkValue ? 'unreadable' as const : fieldsCut ? 'large' as const : undefined
    return { textFields, ...(textFields.length ? { textColumn: shareTextColumnFor(0, 0, layout) } : {}), ...(cut ? { cut } : {}) }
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
  const ink = shareInkFromOpen(opened.width, height, opened.strokes, opened.sections, SHARE_INK_FULL)
  const textFields = publicShareTextFields(fields)
  return {
    ...(ink ? { ink } : {}),
    textFields,
    ...((ink || textFields.length) ? { textColumn } : {}),
    ...(opened.cut ?? fieldsCut ? { cut: opened.cut ?? 'large' as const } : {}),
  }
}

const fieldText = (field: unknown) => { const text = (field as { text?: unknown } | null)?.text; return typeof text === 'string' && text.trim() ? text : '' }
/** Whether publicShareTextFields leaves something out. */
const textFieldsAreCut = (value: unknown) => {
  const texts = Array.isArray(value) ? value.map(fieldText).filter(Boolean) : []
  return texts.length > SHARE_TEXT_FIELDS || texts.some((text) => text.length > SHARE_TEXT_FIELD_CHARS)
}

export const publicShareTextFields = (value: unknown): ShareTextField[] => {
  if (!Array.isArray(value)) return []
  const fields: ShareTextField[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const raw = entry as { page?: unknown; x?: unknown; y?: unknown; width?: unknown; fontSize?: unknown; text?: unknown }
    const text = typeof raw.text === 'string' ? raw.text.slice(0, SHARE_TEXT_FIELD_CHARS) : ''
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
    if (fields.length >= SHARE_TEXT_FIELDS) break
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
  const ink = prepared ? prepared.ink : publicShareInk(entry.ink, SHARE_INK_FULL)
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
export const shareFileTitle = (path: string) => (originalPath(normalizePath(path)).split('/').pop() || path).replace(/\.[a-z0-9]{2,5}$/iu, '')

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
  const title = originalPath(root).split('/').pop() || root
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

/**
 * What belongs to a note beside its text, or an error: handwriting that is damaged, or that the text names and that is not there
 * (not synced yet), must not go out as "no handwriting". The browser vault keeps it in its drawing store only.
 */
export const readWholeCompanion = (path: string, content: string): Promise<{ ink?: DrawingLibraryDocument | null; textFields?: unknown } | null> => readOwnInk(path, async (foreign) => {
  const api = window.fanotes
  // `foreign`: the other file of this name has the handwriting: a drawing the note names itself is in the drawing store.
  const companion = !foreign && api.readNoteCompanion ? await api.readNoteCompanion(path, true) : null
  const marker = companion?.ink ? null : noteInkMarkerId(content)
  if (!marker) return companion
  // Strokes nobody could read: the drawing store may have an empty page of that name, and the share would go out without them.
  const own = foreign ? null : await api.readFamdInk?.(path).catch((error: unknown) => { if (isUnreadableInkRecord(error)) throw new ShareIncompleteError('unreadable'); return null })
  const ink = own ?? await api.readDrawing?.(marker).catch(() => null)
  if (!ink) throw new ShareIncompleteError('unreadable')
  return { ...companion, ink }
})

export const loadShareEntries = async (
  nodes: readonly ShareVaultNode[],
  readFile: (path: string) => Promise<string>,
  readCompanion?: (path: string, content: string) => Promise<{ ink?: unknown; textFields?: unknown } | null>,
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
      if (readCompanion) companion = onFail ? await readCompanion(node.path, content) : await readCompanion(node.path, content).catch(() => null)
    } catch (error) {
      if (onFail) { onFail(node.path, error); continue }
      if (!onSkip || !isMissingFileError(error)) throw error
      onSkip(node.path, error)
      continue
    }
    const page = sharePageFromCompanion(companion?.ink, companion?.textFields, content, layout)
    if (page.cut && onFail) { onFail(node.path, new ShareIncompleteError(page.cut)); continue }
    entries.push({
      path: node.path,
      kind: 'file',
      content,
      ...(page.cut ? { cut: page.cut } : {}),
      ...(page.ink ? { ink: page.ink } : {}),
      ...(page.textFields.length ? { textFields: page.textFields } : {}),
      ...(page.textColumn ? { textColumn: page.textColumn } : {}),
    })
  }
  return entries
}

/** Whether a note of it is above what a server from before takes. */
const isLargeShare = ({ notes }: Pick<SharePayload, 'notes'>) => notes.some(({ ink }) => ink
  && (ink.strokes.length > SHARE_INK_STROKES_V1 || ink.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) > SHARE_INK_POINTS_V1))

/** The server cannot take the notes whole: too large for it, or a server from before, which refuses version 2 (400). */
const isTooLargeAnswer = (status: number, payload: SharePayload) => status === 413 || (status === 400 && isLargeShare(payload))

export const buildShareUpload = (payload: SharePayload, origin = SHARE_ORIGIN, ownerKey = ''): ShareHttpRequest => ({
  method: 'PUT',
  url: shareApiUrl(payload.id, origin),
  headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-FaNotes-Share': '1', ...(ownerKey ? { 'X-FaNotes-Share-Owner': ownerKey } : {}) },
  // A server from before would cut a large note without a word: version 2 makes it refuse it.
  body: JSON.stringify(isLargeShare(payload) ? { ...payload, schemaVersion: 2 } : payload),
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
      const ink = publicShareInk((note as { ink?: unknown }).ink, SHARE_INK_FULL)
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
        ...(record.unsent === true ? { unsent: true as const } : {}),
        ...(Array.isArray(record.noteLog) && record.noteLog.length ? { noteLog: record.noteLog.filter((id): id is string => typeof id === 'string' && id.length <= 64).slice(-NOTE_LOG) } : {}),
      }]
    })
    return { shares }
  } catch {
    return emptyShareDirectory()
  }
}

export const serializeShareDirectory = (directory: ShareDirectory) => JSON.stringify(directory)

const NOTE_LOG = 12
type NoteState = { rootPath: string; source?: ShareSource; paused?: SharePause; unsent?: boolean; noteLog?: string[] }
const putNote = (share: ShareLinkRecord, { rootPath, source, paused, unsent, noteLog }: NoteState): ShareLinkRecord => {
  const { source: _source, paused: _paused, unsent: _unsent, noteLog: _noteLog, ...rest } = share
  return { ...rest, rootPath, ...(source ? { source } : {}), ...(paused ? { paused } : {}), ...(unsent ? { unsent: true as const } : {}), ...(noteLog?.length ? { noteLog } : {}) }
}

/** Ids of renames and deletions in the app begin with `m-`, those of what a look found with `l-`. */
const isMove = (id: string) => id.startsWith('m-')
const movesOf = (share: ShareLinkRecord) => (share.noteLog ?? []).filter(isMove)
/** Whether a link still runs and means the note it meant when `then` was read from the list (not renamed, moved or deleted since, not even back and forth). */
const meansTheSame = (then: ShareLinkRecord, now: ShareLinkRecord | undefined) => Boolean(now) && !now!.stopped && now!.rootPath === then.rootPath
  && JSON.stringify([now!.source, movesOf(now!)]) === JSON.stringify([then.source, movesOf(then)])
export const shareMoveId = () => `m-${crypto.randomUUID().slice(0, 13)}`

/** The record with another note, place or state: the only way these change. `id`: of the change, when it is a rename or deletion. */
const withNote = (share: ShareLinkRecord, note: NoteState, id?: string): ShareLinkRecord => {
  // What a folder holds changes all the time and does not say that the link means another one.
  const meant = ({ held: _held, lost: _lost, ...source }: ShareSource = {}) => JSON.stringify(source)
  const same = share.rootPath === note.rootPath && meant(share.source) === meant(note.source)
  return putNote(share, { ...note, noteLog: same && id === undefined ? share.noteLog : [...share.noteLog ?? [], id ?? `l-${crypto.randomUUID().slice(0, 13)}`].slice(-NOTE_LOG) })
}

/** `share`, but with the note as the newer of the two copies knows it. The rule of electron/share-list.cjs (`noteOf`), which says why. */
const mergeNote = (share: ShareLinkRecord, stored: ShareLinkRecord): ShareLinkRecord => {
  const [old, incoming] = [stored.noteLog ?? [], share.noteLog ?? []]
  const [last, mine] = [old.at(-1), incoming.at(-1)]
  if (last === mine) return share.source || !stored.source ? share : putNote(share, stored)
  if (last === undefined || incoming.includes(last)) return share
  if (mine === undefined || old.includes(mine)) return putNote(share, stored)
  const [storedMove, incomingMove] = [old.some((id) => isMove(id) && !incoming.includes(id)), incoming.some((id) => isMove(id) && !old.includes(id))]
  const wins = storedMove !== incomingMove ? (storedMove ? stored : share) : [stored, share].find((copy) => copy.source?.archive && copy.source.created)
  const all = (first: string[], second: string[]) => [...first.filter((id) => !second.includes(id)), ...second]
  const noteLog = wins === stored ? all(incoming, old) : wins ? all(old, incoming) : [...all(old, incoming), `x-${last.slice(0, 24)}-${mine.slice(0, 24)}`]
  return putNote(share, { ...(wins ?? { ...stored, source: { ...stored.source, gone: true as const }, paused: 'other' as const }), noteLog: noteLog.slice(-NOTE_LOG) })
}

/**
 * The stored list as the desktop just handed it out (it is kept like the API keys and loaded after the start), with
 * what this window already holds on top: a share published before the load answered stays.
 */
export const combineLoadedShares = (loaded: string, local: string) => {
  if (!local || local === loaded) return loaded
  if (!loaded) return local
  const mine = parseShareDirectory(local).shares
  const stored = new Map(parseShareDirectory(loaded).shares.map((share) => [share.id, share]))
  const known = new Set(mine.map((share) => share.id))
  return serializeShareDirectory({ shares: [
    ...mine.map((share) => (stored.has(share.id) ? mergeNote(share, stored.get(share.id)!) : share)),
    ...[...stored.values()].filter((share) => !known.has(share.id)),
  ] })
}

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
    return [JSON.stringify(changed) === before.get(share.id) ? share : mergeNote(changed, share)]
  })
  const known = new Set(latest.shares.map((share) => share.id))
  return { shares: [...kept, ...next.shares.filter((share) => !before.has(share.id) && !known.has(share.id))] }
}

export const listRecentShares = (directory: ShareDirectory) => directory.shares

/** For a full page (some 7 MB) on a slow line. */
const UPLOAD_LIMIT_MS = 180_000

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
          // One that hangs would hold up every later one.
          ...(request.method === 'PUT' ? { signal: AbortSignal.timeout(UPLOAD_LIMIT_MS) } : {}),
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
  if (input.source && !await stillChosen(input.rootPath, input.source)) throw new Error(SHARE_CHANGED_MESSAGE)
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
    throw isTooLargeAnswer(response.status, payload) ? new ShareIncompleteError('large') : new Error(`Freigabe wurde nicht angenommen (${response.status}).`)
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
  const waiting = [liveQueue, liveRun].filter((item): item is LiveQueue => item !== null)
  cancelQueuedLiveShareRefresh()
  try {
    return await revokeShare(input)
  } finally {
    // The other links still get what was on its way to them.
    for (const { only, input: queued } of waiting) {
      const ids = only ? [...only] : readShareDirectorySetting(queued.settingsRecent).shares.map((share) => share.id)
      const others = ids.filter((id) => id !== input.id)
      if (others.length) wantLiveShares(queued, new Set(others))
    }
  }
}

const revokeShare = async (input: Parameters<typeof stopShare>[0]): Promise<ShareDirectory> => {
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
  async (nodes, onFail) => {
    // Without somebody to tell (the web app reads its vault once for all shares), the entry itself says that it is not whole.
    const failed: ShareEntry[] = []
    const entries = await loadShareEntries(
      nodes ?? await tree(),
      (path) => window.fanotes.readFile(path),
      readWholeCompanion,
      layout(),
      undefined,
      undefined,
      onFail ?? ((path, error) => { failed.push({ path, kind: 'file', cut: pauseOfError(error) }) }),
    )
    return [...entries, ...failed]
  }
)

export const INCOMPLETE_NOTES_MESSAGE = 'Nicht alle Notizen wurden geteilt: Einige sind nicht vollständig lesbar oder für eine Freigabe zu groß.'

/**
 * The notes of a share somebody makes by hand. One that cannot be read whole, or is more than a share holds, is not shared: alone
 * it is an error, in a folder it is left out and named (`gone`: moved or deleted since the tree was read).
 */
export const loadNewShare = async (tree: readonly ShareVaultNode[], rootPath: string, layout: ShareTextLayout, mode: ShareMode = 'copy'): Promise<{ entries: ShareEntry[]; gone: string[]; incomplete: string[] }> => {
  const gone: string[] = []
  const incomplete: string[] = []
  const nodes = shareScopeNodes(tree, rootPath)
  const alone = nodes.length === 1 && nodes[0].kind !== 'folder'
  const entries = await loadShareEntries(nodes, (path) => window.fanotes.readFile(path), readWholeCompanion, layout, undefined, undefined, (path, error) => {
    if (isMissingFileError(error)) gone.push(path)
    else if (alone) throw error instanceof Error ? error : new ShareIncompleteError('unreadable')
    else incomplete.push(path)
  })
  if (mode !== 'edit') return { entries, gone, incomplete }
  // The live document of an editable link holds less than a page to look at.
  const editable = entries.flatMap((entry) => {
    if (!entry.ink) return [entry]
    if (entry.ink.strokes.length <= SHARE_INK_STROKES_V1) return [{ ...entry, ink: { ...entry.ink, strokes: publishStrokes(entry.ink.strokes, SHARE_INK_V1) } }]
    if (alone) throw new ShareIncompleteError('large')
    incomplete.push(entry.path)
    return []
  })
  return { entries: editable, gone, incomplete }
}

// Points between the ends are thinned for a page, by how many there are in all: only the ends stay the same.
const inkMarks = (note: ShareNote) => (note.ink?.strokes ?? []).map((stroke) => {
  const ends = [stroke.points[0], stroke.points.at(-1)]
  return JSON.stringify([stroke.color, ...ends.map((point) => [Math.round((point?.x ?? 0) * 1e4), Math.round((point?.y ?? 0) * 1e4)])])
})
const noteText = (note: ShareNote) => [note.content.trim(), ...(note.textFields ?? []).map((field) => field.text.trim()).filter(Boolean)].join('\n')

/** The fingerprints of a page's notes; those of a folder with their place in it. */
const notePrints = (kind: ShareLinkRecord['kind'], notes: readonly ShareNote[], print = notePrint) => Promise.all(notes.map((note) => print({
  ...(kind === 'folder' ? { path: note.path } : {}), type: note.type, file: note.file?.hash, text: noteText(note), strokes: inkMarks(note),
})))

/** `prints`: what tells its notes from others; `all`: exactly what is on it. */
type SharePage = { notes: readonly ShareNote[]; prints: readonly string[]; all: readonly string[] }
/** What the pages of the links held when they were last asked for. Only this app changes them (an upload forgets its page). */
const knownPages = new Map<string, { at: number; page: SharePage }>()
/** What the server found too large: the same is not uploaded again by itself. */
const refusedNotes = new Map<string, string>()
const wholePrint = async (collected: { notes: ShareNote[] }) => sha256Hex(new TextEncoder().encode(JSON.stringify(collected.notes)))

/**
 * How often in a row the server said that a page has ended. A single 404 or 410 can come from a proxy or a server that just starts;
 * a link that was really ended gives it every time.
 */
const endedPages = new Map<string, { at: number; times: number }>()
const pageEnded = (id: string) => {
  const last = endedPages.get(id)
  if (last && Date.now() - last.at < 30_000) return last.times >= 3
  endedPages.set(id, { at: Date.now(), times: (last?.times ?? 0) + 1 })
  return (last?.times ?? 0) >= 2
}

/** The page of a live link as it is on the server. Throws without an answer (offline, too many requests, no page of this link): that says nothing. */
const askSharePage = async (share: ShareLinkRecord, port: SharePort, origin: string, fresh = false): Promise<SharePage> => {
  const known = knownPages.get(share.id)
  if (!fresh && known && Date.now() - known.at < PAGE_KNOWN_MS) return known.page
  const response = await port.exchange(buildShareFetch(share.id, origin))
  const ended = response.status === 404 || response.status === 410
  const payload = response.status === 200 ? parseSharePayload(response.body) : null
  if (payload?.stopped || (ended && pageEnded(share.id))) throw new SharePageGone(`The share has ended (${response.status}).`)
  // An empty page is none of ours either: nothing without notes is ever uploaded.
  if (!payload || payload.id !== share.id || !payload.notes.length) throw new Error(`The page of the share could not be read (${response.status}).`)
  endedPages.delete(share.id)
  const { notes } = payload
  const page = { notes, prints: await notePrints(share.kind, notes), all: await notePrints(share.kind, notes, exactPrint) }
  knownPages.set(share.id, { at: Date.now(), page })
  return page
}

/** What a look at a share's note found out: applied to the list as it is then (applyShareSources). */
export type ShareSourceChange = { id: string; before: ShareSource | undefined; source: ShareSource | undefined; paused: SharePause | undefined; /** Undefined: as it was. */ unsent?: boolean; /** Where the note was then: a link that has moved since keeps what it has. */ path?: string }

/** The list with what the last looks found out. A share whose note was moved or deleted in the app meanwhile keeps that. */
export const applyShareSources = (directory: ShareDirectory, changes: readonly ShareSourceChange[]): ShareDirectory => {
  let changed = false
  const shares = directory.shares.map((share) => {
    const change = changes.find((item) => item.id === share.id)
    if (!change || share.stopped) return share
    const unsent = change.unsent ?? Boolean(share.unsent)
    const same = JSON.stringify(share.source) === JSON.stringify(change.before) && (change.path === undefined || change.path === share.rootPath)
    // What was looked at is not the note any more: nothing of it counts, but an upload that is owed stays owed.
    if (!same && (!unsent || share.unsent)) return share
    if (same && JSON.stringify(share.source) === JSON.stringify(change.source) && share.paused === change.paused && Boolean(share.unsent) === unsent) return share
    changed = true
    return withNote(share, same ? { rootPath: share.rootPath, source: change.source, paused: change.paused, unsent } : { ...share, unsent })
  })
  return changed ? { shares } : directory
}

/** Whether the share's note is, or lies under, the tree entry `path` of this vault (`file`: that entry on disk). Copies follow nothing. */
const shareIsAt = (share: ShareLinkRecord, vaultId: string | null, path: string, file: string) => (
  !share.stopped && share.mode !== 'copy' && shareInVault(share, vaultId) && isSourceAt(share.rootPath, share.source, path, file)
)

/** The folders with a live link that follow what the app changes in them: looked into right before that (`lookIntoFolders`). */
export const linkedFolders = (directory: ShareDirectory, vaultId: string | null): FolderMemory[] => (
  directory.shares.flatMap((share) => (!share.stopped && share.source?.held && !isDoubt(share.paused) && shareInVault(share, vaultId) ? [{ root: share.rootPath, held: share.source.held }] : []))
)

/** A shared folder after something in it was renamed, moved or deleted in the app. */
const followInFolder = (share: ShareLinkRecord, change: { from: string; file: string; to?: string; vaultId: string | null; inside?: readonly string[]; there?: FoldersThere }): ShareLinkRecord => {
  if (share.stopped || !share.source?.held || !shareInVault(share, change.vaultId)) return share
  // Not certain to be the shared folder: what is renamed or deleted in it now need not be what is remembered.
  if (isDoubt(share.paused)) return share
  const source = movedInFolder(share.rootPath, share.source, change)
  return source === share.source ? share : { ...share, source }
}

/** A note or folder was renamed or moved in the app: its live links follow it. */
export const moveShareSources = (directory: ShareDirectory, change: { from: string; file: string; to: string; vaultId: string | null; id?: string; inside?: readonly string[]; there?: FoldersThere }): ShareDirectory => {
  let changed = false
  const shares = directory.shares.map((listed) => {
    const share = followInFolder(listed, change)
    if (share !== listed) changed = true
    if (!shareIsAt(share, change.vaultId, change.from, change.file)) return share
    // Not certain to be the shared note where it was: not certain at its new place either.
    if ((share.paused === 'other' || share.paused === 'unchecked') && !share.source?.archive && !share.source?.maybe) return share
    changed = true
    const moved = movedSource(share.rootPath, share.source, change)
    return withNote(share, { rootPath: moved.path, source: moved.source, unsent: Boolean(share.unsent || share.paused) }, change.id ?? shareMoveId())
  })
  return changed ? { shares } : directory
}

/** A note or folder went to the trash: a new one of that name must not follow its live links. `ids`: for restoreShareSources. */
export const loseShareSources = (directory: ShareDirectory, change: { path: string; file: string; vaultId: string | null; id?: string; inside?: readonly string[]; there?: FoldersThere }): { directory: ShareDirectory; ids: string[] } => {
  const kept = directory.shares.map((share) => followInFolder(share, { ...change, from: change.path }))
  if (kept.some((share, index) => share !== directory.shares[index])) directory = { shares: kept }
  const ids = directory.shares.filter((share) => !share.source?.gone && shareIsAt(share, change.vaultId, change.path, change.file)).map((share) => share.id)
  if (!ids.length) return { directory, ids }
  return { directory: { shares: directory.shares.map((share) => (ids.includes(share.id) ? withNote(share, { rootPath: share.rootPath, source: { ...share.source, gone: true }, paused: 'missing', unsent: share.unsent }, change.id ?? shareMoveId()) : share)) }, ids }
}

/** The trashed notes came back (undo). */
export const restoreShareSources = (directory: ShareDirectory, ids: readonly string[]): ShareDirectory => ({
  shares: directory.shares.map((share) => {
    if (!ids.includes(share.id) || !share.source?.gone) return share
    const { gone: _gone, ...source } = share.source
    return withNote(share, { rootPath: share.rootPath, source: Object.keys(source).length ? source : undefined, unsent: share.unsent }, shareMoveId())
  }),
})

/** The same for a path of the tree, before it is read. */
export const chooseShareSource = async (path: string, tree: readonly ShareVaultNode[]) => chosenShareSource(path, pickedShareSource(tree, path).archive)

const askChosen = async (path: string, chosen: ChosenShareSource) => {
  const answer = await shareSourceLookup()?.(path, chosen.source.archive, chosen.source.held).catch(() => null)
  return answer?.vaultId === chosen.vaultId ? answer : null
}
const stillChosen = async (path: string, chosen: ChosenShareSource) => {
  const answer = await askChosen(path, chosen)
  return Boolean(answer) && judgeShareSource(chosen.source, answer!).go === 'send'
}

/** How often, and after how long, a note is looked at again whose open copy is still the one from before the replacement. */
const RENEWAL_TRIES = 8
const RENEWAL_PAUSE_MS = 500

/**
 * What a link that stands still would show, as the person sees it before it goes out. `path`: the note that is really read, which can have
 * another name than the link's `root` (a conversion gave it a number); `title`: its first line; `notes`: how many would go out; `seen`:
 * the exact content, because a loose file has nothing else to know it by.
 */
export type ShareRenewal = { id: string; root: string; path: string; title: string; notes: number; source: ShareSource; seen: string }

/** The notes of one share as its page gets them. A note keeps its path on the page, whatever its archive is called. */
const readSharedNotes = async (share: ShareLinkRecord, readPath: string, loadEntries: LiveShareLoader | undefined, onFail: (path: string, error: unknown) => void) => {
  const nodes = share.kind === 'folder'
    ? shareScopeNodes(await window.fanotes.getTree(), readPath).filter((node) => normalizePath(node.relativePath) === normalizePath(readPath))
    : [{ relativePath: readPath, kind: 'file' as const, extension: /\.([^./]+)$/u.exec(readPath)?.[1]?.toLowerCase() }]
  const entries = await loadEntries?.(nodes, onFail) ?? []
  return { ...collectShareNotes(share.kind === 'folder' ? entries : entries.map((entry) => ({ ...entry, path: share.rootPath })), share.rootPath), nodes }
}

const firstLine = (note: ShareNote) => (meaningfulLines(noteText(note).replace(/<!--[\s\S]*?-->/gu, ''))[0] ?? '').replace(/^#{1,6}\s+/u, '').slice(0, 80)

/**
 * What a link that stands still would show if the person said so. Null when there is nothing to say yes to: another vault is open,
 * nothing (readable) is there, or a folder where the note was. First the note the link itself comes to (the archive it remembers, or the
 * one the list of old names gives), then what lies at its path.
 */
export const offerShareRenewal = async (share: ShareLinkRecord, loadEntries: LiveShareLoader): Promise<ShareRenewal | null> => {
  const vaultId = await currentShareVaultId()
  if (share.stopped || share.mode !== 'live' || vaultId === null || !shareInVault(share, vaultId)) return null
  for (let tries = RENEWAL_TRIES; ; tries -= 1) {
    shareFileHooks?.forget?.()
    const tree = await window.fanotes.getTree()
    const at = shareScopeNodes(tree, share.rootPath).find((node) => normalizePath(node.relativePath) === normalizePath(share.rootPath))
    const own = share.kind === 'folder' ? null : await shareSourceLookup()?.(share.rootPath, share.source?.archive).catch(() => null)
    const archives = [
      ...(own?.source === 'archive' && !own.hidden ? [own.archive] : []),
      ...(at && (at.kind === 'folder') === (share.kind === 'folder') ? [pickedShareSource(tree, share.rootPath).archive] : []),
    ]
    let stale = false
    for (const archive of new Set(archives)) {
      const chosen = await chosenShareSource(share.rootPath, archive)
      if (!chosen || chosen.vaultId !== vaultId) continue
      const answer = await askChosen(share.rootPath, chosen)
      if (answer?.stale) { stale = true; break }
      if (!answer?.readPath || judgeShareSource(chosen.source, answer).go !== 'send') continue
      const collected = await readSharedNotes(share, answer.readPath, loadEntries, () => undefined)
      if (!collected.notes.length || !await stillChosen(share.rootPath, chosen)) continue
      return {
        id: share.id, root: share.rootPath, path: answer.readPath, title: share.kind === 'folder' ? '' : firstLine(collected.notes[0]),
        notes: collected.notes.length, source: chosen.source, seen: await wholePrint(collected),
      }
    }
    // The app still reads the note from before the replacement: its working copy is reloaded within seconds.
    if (!stale || tries <= 1) return null
    await new Promise((resolve) => setTimeout(resolve, RENEWAL_PAUSE_MS))
  }
}

/** The person said yes: the link means what is there now. It counts like a rename in the app. */
const renewShare = (directory: ShareDirectory, offer: ShareRenewal): ShareDirectory => ({
  shares: directory.shares.map((share) => (share.id === offer.id && !share.stopped && share.mode === 'live' && share.rootPath === offer.root
    ? withNote(share, { rootPath: share.rootPath, source: offer.source, unsent: true }, shareMoveId()) : share)),
})

/** What would go out is not what the person said yes to. */
class ShareRenewalChanged extends Error {}
/** `seen`: the content that was shown (ShareRenewal.seen); `met`: it is what is there now. Without that nothing was sent. */
type ShareApproval = { seen: string; met?: true }

export type ShareRenewalAnswer = 'ok' | 'changed' | 'later' | 'large' | 'stopped'

/**
 * Uploads what the person said yes to, and only that. The yes is worth this one upload: unless the server took it, the link stands still as
 * before and remembers nothing, because a loose file that is swapped later could not be told from the one that was shown.
 * `changed`: something else is there by now, or nobody knows: to be asked again. `later`: it could not be sent (no connection, a server
 * that refuses, another link being stopped, a note that is not readable now). `large`: more than a share holds. `stopped`: the link has ended.
 */
export const acceptShareRenewal = async (input: {
  offer: ShareRenewal
  readDirectory: () => ShareDirectory
  onDirectory: (directory: ShareDirectory) => void
  onSources: (changes: ShareSourceChange[]) => void
  loadEntries: LiveShareLoader
  port: SharePort
  origin?: string
}): Promise<ShareRenewalAnswer> => {
  const { offer } = input
  const changes: ShareSourceChange[] = []
  const approved: ShareApproval = { seen: offer.seen }
  let failed = false
  shareFileHooks?.forget?.()
  try {
    await refreshLiveShares({
      directory: renewShare(input.readDirectory(), offer), only: new Set([offer.id]), approved,
      loadEntries: input.loadEntries, port: input.port, origin: input.origin, onSources: (items) => { changes.push(...items) },
    })
  } catch (error) {
    if (error instanceof ShareRenewalChanged) return 'changed'
    failed = true
  }
  if (!input.readDirectory().shares.some((share) => share.id === offer.id && !share.stopped)) return 'stopped'
  const paused = changes.find((item) => item.id === offer.id)?.paused
  if (paused === 'large') return 'large'
  if (failed || !changes.some((item) => item.unsent === false)) return approved.met || paused === 'unreadable' ? 'later' : 'changed'
  // Only now the link means it.
  input.onDirectory(renewShare(input.readDirectory(), offer))
  input.onSources(changes)
  return 'ok'
}

type LiveRefresh = {
  /** What the notes are, read beforehand: only without the desktop's lookup (the web app). */
  entries?: readonly ShareEntry[]
  loadEntries?: LiveShareLoader
  directory: ShareDirectory
  /** The list as it is now. A long refresh must not go by what it was at its start: a note is renamed or deleted, another one gets its name. */
  latest?: () => ShareDirectory
  port: SharePort
  origin?: string
  now?: string
  /** Only shares of this vault are uploaded (another vault may hold an unrelated note at the same path); null: no vaults. */
  vaultId?: string | null
  uploadFiles?: (payload: SharePayload, ownerKey: string) => Promise<void>
  /** What was found out about the shares' notes, for the list in the settings. */
  onSources?: (changes: ShareSourceChange[]) => void
  /** Only these shares. */
  only?: ReadonlySet<string>
  /** Only this very content, else a ShareRenewalChanged. */
  approved?: ShareApproval
  /** The server did not take this share's notes now: they are to be sent again. */
  onOwed?: (id: string) => void
}

// What the share server takes in one upload (fanotes-site/share-api.mjs); more is refused there.
const SHARE_BODY_BYTES = 8 * 1024 * 1024 - 64 * 1024
const SHARE_NOTES = 400
const SHARE_NOTE_CHARS = 500_000

/**
 * The notes of a folder that are on its page and whose archive cannot be read now (damaged, empty, locked, of a newer app): the page
 * keeps the version it has. Only for an archive the link remembers: another one can lie beside a loose note that was deleted.
 * `failed` loses those. They come from the server, so they never prove anything about the folder.
 */
const lastVersions = async (share: ShareLinkRecord, nodes: readonly ShareVaultNode[], collected: { notes: ShareNote[] }, failed: { path: string; pause: 'unreadable' | 'large'; gone?: boolean }[], onServer: (fresh?: boolean) => Promise<SharePage>) => {
  const stemOf = (path: string) => normalizePath(path).normalize('NFC').replace(/\.(?:md|markdown|pdf|famd|fanote)$/iu, '').toLowerCase()
  const damaged = new Set<string>()
  const archives = new Set<string>()
  const remembered = (file: string) => remembersArchive(normalizePath(share.rootPath), share.source, normalizePath(file))
  const walk = (list: readonly ShareVaultNode[]) => {
    for (const node of list) {
      // (Deleted while the tree was read: not a note any more.)
      if ((node.fanoteError && node.fanoteError !== 'ENOENT') || node.fanoteReadOnly) { if (remembered(node.archivePath ?? node.relativePath)) damaged.add(stemOf(node.relativePath)) }
      else if (node.archivePath && remembered(node.archivePath)) archives.add(normalizePath(node.relativePath))
      walk(node.children ?? [])
    }
  }
  walk(nodes)
  for (const { path, pause, gone } of failed) if (pause === 'unreadable' && !gone && archives.has(path)) damaged.add(stemOf(path))
  if (!damaged.size) return []
  const here = new Set(collected.notes.map(({ path }) => path))
  // Asked anew: another device may have sent a newer version of it.
  const notes = (await onServer(true)).notes.filter((note) => note.type !== 'image' && !here.has(note.path) && damaged.has(stemOf(note.path)))
  const found = new Set(notes.map(({ path }) => path))
  failed.splice(0, failed.length, ...failed.filter(({ path }) => !found.has(path)))
  return notes
}

/**
 * Whether these notes are all there is, or why nothing may be sent. A folder goes on without a note that was never on the page.
 * Dropping one that is on it, or its text or handwriting, is not for an upload to decide.
 */
const assertWhole = async (share: ShareLinkRecord, collected: { notes: ShareNote[] }, failed: readonly { path: string; pause: 'unreadable' | 'large' }[], onServer: () => Promise<SharePage>) => {
  if (failed.length) {
    const page = share.kind === 'folder' ? await onServer().catch(() => null) : null
    const lost = page ? failed.filter(({ path }) => page.notes.some((note) => note.path === path)) : failed
    if (lost.length) throw new ShareIncompleteError(lost.every(({ pause }) => pause === 'large') ? 'large' : 'unreadable')
  }
  const { notes } = collected
  if (notes.length > SHARE_NOTES || notes.some((note) => note.content.length > SHARE_NOTE_CHARS)
    || new TextEncoder().encode(JSON.stringify(notes)).byteLength > SHARE_BODY_BYTES) throw new ShareIncompleteError('large')
}

/** The notes of one live share for an upload (shareSource.ts decides), or null: nothing may be sent. */
const collectLiveShare = async (share: ShareLinkRecord, input: LiveRefresh, vaultId: string | null, origin: string, change: (item: ShareSourceChange) => void) => {
  const onServer = (fresh?: boolean) => askSharePage(share, input.port, origin, fresh)
  if (!shareSourceLookup()) {
    const entries = input.entries ?? await input.loadEntries?.() ?? []
    const collected = collectShareNotes(entries, share.rootPath)
    const failed = entries.flatMap(({ path, cut }) => (cut && isInsideFolder(path, share.rootPath) ? [{ path: normalizePath(path), pause: cut }] : []))
    const paused = await assertWhole(share, collected, failed, onServer).then(() => undefined, pauseOfError)
    if (paused || share.paused) change({ id: share.id, before: share.source, source: share.source, paused })
    return paused ? null : collected
  }
  const outcome = await readShareSource({
    path: share.rootPath,
    known: share.source,
    vaultId,
    read: async (readPath, doubt) => {
      if (doubt) shareFileHooks?.forget?.()
      const failed: { path: string; pause: 'unreadable' | 'large'; gone?: boolean }[] = []
      const collected = await readSharedNotes(share, readPath, input.loadEntries, (path, error) => { failed.push({ path: normalizePath(path), pause: pauseOfError(error), gone: isMissingFileError(error) }) })
      // (What a person says yes to is only what the question counted.)
      const last = share.kind === 'folder' && !input.approved && collected.notes.length ? await lastVersions(share, collected.nodes, collected, failed, onServer) : []
      await assertWhole(share, { notes: [...collected.notes, ...last] }, failed, onServer)
      // The note is there, but nothing of it can go on a page.
      if (share.kind !== 'folder' && !collected.notes.length) throw new ShareIncompleteError('unreadable')
      return { ...collected, last }
    },
    proof: {
      mine: async (collected, back) => (await notePrints(share.kind, collected.notes)).map((print, index) => (back.has(collected.notes[index].path.normalize('NFC')) ? '' : print)),
      page: async () => (await onServer()).prints,
      folder: {
        mine: async (collected, own) => {
          const prints = await notePrints(share.kind, collected.notes, exactPrint)
          return collected.notes.map((note, index) => (own.has(note.path.normalize('NFC')) ? '' : prints[index]))
        },
        page: async () => (await onServer()).all,
      },
    },
  })
  if (outcome.ok) change({ id: share.id, before: share.source, source: outcome.source, paused: undefined })
  else if (outcome.why === 'wait') change({ id: share.id, before: share.source, source: outcome.source, paused: share.paused, unsent: true })
  else if ('source' in outcome) change({ id: share.id, before: share.source, source: outcome.source, paused: outcome.why })
  if (!outcome.ok) return null
  const { notes, last, ...rest } = outcome.value
  return { ...rest, notes: last.length ? [...notes, ...last].sort((left, right) => left.path.localeCompare(right.path, 'de')) : notes }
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
  const note = (share: ShareLinkRecord, found: Partial<ShareSourceChange>) => {
    const known = changes.find((item) => item.id === share.id)
    if (known) Object.assign(known, found)
    else changes.push({ id: share.id, before: share.source, source: share.source, paused: share.paused, path: share.rootPath, ...found })
  }
  // An upload that found no connection or a busy server is owed. (The web app has no look that would send it later.)
  const owe = (share: ShareLinkRecord) => {
    input.onOwed?.(share.id)
    if (shareSourceLookup() && !share.unsent) note(share, { unsent: true })
  }
  let failure: Error | null = null
  let silent = false
  const recordNow = (share: ShareLinkRecord) => (input.latest ? input.latest().shares.find((item) => item.id === share.id) : share)
  const sameVault = async () => input.vaultId !== undefined || await currentShareVaultId() === vaultId
  try {
    for (const listed of input.directory.shares) {
      if (revision !== liveRefreshGeneration) return
      const share = recordNow(listed)
      if (!share) continue
      if (share.stopped || share.mode !== 'live' || !shareInVault(share, vaultId) || (input.only && !input.only.has(share.id))) continue
      if (silent) { if (!share.paused) owe(share); continue }
      const collected = await collectLiveShare(share, input, vaultId, origin, (item) => { changes.push({ ...item, path: share.rootPath }) })
      // The note is not in the vault tree right now (renamed, moved, folder unreachable): keep the page as it is instead of emptying it.
      if (!collected?.notes.length) continue
      if (input.approved) {
        if (await wholePrint(collected) !== input.approved.seen) throw new ShareRenewalChanged()
        input.approved.met = true
      }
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
      const here = await sameVault()
      if (revision !== liveRefreshGeneration) return
      // Right before it goes out: what was read may be another note by now. Nothing between this look and the upload may wait.
      const now = recordNow(share)
      if (!here || !meansTheSame(share, now)) {
        // Nor does what was found out about that note count.
        for (let index = changes.length - 1; index >= 0; index -= 1) if (changes[index].id === share.id) changes.splice(index, 1)
        if (now && !now.stopped) owe(now)
        continue
      }
      knownPages.delete(share.id)
      let status = 0
      try {
        status = (await input.port.exchange(buildShareUpload(payload, origin, share.ownerKey ?? ''))).status
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error('Der Freigabe-Server ist nicht erreichbar.')
      }
      // No connection, or too many requests: the others would fare the same.
      if (status === 0 || status === 429) silent = true
      if (status === 0 || status === 429 || status === 408 || status >= 500) owe(share)
      const files = payload.notes.some((item) => item.file)
      if (revision !== liveRefreshGeneration) {
        // Cancelled by another link or another save: what the server took is not owed any more.
        if (share.unsent && status >= 200 && status < 300 && !files) note(share, { unsent: false })
        return
      }
      if (status === 0 || status === 410) continue
      if (isTooLargeAnswer(status, payload)) {
        refusedNotes.set(share.id, await wholePrint(collected))
        note(share, { paused: 'large' })
        continue
      }
      if (status < 200 || status >= 300) {
        failure ??= new Error(`Live-Freigabe wurde nicht aktualisiert (${status}).`)
        // Whatever the reason: the page is behind, and that must not stay unsaid.
        if (status !== 429 && status !== 408 && status < 500) owe(share)
        continue
      }
      const upload = input.uploadFiles ?? (shareFileHooks ? (shared: SharePayload, key: string) => shareFileHooks!.upload(shared, key, origin) : null)
      if (share.ownerKey && upload && files) {
        try {
          await upload(payload, share.ownerKey)
        } catch (error) {
          failure ??= error instanceof Error ? error : new Error('Die Dateien konnten nicht hochgeladen werden.')
          owe(share)
          continue
        }
      }
      if (share.unsent) note(share, { unsent: false })
    }
  } finally {
    if (changes.length) input.onSources?.(changes)
  }
  if (failure) throw failure
}

/**
 * Looks at the notes of the live shares without sending anything: after a start, a conversion or any change of the tree. A share
 * made before notes were remembered learns its note here, while the text is still the one on the page, and the settings show at
 * once when a share stands still. Returns the links that can be sent and whose page is behind (an edit made offline, one that
 * stood still).
 */
export async function settleShareSources(input: Pick<LiveRefresh, 'directory' | 'port' | 'origin' | 'loadEntries' | 'onSources'>): Promise<string[]> {
  if (!shareSourceLookup()) return []
  const origin = input.origin ?? resolveShareOrigin()
  const vaultId = await currentShareVaultId()
  const changes: ShareSourceChange[] = []
  const behind: string[] = []
  // No answer, or too many requests: the others are not asked for either in this look.
  let silent = false
  const port: SharePort = {
    exchange: async (request) => {
      if (silent) throw new Error('Der Freigabe-Server ist nicht erreichbar.')
      const response = await input.port.exchange(request).catch((error: unknown) => { silent = true; throw error })
      if (response.status === 429) silent = true
      return response
    },
  }
  for (const share of input.directory.shares) {
    if (share.stopped || share.mode !== 'live' || !shareInVault(share, vaultId)) continue
    // Known and still there: nothing is read, one look at the disk is enough.
    const verdict = await lookAtShareSource({ path: share.rootPath, known: share.source, vaultId })
    if (!verdict) continue
    let found: ShareSourceChange | null = null
    let refused = false
    if (verdict.go === 'ask' || share.paused === 'unreadable' || share.paused === 'large') {
      const collected = await collectLiveShare(share, { ...input, port }, vaultId, origin, (item) => { found = item })
      refused = Boolean(collected && share.paused === 'large' && refusedNotes.get(share.id) === await wholePrint(collected))
    } else found = { id: share.id, before: share.source, source: verdict.source, paused: verdict.go === 'stop' ? verdict.why : verdict.go === 'wait' ? share.paused : undefined }
    // The vault was changed, or the note moved while it was read: the next look finds out.
    const change = found as ShareSourceChange | null
    if (!change) continue
    // (`unsent`: notes just went away, it waits.)
    if (!change.paused && verdict.go !== 'wait' && change.unsent === undefined && (share.paused || share.unsent)) {
      if (!refused) behind.push(share.id)
      change.unsent = true
      // The server may find it too large as well: that notice goes with an upload it takes.
      if (share.paused === 'large') change.paused = 'large'
    }
    changes.push({ ...change, path: share.rootPath })
  }
  if (changes.length) input.onSources?.(changes)
  return behind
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
    await refreshLiveShares({ entries, loadEntries: input.loadEntries, directory, latest: () => readShareDirectorySetting(input.readDirectory), port: input.port, origin: input.origin, onSources: input.onSources })
  } catch {
    return revision === liveRefreshGeneration ? 'upload-failed' : 'skipped'
  }
  return revision === liveRefreshGeneration ? 'ok' : 'skipped'
}

type LiveQueueInput = {
  settingsRecent: string | (() => string)
  loadEntries: LiveShareLoader
  port?: SharePort
  origin?: string
  onSources?: (changes: ShareSourceChange[]) => void
}
/** `only`: these links, or null for all of them. */
type LiveQueue = { input: LiveQueueInput; only: Set<string> | null; since: number; /** It waits longer, after an upload that failed. */ retry?: boolean }

let liveRefreshTimer: ReturnType<typeof setTimeout> | null = null
let liveRefreshGeneration = 0
/** What waits for the timer or for the end of the running refresh, and what that one sends. */
let liveQueue: LiveQueue | null = null
let liveRun: LiveQueue | null = null
/** Refreshes in a row that did not get everything to the server. */
let liveFailures = 0
/** How long the last refresh took: a large page is read and sent less often while somebody writes by hand. */
let liveRefreshMs = 0

const LIVE_REST_MS = 1_500
const LIVE_REST_LARGE_MS = 4_000
/** Somebody who writes without a rest is not waited for longer than this. */
const LIVE_WAIT_MS = 15_000
const LIVE_RETRY_MS = [5_000, 15_000, 30_000, 60_000, 300_000]

const readShareDirectorySetting = (settingsRecent: string | (() => string)) => (
  parseShareDirectory(typeof settingsRecent === 'function' ? settingsRecent() : settingsRecent)
)

const directoryHasLiveShare = (directory: ShareDirectory) => (
  directory.shares.some((share) => share.mode === 'live' && !share.stopped)
)

/** Drop a pending live upload, including one whose request has not been sent yet. */
export function cancelQueuedLiveShareRefresh() {
  liveRefreshGeneration += 1
  liveQueue = null
  liveRun = null
  liveFailures = 0
  if (liveRefreshTimer !== null) {
    clearTimeout(liveRefreshTimer)
    liveRefreshTimer = null
  }
}

/** Adds to what waits. While a refresh runs it ends first: cancelled by every new save, a large page would never arrive. */
const wantLiveShares = (input: LiveQueueInput, only: Set<string> | null, { rest = LIVE_REST_MS, retry }: { rest?: number; retry?: number } = {}) => {
  liveQueue = {
    input,
    only: only && (!liveQueue || liveQueue.only) ? new Set([...liveQueue?.only ?? [], ...only]) : null,
    since: liveQueue && !liveQueue.retry ? liveQueue.since : Date.now(),
    retry: retry !== undefined,
  }
  if (liveRun) return
  // A refresh of somebody else (the settings page) has older notes.
  liveRefreshGeneration += 1
  if (liveRefreshTimer !== null) clearTimeout(liveRefreshTimer)
  liveRefreshTimer = setTimeout(() => { void runLiveQueue() }, retry ?? Math.max(0, Math.min(rest, liveQueue.since + LIVE_WAIT_MS - Date.now())))
}

const runLiveQueue = async () => {
  liveRefreshTimer = null
  const run = liveQueue
  if (!run) return
  const generation = liveRefreshGeneration
  const from = Date.now()
  const owed = new Set<string>()
  let failed = false
  liveQueue = null
  run.retry = false
  liveRun = run
  try {
    // On the desktop every share reads its own note (collectLiveShare); the web app reads its vault here once.
    const entries = shareSourceLookup() ? undefined : await run.input.loadEntries()
    if (generation !== liveRefreshGeneration) return
    const directory = readShareDirectorySetting(run.input.settingsRecent)
    if (directoryHasLiveShare(directory)) {
      await refreshLiveShares({
        ...(run.only ? { only: run.only } : {}),
        entries,
        loadEntries: run.input.loadEntries,
        directory,
        latest: () => readShareDirectorySetting(run.input.settingsRecent),
        port: run.input.port ?? createFetchSharePort(),
        origin: run.input.origin,
        onSources: run.input.onSources,
        onOwed: (id) => { owed.add(id) },
      })
    }
  } catch {
    // Never thrown into the save path: it is sent again below, and the list of shares says that the page is behind.
    failed = true
  }
  // Cancelled: whoever did that decides what is sent next.
  if (generation !== liveRefreshGeneration) return
  liveRun = null
  liveRefreshMs = Date.now() - from
  const waiting = liveQueue as LiveQueue | null
  if (waiting) waiting.since = Date.now()
  const again = owed.size ? owed : failed ? run.only : undefined
  liveFailures = again === undefined ? 0 : liveFailures + 1
  // Newer notes wait: they go out after the usual rest, together with what is owed.
  if (waiting) wantLiveShares(waiting.input, again === undefined ? waiting.only : again)
  else if (again !== undefined) wantLiveShares(run.input, again, { retry: LIVE_RETRY_MS[Math.min(liveFailures, LIVE_RETRY_MS.length) - 1] })
}

const noteStem = (path: string) => normalizePath(path).normalize('NFC').replace(/\.(?:md|markdown|pdf|famd|fanote)$/iu, '')

/** Debounced push after a local save. No-op when nothing is shared live. Never throws into the save path. */
export function queueLiveShareRefresh(input: LiveQueueInput & {
  /** Only these links (settleShareSources: the connection is back). Not again what is being sent or goes out in a moment. */
  only?: readonly string[]
  /** Only the links that show this note (a save of its handwriting or text boxes). */
  note?: string
}) {
  const directory = readShareDirectorySetting(input.settingsRecent)
  if (!directoryHasLiveShare(directory)) {
    cancelQueuedLiveShareRefresh()
    return
  }
  const { only, note, ...rest } = input
  if (only) {
    const covered = (id: string) => [liveQueue, liveRun].some((item) => item && !item.retry && (!item.only || item.only.has(id)))
    const left = only.filter((id) => !covered(id))
    if (left.length) wantLiveShares(rest, new Set(left))
  } else if (note !== undefined) {
    const stem = noteStem(note)
    const showing = directory.shares.filter((share) => {
      if (share.mode !== 'live' || share.stopped) return false
      const place = share.kind === 'folder' ? normalizePath(share.rootPath).normalize('NFC') : noteStem(share.rootPath)
      return !place || stem === place || stem.startsWith(`${place}/`)
    })
    if (showing.length) wantLiveShares(rest, new Set(showing.map((share) => share.id)), { rest: liveRefreshMs > 1_000 ? LIVE_REST_LARGE_MS : LIVE_REST_MS })
  } else wantLiveShares(rest, null)
}
