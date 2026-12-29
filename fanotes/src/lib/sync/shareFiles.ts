// PDFs, handwriting pages and pictures in link shares (desktop): what such a note uploads (share.ts entries with
// `type`, `file` and `sheet`), the upload of its bytes (once per hash, fanotes-site/share-files.mjs) and, for a
// joiner, the local note made from it. Markdown notes stay on loadShareEntries' own path.
import { companionNotePath, stripFamdPayload } from '../famd'
import { pdfSheetLayoutOf } from '../pdfInkSheet'
import { parsePdfSidePages } from '../pdfSidePages'
import { ShareIncompleteError } from './shareSource'
import { readOwnInk } from './shareOwner'
import { readWholeCompanion, registerShareFiles, sharePageFromCompanion, type ShareEntry, type ShareFileRef, type SharePayload, type ShareTextLayout } from './share'

export const SHARE_IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
/** The app's PDF cap (main.cjs WORKSHEET_FORMATS); the server has its own (FANOTES_SHARE_FILE_BYTES). */
export const SHARE_FILE_MAX_BYTES = 96 * 1024 * 1024
const CACHE_MS = 2 * 60_000

const extensionOf = (path: string) => /\.([a-z0-9]{2,5})$/iu.exec(path)?.[1]?.toLowerCase() ?? ''

/** True for the notes this module describes: PDF notes, handwriting-only .famd notes and pictures. */
export const isSharedFilePath = (path: string) => {
  const extension = extensionOf(path)
  return extension === 'pdf' || extension === 'famd' || extension in SHARE_IMAGE_TYPES
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')

export const sha256Hex = async (bytes: Uint8Array) => hex(await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer))

/** Hashes per path for a while (a live share re-reads its notes after every save); the bytes are read again to upload. */
const hashes = new Map<string, { at: number; file: ShareFileRef }>()
/** Where the bytes of a hash are in this vault, for the upload. */
const sources = new Map<string, string>()

const fileRefFor = async (path: string, mime: string, strict: boolean): Promise<ShareFileRef | null> => {
  const cached = hashes.get(path)
  if (cached && Date.now() - cached.at < CACHE_MS && cached.file.mime === mime) {
    sources.set(cached.file.hash, path)
    return cached.file
  }
  const bytes = await window.fanotes.readAssetBytes(path)
  if (strict && !(bytes?.length && bytes.length <= SHARE_FILE_MAX_BYTES)) throw new ShareIncompleteError(bytes?.length ? 'large' : 'unreadable')
  if (!bytes?.length || bytes.length > SHARE_FILE_MAX_BYTES) return null
  const file: ShareFileRef = { hash: await sha256Hex(bytes), mime, size: bytes.length, name: path.split('/').pop() || path }
  hashes.set(path, { at: Date.now(), file })
  sources.set(file.hash, path)
  return file
}

const SHEET_KEYS = ['schemaVersion', 'paperStyle', 'sourceWidth', 'sourceHeight', 'sourceOriginX', 'sourceOriginY'] as const

/** The geometry of a handwriting page without strokes or hidden ink (what a joiner's page needs to match). */
export const sheetOf = (drawing: unknown): Record<string, unknown> => {
  const sheet: Record<string, unknown> = {}
  if (!drawing || typeof drawing !== 'object' || Array.isArray(drawing)) return sheet
  const record = drawing as Record<string, unknown>
  for (const key of SHEET_KEYS) if (record[key] !== undefined && (typeof record[key] === 'number' || typeof record[key] === 'string')) sheet[key] = record[key]
  // PDF notes: the page column the owner's ink sits against, so a joiner's board places it on the same page spot.
  const layout = pdfSheetLayoutOf(record)
  if (layout) {
    delete layout.left
    sheet.pdfLayout = layout
  }
  return sheet
}

/** Entry for a PDF note, a handwriting page (.famd without prose) or a picture; null for anything else. `strict` (uploads that happen by themselves): what cannot be read throws. */
export const describeShareFile = async (path: string, layout?: ShareTextLayout, strict = false): Promise<ShareEntry | null> => {
  const api = window.fanotes
  const extension = extensionOf(path)
  if (extension in SHARE_IMAGE_TYPES) {
    const file = await fileRefFor(path, SHARE_IMAGE_TYPES[extension], strict)
    return file ? { path, kind: 'file', type: 'image', content: '', file } : null
  }
  if (extension !== 'pdf' && extension !== 'famd') return null
  const unreadable = <T,>(fallback: T) => (error: unknown): T => { if (strict) throw error; return fallback }
  const content = extension === 'pdf'
    ? await readOwnInk(path, async (foreign) => (foreign ? '' : stripFamdPayload(await api.readFile(companionNotePath(path, '.famd')).catch(unreadable('')))))
    : await api.readFile(path)
  const companion = await readWholeCompanion(path, content).catch(unreadable(null))
  const page = sharePageFromCompanion(companion?.ink, companion?.textFields, content, layout)
  if (strict && page.cut) throw new ShareIncompleteError(page.cut)
  const sheet = sheetOf(companion?.ink)
  let file: ShareFileRef | undefined
  if (extension === 'pdf') {
    const ref = await fileRefFor(path, 'application/pdf', strict)
    if (!ref) return null
    file = ref
    const frame = api.resolvePdfFrame ? await api.resolvePdfFrame(path).catch(() => null) : null
    if (frame) sheet.pdfFrame = frame.frame === 'legacy' ? 1 : 2
    // Blank side pages are this device's: the share notes how many there are (they are not shared).
    const side = api.readPdfSidePages ? parsePdfSidePages(await api.readPdfSidePages(path).catch(() => null)) : null
    if (side?.ink.length) sheet.sidePages = side.ink.length
  }
  return {
    path,
    kind: 'file',
    type: extension === 'pdf' ? 'pdf' : 'handwriting',
    content,
    ...(page.cut ? { cut: page.cut } : {}),
    ...(page.ink ? { ink: page.ink } : {}),
    ...(page.textFields.length ? { textFields: page.textFields } : {}),
    ...(page.textColumn ? { textColumn: page.textColumn } : {}),
    ...(file ? { file } : {}),
    sheet,
  }
}

/** Uploads every file the payload names that the share does not hold yet (HEAD first; the owner key authorizes). */
export const uploadShareFiles = async (payload: SharePayload, ownerKey: string, origin: string, fetchImpl: typeof fetch = fetch) => {
  const base = `${origin.replace(/\/$/u, '')}/api/v1/share/${payload.id}/files/`
  const seen = new Set<string>()
  for (const note of payload.notes) {
    const file = note.file
    if (!file || seen.has(file.hash)) continue
    seen.add(file.hash)
    const head = await fetchImpl(`${base}${file.hash}`, { method: 'HEAD', cache: 'no-store' })
    if (head.ok) continue
    const path = sources.get(file.hash) ?? note.path
    const bytes = await window.fanotes.readAssetBytes(path)
    if (await sha256Hex(bytes) !== file.hash) throw new Error('Eine Datei hat sich beim Hochladen geändert. Bitte erneut teilen.')
    const response = await fetchImpl(`${base}${file.hash}`, {
      method: 'PUT',
      headers: { 'Content-Type': file.mime, 'X-FaNotes-Share': '1', 'X-FaNotes-Share-Owner': ownerKey },
      body: bytes as unknown as BodyInit,
    })
    if (!response.ok) {
      throw new Error(response.status === 413 ? 'Eine Datei ist zu groß für eine Freigabe.' : 'Eine Datei der Freigabe konnte nicht hochgeladen werden.')
    }
  }
}

/** The bytes of a shared file (a joiner makes its local note from them). */
export const downloadShareFile = async (shareId: string, file: ShareFileRef, origin: string, fetchImpl: typeof fetch = fetch) => {
  const response = await fetchImpl(`${origin.replace(/\/$/u, '')}/api/v1/share/${shareId}/files/${file.hash}`, { cache: 'no-store' })
  if (!response.ok) throw new Error(response.status === 404 ? 'Die Datei der Freigabe ist noch nicht hochgeladen.' : 'Die Datei der Freigabe konnte nicht geladen werden.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length > SHARE_FILE_MAX_BYTES || await sha256Hex(bytes) !== file.hash) throw new Error('Die Datei der Freigabe ist beschädigt.')
  return bytes
}

/** Desktop: shares include PDF notes, handwriting pages and pictures from now on (share dialog, menu, live refresh). */
export const enableShareFiles = () => registerShareFiles({ describe: describeShareFile, forget: () => hashes.clear(), upload: (payload, ownerKey, origin) => uploadShareFiles(payload, ownerKey, origin) })
