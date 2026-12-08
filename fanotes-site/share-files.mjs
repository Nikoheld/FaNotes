// Binary files of link shares (/api/v1/share/<id>/files/<sha256>): the PDF of a PDF note and the picture of an
// image note. The share record names a file by the SHA-256 of its bytes (`note.file.hash`), so the bytes are
// uploaded once and a re-share of the same file uploads nothing.
//
//   HEAD /api/v1/share/<id>/files/<hash>   200 when the share holds the file (the owner skips the upload)
//   PUT  /api/v1/share/<id>/files/<hash>   the owner uploads the bytes (X-FaNotes-Share-Owner); the hash is checked
//   GET  /api/v1/share/<id>/files/<hash>   anyone holding the link, while a note of the share names the file
//
// Storage: <share root>/<id>.files/<hash>, mode 0600, beside the record; removed with the share and swept when
// no note names a file any more. Caps: FANOTES_SHARE_FILE_BYTES per file (96 MB, the app's PDF cap) and
// FANOTES_SHARE_FILES_BYTES per share (512 MB). Files are always sent as attachments with a fixed type from a
// short list and a sandbox policy, so nothing uploaded runs in the site's origin (no SVG, no HTML).
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { join } from 'node:path'

const num = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const shareFileLimits = () => ({
  fileBytes: num('FANOTES_SHARE_FILE_BYTES', 96 * 1024 * 1024),
  shareBytes: num('FANOTES_SHARE_FILES_BYTES', 512 * 1024 * 1024),
  filesPerShare: num('FANOTES_SHARE_FILES_COUNT', 400),
  /** A file nobody names any more is kept this long (an upload that races with a re-share). */
  orphanMs: num('FANOTES_SHARE_FILES_ORPHAN_MS', 10 * 60_000),
})

export const FILE_HASH = /^[a-f0-9]{64}$/u

const PART_FILE = /^\.[a-f0-9]{16}\.part$/u
/** Longer than any upload can run (the server's request timeout is 30 minutes). */
const STALE_PART_MS = 60 * 60_000

/** The types a shared file may have. Everything else is refused at the record, so it is never served. */
export const SHARE_FILE_TYPES = new Map([
  ['application/pdf', 'pdf'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
])

export class ShareFileError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
  }
}

const fail = (status, message) => { throw new ShareFileError(status, message) }

/** The first bytes of each allowed type: a file whose bytes are not what the record says is refused. */
const MAGIC = {
  'application/pdf': (head) => head.subarray(0, 1024).includes(Buffer.from('%PDF-')),
  'image/png': (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff,
  'image/webp': (head) => head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP',
  'image/gif': (head) => head.subarray(0, 3).toString('latin1') === 'GIF',
}

/** Every file the notes of a record name (hash -> { mime, size }). */
export const referencedFiles = (record) => {
  const files = new Map()
  for (const note of Array.isArray(record?.notes) ? record.notes : []) {
    const file = note?.file
    if (file && typeof file.hash === 'string' && FILE_HASH.test(file.hash) && SHARE_FILE_TYPES.has(file.mime)) {
      files.set(file.hash, { mime: file.mime, size: Number(file.size) || 0, name: typeof file.name === 'string' ? file.name : '' })
    }
  }
  return files
}

/** A file name for Content-Disposition: printable ASCII only (the UTF-8 name goes into filename*). */
const dispositionFor = (name, mime) => {
  const extension = SHARE_FILE_TYPES.get(mime) || 'bin'
  const base = String(name || '').replace(/[\u0000-\u001f\u007f"\\/]/gu, '').trim().slice(0, 120) || `datei.${extension}`
  const ascii = base.replace(/[^\x20-\x7e]/gu, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`
}

export function createShareFiles({ root }) {
  const limits = shareFileLimits()
  const dirOf = (id) => join(root, `${id}.files`)
  const pathOf = (id, hash) => {
    if (!FILE_HASH.test(hash)) fail(400, 'Ungültige Datei.')
    return join(dirOf(id), hash)
  }

  const list = async (id) => {
    let names = []
    try { names = await fs.readdir(dirOf(id)) } catch { return [] }
    const files = []
    for (const name of names) {
      if (!FILE_HASH.test(name)) continue
      try {
        const stats = await fs.stat(join(dirOf(id), name))
        if (stats.isFile()) files.push({ hash: name, size: stats.size, mtimeMs: stats.mtimeMs })
      } catch { /* removed meanwhile */ }
    }
    return files
  }

  const has = async (id, hash) => {
    try { return (await fs.stat(pathOf(id, hash))).isFile() } catch { return false }
  }

  return {
    limits,
    has,
    list,

    /**
     * Streams an upload into the share's directory. The bytes must hash to `hash`, fit the caps and start like
     * `mime`. A partial or wrong upload leaves nothing behind. Returns { stored, size }.
     */
    async put(id, hash, mime, request, guard = (task) => task()) {
      if (!FILE_HASH.test(hash)) fail(400, 'Ungültige Datei.')
      if (!SHARE_FILE_TYPES.has(mime)) fail(415, 'Dieser Dateityp kann nicht geteilt werden.')
      const declared = Number(request.headers['content-length'])
      if (Number.isFinite(declared) && declared > limits.fileBytes) fail(413, 'Die Datei ist zu groß.')
      if (await has(id, hash)) {
        // Already there: the body is drained so the connection stays usable.
        let drained = 0
        for await (const chunk of request) {
          // Bounded: a chunked body without a length must not be read for ever just to be thrown away.
          drained += chunk.length
          if (drained > limits.fileBytes) fail(413, 'Die Datei ist zu groß.')
        }
        return { stored: false, size: (await fs.stat(pathOf(id, hash))).size }
      }
      const existing = await list(id)
      if (existing.length >= limits.filesPerShare) fail(413, 'Die Freigabe hat zu viele Dateien.')
      const used = existing.reduce((sum, file) => sum + file.size, 0)
      const room = Math.min(limits.fileBytes, limits.shareBytes - used)
      if (room <= 0 || (Number.isFinite(declared) && declared > room)) fail(413, 'Die Freigabe ist zu groß.')
      const temporary = join(dirOf(id), `.${randomBytes(8).toString('hex')}.part`)
      // `guard` runs the task under the share's lock and refuses a stopped share: a stop never meets a
      // directory that an upload recreates, and a file never lands in a share that was stopped meanwhile.
      const handle = await guard(async () => {
        await fs.mkdir(dirOf(id), { recursive: true, mode: 0o700 })
        return fs.open(temporary, 'wx', 0o600)
      })
      const digest = createHash('sha256')
      let size = 0
      let head = Buffer.alloc(0)
      let ok = false
      try {
        for await (const chunk of request) {
          size += chunk.length
          if (size > room) fail(413, size > limits.fileBytes ? 'Die Datei ist zu groß.' : 'Die Freigabe ist zu groß.')
          if (head.length < 1024) head = Buffer.concat([head, chunk.subarray(0, 1024 - head.length)])
          digest.update(chunk)
          await handle.write(chunk)
        }
        if (!size) fail(400, 'Die Datei ist leer.')
        if (digest.digest('hex') !== hash) fail(400, 'Die Datei stimmt nicht mit ihrer Prüfsumme überein.')
        if (!MAGIC[mime](head)) fail(415, 'Die Datei hat nicht den angegebenen Typ.')
        await handle.sync()
        ok = true
      } finally {
        await handle.close().catch(() => undefined)
        if (!ok) await fs.rm(temporary, { force: true }).catch(() => undefined)
      }
      try {
        await guard(async () => {
          // Under the share's lock: uploads that ran side by side cannot together pass the share's caps.
          const present = await list(id)
          if (!present.some((file) => file.hash === hash)) {
            if (present.length >= limits.filesPerShare) fail(413, 'Die Freigabe hat zu viele Dateien.')
            if (present.reduce((sum, file) => sum + file.size, 0) + size > limits.shareBytes) fail(413, 'Die Freigabe ist zu groß.')
          }
          await fs.rename(temporary, pathOf(id, hash))
        })
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => undefined)
        if (error?.code === 'ENOENT') fail(410, 'Diese Freigabe wurde beendet.')
        throw error
      }
      return { stored: true, size }
    },

    /** Sends a file the record names, as an attachment. Supports If-None-Match (the hash is the ETag). */
    async send(request, response, id, file, extraHeaders = {}) {
      const target = pathOf(id, file.hash)
      let stats
      try { stats = await fs.stat(target) } catch { stats = null }
      if (!stats?.isFile()) fail(404, 'Die Datei ist (noch) nicht hochgeladen.')
      const etag = `"${file.hash}"`
      const headers = {
        'Content-Type': file.mime,
        'Content-Disposition': dispositionFor(file.name, file.mime),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        // The record decides who may read: no shared caches, but the browser may revalidate by hash.
        'Cache-Control': 'private, no-cache',
        ETag: etag,
        ...extraHeaders,
      }
      if (request.headers['if-none-match'] === etag) {
        response.writeHead(304, headers)
        response.end()
        return
      }
      response.writeHead(200, { ...headers, 'Content-Length': stats.size })
      if (request.method === 'HEAD') { response.end(); return }
      await new Promise((resolve) => {
        const stream = createReadStream(target)
        stream.once('error', () => { if (!response.destroyed) response.destroy(); resolve() })
        stream.once('end', resolve)
        response.once('close', () => { stream.destroy(); resolve() })
        stream.pipe(response)
      })
    },

    /** Removes files no note of `record` names (older than the orphan grace, so a racing upload survives). */
    async sweep(id, record, now = Date.now()) {
      const named = referencedFiles(record)
      // `.part` files of an upload that died with the process are neither listed nor counted: without this they stay for ever.
      let names = []
      try { names = await fs.readdir(dirOf(id)) } catch { /* no files directory */ }
      for (const name of names) {
        if (!PART_FILE.test(name)) continue
        const stats = await fs.stat(join(dirOf(id), name)).catch(() => null)
        if (stats && now - stats.mtimeMs > STALE_PART_MS) await fs.rm(join(dirOf(id), name), { force: true }).catch(() => undefined)
      }
      for (const file of await list(id)) {
        if (named.has(file.hash) || now - file.mtimeMs < limits.orphanMs) continue
        await fs.rm(join(dirOf(id), file.hash), { force: true }).catch(() => undefined)
      }
    },

    /** The share was stopped: all of its files go. */
    async removeAll(id) {
      await fs.rm(dirOf(id), { recursive: true, force: true })
    },
  }
}
