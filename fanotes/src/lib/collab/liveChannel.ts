// One live shared note: a Yjs document (text and ink), its presence, and the
// end-to-end encrypted link to the other people in the note.
//
// Every update and every presence message is encrypted with the note's share key
// (AES-GCM, see crypto.ts) before it leaves this device; the server relays and
// buffers ciphertext only (fanotes-site/live-relay.mjs). The channel
//   - batches local updates per animation frame and sends nothing while idle
//     (presence refreshes every 30 s at most),
//   - keeps unsent updates while offline and sends them on reconnect (Yjs updates
//     are idempotent, so duplicates and reordering are harmless),
//   - fetches what it missed after a gap or a reconnect,
//   - compacts the server buffer with an encrypted snapshot now and then,
//   - caches the document on this device so a later offline edit merges instead of
//     overwriting.
// The merged text is persisted by the app through the normal share file path.
import * as Y from 'yjs'
import { decryptBytes, encryptBytes, fromBase64, toBase64, type SyncKeys } from '../sync/crypto'
import { sameEditAt } from '../sameEdit'
import { minimalReplacement } from '../textReplacement'
import { plainLines, withoutEnd } from '../sync/liveText'
import { fileUpdate, spanUpdate, unsentText } from './fileIntoLive'
import { LiveAwareness, type LivePresenceState } from './liveAwareness'

export type LiveSendBody = { k: 'u' | 'p' | 'i' | 's'; d: string; upTo?: number }
export type LivePort = {
  send(body: LiveSendBody): Promise<{ q?: number; seq?: number; stale?: boolean }>
  fetch(since: number): Promise<{ seq: number; snapshot: { q: number; d: string } | null; updates: Array<{ q: number; d: string }> }>
}
export type LiveStoreRecord = { state: Uint8Array; pending: Uint8Array | null; seq: number }
export type LiveStore = {
  load(): Promise<LiveStoreRecord | null>
  save(record: LiveStoreRecord): Promise<void>
}
export type LiveStatus = 'connecting' | 'live' | 'offline' | 'closed'

export type LiveChannelOptions = {
  port: LivePort
  /** The share key. `null` for an editable link share, whose server holds the readable text anyway (share-live.mjs). */
  keys: SyncKeys | null
  channel: string
  /** This device's id: the server echoes it back so a device ignores its own messages. */
  deviceId: string
  canWrite: boolean
  store?: LiveStore
  /** Wait at most this long for the first catch-up before working from the cache. */
  openTimeoutMs?: number
  /**
   * The server keeps the document itself and compacts it (share-live.mjs): no client snapshots, and a
   * large edit goes out as a normal update instead of a snapshot.
   */
  serverCompacts?: boolean
}

/**
 * What is known about the file the note is opened with. `base`: the text file and live document both had last, null when that is not
 * known. `fromRoom`: the file is, unchanged, a revision that was written from this session; null when that could not be found out.
 * `held`: true for a text the live document had on this device.
 */
export type LiveFile = { base: string | null; fromRoom: boolean | null; held?: (text: string) => boolean }

export type LiveOpenResult =
  | { ok: true; text: string; /** The local file had changes the live state could not take over. Keep them as a copy. */ diverged: string | null }
  | { ok: false; reason: 'offline' | 'denied' | 'idle' | 'aborted' }

/**
 * What of an edit the live state still lacks. `span` changes `baseText`, the cached state in `base`; `doc` holds that state
 * merged with everything the server had. A device that closed within a second of typing sent the edit but never cached
 * it, so its file (saved at the close, or put back by the recovery at the next start) differs from the cache by an edit the
 * others already have. Making it again on the cached lineage wrote the text twice (2026-12-15). Returns null when the live
 * text already has the edit, the part still missing (to insert at `at` in `doc`) when it has only a part of it, and
 * 'merge' when the place was not touched by that edit: then it is an ordinary offline edit.
 */
export function remainderOf(base: Y.Doc, baseText: string, span: { from: number; to: number; insert: string }, doc: Y.Doc): { at: number; insert: string } | null | 'merge' {
  const source = base.getText('text')
  const start = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromTypeIndex(source, span.from, -1), doc)
  const end = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromTypeIndex(source, span.to, 0), doc)
  if (!start || !end || end.index < start.index) return 'merge'
  const live = doc.getText('text').toString().slice(start.index, end.index)
  const removed = baseText.slice(span.from, span.to)
  // Untouched there (or what the edit removes is still there): nothing of it reached the others.
  if (live === removed || (removed && live.includes(removed))) return 'merge'
  // Only a long match cut between words is the same edit (sameEdit.ts); a short one may be the other person's own text.
  if (sameEditAt(live, span.insert)) return null
  const part = sameEditAt(span.insert, live)
  if (part === 'start') return { at: end.index, insert: span.insert.slice(live.length) }
  if (part === 'end') return { at: start.index, insert: span.insert.slice(0, span.insert.length - live.length) }
  return 'merge'
}

export const LOCAL_ORIGIN = 'live-local'
const REMOTE_ORIGIN = 'live-remote'
const SEED_ORIGIN = 'live-seed'

const BATCH_FALLBACK_MS = 16
const PRESENCE_MIN_GAP_MS = 80
const PRESENCE_REFRESH_MS = 30_000
const RETRY_MIN_MS = 1_000
const RETRY_MAX_MS = 30_000
const COMPACT_AFTER_UPDATES = 80
const COMPACT_AFTER_BYTES = 200 * 1024
const COMPACT_IDLE_MS = 4_000
const SNAPSHOT_INSTEAD_OF_UPDATE_BYTES = 180 * 1024
const SAVE_DEBOUNCE_MS = 1_000
/** How long after the opening somebody else may still be taking in what this device typed without a connection. */
const UNSENT_WATCH_MS = 10_000

const aad = (channel: string, kind: 'u' | 'p') => `live:${channel}:${kind}`
const nextFrame = (task: () => void) => {
  const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
  // A hidden window does not run animation frames; the timeout keeps updates moving.
  let done = false
  const run = () => { if (!done) { done = true; task() } }
  if (typeof raf === 'function') raf(run)
  setTimeout(run, BATCH_FALLBACK_MS * 2)
}

const statusOf = (error: unknown) => (error && typeof error === 'object' && 'status' in error ? Number((error as { status: unknown }).status) : -1)

export class LiveChannel {
  doc = new Y.Doc()
  awareness!: LiveAwareness
  status: LiveStatus = 'connecting'
  private readonly statusListeners = new Set<(status: LiveStatus) => void>()
  private readonly docListeners = new Set<() => void>()
  private readonly closeListeners = new Set<() => void>()
  private lastSeq = 0
  private compactedTo = 0
  private uncompactedUpdates = 0
  private uncompactedBytes = 0
  private outbox: Uint8Array | null = null
  /** The update a send (or snapshot) has taken out of the outbox and the server has not acknowledged yet. */
  private inFlight: Uint8Array | null = null
  private sending = false
  private sendScheduled = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryDelay = RETRY_MIN_MS
  private compactTimer: ReturnType<typeof setTimeout> | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private presenceTimer: ReturnType<typeof setTimeout> | null = null
  private presenceRefresh: ReturnType<typeof setInterval> | null = null
  private expiryTimer: ReturnType<typeof setInterval> | null = null
  private presenceInFlight = false
  private presenceDirty = false
  private lastPresenceAt = 0
  private catchingUp: Promise<boolean> | null = null
  /** The number before the oldest message that was announced without its content and not fetched yet. */
  private missingAfter: number | null = null
  private lastFullFetch = 0
  private hadCache = false
  /** The text of the state this device had cached: where it left the note the last time. */
  cachedText: string | null = null
  private opened = false
  private closed = false

  constructor(private readonly options: LiveChannelOptions) {
    this.build()
  }

  get text() { return this.doc.getText('text') }
  get canWrite() { return this.options.canWrite }
  /** Local edits the server has not acknowledged yet (waiting, in flight, or held while offline). */
  get hasUnsent() { return this.outbox !== null || this.sending || this.sendScheduled }

  get isClosed() { return this.closed }
  /** Local edits the server has not acknowledged, without a send that is only scheduled and has nothing to send. */
  get hasWaiting() { return this.outbox !== null || this.inFlight !== null }

  onStatus(listener: (status: LiveStatus) => void) {
    this.statusListeners.add(listener)
    return () => { this.statusListeners.delete(listener) }
  }

  /** Fires once when the channel has closed, whoever closed it (the note, the share manager, a withdrawn permission). */
  onClosed(listener: () => void) {
    this.closeListeners.add(listener)
  }

  /** Fires after a remote change landed (people list, saved state). */
  onRemote(listener: () => void) {
    this.docListeners.add(listener)
    return () => { this.docListeners.delete(listener) }
  }

  private setStatus(status: LiveStatus) {
    if (this.status === status || this.closed) return
    this.status = status
    for (const listener of [...this.statusListeners]) listener(status)
  }

  private build() {
    this.doc.destroy()
    this.doc = new Y.Doc()
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE_ORIGIN || origin === SEED_ORIGIN || !this.options.canWrite) return
      this.outbox = this.outbox ? Y.mergeUpdates([this.outbox, update]) : update
      this.scheduleSend()
      this.scheduleSave()
    })
    // A rebuilt document gets a new client id; the caller's presence state and listeners must survive it.
    if (this.awareness) this.awareness.rebind(this.doc)
    else this.awareness = new LiveAwareness(this.doc, () => this.queuePresence())
  }

  // ── Opening ─────────────────────────────────────────────────────────────

  /** The join was given up (see `open`): nothing of this open is saved or sent any more. */
  private abandoned = false

  /**
   * Joins the note. `localText` is the note's text on this device and `localModified`
   * says whether the file changed here since it was last synced (so it may hold edits the
   * live state has not seen). Resolves when the document is ready to be bound to an editor.
   * `giveUp` says the join is no longer wanted (the note was left, renamed or its text is unknown): it is asked after every
   * wait and before anything is written to the room, the outbox or the cache. Then the open ends with reason 'aborted'.
   * `file` says where the text comes from. Text the live document never got is merged into it, but only once everything the server
   * has is here: until then the note stays a plain file. Without `file` an unchanged text counts as the session's.
   */
  async open(localText: string, localModified: boolean, giveUp?: () => boolean, file?: LiveFile): Promise<LiveOpenResult> {
    if (this.opened) throw new Error('live channel opened twice')
    this.opened = true
    const store = this.options.store
    const cached = store ? await store.load().catch(() => null) : null
    let baseDocText: string | null = null
    let baseState: Uint8Array | null = null
    if (cached) {
      this.hadCache = true
      Y.applyUpdate(this.doc, cached.state, REMOTE_ORIGIN)
      baseState = cached.state
      baseDocText = this.text.toString()
      this.cachedText = baseDocText
      if (cached.pending) this.outbox = cached.pending
    }

    // The live document was here before, and this text was in it.
    const known = file ? (cached && file.base !== null ? file.base : null) : baseDocText
    const heldHere = baseDocText !== null && (withoutEnd(localText) === withoutEnd(baseDocText) || (known !== null && withoutEnd(localText) === withoutEnd(known)) || file?.held?.(localText) === true)
    const settled = heldHere || (file ? file.fromRoom === true : !localModified)
    // Only a text this device's own live document had can be shown from it, without the room.
    const enoughHere = this.hadCache && (file ? heldHere : settled)

    let online = true
    try {
      const timeout = this.options.openTimeoutMs ?? 4_000
      const result = await Promise.race([
        this.fetchState(0),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), enoughHere ? Math.min(timeout, 1_500) : timeout)),
      ])
      if (result === 'timeout') throw new Error('timeout')
    } catch (error) {
      if (statusOf(error) === 403 || statusOf(error) === 404) return { ok: false, reason: 'denied' }
      online = false
    }

    if (giveUp?.()) return this.abandon()

    if ((!online && !enoughHere) || (file?.fromRoom === null && !heldHere)) {
      // Nothing to join and no history to build on: seeding here could duplicate the text once the
      // other side is reachable. The note stays a plain file until the connection is back. The same for a file with text
      // the live document may lack: what is missing there is only known once the room has answered, and where the file comes from.
      this.status = 'offline'
      return { ok: false, reason: 'offline' }
    }

    if (online && !this.options.canWrite && this.serverEmptyAtOpen && Y.encodeStateVector(this.doc).length <= 1) {
      // A reader cannot start a session. Nobody has yet, so the note stays a plain file until somebody edits it.
      this.status = 'connecting'
      return { ok: false, reason: 'idle' }
    }
    if (online && cached?.pending && baseState && baseDocText !== null && this.options.canWrite && this.atServer.length) {
      // Typed here without a connection, and in the room already by way of this person's file: once is enough.
      this.unsent = unsentText(Y.mergeUpdates(this.atServer), baseState, baseDocText)
      this.unsentUntil = Date.now() + UNSENT_WATCH_MS
      this.dropTaken()
    }
    let diverged: string | null = null
    let rebuilt = false
    const noHistory = Y.encodeStateVector(this.doc).length <= 1
    if (noHistory) {
      if (localText) this.doc.transact(() => { this.text.insert(0, localText) }, SEED_ORIGIN)
      if (online && this.options.canWrite) {
        if (giveUp?.()) return this.abandon()
        if (await this.initServer() === 'lost') {
          // Somebody else started the session first. Join theirs from a clean document.
          this.build()
          rebuilt = true
          await this.fetchState(0)
          if (giveUp?.()) return this.abandon()
          if (localText && !file?.fromRoom && (file || localModified)) diverged = this.takeIn(localText, null)
        }
      }
    } else if (!heldHere && (!settled || this.serverEmptyAtOpen) && (localText || known !== null) && withoutEnd(localText) !== withoutEnd(this.text.toString())) {
      // (A file the session wrote counts as unknown when the server has lost the session.)
      diverged = this.takeIn(localText, known, baseState, baseDocText)
    }
    // A reader cannot bring the text into the room. Changed here, it is kept as a copy; arrived from somebody else, the note stays the
    // plain file that shows it, until one who may write takes it in.
    if (diverged !== null && file && !localModified) {
      this.abandoned = true
      return { ok: false, reason: 'idle' }
    }
    if (giveUp?.()) return this.abandon()
    if (online && this.hadCache && this.serverEmptyAtOpen && this.options.canWrite) await this.initServer()

    this.afterOpen(online, rebuilt)
    return { ok: true, text: this.text.toString(), diverged }
  }

  /**
   * Merges the file's text into the document (sent like any edit made here). `base`: the text both had last; `state` and `cached`: the
   * live document as this device left it. Returns the text when this person cannot write and the document lacks something of it.
   */
  private takeIn(text: string, base: string | null, state: Uint8Array | null = null, cached: string | null = null): string | null {
    let update: Uint8Array | null | undefined
    if (state && base !== null && cached !== null && withoutEnd(cached) === withoutEnd(base)) {
      // The text comes from the window, as the live document does: what it ends with was typed.
      const file = plainLines(text)
      const before = new Y.Doc()
      Y.applyUpdate(before, state)
      const rest = remainderOf(before, cached, minimalReplacement(cached, file), this.doc)
      before.destroy()
      if (rest === null) update = null
      else if (rest === 'merge') update = spanUpdate(state, cached, file)?.update
      else if (!this.options.canWrite) return text
      else { this.doc.transact(() => { this.text.insert(rest.at, rest.insert) }, LOCAL_ORIGIN); return null }
    }
    if (update === undefined) update = fileUpdate(this.doc, this.atServer.length ? Y.mergeUpdates(this.atServer) : null, base, text)
    if (!update) return null
    if (!this.options.canWrite) return text
    Y.applyUpdate(this.doc, update, LOCAL_ORIGIN)
    return null
  }

  /** What was typed here without a connection, watched for a moment after the opening (see `unsentText`). */
  private unsent: ReturnType<typeof unsentText> | null = null
  private unsentUntil = 0

  private dropTaken() {
    if (!this.unsent) return
    if (Date.now() > this.unsentUntil || this.unsent.drop(this.doc, LOCAL_ORIGIN)) this.unsent = null
  }

  /** The join was given up: whatever this open put into the document stays out of the room, the outbox and the cache. */
  private abandon(): LiveOpenResult {
    this.abandoned = true
    this.outbox = null
    return { ok: false, reason: 'aborted' }
  }

  /** The document was handed out: the state of the room at the opening is not needed any more. */
  private ready = false

  private afterOpen(online: boolean, rebuilt = false) {
    this.ready = true
    this.atServer = []
    if (this.closed) return
    this.setStatus(online ? 'live' : 'offline')
    if (online) {
      if (this.outbox) this.scheduleSend()
      // The document was rebuilt under a new client id: the others know nothing of the new id yet.
      if (rebuilt) this.queuePresence()
    } else {
      this.armRetry()
    }
    this.presenceRefresh = setInterval(() => {
      const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
      if (visible && this.status === 'live') this.queuePresence(true)
    }, PRESENCE_REFRESH_MS)
    this.presenceRefresh.unref?.()
    this.scheduleSave()
  }

  /** First writer wins. Returns 'lost' when another device had already started the session. */
  private async initServer(): Promise<'won' | 'lost' | 'skipped'> {
    const full = await this.seal(Y.encodeStateAsUpdate(this.doc))
    if (!this.serverEmptyAtOpen) {
      // The server already holds state (an empty document, or ours is a cached lineage): add ours.
      await this.options.port.send({ k: 'u', d: full }).catch(() => this.armRetry())
      return 'won'
    }
    try {
      const sent = await this.options.port.send({ k: 'i', d: full })
      if (typeof sent.q === 'number') this.lastSeq = Math.max(this.lastSeq, sent.q)
      this.compactedTo = this.lastSeq
      return 'won'
    } catch (error) {
      if (statusOf(error) === 409) {
        if (this.hadCache) {
          // Same lineage as the other device's cache: just send everything, merging is idempotent.
          await this.options.port.send({ k: 'u', d: await this.seal(Y.encodeStateAsUpdate(this.doc)) }).catch(() => undefined)
          return 'won'
        }
        return 'lost'
      }
      // The seed is not in the outbox (SEED_ORIGIN), so without this the retry would only fetch and later
      // updates would depend on text the server never got. Queue the full state as an ordinary update.
      const state = Y.encodeStateAsUpdate(this.doc)
      this.outbox = this.outbox ? Y.mergeUpdates([state, this.outbox]) : state
      this.armRetry()
      return 'skipped'
    }
  }

  private serverEmptyAtOpen = false
  /** What the server had when the note was opened, without anything only this device has. */
  private atServer: Uint8Array[] = []

  private async fetchState(since: number): Promise<{ empty: boolean }> {
    const response = await this.options.port.fetch(since)
    if (!this.ready) this.atServer = []
    let top = this.lastSeq
    if (response.snapshot) {
      await this.applySealed(response.snapshot.d)
      top = Math.max(top, response.snapshot.q)
    }
    for (const item of response.updates) {
      await this.applySealed(item.d)
      top = Math.max(top, item.q)
    }
    this.lastSeq = top
    if (since === 0) {
      this.serverEmptyAtOpen = !response.snapshot && response.updates.length === 0
      this.compactedTo = response.snapshot?.q ?? 0
    }
    return { empty: since === 0 && this.serverEmptyAtOpen }
  }

  // ── Crypto ──────────────────────────────────────────────────────────────

  private async seal(bytes: Uint8Array, kind: 'u' | 'p' = 'u') {
    if (!this.options.keys) return toBase64(bytes)
    return toBase64(await encryptBytes(this.options.keys, aad(this.options.channel, kind), bytes))
  }

  private async unseal(data: string, kind: 'u' | 'p' = 'u') {
    if (!this.options.keys) return fromBase64(data)
    return decryptBytes(this.options.keys, aad(this.options.channel, kind), fromBase64(data))
  }

  private async applySealed(data: string) {
    try {
      const update = await this.unseal(data)
      Y.applyUpdate(this.doc, update, REMOTE_ORIGIN)
      if (!this.ready) this.atServer.push(update)
    } catch (error) {
      console.warn('[live] a message could not be opened', error instanceof Error ? error.message : error)
    }
  }

  // ── Receiving ───────────────────────────────────────────────────────────

  /** A "live" event of the push stream, for this share. */
  async handlePush(event: { c: string; k: string; q?: number; f?: string; d?: string; big?: boolean }) {
    if (this.closed || event.c !== this.options.channel) return
    const own = Boolean(event.f) && event.f === this.options.deviceId
    if (event.k === 'p') {
      if (own || !event.d) return
      try {
        const message = JSON.parse(new TextDecoder().decode(await this.unseal(event.d, 'p'))) as { c: number; s: LivePresenceState | null }
        if (typeof message.c !== 'number') return
        const known = this.awareness.getStates().has(message.c)
        this.awareness.applyRemote(message.c, message.s ?? null, Date.now())
        this.armExpiry()
        // A newcomer learns who is here from the answers to its own first message.
        if (!known && message.s) this.queuePresence()
      } catch { /* a presence message that cannot be opened is dropped */ }
      return
    }
    if (event.k === 's') return
    // Our own messages never advance the cursor: the sequence is shared by all notes and devices, so a
    // number past the cursor does not mean everything before it was seen. Only a fetch (or a received update) does.
    if (own) return
    if (!event.d || event.big) {
      // A fetch that runs already may have asked before this message was there, and a later small message moves the
      // cursor past it: the place is remembered until a fetch that began afterwards has answered.
      const before = typeof event.q === 'number' ? event.q - 1 : this.lastSeq
      this.missingAfter = Math.min(this.missingAfter ?? before, before)
      await this.fetchMissing()
      return
    }
    await this.applySealed(event.d)
    if (typeof event.q === 'number') this.lastSeq = Math.max(this.lastSeq, event.q)
    this.afterRemote()
  }

  private afterRemote() {
    // An update that depends on one we never saw waits in Yjs; fetch the full history once.
    const store = this.doc.store as unknown as { pendingStructs: unknown; pendingDs: unknown }
    if (store.pendingStructs || store.pendingDs) void this.catchUp(true)
    this.dropTaken()
    this.uncompactedUpdates += 1
    for (const listener of [...this.docListeners]) listener()
    this.scheduleCompaction()
    this.scheduleSave()
  }

  private async fetchMissing() {
    while (this.catchingUp) await this.catchingUp
    if (this.missingAfter === null || this.closed) return
    if (await this.catchUp() || this.closed) return
    this.setStatus('offline')
    this.armRetry()
  }

  /** Fetches and applies what was missed. `full` starts from the beginning. Returns whether the server answered. */
  catchUp(full = false): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    if (this.catchingUp) return this.catchingUp
    if (full && Date.now() - this.lastFullFetch < 5_000) full = false
    if (full) this.lastFullFetch = Date.now()
    const missing = this.missingAfter
    this.missingAfter = null
    this.catchingUp = (async () => {
      try {
        const before = this.lastSeq
        await this.fetchState(full ? 0 : Math.min(this.lastSeq, missing ?? this.lastSeq))
        if (this.lastSeq !== before || full || missing !== null) this.afterRemote()
        return true
      } catch (error) {
        if (missing !== null) this.missingAfter = Math.min(this.missingAfter ?? missing, missing)
        if (statusOf(error) === 403 || statusOf(error) === 404) this.close()
        return false
      } finally {
        this.catchingUp = null
      }
    })()
    return this.catchingUp
  }

  /** The push stream reconnected (or the network came back): pick up what was missed and send what is waiting. */
  async resync() {
    if (this.closed || !this.opened) return
    const ok = await this.catchUp()
    if (ok) {
      if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
      this.retryDelay = RETRY_MIN_MS
      this.setStatus('live')
      if (this.outbox) this.scheduleSend()
      this.queuePresence(true)
    } else {
      this.setStatus('offline')
      this.armRetry()
    }
  }

  // ── Sending ─────────────────────────────────────────────────────────────

  private scheduleSend() {
    if (this.sendScheduled || this.closed || this.sending || this.retryTimer) return
    this.sendScheduled = true
    nextFrame(() => { this.sendScheduled = false; void this.flush() })
  }

  private armRetry() {
    if (this.retryTimer || this.closed) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.resync()
    }, this.retryDelay)
    this.retryTimer.unref?.()
    this.retryDelay = Math.min(RETRY_MAX_MS, this.retryDelay * 2)
  }

  /** Sends everything waiting as one encrypted update. */
  async flush() {
    if (this.sending || this.closed || !this.outbox || !this.options.canWrite) return
    this.sending = true
    const update = this.outbox
    this.outbox = null
    this.inFlight = update
    try {
      if (update.length > SNAPSHOT_INSTEAD_OF_UPDATE_BYTES && !this.options.serverCompacts) {
        await this.compact(true)
      } else {
        await this.options.port.send({ k: 'u', d: await this.seal(update) })
        this.uncompactedUpdates += 1
        this.uncompactedBytes += update.length
        this.setStatus('live')
        this.retryDelay = RETRY_MIN_MS
        this.scheduleCompaction()
      }
      this.scheduleSave()
    } catch (error) {
      this.outbox = this.outbox ? Y.mergeUpdates([update, this.outbox]) : update
      const status = statusOf(error)
      if (status === 413 && !this.options.serverCompacts) {
        await this.compact(true).catch(() => this.armRetry())
      } else if (status === 403 || status === 404) {
        // Permission was withdrawn (or the share is gone). The edits stay in the outbox: dropping them would leave
        // later updates depending on history the others never got. They go out if the permission comes back.
        this.setStatus('offline')
        this.armRetry()
      } else {
        this.setStatus('offline')
        this.armRetry()
      }
    } finally {
      if (this.inFlight === update) this.inFlight = null
      this.sending = false
      if (this.outbox && !this.retryTimer) this.scheduleSend()
    }
  }

  // ── Compaction ──────────────────────────────────────────────────────────

  private scheduleCompaction() {
    if (!this.options.canWrite || this.closed || this.compactTimer || this.options.serverCompacts) return
    if (this.uncompactedUpdates < COMPACT_AFTER_UPDATES && this.uncompactedBytes < COMPACT_AFTER_BYTES) return
    this.compactTimer = setTimeout(() => {
      this.compactTimer = null
      void this.compact().catch(() => undefined)
    }, COMPACT_IDLE_MS)
    this.compactTimer.unref?.()
  }

  /**
   * Replaces the server's buffered updates with one encrypted snapshot. It first applies
   * everything the server holds, so the snapshot never claims more than this device has seen.
   */
  async compact(force = false) {
    if (!this.options.canWrite || (!force && !this.uncompactedUpdates)) return
    const response = await this.options.port.fetch(this.compactedTo)
    let upTo = this.compactedTo
    if (response.snapshot) { await this.applySealed(response.snapshot.d); upTo = Math.max(upTo, response.snapshot.q) }
    for (const item of response.updates) { await this.applySealed(item.d); upTo = Math.max(upTo, item.q) }
    this.lastSeq = Math.max(this.lastSeq, upTo)
    // Encoded and taken in one step: an edit made while the snapshot is in flight stays in the outbox.
    const state = Y.encodeStateAsUpdate(this.doc)
    const taken = this.outbox
    this.outbox = null
    if (taken) this.inFlight = this.inFlight ? Y.mergeUpdates([this.inFlight, taken]) : taken
    try {
      const sent = await this.options.port.send({ k: 's', d: await this.seal(state), upTo })
      this.compactedTo = sent.stale ? this.compactedTo : upTo
      this.uncompactedUpdates = 0
      this.uncompactedBytes = 0
    } catch (error) {
      if (taken) this.outbox = this.outbox ? Y.mergeUpdates([taken, this.outbox]) : taken
      throw error
    } finally {
      if (!this.sending) this.inFlight = null
    }
  }

  // ── Presence ────────────────────────────────────────────────────────────

  /** Local presence changed (cursor, pen, name). Sent at most every 80 ms, only the newest state. */
  private queuePresence(refresh = false) {
    if (!this.options.canWrite || this.closed || this.status === 'connecting') return
    void refresh
    this.presenceDirty = true
    if (this.presenceTimer || this.presenceInFlight) return
    const wait = Math.max(0, PRESENCE_MIN_GAP_MS - (Date.now() - this.lastPresenceAt))
    this.presenceTimer = setTimeout(() => { this.presenceTimer = null; void this.sendPresence() }, wait)
    this.presenceTimer.unref?.()
  }

  private async sendPresence(leave = false) {
    if (!this.presenceDirty && !leave) return
    this.presenceDirty = false
    this.presenceInFlight = true
    this.lastPresenceAt = Date.now()
    try {
      const message = { c: this.doc.clientID, s: leave ? null : this.awareness.getLocalState(), t: Date.now() }
      await this.options.port.send({ k: 'p', d: await this.seal(new TextEncoder().encode(JSON.stringify(message)), 'p') })
    } catch { /* presence is best effort */ } finally {
      this.presenceInFlight = false
      if (this.presenceDirty && !this.presenceTimer && !this.closed) this.queuePresence()
    }
  }

  private armExpiry() {
    if (this.expiryTimer) return
    this.expiryTimer = setInterval(() => {
      if (this.awareness.expire(Date.now()) === 0 && this.expiryTimer) {
        clearInterval(this.expiryTimer)
        this.expiryTimer = null
      }
    }, 10_000)
    this.expiryTimer.unref?.()
  }

  // ── Local cache ─────────────────────────────────────────────────────────

  private scheduleSave() {
    if (!this.options.store || this.saveTimer || this.closed) return
    this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.saveNow() }, SAVE_DEBOUNCE_MS)
    this.saveTimer.unref?.()
  }

  /** The last save of the document on this device worked. */
  saved = false

  /** Saves the document on this device now. Returns whether it is there. */
  async saveNow(): Promise<boolean> {
    const store = this.options.store
    if (!store || this.abandoned) return false
    // Unacknowledged edits are saved too: an in-flight send may still fail, and a reopen must resend them.
    const pending = this.inFlight && this.outbox ? Y.mergeUpdates([this.inFlight, this.outbox]) : this.inFlight ?? this.outbox
    this.saved = await store.save({ state: Y.encodeStateAsUpdate(this.doc), pending, seq: this.lastSeq }).then(() => true, () => false)
    return this.saved
  }

  // ── Closing ─────────────────────────────────────────────────────────────

  /** Leaves the note: tells the others, sends what is waiting, saves the cache. */
  async close() {
    if (this.closed) return
    if (this.opened && this.status !== 'offline' && !this.abandoned) {
      await this.sendPresence(true).catch(() => undefined)
      this.sending = false
      await this.flush().catch(() => undefined)
      if (this.uncompactedUpdates > 0 && this.options.canWrite && !this.options.serverCompacts) await this.compact().catch(() => undefined)
    }
    await this.saveNow()
    this.closed = true
    for (const timer of [this.retryTimer, this.compactTimer, this.saveTimer, this.presenceTimer]) if (timer) clearTimeout(timer)
    if (this.presenceRefresh) clearInterval(this.presenceRefresh)
    if (this.expiryTimer) clearInterval(this.expiryTimer)
    this.status = 'closed'
    for (const listener of [...this.statusListeners]) listener('closed')
    this.statusListeners.clear()
    this.docListeners.clear()
    this.awareness.clearRemote()
    this.doc.destroy()
    const closeListeners = [...this.closeListeners]
    this.closeListeners.clear()
    for (const listener of closeListeners) listener()
  }
}
