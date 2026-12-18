import { SyncApi, SyncApiError } from '../../src/lib/sync/api.ts'

const MAX_PAUSE_MS = 60 * 60_000
const DEFAULT_PAUSE_MS = { 426: 5 * 60_000, 429: 20_000, 503: 60_000, 507: 10 * 60_000 }
/** So many uploads in a row without room: the account (or the server's disk) is full, the rest would meet the same. */
const FULL_AFTER = 3

/** `Retry-After`: seconds or a date. */
export const retryAfterMs = (value, now = Date.now()) => {
  if (!value) return null
  const seconds = Number(value)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now
  return Number.isFinite(ms) && ms > 0 ? Math.min(MAX_PAUSE_MS, ms) : null
}

/**
 * The engine's API client with two additions.
 * - Before anything is uploaded or deleted the folder is checked once more (`guard`), and a delete only leaves when the
 *   file is really not there (`assertGone`).
 * - A server that asks for a pause gets it: after 426, 429 or 503 no request at all goes out before Retry-After is
 *   over; after 507 no upload does (downloads and deletes go on, deletes make room).
 */
export const createFolderApi = ({ server, guard, assertGone, pathOf, onDeleted, counters, fetchImpl = (...args) => globalThis.fetch(...args), now = () => Date.now() }) => {
  const pause = { until: 0, status: 0 }
  const full = { until: 0, inRow: 0, reason: null }
  let lastRetryAfter = null

  const api = new SyncApi(server, async (...args) => {
    const response = await fetchImpl(...args)
    if (response.status in DEFAULT_PAUSE_MS) lastRetryAfter = retryAfterMs(response.headers.get('Retry-After'), now())
    return response
  })

  const note = (error) => {
    if (!(error instanceof SyncApiError) || !(error.status in DEFAULT_PAUSE_MS) || error.local) return
    const wait = Math.min(MAX_PAUSE_MS, lastRetryAfter ?? error.retryAfterMs ?? DEFAULT_PAUSE_MS[error.status])
    lastRetryAfter = null
    // The engine makes the same pause.
    error.retryAfterMs ??= wait
    if (error.status === 507) {
      full.reason = error.serverFull ? 'server-full' : 'no-room-in-account'
      full.inRow += 1
      if (full.inRow >= FULL_AFTER) full.until = now() + Math.max(wait, 60_000)
    } else Object.assign(pause, { until: now() + wait, status: error.status })
  }
  const refusal = (status, until) => Object.assign(new SyncApiError(status, 'The server asked for a pause.', null, null, Math.max(1000, until - now())), { local: true })

  const uploads = new Set(['upload', 'createUpload', 'sendChunk', 'completeUpload'])
  const sizeOf = { upload: (args) => args[5]?.byteLength ?? 0, sendChunk: (args) => args[4]?.byteLength ?? 0 }
  const call = async (name, args) => {
    if (pause.until > now()) throw refusal(pause.status, pause.until)
    if (uploads.has(name)) {
      if (full.until > now()) throw refusal(507, full.until)
      await guard.check()
    }
    let removedPath = null
    if (name === 'remove') {
      await guard.check()
      removedPath = pathOf(args[1])
      // `.fanotes/` data: the engine itself moved a merged conflict copy away, or is about to.
      if (removedPath && !removedPath.startsWith('.fanotes/') && !await assertGone(removedPath)) throw new Error('The file is there again.')
      if (!removedPath) throw new Error('A delete of an unknown file was refused.')
    }
    try {
      const result = await api[name](...args)
      if (uploads.has(name)) {
        counters.uploadedBytes += sizeOf[name]?.(args) ?? 0
        if (name !== 'createUpload' && name !== 'sendChunk') { full.inRow = 0; full.until = 0; counters.uploads += 1 }
      }
      if (name === 'download' && result.blob) { counters.downloadedBytes += result.blob.byteLength; counters.downloads += 1 }
      if (name === 'remove') { counters.deletes += 1; onDeleted(removedPath) }
      return result
    } catch (error) {
      note(error)
      throw error
    }
  }

  const proxy = new Proxy(api, {
    get(target, name) {
      const value = target[name]
      if (typeof value !== 'function') return value
      if (name === 'abortInFlight') return value.bind(target)
      return (...args) => call(name, args)
    },
    set(target, name, value) { target[name] = value; return true },
  })
  return {
    api: proxy,
    pause: () => (pause.until > now() ? { status: pause.status, until: pause.until } : null),
    fullUntil: () => (full.until > now() ? full.until : 0),
    fullReason: () => full.reason,
    /** The user asks: the uploads are tried again at once. A pause the server asked for stays. */
    retryUploads() { full.until = 0; full.inRow = 0 },
  }
}

