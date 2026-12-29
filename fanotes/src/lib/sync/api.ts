// Thin client for the FaNotes Sync HTTP API (fanotes-site/sync-api.mjs).
// Everything that crosses this boundary is already encrypted by the caller;
// this module only knows about revisions, ids and sessions.
import type { ShareKeyWrap, SyncKdf, SyncKeyWrap } from './crypto'
import { webClientHeader } from './webClientHeader'

export const SYNC_HOST = 'fanotes.fasrv.ch'
export const SYNC_ORIGIN = `https://${SYNC_HOST}`
export const SYNC_API_PATH = '/api/v1/sync'
const RETRY_DELAY_MS = 400
/** A request with no answer (headers and body) after this long is aborted. Long enough for the server's key stretching on a slow host. */
const REQUEST_TIMEOUT_MS = 60_000
/** Transfers get extra time for their size: a connection slower than this still finishes a 100 MB file in under an hour. */
const MIN_BYTES_PER_SECOND = 32 * 1024

export type SyncApiOptions = { /** Base timeout of every request (tests shorten it). */ timeoutMs?: number }

type RequestOptions = RequestInit & { session?: SyncSession | null; retry?: boolean; /** Bytes this request sends or is expected to receive; each adds time to the base timeout. */ transferBytes?: number; /** Instead of the base timeout, for a caller that cannot wait that long. */ timeoutMs?: number }

export type SyncSession = { accountId: string; deviceId: string; token: string; expiresAt: string; email: string; username?: string | null; credential?: SyncCredential }

export type SharePermission = 'read' | 'edit'
export type ShareStatus = 'pending' | 'accepted' | 'declined' | 'left'
type ShareBase = { id: string; kind: 'note' | 'folder'; permission: SharePermission; status: ShareStatus; nameEnc: { iv: string; data: string }; createdAt: string; updatedAt: string; rev: number }
export type UserShareIncoming = ShareBase & { role: 'recipient'; owner: { username: string; publicKey: string | null }; keyWrap: ShareKeyWrap }
export type UserShareOutgoing = ShareBase & { role: 'owner'; recipient: { username: string }; ownerKeyWrap: ShareKeyWrap }

export type SyncRemoteEntry = {
  id: string
  revision: number
  deleted: boolean
  size: number
  sha256: string | null
  meta: string | null
  updatedAt: string | null
  deviceId: string | null
}

export type SyncChangesPage = { revision: number; entries: SyncRemoteEntry[]; more: boolean; nextSince: number }

export type SyncDevice = { id: string; name: string; platform: string; createdAt: string; lastSeenAt: string; current: boolean }

/** How an account proves itself: a password, or a random key kept in the device's keychain. */
export type SyncCredential = 'password' | 'device-key'

/** The account's sharing key: the published public half and the private half wrapped by the vault secret. */
export type SyncUserKey = { publicKey: string; wrap: SyncKeyWrap }

export type SyncIdentity = { username: string | null; email: string | null; credential: SyncCredential; userKey: SyncUserKey | null }

export type SyncAccountInfo = {
  accountId: string
  email: string | null
  username: string | null
  credential: SyncCredential
  userKey: SyncUserKey | null
  createdAt: string
  revision: number
  usage: { files: number; bytes: number; quotaBytes: number; maxFiles: number; maxFileBytes: number }
  devices: SyncDevice[]
}

/**
 * Why a 409 (or 400) happened: the base is not the current revision, or the server refused an empty or collapsed body.
 * Chunked uploads add `offset` (a chunk at the wrong place), `incomplete` (complete before every byte arrived) and
 * `chunk-hash` (a chunk arrived damaged).
 */
export type SyncRejectReason = 'stale' | 'guard' | 'offset' | 'incomplete' | 'chunk-hash'

/** A chunked upload as the server reports it. */
export type SyncUploadStatus = { uploadId: string; fileId: string; offset: number; size: number; chunkBytes?: number; maxChunkBytes?: number; expiresAt?: string }

/** The upload limits of the server (`GET /limits`, docs/FANOTE_FORMAT.md 8.6). All sizes count ciphertext bytes. */
export type SyncUploadLimits = {
  /** No request body may be larger (the proxy in front of the server takes ~100 MB). */
  maxSingleRequestBytes: number
  /** Bodies larger than this go through the chunked upload. */
  minChunkedBytes: number
  /** The recommended chunk size. */
  chunkBytes: number
  /** The largest chunk the server takes. */
  maxChunkBytes: number
  /** The share uploads have no chunked form: their files are limited to one request. */
  shareMaxFileBytes: number | null
  /** The server advertises the chunked upload (`chunkedUpload`). Without it every file has to fit one request. */
  chunked: boolean
}

const MiB = 1024 * 1024
/** Used when /limits cannot be read or an older server lacks the fields (FANOTE-CHUNKED-UPLOAD, Limits). */
export const DEFAULT_UPLOAD_LIMITS: SyncUploadLimits = { maxSingleRequestBytes: 90 * MiB, minChunkedBytes: 16 * MiB, chunkBytes: 32 * MiB, maxChunkBytes: 90 * MiB, shareMaxFileBytes: null, chunked: false }

const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null)

/** Reads the upload fields of a /limits answer; every missing or invalid field keeps its fallback. */
export const parseUploadLimits = (body: unknown): SyncUploadLimits => {
  const source = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const advertised = Boolean(source.chunkedUpload && typeof source.chunkedUpload === 'object')
  const chunked = (advertised ? source.chunkedUpload : {}) as Record<string, unknown>
  const single = positive(source.maxSingleRequestBytes) ?? DEFAULT_UPLOAD_LIMITS.maxSingleRequestBytes
  const maxChunk = Math.min(single, positive(chunked.maxChunkBytes) ?? single)
  return {
    maxSingleRequestBytes: single,
    minChunkedBytes: Math.min(single, positive(chunked.minBytes) ?? DEFAULT_UPLOAD_LIMITS.minChunkedBytes),
    chunkBytes: Math.min(maxChunk, positive(chunked.chunkBytes) ?? DEFAULT_UPLOAD_LIMITS.chunkBytes),
    maxChunkBytes: maxChunk,
    shareMaxFileBytes: positive(source.shareMaxFileBytes),
    chunked: advertised,
  }
}

// ── .fanote migration state (docs/FANOTE_FORMAT.md 11.2; server: GET/POST /formats/fanote) ─────────────────────────
export type FanoteMigrationState = 'none' | 'pending' | 'leader-leased' | 'converting' | 'converted' | 'reverting'
export type FanoteBlockingDevice = { deviceId: string; name: string; platform: string; lastSeenAt: string; product: string | null; version: string | null; reason: 'no-client-header' | 'no-fanote1' }
export type FanoteFormatView = {
  state: FanoteMigrationState
  migrationId: string | null
  epoch: number
  enabled: boolean
  gate: boolean
  leader: { deviceId: string; name: string; platform: string } | null
  leaseUntil: string | null
  leaseActive: boolean
  youAreLeader: boolean
  leaseMs: number
  progress: { done: number; total: number; updatedAt: string } | null
  ready: boolean
  blocking: FanoteBlockingDevice[]
  /** When the last undo finished (state back to `none`); automatic runs do not convert again after it. */
  revertedAt?: string | null
}
export type FanoteStep = 'request' | 'claim' | 'heartbeat' | 'progress' | 'release' | 'done' | 'abort' | 'revert'

/** From here on a body is read as it comes in. `arrayBuffer()` hands it over in one go, up to 124 ms in one piece for 60 MB. */
const STREAM_FROM_BYTES = 4 * 1024 * 1024
const STREAM_UP_TO_BYTES = 512 * 1024 * 1024

/**
 * The whole body. `length` is only what the headers say: a proxy may have packed the body on the way, so more or fewer bytes
 * are taken as they are, and the caller compares the hash. A connection that breaks off is an error from the reader.
 */
const wholeBody = async (response: Response, length: number): Promise<Uint8Array> => {
  if (!(length > STREAM_FROM_BYTES && length <= STREAM_UP_TO_BYTES) || !response.body) return new Uint8Array(await response.arrayBuffer())
  const reader = response.body.getReader()
  let whole = new Uint8Array(length)
  let filled = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (filled + value.byteLength > whole.byteLength) {
      const larger = new Uint8Array(Math.max(whole.byteLength * 2, filled + value.byteLength))
      larger.set(whole.subarray(0, filled))
      whole = larger
    }
    whole.set(value, filled)
    filled += value.byteLength
  }
  return filled === whole.byteLength ? whole : whole.slice(0, filled)
}

export class SyncApiError extends Error {
  constructor(public status: number, message: string, public entry: SyncRemoteEntry | null = null, public reason: SyncRejectReason | null = null, public retryAfterMs: number | null = null, public abort: 'aborted' | 'timeout' | null = null) {
    super(message)
    this.name = 'SyncApiError'
  }
  get unauthorized() { return this.status === 401 }
  get conflict() { return this.status === 409 }
  get offline() { return this.status === 0 }
  /** Cancelled here (a logout or vault switch gave up on it), not refused by the server. */
  get aborted() { return this.abort === 'aborted' }
  /** No complete answer in time. Counts as offline. */
  get timedOut() { return this.abort === 'timeout' }
  /** The server kept its copy because this body looked empty or collapsed. Sending it again cannot succeed. */
  get guarded() { return this.status === 409 && this.reason === 'guard' }
  /** The server's request budget for this account is used up for now (a large first sync). Not a failure: wait and go on. */
  get throttled() { return this.status === 429 }
  /** The parsed JSON body of the refusal (the .fanote migration steps read `reason`, `blocking` and `fanote` from it). */
  body: Record<string, unknown> | null = null
  /** 426 Upgrade Required (`X-FaNotes-Rejected: format`): the account uses the `.fanote` format and this client did not say it can read it. Nothing was read or written. */
  get formatRejected() { return this.status === 426 }
  /**
   * 413: the body is too large. The sync server answers with JSON and its own sentence; a proxy in front of it
   * (Cloudflare takes at most ~100 MB per request) answers with its own HTML page, and then `proxied` is true.
   * Sending the same file again cannot succeed either way.
   */
  get tooLarge() { return this.status === 413 }
  /** The answer did not come from the sync server itself (no JSON body), for example a proxy's error page. */
  proxied = false
  /** Chunked uploads: the server's offset in a 409 `offset` / `incomplete` answer. */
  offset: number | null = null
  /**
   * 507 because the SERVER's disk is inside its reserve, not because the account is full. Newer servers say so with
   * `reason: 'server-full'`; an older one sends none, but its sentence is distinct from the account's.
   */
  get serverFull() {
    if (this.status !== 507) return false
    const reason = this.body?.reason
    return reason === 'server-full' || (reason === undefined && this.message.startsWith('Der Speicher des Servers ist voll'))
  }
  /** 404: the upload (or file) is unknown, expired, or belongs to another device. */
  get notFound() { return this.status === 404 }
}

/** The web build talks to its own origin (nginx proxies /api/v1/sync); the desktop renderer talks to the public host. */
export const resolveSyncOrigin = () => {
  const platform = typeof window !== 'undefined' ? window.fanotes?.platform : undefined
  if ((platform === 'web' || platform === 'browser-preview') && window.location?.origin?.startsWith('http')) return window.location.origin
  return SYNC_ORIGIN
}

const parseError = async (response: Response): Promise<SyncApiError> => {
  let message = `Der Sync-Server antwortete mit ${response.status}.`
  let entry: SyncRemoteEntry | null = null
  let reason: SyncRejectReason | null = response.headers.get('X-FaNotes-Rejected') === 'guard' ? 'guard' : null
  let retryAfterMs: number | null = null
  let parsedBody: Record<string, unknown> | null = null
  let proxied = false
  let offset: number | null = null
  try {
    const body = await response.json() as { error?: unknown; entry?: SyncRemoteEntry; reason?: unknown; retryAfter?: unknown; offset?: unknown }
    parsedBody = body as Record<string, unknown>
    if (typeof body.error === 'string') message = body.error
    if (typeof body.retryAfter === 'number' && Number.isFinite(body.retryAfter) && body.retryAfter > 0) retryAfterMs = body.retryAfter * 1000
    if (body.entry && typeof body.entry === 'object') entry = body.entry
    if (body.reason === 'guard' || body.reason === 'stale' || body.reason === 'offset' || body.reason === 'incomplete' || body.reason === 'chunk-hash') reason = body.reason
    if (typeof body.offset === 'number' && Number.isInteger(body.offset) && body.offset >= 0) offset = body.offset
  } catch {
    proxied = true
    if (response.status === 413) message = 'Zu groß für die Verbindung zum Sync-Server.'
  }
  const failure = new SyncApiError(response.status, message, entry, reason, retryAfterMs)
  failure.body = parsedBody
  failure.proxied = proxied
  failure.offset = offset
  return failure
}

/**
 * What goes over the wire. A big file goes as a Blob: handing `fetch` the bytes themselves copies them inside the call,
 * which held the window for tens of milliseconds with a 6 MB note.
 */
const fileBody = (bytes: Uint8Array) => (bytes.byteLength < 1024 * 1024 ? bytes : new Blob([bytes as BlobPart])) as BodyInit

export class SyncApi {
  /**
   * The origin is resolved per request, not at construction: the engine singleton is created while
   * modules load, before main.tsx has installed window.fanotes, so an eager lookup would always pick
   * the desktop default and the web build would end up cross-origin.
   */
  constructor(private readonly origin: string | null = null, private readonly fetchImpl: typeof fetch = (...args) => fetch(...args), private readonly options: SyncApiOptions = {}) {}

  private readonly inFlight = new Set<AbortController>()

  /**
   * The capability header (`desktop/<version> (<platform>); formats=fanote1`) or null. Asked for on every request, so
   * the `.fanote` setting can change while the app runs; without it no header is sent and the requests are the old ones.
   */
  clientHeader: (() => string | null) | null = null

  /**
   * Gives up on every request of this client that is still waiting. Each one fails as `aborted`. Safe for every
   * request: an upload either never reached the server, or it did and the next cycle finds that revision there.
   */
  abortInFlight() {
    for (const controller of [...this.inFlight]) controller.abort()
  }

  private url(path: string) { return `${this.origin ?? resolveSyncOrigin()}${SYNC_API_PATH}${path}` }

  private timeoutFor(bytes: number) {
    const base = this.options.timeoutMs ?? REQUEST_TIMEOUT_MS
    return base + Math.ceil((Math.max(0, bytes) / MIN_BYTES_PER_SECOND) * 1000)
  }

  /**
   * Sends one request and reads its answer with `read`, both under one deadline: a server that accepts the
   * connection and then stalls (headers or body) can never hold a cycle, and with it a logout or a vault switch,
   * for good. `extend` gives a download more time once its size is known.
   */
  private async exchange<T>(path: string, init: RequestOptions, read: (response: Response, extend: (bytes: number) => void) => Promise<T>): Promise<T> {
    const { session, retry, transferBytes, timeoutMs, ...fetchInit } = init
    const headers = new Headers(fetchInit.headers)
    // The desktop app translates the server's German messages itself, in the language of its own UI. Without this the
    // server follows the system locale and mixes languages (word-level fallback) for messages it has no catalog entry for.
    const platform = typeof window !== 'undefined' ? window.fanotes?.platform : undefined
    if (platform && platform !== 'web' && platform !== 'browser-preview' && !headers.has('Accept-Language')) headers.set('Accept-Language', 'de')
    // The browser build has no engine option for this: its header is fixed (formats=fanote1, read-only archives).
    const client = this.clientHeader?.() ?? webClientHeader()
    if (client) headers.set('X-FaNotes-Client', client)
    if (session) {
      headers.set('Authorization', `Bearer ${session.token}`)
      headers.set('X-FaNotes-Account', session.accountId)
    }
    // A request that fails before any response arrived (connection dropped, renderer cancelled it)
    // is repeated once when repeating cannot change server state: reads, and prelogin, which only
    // returns KDF parameters. Everything that creates or mutates stays single-shot so that a lost
    // response can never turn into a duplicate account, device or upload.
    const retryable = retry ?? (fetchInit.method ?? 'GET') === 'GET'
    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController()
      let timedOut = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const arm = (ms: number) => {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => { timedOut = true; controller.abort() }, ms)
      }
      arm(timeoutMs ?? this.timeoutFor(transferBytes ?? 0))
      this.inFlight.add(controller)
      const failure = (error: unknown) => {
        const aborted = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')
        if (timedOut) return new SyncApiError(0, 'Der Sync-Server ist nicht erreichbar.', null, null, null, 'timeout')
        if (aborted) return new SyncApiError(0, 'Die Anfrage wurde abgebrochen.', null, null, null, 'aborted')
        return new SyncApiError(0, 'Der Sync-Server ist nicht erreichbar.')
      }
      try {
        let response: Response
        try {
          response = await this.fetchImpl(this.url(path), { ...fetchInit, headers, credentials: 'omit', cache: 'no-store', signal: controller.signal })
        } catch (error) {
          const aborted = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')
          if (retryable && !aborted && attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
            continue
          }
          throw failure(error)
        }
        try {
          if (!response.ok) throw await parseError(response)
          return await read(response, (bytes) => arm(this.timeoutFor(bytes)))
        } catch (error) {
          if (error instanceof SyncApiError) {
            // A refusal whose body was cut off by the deadline is still reported as the deadline.
            if (controller.signal.aborted && error.status !== 0) throw failure(error)
            throw error
          }
          if (controller.signal.aborted) throw failure(error)
          throw error
        }
      } finally {
        if (timer !== null) clearTimeout(timer)
        this.inFlight.delete(controller)
      }
    }
  }

  private async json<T>(path: string, init: RequestOptions = {}): Promise<T> {
    return this.exchange(path, init, async (response) => {
      if (response.status === 204) return undefined as T
      return await response.json() as T
    })
  }

  /** A file download: the body gets extra time for its size (Content-Length) once the headers are in. */
  private file(path: string, session: SyncSession) {
    return this.exchange(path, { session }, async (response, extend) => {
      const revision = Number(response.headers.get('X-FaNotes-Revision'))
      if (response.status === 204 || response.headers.get('X-FaNotes-Deleted') === '1') return { revision, deleted: true as const }
      const length = Number(response.headers.get('Content-Length'))
      if (Number.isFinite(length) && length > 0) extend(length)
      const meta = response.headers.get('X-FaNotes-Meta') ?? ''
      const sha256 = response.headers.get('X-FaNotes-Sha256') ?? ''
      return { revision, meta, sha256, blob: await wholeBody(response, length) }
    })
  }

  private post(_path: string, body: unknown, session?: SyncSession | null) {
    return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), session }
  }

  /** `who` is an e-mail address or a username, or the explicit object. */
  prelogin(who: string | { email?: string; username?: string }) {
    const body = typeof who === 'string' ? (who.includes('@') ? { email: who } : { username: who }) : who
    return this.json<{ kdf: SyncKdf }>('/prelogin', { ...this.post('/prelogin', body), retry: true })
  }

  register(body: { email?: string; username?: string; credential?: SyncCredential; publicKey?: string; userKeyWrap?: SyncKeyWrap; authKey: string; kdf: SyncKdf; vaultKeyWrap: SyncKeyWrap; device: { name: string; platform: string } }) {
    return this.json<{ accountId: string; deviceId: string; token: string; expiresAt: string; revision: number } & SyncIdentity>('/register', this.post('/register', body))
  }

  login(body: { email?: string; username?: string; authKey: string; device: { name: string; platform: string } }) {
    return this.json<{ accountId: string; deviceId: string; token: string; expiresAt: string; kdf: SyncKdf; vaultKeyWrap: SyncKeyWrap; revision: number } & SyncIdentity>('/login', this.post('/login', body))
  }

  setUsername(session: SyncSession, body: { username: string; publicKey: string; userKeyWrap: SyncKeyWrap }) {
    return this.json<SyncIdentity>('/username', this.post('/username', body, session))
  }

  setEmail(session: SyncSession, body: { email: string; authKey: string }) {
    return this.json<SyncIdentity>('/email', this.post('/email', body, session))
  }

  setUserKey(session: SyncSession, body: { publicKey: string; userKeyWrap: SyncKeyWrap }) {
    return this.json<SyncIdentity>('/userkey', this.post('/userkey', body, session))
  }

  // ── Shares between accounts ───────────────────────────────────────────

  lookupUser(session: SyncSession, username: string) {
    return this.json<{ username: string; publicKey: string }>('/users/lookup', this.post('/users/lookup', { username }, session))
  }

  listShares(session: SyncSession, options: { timeoutMs?: number } = {}) {
    return this.json<{ incoming: UserShareIncoming[]; outgoing: UserShareOutgoing[]; blocked: Array<{ username: string }> }>('/shares', { session, ...options })
  }

  createShare(session: SyncSession, body: { recipient: string; kind: 'note' | 'folder'; permission: SharePermission; keyWrap: ShareKeyWrap; ownerKeyWrap: ShareKeyWrap; nameEnc: { iv: string; data: string } }) {
    return this.json<{ share: UserShareOutgoing }>('/shares', this.post('/shares', body, session))
  }

  respondShare(session: SyncSession, id: string, body: { accept: boolean; block?: boolean }) {
    return this.json<{ share: UserShareIncoming }>(`/shares/${id}/respond`, this.post(`/shares/${id}/respond`, body, session))
  }

  setSharePermission(session: SyncSession, id: string, permission: SharePermission) {
    return this.json<{ share: UserShareOutgoing }>(`/shares/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ permission }), session })
  }

  /** Owner: revokes the share and deletes its ciphertext. Recipient: leaves or declines. */
  removeShare(session: SyncSession, id: string) {
    return this.json<{ ok: true }>(`/shares/${id}`, { method: 'DELETE', session })
  }

  blockUser(session: SyncSession, username: string) {
    return this.json<{ ok: true }>('/blocks', this.post('/blocks', { username }, session))
  }

  unblockUser(session: SyncSession, username: string) {
    return this.json<{ ok: true }>(`/blocks/${encodeURIComponent(username)}`, { method: 'DELETE', session })
  }

  shareChanges(session: SyncSession, id: string, since: number) {
    return this.json<{ rev: number; entries: Array<SyncRemoteEntry & { seq: number }> }>(`/shares/${id}/changes?since=${since}`, { session })
  }

  async shareDownload(session: SyncSession, id: string, fileId: string): Promise<{ revision: number; meta: string; sha256: string; blob: Uint8Array } | { revision: number; deleted: true }> {
    return this.file(`/shares/${id}/files/${fileId}`, session)
  }

  async shareUpload(session: SyncSession, id: string, fileId: string, baseRevision: number, meta: string, sha256: string, blob: Uint8Array): Promise<number> {
    const result = await this.json<{ revision: number }>(`/shares/${id}/files/${fileId}`, {
      method: 'PUT',
      session,
      transferBytes: blob.byteLength,
      headers: { 'Content-Type': 'application/octet-stream', 'If-Match': String(baseRevision), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha256 },
      body: fileBody(blob),
    })
    return result.revision
  }

  async shareRemoveFile(session: SyncSession, id: string, fileId: string, baseRevision: number): Promise<number> {
    const result = await this.json<{ revision: number }>(`/shares/${id}/files/${fileId}`, { method: 'DELETE', session, headers: { 'If-Match': String(baseRevision) } })
    return result.revision
  }

  /** Live co-editing: one end-to-end encrypted message (`d` is base64 ciphertext) for a shared note's channel. */
  liveSend(session: SyncSession, id: string, channel: string, body: { k: 'u' | 'p' | 'i' | 's'; d: string; upTo?: number }) {
    return this.json<{ ok: true; q?: number; seq?: number; stale?: boolean; delivered?: number }>(`/shares/${id}/live/${channel}`, this.post(`/shares/${id}/live/${channel}`, body, session))
  }

  /** Buffered live messages after `since` (and the compacted snapshot when the caller may have missed it). */
  liveFetch(session: SyncSession, id: string, channel: string, since: number) {
    return this.json<{ seq: number; snapshot: { q: number; d: string } | null; updates: Array<{ q: number; d: string }> }>(`/shares/${id}/live/${channel}?since=${since}`, { session })
  }

  /** The live room of a note on this share (several collaborators), with the room key wrapped under the share key. */
  liveRoom(session: SyncSession, id: string, channel: string) {
    return this.json<{ room: string | null; wrap?: { iv: string; data: string }; gen?: number }>(`/shares/${id}/live-room?channel=${channel}`, { session })
  }

  liveRooms(session: SyncSession, id: string) {
    return this.json<{ rooms: Array<{ channel: string; room: string; wrap: { iv: string; data: string }; gen: number }> }>(`/shares/${id}/live-rooms`, { session })
  }

  /** First writer wins for a recipient (409 when a room exists); the owner may replace it (rotation). */
  putLiveRoom(session: SyncSession, id: string, body: { channel: string; room: string; wrap: { iv: string; data: string } }) {
    return this.json<{ ok: true }>(`/shares/${id}/live-room`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), session })
  }

  /** Opens the Server-Sent Events stream the app keeps open while it runs. The caller reads `response.body`. */
  async openEvents(session: SyncSession, signal: AbortSignal): Promise<Response> {
    const response = await this.fetchImpl(this.url('/events'), {
      headers: { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId, Accept: 'text/event-stream' },
      credentials: 'omit',
      cache: 'no-store',
      signal,
    })
    if (!response.ok || !response.body) throw await parseError(response)
    return response
  }

  account(session: SyncSession) {
    return this.json<SyncAccountInfo>('/account', { session })
  }

  logout(session: SyncSession) {
    return this.json<void>('/logout', { method: 'POST', session })
  }

  removeDevice(session: SyncSession, deviceId: string) {
    return this.json<void>(`/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE', session })
  }

  changePassword(session: SyncSession, body: { authKey: string; newAuthKey: string; kdf: SyncKdf; vaultKeyWrap: SyncKeyWrap; /** The same password with a new derivation: the server leaves the other devices signed in. Older servers ignore it. */ keepSessions?: true }) {
    return this.json<void>('/password', this.post('/password', body, session))
  }

  deleteAccount(session: SyncSession, authKey: string) {
    return this.json<void>('/account', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ authKey }), session })
  }

  changes(session: SyncSession, since: number) {
    return this.json<SyncChangesPage>(`/changes?since=${since}`, { session })
  }

  async download(session: SyncSession, fileId: string): Promise<{ revision: number; meta: string; sha256: string; blob: Uint8Array } | { revision: number; deleted: true }> {
    return this.file(`/files/${fileId}`, session)
  }

  /** The server's upload limits (public). Fields an older server lacks keep their fallbacks. */
  async uploadLimits(): Promise<SyncUploadLimits> {
    return parseUploadLimits(await this.json<unknown>('/limits', { retry: true }))
  }

  async upload(session: SyncSession, fileId: string, baseRevision: number, meta: string, sha256: string, blob: Uint8Array, flags?: { blank?: boolean; clear?: boolean }): Promise<number> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(blob.byteLength),
      'If-Match': String(baseRevision),
      'X-FaNotes-Meta': meta,
      'X-FaNotes-Sha256': sha256,
      'X-FaNotes-Blank': flags?.blank ? '1' : '0',
    }
    if (flags?.clear) headers['X-FaNotes-Clear'] = '1'
    const result = await this.json<{ revision: number }>(`/files/${fileId}`, {
      method: 'PUT',
      session,
      headers,
      body: fileBody(blob),
      transferBytes: blob.byteLength,
    })
    return result.revision
  }

  private uploadHeaders(baseRevision: number, meta: string, sha256: string, flags?: { blank?: boolean; clear?: boolean }) {
    const headers: Record<string, string> = {
      'If-Match': String(baseRevision),
      'X-FaNotes-Meta': meta,
      'X-FaNotes-Sha256': sha256,
      'X-FaNotes-Blank': flags?.blank ? '1' : '0',
    }
    if (flags?.clear) headers['X-FaNotes-Clear'] = '1'
    return headers
  }

  /** Chunked upload, step 1: reserves `size` ciphertext bytes; base revision and flags are fixed here. */
  async createUpload(session: SyncSession, fileId: string, baseRevision: number, meta: string, sha256: string, size: number, flags?: { blank?: boolean; clear?: boolean }): Promise<SyncUploadStatus> {
    return this.json<SyncUploadStatus>(`/files/${fileId}/uploads`, {
      method: 'POST',
      session,
      headers: { ...this.uploadHeaders(baseRevision, meta, sha256, flags), 'Content-Type': 'application/json' },
      body: JSON.stringify({ size }),
    })
  }

  /** Where the server stands with an upload (resume after a restart or a lost answer). 404: start over. */
  async uploadStatus(session: SyncSession, fileId: string, uploadId: string): Promise<SyncUploadStatus> {
    return this.json<SyncUploadStatus>(`/files/${fileId}/uploads/${uploadId}`, { session, retry: true })
  }

  /** One chunk at `offset`. Returns the server's new offset. A re-send of stored bytes answers 200 again. */
  async sendChunk(session: SyncSession, fileId: string, uploadId: string, offset: number, chunk: Uint8Array, chunkSha256: string): Promise<number> {
    return this.exchange(`/files/${fileId}/uploads/${uploadId}`, {
      method: 'PATCH',
      session,
      headers: {
        'Upload-Offset': String(offset),
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(chunk.byteLength),
        'X-FaNotes-Chunk-Sha256': chunkSha256,
      },
      body: fileBody(chunk),
      transferBytes: chunk.byteLength,
      retry: false,
    }, async (response) => {
      const header = Number(response.headers.get('Upload-Offset'))
      const body = await response.json().catch(() => null) as { offset?: unknown } | null
      const offsetValue = typeof body?.offset === 'number' ? body.offset : header
      if (!Number.isInteger(offsetValue) || offsetValue < 0) throw new SyncApiError(response.status, 'Der Sync-Server meldete keinen Stand des Uploads.')
      return offsetValue
    })
  }

  /** Chunked upload, last step. Judged like a PUT: 409 stale/guard as there; 409 incomplete carries the offset. */
  async completeUpload(session: SyncSession, fileId: string, uploadId: string, baseRevision: number, meta: string, sha256: string, flags?: { blank?: boolean; clear?: boolean }): Promise<number> {
    const result = await this.json<{ revision: number }>(`/files/${fileId}/uploads/${uploadId}/complete`, {
      method: 'POST',
      session,
      headers: this.uploadHeaders(baseRevision, meta, sha256, flags),
    })
    return result.revision
  }

  /** Drops an upload. The live note is untouched; an unknown upload (404) is fine. */
  async abortUpload(session: SyncSession, fileId: string, uploadId: string): Promise<void> {
    try {
      await this.json<void>(`/files/${fileId}/uploads/${uploadId}`, { method: 'DELETE', session })
    } catch (error) {
      if (!(error instanceof SyncApiError && error.notFound)) throw error
    }
  }

  async remove(session: SyncSession, fileId: string, baseRevision: number): Promise<number> {
    const result = await this.json<{ revision: number }>(`/files/${fileId}`, {
      method: 'DELETE',
      session,
      headers: { 'If-Match': String(baseRevision), 'X-FaNotes-Delete': '1' },
    })
    return result.revision
  }

  /** Deleted files whose earlier versions still take account space. An older server answers 404. */
  deletedFiles(session: SyncSession) {
    return this.json<{ deleted: Array<{ id: string; revision: number; deletedAt: string; meta: string | null; bytes: number }>; bytes: number }>('/deleted', { session })
  }

  /** Deletes the versions of a deleted file for good. 409 when it is not deleted any more. */
  purgeDeleted(session: SyncSession, fileId: string, revision: number) {
    return this.json<{ freedBytes: number }>(`/files/${fileId}/revisions`, { method: 'DELETE', session, headers: { 'If-Match': String(revision), 'X-FaNotes-Delete': '1' } })
  }

  // ── .fanote migration steps (self-contained block) ──────────────────────────────────────────────────────────
  // A refusal is a SyncApiError with status 409; `error.body` has `reason`, `fanote` (the state view) and, for
  // `not-ready`, `blocking`. Every step needs `formats=fanote1` in the client header of the request.

  fanoteFormatState(session: SyncSession) {
    return this.json<FanoteFormatView>('/formats/fanote', { session, retry: true })
  }

  fanoteFormatStep(session: SyncSession, step: FanoteStep, body: { done?: number; total?: number } = {}) {
    return this.json<FanoteFormatView>(`/formats/fanote/${step}`, this.post(`/formats/fanote/${step}`, body, session))
  }
}
