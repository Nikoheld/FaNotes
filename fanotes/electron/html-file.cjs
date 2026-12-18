'use strict'

// Web pages (.html/.htm), the parts of main.cjs that touch untrusted input and run without Electron:
// - "Einmal laden": fetching a page's remote pictures and stylesheets with hard byte caps that hold while the body
//   streams in (a server that sends no Content-Length cannot make FaNotes buffer more than the cap);
// - "Open with FaNotes" on a file outside the vault: the file is checked (exists, a regular file, not a link, a FIFO
//   or a device, at most the size cap) before FaNotes asks anything, and read without following links or blocking.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { assertPublicUrl, guardedFetch } = require('./remote-url-guard.cjs')

const REMOTE_LIMITS = Object.freeze({ maxItems: 64, maxBytes: 8 * 1024 * 1024, totalBytes: 48 * 1024 * 1024, timeoutMs: 15_000 })
const REMOTE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon'])

/** The URL when it is plain http(s) without credentials, else null. */
function remoteUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null
  try {
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
    return parsed.href
  } catch {
    return null
  }
}

class TooLargeError extends Error {}

/**
 * The body of `response`, read chunk by chunk. Stops (and aborts the request through `controller`) as soon as more
 * than `maxBytes` arrived, so a body without or with a false Content-Length is never buffered past the cap.
 */
async function readBodyCapped(response, maxBytes, controller) {
  const declared = Number(response.headers?.get?.('content-length') ?? 0)
  if (declared > maxBytes) {
    controller?.abort()
    throw new TooLargeError('too large')
  }
  if (!response.body?.getReader) throw new Error('no body stream')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      controller?.abort()
      throw new TooLargeError('too large')
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
  }
  return Buffer.concat(chunks, size)
}

/**
 * Fetches the remote pictures (`kind: 'image'`) and stylesheets (`kind: 'css'`) of a page once, for "Einmal laden".
 * `fetch` is Electron's net.fetch in the app (no cookies, no referrer). Only public http(s) hosts are fetched, redirects included (remote-url-guard.cjs; `checkUrl` replaces the check in tests). Results come back as data: URLs and CSS text.
 * `decodeText` turns stylesheet bytes into text.
 */
async function fetchHtmlRemote(rawItems, { fetch, decodeText = (bytes) => bytes.toString('utf8'), limits = REMOTE_LIMITS, checkUrl = assertPublicUrl } = {}) {
  const items = Array.isArray(rawItems) ? rawItems.slice(0, limits.maxItems) : []
  const results = []
  let total = 0
  for (const item of items) {
    const url = remoteUrl(item?.url)
    const kind = item?.kind === 'css' ? 'css' : 'image'
    if (!url) { results.push({ url: String(item?.url ?? '').slice(0, 4096), ok: false }); continue }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), limits.timeoutMs)
    try {
      const response = await guardedFetch(url, fetch, { method: 'GET', signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' }, { check: checkUrl })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const type = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (kind === 'css' ? (type && type !== 'text/css' && type !== 'text/plain') : !REMOTE_IMAGE_TYPES.has(type)) {
        controller.abort()
        throw new Error('wrong type')
      }
      // The per-item cap, and never past what is left of the total.
      const bytes = await readBodyCapped(response, Math.min(limits.maxBytes, limits.totalBytes - total), controller)
      total += bytes.length
      results.push(kind === 'css' ? { url, ok: true, css: decodeText(bytes) } : { url, ok: true, dataUrl: `data:${type};base64,${bytes.toString('base64')}` })
    } catch {
      controller.abort()
      results.push({ url, ok: false })
    } finally {
      clearTimeout(timer)
    }
  }
  return results
}

/**
 * A file named in the launch arguments, checked before FaNotes asks anything: it must exist and be a regular file
 * itself (no symbolic link, FIFO, socket or device) of at most `maxBytes`.
 * @returns {Promise<{ ok: true, size: number } | { ok: false, reason: 'missing' | 'not-a-file' | 'too-large' }>}
 */
async function inspectLaunchFile(file, maxBytes) {
  let info
  try {
    info = await fsp.lstat(file)
  } catch {
    return { ok: false, reason: 'missing' }
  }
  if (!info.isFile()) return { ok: false, reason: 'not-a-file' }
  if (info.size > maxBytes) return { ok: false, reason: 'too-large' }
  return { ok: true, size: info.size }
}

/**
 * Reads a launch file without following a link and without blocking on a FIFO swapped in after the check
 * (O_NOFOLLOW | O_NONBLOCK; the open handle is checked again). Never reads more than `maxBytes`.
 */
async function readLaunchFile(file, maxBytes) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)
  const handle = await fsp.open(file, flags)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'NOT_A_FILE' })
    if (info.size > maxBytes) throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' })
    const buffer = Buffer.alloc(info.size)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return buffer.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

module.exports = { REMOTE_LIMITS, fetchHtmlRemote, inspectLaunchFile, readBodyCapped, readLaunchFile, remoteUrl }
