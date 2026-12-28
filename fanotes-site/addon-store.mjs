/**
 * The add-on store of the web app. Its pages may only talk to this site, so the app asks here for what it would read from
 * GitHub (fanotes/src/lib/addons/browserAddonsApi.ts). This is no proxy: only the files of our own add-on repository that
 * the store shows are answered, each from one copy in memory for everybody. A path of the visitor is never passed on, so
 * nobody can use up the 60 GitHub requests an hour of this address or reach anything else through it.
 */
import { createHash } from 'node:crypto'

const REPOSITORY = 'Nikoheld/FaNotes-Addons'
const BRANCH = 'main'
const RAW = `https://raw.githubusercontent.com/${REPOSITORY}/${BRANCH}/`
const LISTING_URL = `https://api.github.com/repos/${REPOSITORY}/contents/addons?ref=${BRANCH}`
const PREFIXES = ['/notes/addons-registry/', '/notes/addons-api/']
const FILES_ROOT = `/notes/addons-registry/${REPOSITORY}/${BRANCH}/`
const LISTING_PATH = `/notes/addons-api/repos/${REPOSITORY}/contents/addons`
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/u
const ADDON_FILE = /^addons\/([a-z0-9][a-z0-9-]{0,63})\/(main\.js|README\.md|manifest\.json|icon\.svg)$/u

const MINUTE = 60_000
const FRESH_MS = 5 * MINUTE
// The listing is the only thing that needs GitHub's API, and only while index.json is unusable.
const LISTING_FRESH_MS = 30 * MINUTE
const MAX_BLOCK_MS = 65 * MINUTE
const MAX_FILE_BYTES = 2_000_000
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_ADDONS = 500
const FETCH_MS = 8_000

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** id -> { file: sha256 } of index.json; throws when the app could not use it either. */
const readIndex = (bytes) => {
  const addons = new Map()
  const listed = JSON.parse(bytes.toString('utf8'))?.addons
  for (const item of Array.isArray(listed) ? listed.slice(0, MAX_ADDONS) : []) {
    if (typeof item?.id !== 'string' || !ID.test(item.id) || (item.path ?? `addons/${item.id}`) !== `addons/${item.id}`) continue
    addons.set(item.id, Object.fromEntries(Object.entries(item.files ?? {}).map(([name, info]) => [name, info?.sha256])))
  }
  if (!addons.size) throw new Error('index.json lists no add-on')
  return addons
}
const readListing = (bytes) => {
  const listed = JSON.parse(bytes.toString('utf8'))
  const addons = new Map((Array.isArray(listed) ? listed : []).filter((item) => item?.type === 'dir' && ID.test(item.name)).slice(0, MAX_ADDONS).map((item) => [item.name, {}]))
  if (!addons.size) throw new Error('GitHub lists no add-on')
  return addons
}

const readBody = async (response) => {
  const parts = []
  let size = 0
  for await (const part of response.body ?? []) {
    size += part.byteLength
    if (size > MAX_FILE_BYTES) throw new Error('the file is larger than 2 MB')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/** `ask: false` (every server but the live one) never contacts GitHub. */
export const createAddonStore = ({ ask = true, fetchImpl = (...args) => fetch(...args), now = Date.now, log = console } = {}) => {
  // url -> { bytes, sha, value, at, missing, retryAt, pending }
  const copies = new Map()
  // host -> until when GitHub wants no request
  const blocked = new Map()
  let total = 0

  const load = async (url, copy, parse) => {
    const { host } = new URL(url)
    try {
      const response = await fetchImpl(url, { headers: { Accept: host === 'api.github.com' ? 'application/vnd.github+json' : 'text/plain, */*;q=0.1', 'User-Agent': 'FaNotes-AddonStore' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) })
      if (response.status === 404) {
        await response.body?.cancel?.()
        total -= copy.bytes?.length ?? 0
        Object.assign(copy, { bytes: null, value: null, sha: null, missing: true, at: now(), retryAt: 0 })
        return
      }
      if (!response.ok) {
        await response.body?.cancel?.()
        if (response.status === 403 || response.status === 429) {
          const wait = Number(response.headers.get('retry-after')) * 1000
          const reset = response.headers.get('x-ratelimit-remaining') === '0' ? Number(response.headers.get('x-ratelimit-reset')) * 1000 + 5_000 - now() : 0
          blocked.set(host, now() + Math.min(MAX_BLOCK_MS, Math.max(MINUTE, wait || 0, reset || 0)))
        }
        throw new Error(`HTTP ${response.status}`)
      }
      const bytes = await readBody(response)
      const value = parse?.(bytes) ?? null
      total += bytes.length - (copy.bytes?.length ?? 0)
      Object.assign(copy, { bytes, value, sha: sha256(bytes), missing: false, at: now(), retryAt: 0 })
      // Oldest first; what was dropped is fetched again when somebody wants it.
      for (const [key, old] of copies) {
        if (total <= MAX_TOTAL_BYTES) break
        if (old === copy || old.pending) continue
        copies.delete(key)
        total -= old.bytes?.length ?? 0
      }
    } catch (error) {
      copy.retryAt = now() + MINUTE
      log.warn(`Add-on store: ${host} failed (${error.message}); ${copy.bytes ? 'the last copy is served' : 'there is no copy to serve'}.`)
    }
  }

  /** The copy, refreshed when due. One request for everybody who waits; an older copy stays while GitHub fails. */
  const read = async (url, { freshMs = FRESH_MS, parse = null, wantedSha = null } = {}) => {
    const copy = copies.get(url) ?? { at: 0 }
    const known = Boolean(copy.bytes || copy.missing)
    // The index names the hash of a file: while it is the same there is nothing to ask.
    const fresh = known && (now() - copy.at < freshMs || (wantedSha && copy.sha === wantedSha))
    if (!fresh && !copy.pending && ask && now() >= (copy.retryAt ?? 0) && now() >= (blocked.get(new URL(url).host) ?? 0)) {
      copies.set(url, copy)
      copy.pending = load(url, copy, parse).finally(() => { copy.pending = null })
    }
    if (!fresh) await copy.pending
    return copy
  }

  const addons = async () => {
    const index = await read(`${RAW}index.json`, { parse: readIndex })
    if (index.value) return { index, known: index.value }
    const listing = await read(LISTING_URL, { freshMs: LISTING_FRESH_MS, parse: readListing })
    return { index, known: listing.value ?? null }
  }

  const answer = (response, status, body, headers = {}) => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
    response.writeHead(status, {
      // A fetched file must never run as a page or script of this site.
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': bytes.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      ...headers,
    })
    response.end(bytes)
    return true
  }
  const unavailable = (response) => answer(response, 503, 'GitHub is not answering us at the moment. Please try again in a few minutes.\n', { 'Retry-After': '120' })
  const send = (response, copy) => {
    if (copy.bytes) return answer(response, 200, copy.bytes)
    return copy.missing ? answer(response, 404, 'Not found.\n') : unavailable(response)
  }

  return async (request, response, url) => {
    if (!PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return false
    if (request.method !== 'GET') return answer(response, 405, 'GET only.\n', { Allow: 'GET' })
    const refused = () => answer(response, 403, `Only the add-on store files of ${REPOSITORY} are available here.\n`)
    if (url.pathname === LISTING_PATH && url.search === `?ref=${BRANCH}`) {
      const { known } = await addons()
      return known ? answer(response, 200, JSON.stringify([...known.keys()].map((name) => ({ type: 'dir', name })))) : unavailable(response)
    }
    if (!url.pathname.startsWith(FILES_ROOT) || url.search) return refused()
    const path = url.pathname.slice(FILES_ROOT.length)
    if (path === 'index.json') return send(response, await read(`${RAW}index.json`, { parse: readIndex }))
    const [, id, name] = ADDON_FILE.exec(path) ?? []
    if (!id) return refused()
    const { known } = await addons()
    if (!known) return unavailable(response)
    // Only add-ons that exist: made-up names would each cost a request.
    if (!known.has(id)) return answer(response, 404, 'Not found.\n')
    return send(response, await read(`${RAW}addons/${id}/${name}`, { wantedSha: known.get(id)[name] }))
  }
}
