// Sync host for the web build: presents the IndexedDB vault (notes, assets,
// drawing library, worksheets, folder colours, subject books) as the same flat
// file tree the desktop app keeps on disk, so a browser and a desktop signed
// into one account converge on identical paths:
//
//   files      →  <path>                       (markdown / .famd, UTF-8)
//   assets     →  <path>                       (PDF, images; binary)
//   drawings   →  .fanotes/assets/<id>.json    (the drawing document)
//   worksheets →  .fanotes/worksheets/<id>.json
//   folders    →  .fanotes/folder-colors.json  { version: 1, colors: { path: colour } }
//   fileColors →  .fanotes/file-colors.json    { version: 1, colors: { path: colour } } (notes, PDFs)
//   meta       →  .fanotes/subject-books.json  { version: 1, books: [...] }
import type { DrawingLibraryDocument, SyncHostApi, SyncScanEntry, WorksheetDocument } from '../../types'
import { blockGoes } from '../../../electron/famdBlock.mjs'
import { parseFamd, stripFamdPayload } from '../famd'
import { parseSubjectBooks, type SubjectBookRecord } from '../subjectBook'
import { FANOTE_MIME_TYPE } from '../fanote/manifest'

export type BrowserSyncVault = {
  files: Map<string, { path: string; content: string; modifiedAt: string }>
  folders: Map<string, { path: string; color?: string }>
  assets: Map<string, Blob>
  /** Story files (`*.story/…`) saved by the writing mode, with the time of the save. Optional for older callers. */
  storyTimes?: Map<string, number>
  drawings: Map<string, DrawingLibraryDocument>
  worksheets: Map<string, WorksheetDocument>
  getSubjectBooks: () => SubjectBookRecord[]
  setSubjectBooks: (books: SubjectBookRecord[]) => Promise<void>
  putFile: (record: { path: string; content: string; modifiedAt: string }) => Promise<void>
  /** Keeps what a note holds now among its versions, also after a reload. Rejects when it could not. Optional so older callers keep working. */
  keepVersion?: (path: string) => Promise<void>
  deleteFile: (path: string) => Promise<void>
  putAsset: (path: string, blob: Blob) => Promise<void>
  deleteAsset: (path: string) => Promise<void>
  putDrawing: (document: DrawingLibraryDocument) => Promise<void>
  deleteDrawing: (id: string) => Promise<void>
  putWorksheet: (document: WorksheetDocument) => Promise<void>
  deleteWorksheet: (id: string) => Promise<void>
  putFolders: (folders: Array<{ path: string; color?: string }>) => Promise<void>
  /** Note and PDF colours by path. Optional so older callers keep working. */
  fileColors?: Map<string, string>
  putFileColors?: (colors: Map<string, string>) => Promise<void>
  readMeta: (key: string) => Promise<unknown>
  writeMeta: (key: string, value: unknown) => Promise<void>
  /** Files still on their way whose name a PDF and a text note share (famdOwnerWeb.ts). */
  setArriving?: (paths: readonly string[]) => void
  invalidateTree: () => void
}

/** Comparing the strokes of two larger pages would be felt in the window: then the version is kept without. */
const COMPARE_BLOCK_CHARS = 512 * 1024
const FOLDER_COLORS_PATH = '.fanotes/folder-colors.json'
const FILE_COLORS_PATH = '.fanotes/file-colors.json'
const RECOGNITION_MODEL_PATH = '.fanotes/recognition-model.json'
const SUBJECT_BOOKS_PATH = '.fanotes/subject-books.json'
const DRAWING_PREFIX = '.fanotes/assets/'
const WORKSHEET_PREFIX = '.fanotes/worksheets/'
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,80}$/iu

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const mimeForPath = (path: string) => {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  return extension === 'pdf' ? 'application/pdf'
    : extension === 'fanote' ? FANOTE_MIME_TYPE
    : extension === 'png' ? 'image/png'
      : extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg'
        : extension === 'webp' ? 'image/webp'
          : extension === 'gif' ? 'image/gif'
            : extension === 'svg' ? 'image/svg+xml'
              : extension === 'html' ? 'text/html'
                : 'application/octet-stream'
}

const isTextNotePath = (path: string) => /\.(?:md|markdown|famd)$/iu.test(path)
/** Files of a writing-mode project are assets, Markdown included: the writing mode reads them there. */
const isStoryFilePath = (path: string) => /\.story\//iu.test(path)

const stableJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** FNV-1a over the UTF-16 code units: a cheap fingerprint of the small generated metadata files. */
const fingerprint = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

const SECRETS_PREFIX = 'webenc1:'
const toBase64 = (bytes: Uint8Array) => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

export const createBrowserSyncHost = (vault: BrowserSyncVault): SyncHostApi => {
  // Assets carry no modification time in IndexedDB; the first scan stamps them so the engine does not re-hash every PDF each cycle.
  let assetTimes: Record<string, number> | null = null
  const loadAssetTimes = async () => {
    if (assetTimes) return assetTimes
    const stored = await vault.readMeta('syncAssetTimes')
    assetTimes = stored && typeof stored === 'object' ? { ...(stored as Record<string, number>) } : {}
    return assetTimes
  }
  const stampAsset = async (path: string, mtimeMs: number) => {
    const times = await loadAssetTimes()
    times[path] = mtimeMs
    await vault.writeMeta('syncAssetTimes', times)
  }

  // The generated metadata files (folder colours, file colours, subject books) have no modification time. Each gets a
  // stamp that moves only when its content does, so an unchanged file is not read and hashed on every cycle.
  let virtualTimes: Record<string, { hash: string; at: number }> | null = null
  const virtualStamp = async (path: string, content: string) => {
    if (!virtualTimes) {
      const stored = await vault.readMeta('syncVirtualTimes')
      virtualTimes = stored && typeof stored === 'object' ? { ...(stored as Record<string, { hash: string; at: number }>) } : {}
    }
    const hash = fingerprint(content)
    const known = virtualTimes[path]
    if (known && known.hash === hash && Number.isFinite(known.at) && known.at > 0) return known.at
    const at = Math.max(Date.now(), (known?.at ?? 0) + 1)
    virtualTimes[path] = { hash, at }
    await vault.writeMeta('syncVirtualTimes', virtualTimes)
    return at
  }
  const virtualEntry = async (path: string, content: string): Promise<SyncScanEntry> => ({ path, size: encoder.encode(content).byteLength, mtimeMs: await virtualStamp(path, content) })

  // The session token and the vault secret are sealed with a key the browser keeps non-extractable: a copy of the
  // IndexedDB files (a backup, another program reading the profile) does not hand out the key that decrypts the vault.
  let secretsKey: CryptoKey | null = null
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined
  const loadSecretsKey = async (create: boolean) => {
    if (secretsKey || !subtle) return secretsKey
    const stored = await vault.readMeta('syncSecretsKey')
    if (stored && typeof stored === 'object' && (stored as CryptoKey).type === 'secret') secretsKey = stored as CryptoKey
    else if (create) {
      secretsKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      await vault.writeMeta('syncSecretsKey', secretsKey)
    }
    return secretsKey
  }
  const sealSecrets = async (json: string) => {
    const key = await loadSecretsKey(true).catch(() => null)
    if (!key || !subtle) return json
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const body = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(json)))
    const sealed = new Uint8Array(iv.byteLength + body.byteLength)
    sealed.set(iv)
    sealed.set(body, iv.byteLength)
    return `${SECRETS_PREFIX}${toBase64(sealed)}`
  }
  const openSecrets = async (value: string) => {
    if (!value.startsWith(SECRETS_PREFIX)) return value
    const key = await loadSecretsKey(false).catch(() => null)
    if (!key || !subtle) return null
    try {
      const sealed = fromBase64(value.slice(SECRETS_PREFIX.length))
      const plain = await subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12) }, key, sealed.subarray(12))
      return decoder.decode(plain)
    } catch {
      return null
    }
  }

  const drawingPath = (id: string) => `${DRAWING_PREFIX}${id}.json`
  const worksheetPath = (id: string) => `${WORKSHEET_PREFIX}${id}.json`
  const drawingIdFor = (path: string) => {
    const match = /^\.fanotes\/assets\/([^/]+)\.json$/u.exec(path)
    return match && ID_PATTERN.test(match[1]) ? match[1] : null
  }
  const worksheetIdFor = (path: string) => {
    const match = /^\.fanotes\/worksheets\/([^/]+)\.json$/u.exec(path)
    return match && ID_PATTERN.test(match[1]) ? match[1] : null
  }

  const folderColorsJson = () => {
    const pairs: Array<[string, string]> = [...vault.folders.values()].flatMap((folder) => folder.color ? [[folder.path, folder.color] as [string, string]] : [])
    const colors = Object.fromEntries(pairs.sort(([left], [right]) => left.localeCompare(right, 'de')))
    return stableJson({ version: 1, colors })
  }
  const fileColorsJson = () => {
    const colors = Object.fromEntries([...(vault.fileColors ?? new Map<string, string>()).entries()].sort(([left], [right]) => left.localeCompare(right, 'de')))
    return stableJson({ version: 1, colors })
  }
  const subjectBooksJson = () => stableJson({ version: 1, books: vault.getSubjectBooks() })

  const scan = async (): Promise<SyncScanEntry[]> => {
    const out: SyncScanEntry[] = []
    for (const record of vault.files.values()) {
      const size = encoder.encode(record.content).byteLength
      out.push({ path: record.path, size, mtimeMs: Math.round(Date.parse(record.modifiedAt) || 0) })
    }
    const times = await loadAssetTimes()
    let stamped = false
    for (const [path, blob] of vault.assets) {
      // An older web version kept an unknown file-colors.json as a plain asset.
      if (path === FILE_COLORS_PATH && vault.fileColors) continue
      if (!times[path]) {
        times[path] = Date.now()
        stamped = true
      }
      // A story file the writing mode saved after the last stamp counts as changed even at the same size.
      out.push({ path, size: blob.size, mtimeMs: Math.max(times[path], vault.storyTimes?.get(path) ?? 0) })
    }
    if (stamped) await vault.writeMeta('syncAssetTimes', times)
    for (const document of vault.drawings.values()) {
      const content = typeof document.drawingJson === 'string' ? document.drawingJson : JSON.stringify(document)
      out.push({ path: drawingPath(document.id), size: encoder.encode(content).byteLength, mtimeMs: Math.round(Date.parse(document.updatedAt) || 0) })
    }
    for (const document of vault.worksheets.values()) {
      out.push({ path: worksheetPath(document.id), size: encoder.encode(stableJson(document)).byteLength, mtimeMs: Math.round(Date.parse(document.updatedAt) || 0) })
    }
    if ([...vault.folders.values()].some((folder) => folder.color)) out.push(await virtualEntry(FOLDER_COLORS_PATH, folderColorsJson()))
    if (vault.fileColors?.size) out.push(await virtualEntry(FILE_COLORS_PATH, fileColorsJson()))
    if (vault.getSubjectBooks().length) out.push(await virtualEntry(SUBJECT_BOOKS_PATH, subjectBooksJson()))
    return out
  }

  const read = async (path: string): Promise<Uint8Array> => {
    if (path === FILE_COLORS_PATH && vault.fileColors) return encoder.encode(fileColorsJson())
    const file = vault.files.get(path)
    if (file) return encoder.encode(file.content)
    const asset = vault.assets.get(path)
    if (asset) return new Uint8Array(await asset.arrayBuffer())
    const drawingId = drawingIdFor(path)
    if (drawingId && vault.drawings.has(drawingId)) {
      const document = vault.drawings.get(drawingId)!
      return encoder.encode(typeof document.drawingJson === 'string' ? document.drawingJson : JSON.stringify(document))
    }
    const worksheetId = worksheetIdFor(path)
    if (worksheetId && vault.worksheets.has(worksheetId)) return encoder.encode(stableJson(vault.worksheets.get(worksheetId)))
    if (path === FOLDER_COLORS_PATH) return encoder.encode(folderColorsJson())
    if (path === SUBJECT_BOOKS_PATH) return encoder.encode(subjectBooksJson())
    throw Object.assign(new Error(`„${path}“ gibt es im Browser-Vault nicht.`), { code: 'ENOENT' })
  }

  const write = async (path: string, bytes: Uint8Array, mtimeMs: number): Promise<SyncScanEntry> => {
    const when = new Date(mtimeMs > 0 ? mtimeMs : Date.now()).toISOString()
    if (path === FOLDER_COLORS_PATH) {
      const parsed = JSON.parse(decoder.decode(bytes)) as { colors?: Record<string, unknown> }
      const colors = parsed && typeof parsed.colors === 'object' && parsed.colors ? parsed.colors : {}
      const next = new Map(vault.folders)
      for (const folder of next.values()) if (!(folder.path in colors)) next.set(folder.path, { path: folder.path })
      for (const [folderPath, color] of Object.entries(colors)) {
        if (typeof color === 'string' && /^#[0-9a-f]{6}$/iu.test(color)) next.set(folderPath, { path: folderPath, color })
      }
      await vault.putFolders([...next.values()])
      vault.invalidateTree()
      return virtualEntry(path, folderColorsJson())
    }
    if (path === FILE_COLORS_PATH && vault.putFileColors) {
      const parsed = JSON.parse(decoder.decode(bytes)) as { colors?: Record<string, unknown> }
      const colors = parsed && typeof parsed.colors === 'object' && parsed.colors ? parsed.colors : {}
      const next = new Map<string, string>()
      for (const [filePath, color] of Object.entries(colors)) {
        if (typeof color === 'string' && /^#[0-9a-f]{6}$/iu.test(color)) next.set(filePath, color.toLowerCase())
      }
      await vault.putFileColors(next)
      vault.invalidateTree()
      return virtualEntry(path, fileColorsJson())
    }
    if (path === SUBJECT_BOOKS_PATH) {
      const parsed = JSON.parse(decoder.decode(bytes)) as { books?: unknown }
      await vault.setSubjectBooks(parseSubjectBooks(parsed?.books ?? parsed))
      return virtualEntry(path, subjectBooksJson())
    }
    const drawingId = drawingIdFor(path)
    if (drawingId) {
      const drawingJson = decoder.decode(bytes)
      let title = drawingId
      try {
        const parsed = JSON.parse(drawingJson) as { title?: unknown }
        if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim().slice(0, 120)
      } catch { /* the document is stored verbatim either way */ }
      const previous = vault.drawings.get(drawingId)
      const document: DrawingLibraryDocument = {
        id: drawingId,
        title: previous?.title ?? title,
        updatedAt: when,
        imageRelativePath: previous?.imageRelativePath ?? `${DRAWING_PREFIX}${drawingId}.png`,
        dataRelativePath: path,
        drawingJson,
      }
      await vault.putDrawing(document)
      return { path, size: bytes.byteLength, mtimeMs: Math.round(Date.parse(when)) }
    }
    const worksheetId = worksheetIdFor(path)
    if (worksheetId) {
      const parsed = JSON.parse(decoder.decode(bytes)) as WorksheetDocument
      if (!parsed || parsed.id !== worksheetId || parsed.schemaVersion !== 1) throw new Error('Das Arbeitsblatt-Dokument ist ungültig.')
      // The record keeps its own time: a new `updatedAt` would make the next scan see an edit and upload it again.
      const updatedAt = typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt)) ? parsed.updatedAt : when
      await vault.putWorksheet({ ...parsed, updatedAt })
      return { path, size: encoder.encode(stableJson({ ...parsed, updatedAt })).byteLength, mtimeMs: Math.round(Date.parse(updatedAt)) }
    }
    if (path === RECOGNITION_MODEL_PATH || (isTextNotePath(path) && !isStoryFilePath(path))) {
      const record = { path, content: decoder.decode(bytes), modifiedAt: when }
      // Handwriting inside an older `.md` that this takes away is kept first, as on the desktop (electron/keep-before-sync.cjs).
      const here = vault.files.get(path)?.content
      if (vault.keepVersion && here !== undefined && /\.(?:md|markdown)$/iu.test(path) && blockGoes(here, record.content, { parseFamd, stripFamdPayload }, COMPARE_BLOCK_CHARS)) {
        const refused = (cause?: unknown) => new Error(`SYNC_STALE: ${path} could not be kept before it is replaced.`, { cause })
        await vault.keepVersion(path).catch((error: unknown) => { throw refused(error) })
        if (vault.files.get(path)?.content !== here) throw refused()
      }
      await vault.putFile(record)
      vault.invalidateTree()
      return { path, size: bytes.byteLength, mtimeMs: Math.round(Date.parse(when)) }
    }
    const blob = new Blob([bytes as BlobPart], { type: mimeForPath(path) })
    await vault.putAsset(path, blob)
    // Above any earlier save time of a story file, so the scan reports exactly this stamp.
    const stamp = Math.max(mtimeMs > 0 ? Math.round(mtimeMs) : Date.now(), (vault.storyTimes?.get(path) ?? 0) + 1)
    await stampAsset(path, stamp)
    vault.invalidateTree()
    return { path, size: blob.size, mtimeMs: stamp }
  }

  const remove = async (path: string) => {
    if (vault.files.has(path)) {
      await vault.deleteFile(path)
      vault.invalidateTree()
      return
    }
    if (vault.assets.has(path)) {
      await vault.deleteAsset(path)
      const times = await loadAssetTimes()
      delete times[path]
      await vault.writeMeta('syncAssetTimes', times)
      vault.invalidateTree()
      return
    }
    const drawingId = drawingIdFor(path)
    if (drawingId && vault.drawings.has(drawingId)) {
      await vault.deleteDrawing(drawingId)
      return
    }
    const worksheetId = worksheetIdFor(path)
    if (worksheetId && vault.worksheets.has(worksheetId)) {
      await vault.deleteWorksheet(worksheetId)
      return
    }
    if (path === FOLDER_COLORS_PATH) {
      await vault.putFolders([...vault.folders.values()].map((folder) => ({ path: folder.path })))
      vault.invalidateTree()
      return
    }
    if (path === FILE_COLORS_PATH && vault.putFileColors) {
      await vault.putFileColors(new Map())
      vault.invalidateTree()
      return
    }
    if (path === SUBJECT_BOOKS_PATH) await vault.setSubjectBooks([])
  }

  return {
    vaultId: async () => 'browser-vault',
    scan,
    read,
    write,
    remove,
    arriving: async (paths) => {
      // Asked right away, and after a reload in the middle of a pull.
      vault.setArriving?.(paths)
      await vault.writeMeta('syncArriving', paths)
    },
    readState: async (vaultId) => {
      const value = await vault.readMeta(`syncState:${vaultId}`)
      return typeof value === 'string' ? value : null
    },
    writeState: (vaultId, json) => vault.writeMeta(`syncState:${vaultId}`, json),
    readSecrets: async () => {
      const value = await vault.readMeta('syncSecrets')
      if (typeof value !== 'string') return null
      const json = await openSecrets(value)
      // Stored in the clear by an older version: sealed from now on.
      if (json !== null && json === value && subtle) await vault.writeMeta('syncSecrets', await sealSecrets(json)).catch(() => undefined)
      return json
    },
    writeSecrets: async (json) => vault.writeMeta('syncSecrets', json === null ? null : await sealSecrets(json)),
  }
}
