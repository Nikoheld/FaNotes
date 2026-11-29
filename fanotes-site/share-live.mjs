// Live co-editing for editable link shares (/api/v1/share/<id>, mode "edit").
//
// Every shared note is a Yjs document on the server: the text is a Y.Text named "text". Desktop
// clients hold the same document (fanotes/src/lib/collab/liveChannel.ts) and exchange Yjs updates
// through this module, so two people typing at once never overwrite each other: the CRDT merges
// both. A link share is not end-to-end encrypted (the record already holds the readable markdown),
// so the server can apply the updates itself. That is what keeps the share record, the browser
// page and older desktop versions (POST /edit) on the same text.
//
//   GET  /api/v1/share/<id>/live/poll?since=Q&p=P&f=CLIENT   long poll (25 s): updates and presence
//   GET  /api/v1/share/<id>/live/state?c=PATH&since=Q        catch up one note: snapshot or updates
//   POST /api/v1/share/<id>/live/send  { c, k, d, f }          an editor's update ('u') or presence ('p')
//   GET  /api/v1/share/<id>/watch?rev=R                        long poll for the browser page: the text
//
// Persistence, per share next to the record:
//   <id>.live.json   { v, lineage, seq, marker, notes: { path: base64 Yjs state } }   (compacted)
//   <id>.live.log    one JSON line per accepted update { q, c, d } and per materialization { m }
// An update is appended to the log before it is acknowledged, so an acknowledged edit survives a
// crash. The text is written into the share record ("materialized") shortly after the last update;
// the record keeps its schema (notes, revision, history of 4), so the existing viewer, the session
// poll and older clients keep working. `marker` is the record revision the documents last wrote:
// when the record moved past it (an older client's POST /edit), its text is merged into the document:
// three-way against the record's history entry for `marker` when there is one, so text typed after that
// revision stays. Every path that writes the record's notes (materialization, POST /edit with or without
// `liveText`) moves `marker` with it, for every note of the share (all documents are loaded first).
//
// An update is checked before it touches a document: only the root Y.Text "text" with plain strings is
// accepted, and near a cap (note length, or `stateBytes` for the encoded state of all notes of a share)
// the update is tried on a copy first. A refused update changes nothing: no document is unloaded and the
// pending materialization stays.
//
// A record without live state (every share made before this) is migrated on first use: each note's
// document is seeded from the record's text under a new random `lineage`. Clients key their local
// cache by the lineage, so a lost or reseeded state never merges with a cache of an older one.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as Y from './vendor/yjs.mjs'
import { mergeShareText, textEdits } from './share-edit.mjs'

const num = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const liveLimits = () => ({
  updateBytes: num('FANOTES_SHARE_LIVE_UPDATE_BYTES', 2 * 1024 * 1024),
  presenceBytes: num('FANOTES_SHARE_LIVE_PRESENCE_BYTES', 8 * 1024),
  stateBytes: num('FANOTES_SHARE_LIVE_STATE_BYTES', 8 * 1024 * 1024),
  noteChars: num('FANOTES_SHARE_LIVE_NOTE_CHARS', 500_000),
  bufferEntries: num('FANOTES_SHARE_LIVE_BUFFER_ENTRIES', 2000),
  bufferBytes: num('FANOTES_SHARE_LIVE_BUFFER_BYTES', 8 * 1024 * 1024),
  inlineBytes: num('FANOTES_SHARE_LIVE_INLINE_BYTES', 48 * 1024),
  waitMs: num('FANOTES_SHARE_LIVE_WAIT_MS', 25_000),
  coalesceMs: num('FANOTES_SHARE_LIVE_COALESCE_MS', 30),
  waitersPerShare: num('FANOTES_SHARE_LIVE_WAITERS', 64),
  materializeMs: num('FANOTES_SHARE_LIVE_MATERIALIZE_MS', 1500),
  materializeMaxMs: num('FANOTES_SHARE_LIVE_MATERIALIZE_MAX_MS', 5000),
  compactLines: num('FANOTES_SHARE_LIVE_COMPACT_LINES', 400),
  compactBytes: num('FANOTES_SHARE_LIVE_COMPACT_BYTES', 2 * 1024 * 1024),
  idleUnloadMs: num('FANOTES_SHARE_LIVE_IDLE_MS', 10 * 60_000),
})

const PRESENCE_MS = 30_000
const PRESENCE_RING = 200
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u
const CLIENT = /^[\w.-]{1,64}$/u
const REMOTE = 'share-live-remote'
const SERVER = 'share-live-server'
// Yjs content refs a link share's text may hold: deleted ranges and strings (y-codemirror inserts plain text).
const CONTENT_DELETED = 1
const CONTENT_STRING = 4
/** Room an update may need beyond its own size once it is merged (split items). */
const UPDATE_SLACK = 256

export class ShareLiveError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
  }
}

const fail = (status, message) => { throw new ShareLiveError(status, message) }

const fromBase64 = (value, maxBytes) => {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64.test(value)) fail(400, 'Ungültige Änderung.')
  if (Math.floor((value.length * 3) / 4) > maxBytes) fail(413, 'Die Änderung ist zu groß.')
  return new Uint8Array(Buffer.from(value, 'base64'))
}

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')

const base64Bytes = (value) => (typeof value === 'string' ? Math.floor((value.length * 3) / 4) : 0)

/**
 * Refuses an update that is not a link share's text: another root type, a nested type, map entries or any
 * content but strings. Returns how many characters it inserts at most (resent ones count too).
 */
const checkUpdate = (update) => {
  let decoded = null
  try { decoded = Y.decodeUpdate(update) } catch { fail(400, 'Ungültige Änderung.') }
  let inserted = 0
  for (const struct of decoded.structs) {
    const content = struct?.content
    // GC and skip ranges carry no content.
    if (!content) continue
    if ((struct.parent !== null && struct.parent !== 'text') || struct.parentSub !== null) fail(400, 'Ungültige Änderung.')
    const ref = typeof content.getRef === 'function' ? content.getRef() : -1
    if (ref === CONTENT_STRING) inserted += content.str.length
    else if (ref !== CONTENT_DELETED) fail(400, 'Ungültige Änderung.')
  }
  return inserted
}

const unref = (timer) => { timer?.unref?.(); return timer }

/**
 * One live state store. `root` is the share directory; `readRecord`/`writeRecord`/`withShareLock` are the
 * share API's own (one writer per share), so the record and the documents never race each other.
 */
export function createShareLive({ root, readRecord, writeRecord, withShareLock, now = () => Date.now() }) {
  /** @type {Map<string, any>} */
  const shares = new Map()
  const limits = liveLimits()
  const jsonPath = (id) => `${root}/${id}.live.json`
  const logPath = (id) => `${root}/${id}.live.log`

  const docText = (entry) => entry.doc.getText('text').toString()

  /** Loads the live state of a share (without its documents; those load per note). Caller holds the lock. */
  const load = async (id) => {
    const cached = shares.get(id)
    if (cached && !cached.unloaded) return cached
    let stored = null
    try { stored = JSON.parse(await fs.readFile(jsonPath(id), 'utf8')) } catch { stored = null }
    const state = {
      id,
      lineage: typeof stored?.lineage === 'string' && /^[a-f0-9]{16,32}$/u.test(stored.lineage) ? stored.lineage : '',
      seq: Number.isInteger(stored?.seq) ? stored.seq : 0,
      marker: Number.isInteger(stored?.marker) ? stored.marker : null,
      stored: stored && typeof stored.notes === 'object' && stored.notes ? stored.notes : {},
      pendingLog: new Map(),
      docs: new Map(),
      buffer: [],
      bufferBytes: 0,
      pseq: 0,
      presence: [],
      present: new Map(),
      waiters: new Set(),
      watchers: new Set(),
      logLines: 0,
      logBytes: 0,
      materializeTimer: null,
      materializeSince: 0,
      compactTimer: null,
      lastUse: now(),
      stopped: false,
      unloaded: false,
    }
    // The log holds what happened after the last compaction. A torn last line (a crash mid-append) is skipped.
    let log = ''
    try { log = await fs.readFile(logPath(id), 'utf8') } catch { log = '' }
    for (const line of log.split('\n')) {
      if (!line) continue
      let item = null
      try { item = JSON.parse(line) } catch { continue }
      state.logLines += 1
      state.logBytes += line.length + 1
      if (Number.isInteger(item?.m)) { state.marker = item.m; continue }
      if (typeof item?.c !== 'string' || typeof item?.d !== 'string') continue
      const list = state.pendingLog.get(item.c) ?? []
      list.push(item.d)
      state.pendingLog.set(item.c, list)
      if (Number.isInteger(item.q)) state.seq = Math.max(state.seq, item.q)
    }
    shares.set(id, state)
    if (!state.lineage) {
      // A new live state: its lineage is written at once, so a restart keeps the clients' caches valid.
      state.lineage = randomBytes(12).toString('hex')
      await compactNow(state)
    }
    return state
  }

  /** The live state of a share that has one (in memory or on disk), with the document of every note loaded. Caller holds the lock. */
  const loadAll = async (id, record) => {
    const cached = shares.get(id)
    if (!cached || cached.unloaded) {
      try { await fs.access(jsonPath(id)) } catch { try { await fs.access(logPath(id)) } catch { return null } }
    }
    const state = await load(id)
    for (const path of notePaths(record)) await docFor(state, record, path)
    return state
  }

  const notePaths = (record) => (Array.isArray(record?.notes) ? record.notes.map((note) => note?.path).filter((path) => typeof path === 'string') : [])

  /** The document of one note: stored state plus the log, or a new one seeded from the record. Caller holds the lock. */
  const docFor = async (state, record, path) => {
    const existing = state.docs.get(path)
    if (existing) return existing
    const note = Array.isArray(record?.notes) ? record.notes.find((item) => item?.path === path) : null
    if (!note) fail(404, 'Diese Notiz ist nicht in der Freigabe.')
    const doc = new Y.Doc()
    const stored = state.stored[path]
    const logged = state.pendingLog.get(path) ?? []
    let seeded = false
    if (typeof stored === 'string' && stored) {
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(stored, 'base64')), REMOTE) } catch { /* a damaged state is reseeded below */ }
    }
    for (const data of logged) {
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(data, 'base64')), REMOTE) } catch { /* skip */ }
    }
    state.pendingLog.delete(path)
    const entry = { doc, path, bytes: 0 }
    if (Y.encodeStateVector(doc).length <= 1) {
      // First live use of this note (a share made before live editing): its text becomes the document.
      doc.getText('text').insert(0, String(note.content ?? ''))
      seeded = true
    } else if (state.marker !== null && Number.isInteger(record.revision) && record.revision !== state.marker) {
      // The record changed without the documents (an older desktop's POST /edit): bring its text in.
      reconcile(state, entry, recordTextSinceMarker(state, record, note, docText(entry)))
    }
    entry.bytes = Y.encodeStateAsUpdate(doc).length
    state.docs.set(path, entry)
    // Text acknowledged before a restart that the record does not hold yet: it is written there soon.
    if (!seeded && docText(entry) !== String(note.content ?? '')) scheduleMaterialize(state)
    if (seeded) {
      // The seed is the document's first history; it is on disk before any client sees it.
      if (state.marker === null) state.marker = Number.isInteger(record.revision) ? record.revision : 1
      await compactNow(state)
    }
    return entry
  }

  /**
   * The record's text of a note, for a document that last wrote revision `marker`. With that revision still in
   * the record's history the change since then is merged three-way, so text typed after it is kept; without
   * it the record's text is taken as it is (the record was replaced, e.g. shared anew).
   */
  const recordTextSinceMarker = (state, record, note, current) => {
    const text = String(note.content ?? '')
    const base = Array.isArray(record.history) ? record.history.find((item) => item?.revision === state.marker) : null
    const baseNote = Array.isArray(base?.notes) ? base.notes.find((item) => item?.path === note.path) : null
    if (!baseNote) return text
    return mergeShareText(String(baseNote.content ?? ''), current, text)
  }

  /** Applies `text` to the document as the smallest line edits, and tells the clients. Caller holds the lock. */
  const reconcile = (state, entry, text) => {
    const ytext = entry.doc.getText('text')
    const current = ytext.toString()
    if (current === text) return false
    const before = Y.encodeStateVector(entry.doc)
    const edits = textEdits(current, text)
    entry.doc.transact(() => {
      for (let index = edits.length - 1; index >= 0; index -= 1) {
        const edit = edits[index]
        if (edit.to > edit.from) ytext.delete(edit.from, edit.to - edit.from)
        if (edit.insert) ytext.insert(edit.from, edit.insert)
      }
    }, SERVER)
    const update = Y.encodeStateAsUpdate(entry.doc, before)
    entry.bytes += update.length
    state.reconciled = state.reconciled ?? []
    state.reconciled.push({ c: entry.path, update })
    return true
  }

  /** Server-made updates (reconciliation) are already in the document; they go to the log and the clients. */
  const flushReconciled = async (state) => {
    const list = state.reconciled ?? []
    state.reconciled = []
    for (const item of list) await publish(state, item.c, item.update, 'server')
  }

  const appendLog = async (state, item) => {
    const line = `${JSON.stringify(item)}\n`
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    await fs.appendFile(logPath(state.id), line, { encoding: 'utf8', mode: 0o600 })
    state.logLines += 1
    state.logBytes += line.length
  }

  /** Writes every document's state into the json file and empties the log. Caller holds the lock. */
  const compactNow = async (state) => {
    if (state.stopped) return
    const notes = { ...state.stored }
    for (const [path, entry] of state.docs) notes[path] = toBase64(Y.encodeStateAsUpdate(entry.doc))
    for (const [path, list] of state.pendingLog) {
      // A note whose document was never opened since the restart: fold its log into its stored state.
      const doc = new Y.Doc()
      if (typeof notes[path] === 'string') { try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(notes[path], 'base64'))) } catch { /* skip */ } }
      for (const data of list) { try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(data, 'base64'))) } catch { /* skip */ } }
      notes[path] = toBase64(Y.encodeStateAsUpdate(doc))
      doc.destroy()
    }
    state.pendingLog.clear()
    state.stored = notes
    const body = JSON.stringify({ v: 1, lineage: state.lineage, seq: state.seq, marker: state.marker, notes })
    const target = jsonPath(state.id)
    const temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    await fs.writeFile(temporary, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await fs.rename(temporary, target)
    await fs.writeFile(logPath(state.id), '', { encoding: 'utf8', mode: 0o600 })
    state.logLines = 0
    state.logBytes = 0
  }

  const scheduleCompaction = (state) => {
    if (state.compactTimer || state.stopped) return
    const soon = state.logLines >= limits.compactLines || state.logBytes >= limits.compactBytes
    state.compactTimer = unref(setTimeout(() => {
      state.compactTimer = null
      void withShareLock(state.id, () => (state.stopped ? undefined : compactNow(state))).catch(() => undefined)
    }, soon ? 50 : 8_000))
  }

  /** Writes the documents' text into the share record (revision + 1, history of 4). Caller holds the lock. */
  const materializeNow = async (state) => {
    if (state.materializeTimer) { clearTimeout(state.materializeTimer); state.materializeTimer = null }
    state.materializeSince = 0
    if (state.stopped || !state.docs.size) return null
    const record = await readRecord(state.id)
    if (!record || record.stopped || record.mode !== 'edit' || !Array.isArray(record.notes)) return record
    let changed = false
    const notes = record.notes.map((note) => {
      const entry = state.docs.get(note?.path)
      if (!entry) return note
      const text = docText(entry)
      if (text === note.content) return note
      changed = true
      return { ...note, content: text }
    })
    if (!changed) return record
    const revision = Number.isInteger(record.revision) ? record.revision : 1
    record.history = [...(Array.isArray(record.history) ? record.history : []), { revision, notes: record.notes }].slice(-4)
    record.revision = revision + 1
    record.notes = notes
    record.updatedAt = new Date(now()).toISOString()
    await writeRecord(state.id, record)
    state.marker = record.revision
    await appendLog(state, { m: record.revision })
    notifyWatchers(state)
    return record
  }

  const scheduleMaterialize = (state) => {
    if (state.stopped) return
    const at = now()
    if (!state.materializeSince) state.materializeSince = at
    if (state.materializeTimer) clearTimeout(state.materializeTimer)
    const wait = Math.max(0, Math.min(limits.materializeMs, state.materializeSince + limits.materializeMaxMs - at))
    state.materializeTimer = unref(setTimeout(() => {
      state.materializeTimer = null
      void withShareLock(state.id, () => materializeNow(state)).catch(() => undefined)
    }, wait))
  }

  // ── Waiting clients ─────────────────────────────────────────────────────

  const eventsFor = (state, since, pseq, clientId) => {
    const at = now()
    const updates = []
    for (const item of state.buffer) {
      if (item.q <= since || (clientId && item.f === clientId)) continue
      updates.push(item.big ? { c: item.c, k: 'u', q: item.q, f: item.f, big: true } : { c: item.c, k: 'u', q: item.q, f: item.f, d: item.d })
    }
    const presence = []
    for (const item of state.presence) {
      if (item.pq <= pseq || at - item.at > PRESENCE_MS || (clientId && item.f === clientId)) continue
      presence.push({ c: item.c, k: 'p', f: item.f, d: item.d })
    }
    const oldest = state.buffer.length ? state.buffer[0].q : state.seq + 1
    // The client missed updates the buffer no longer holds: it catches up per note with a snapshot.
    const reset = since < state.seq && since < oldest - 1
    return { updates, presence, reset }
  }

  const pollBody = (state, since, pseq, clientId) => {
    const { updates, presence, reset } = eventsFor(state, since, pseq, clientId)
    return {
      lineage: state.lineage,
      seq: state.seq,
      pseq: state.pseq,
      events: [...updates, ...presence],
      ...(reset ? { reset: true } : {}),
      people: presentNames(state),
    }
  }

  const notifyWaiters = (state) => {
    for (const waiter of [...state.waiters]) waiter.wake()
  }

  const notifyWatchers = (state) => {
    for (const watcher of [...state.watchers]) watcher.wake()
  }

  const presentNames = (state) => {
    const at = now()
    const names = []
    for (const [clientId, person] of state.present) {
      if (at - person.at > PRESENCE_MS) { state.present.delete(clientId); continue }
      if (!names.includes(person.name)) names.push(person.name)
    }
    return names
  }

  const wait = (state, set, ready, body, signal) => new Promise((resolve) => {
    if (set.size >= limits.waitersPerShare) {
      // Too many open polls on this share: answer now, the client asks again.
      resolve(body())
      return
    }
    let done = false
    let coalesce = null
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (coalesce) clearTimeout(coalesce)
      set.delete(waiter)
      resolve(body())
    }
    const waiter = {
      wake: () => {
        if (done || coalesce) return
        if (state.stopped) { finish(); return }
        // A burst of keystrokes and cursor moves goes out as one answer.
        coalesce = setTimeout(finish, limits.coalesceMs)
      },
    }
    const timer = unref(setTimeout(finish, limits.waitMs))
    set.add(waiter)
    signal?.addEventListener('abort', finish, { once: true })
    if (ready()) waiter.wake()
  })

  // ── Accepting updates ───────────────────────────────────────────────────

  /** Logs an update that is already in the note's document and buffers it for the polls. Caller holds the lock. */
  const publish = async (state, path, update, clientId) => {
    state.seq += 1
    const q = state.seq
    const data = toBase64(update)
    await appendLog(state, { q, c: path, d: data })
    const big = update.length > limits.inlineBytes
    state.buffer.push({ q, c: path, d: big ? '' : data, f: clientId, big })
    state.bufferBytes += big ? 0 : data.length
    while (state.buffer.length > limits.bufferEntries || state.bufferBytes > limits.bufferBytes) {
      const dropped = state.buffer.shift()
      state.bufferBytes -= dropped?.d?.length ?? 0
    }
    scheduleMaterialize(state)
    scheduleCompaction(state)
    notifyWaiters(state)
    notifyWatchers(state)
    return { q, seq: state.seq }
  }

  /** Forgets the in-memory state; the next use reads it back from disk (json plus log). */
  const unload = (state) => {
    for (const timer of [state.materializeTimer, state.compactTimer]) if (timer) clearTimeout(timer)
    for (const waiter of [...state.waiters, ...state.watchers]) waiter.wake()
    for (const entry of state.docs.values()) entry.doc.destroy()
    state.unloaded = true
    if (shares.get(state.id) === state) shares.delete(state.id)
  }

  /** The encoded size of a share's live state: loaded documents (as counted), stored states and logged updates of the others. */
  const shareBytes = (state) => {
    let total = 0
    for (const entry of state.docs.values()) total += entry.bytes
    for (const [path, value] of Object.entries(state.stored)) if (!state.docs.has(path)) total += base64Bytes(value)
    for (const [path, list] of state.pendingLog) if (!state.docs.has(path)) for (const data of list) total += base64Bytes(data)
    return total
  }

  /** Counts every loaded document exactly (accepted updates are counted by their size, an upper bound). */
  const exactShareBytes = (state) => {
    for (const entry of state.docs.values()) entry.bytes = Y.encodeStateAsUpdate(entry.doc).length
    return shareBytes(state)
  }

  /** Builds one note's document again from disk (stored state plus its logged updates), the others stay as they are. */
  const rebuildDoc = async (state, entry) => {
    let log = ''
    try { log = await fs.readFile(logPath(state.id), 'utf8') } catch { log = '' }
    const doc = new Y.Doc()
    const stored = state.stored[entry.path]
    if (typeof stored === 'string' && stored) {
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(stored, 'base64')), REMOTE) } catch { /* skip */ }
    }
    for (const line of log.split('\n')) {
      if (!line) continue
      let item = null
      try { item = JSON.parse(line) } catch { continue }
      if (item?.c !== entry.path || typeof item.d !== 'string') continue
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(item.d, 'base64')), REMOTE) } catch { /* skip */ }
    }
    entry.doc.destroy()
    entry.doc = doc
    entry.bytes = Y.encodeStateAsUpdate(doc).length
  }

  /**
   * Applies a client's update to the note's document, then logs and buffers it. Every accepted update is
   * logged, also one that looks like a resend: a delete-only update leaves the state vector unchanged. Yjs
   * applies duplicates idempotently. A refused update leaves everything as it was. Caller holds the lock.
   */
  const accept = async (state, path, update, clientId) => {
    const entry = state.docs.get(path)
    if (!entry) fail(404, 'Diese Notiz ist nicht in der Freigabe.')
    const inserted = checkUpdate(update)
    const length = entry.doc.getText('text').length
    let total = shareBytes(state)
    if (total + update.length + UPDATE_SLACK > limits.stateBytes) total = exactShareBytes(state)
    let measured = null
    if (length + inserted > limits.noteChars || total + update.length + UPDATE_SLACK > limits.stateBytes) {
      // Near a cap: the update is tried on a copy and its outcome measured. A note or share over its cap
      // may still shrink.
      const current = Y.encodeStateAsUpdate(entry.doc)
      const trial = new Y.Doc()
      try {
        Y.applyUpdate(trial, current)
        try { Y.applyUpdate(trial, update) } catch { fail(400, 'Ungültige Änderung.') }
        const after = trial.getText('text').length
        if (after > limits.noteChars && after > length) fail(413, 'Die Notiz ist zu lang.')
        const bytes = Y.encodeStateAsUpdate(trial).length
        if (total - entry.bytes + bytes > limits.stateBytes && bytes > current.length) fail(413, 'Die Freigabe ist zu groß.')
        measured = bytes
      } finally {
        trial.destroy()
      }
    }
    try {
      Y.applyUpdate(entry.doc, update, REMOTE)
    } catch {
      // The document may hold part of it now: this note is read back from disk, where the update never went.
      await rebuildDoc(state, entry)
      fail(400, 'Ungültige Änderung.')
    }
    entry.bytes = measured ?? entry.bytes + update.length
    return publish(state, path, update, clientId)
  }

  /** Validates a presence message: its name must be the editor's own. Returns whether the person left. */
  const readPresence = (bytes, name) => {
    let message = null
    try { message = JSON.parse(Buffer.from(bytes).toString('utf8')) } catch { fail(400, 'Ungültige Anwesenheit.') }
    if (!message || typeof message !== 'object' || typeof message.c !== 'number') fail(400, 'Ungültige Anwesenheit.')
    if (message.s === null || message.s === undefined) return { left: true }
    const user = message.s?.user
    if (!user || typeof user.name !== 'string' || user.name.trim() !== name) fail(403, 'Diese Freigabe kann nicht bearbeitet werden.')
    return { left: false }
  }

  // ── Public operations (each takes the share lock itself) ───────────────

  const usable = (record) => {
    if (!record) fail(404, 'Nicht gefunden.')
    if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
    if (record.mode !== 'edit') fail(409, 'Diese Freigabe kann nicht bearbeitet werden.')
    return record
  }

  const touch = (state) => { state.lastUse = now() }

  return {
    /** Long poll for desktop clients. */
    async poll(id, { since, pseq, clientId, signal }) {
      const state = await withShareLock(id, async () => {
        usable(await readRecord(id))
        return load(id)
      })
      touch(state)
      if (since > state.seq || pseq > state.pseq) {
        // The client counts from another server life (a restart): start over.
        return { ...pollBody(state, 0, 0, clientId), reset: true }
      }
      const ready = () => {
        const { updates, presence, reset } = eventsFor(state, since, pseq, clientId)
        return updates.length > 0 || presence.length > 0 || reset || state.stopped
      }
      const body = await wait(state, state.waiters, ready, () => (state.stopped ? { stopped: true } : pollBody(state, since, pseq, clientId)), signal)
      return body
    },

    /** Catch-up for one note: the whole document when the buffer no longer reaches back to `since`. */
    async state(id, { path, since }) {
      return withShareLock(id, async () => {
        const record = usable(await readRecord(id))
        const state = await load(id)
        touch(state)
        const entry = await docFor(state, record, path)
        await flushReconciled(state)
        const oldest = state.buffer.length ? state.buffer[0].q : state.seq + 1
        const covered = since > 0 && since <= state.seq && since >= oldest - 1
        if (covered) {
          const updates = state.buffer
            .filter((item) => item.c === path && item.q > since)
            .map((item) => ({ q: item.q, d: item.big ? '' : item.d }))
          if (updates.every((item) => item.d)) return { lineage: state.lineage, seq: state.seq, snapshot: null, updates }
        }
        return {
          lineage: state.lineage,
          seq: state.seq,
          snapshot: { q: state.seq, d: toBase64(Y.encodeStateAsUpdate(entry.doc)) },
          updates: [],
        }
      })
    },

    /** An editor's message. `editor` is the authenticated editor ({ name }). */
    async send(id, { path, kind, data, clientId, editor }) {
      if (!CLIENT.test(String(clientId ?? ''))) fail(400, 'Ungültige Änderung.')
      return withShareLock(id, async () => {
        const record = usable(await readRecord(id))
        if (!notePaths(record).includes(path)) fail(404, 'Diese Notiz ist nicht in der Freigabe.')
        const state = await load(id)
        touch(state)
        if (kind === 'u') {
          const update = fromBase64(data, limits.updateBytes)
          await docFor(state, record, path)
          await flushReconciled(state)
          return accept(state, path, update, clientId)
        }
        if (kind === 'p') {
          const bytes = fromBase64(data, limits.presenceBytes)
          const { left } = readPresence(bytes, editor.name)
          state.pseq += 1
          const at = now()
          state.presence.push({ pq: state.pseq, c: path, d: data, f: clientId, at })
          while (state.presence.length > PRESENCE_RING || (state.presence.length && at - state.presence[0].at > PRESENCE_MS)) state.presence.shift()
          if (left) state.present.delete(clientId)
          else state.present.set(clientId, { name: editor.name, at, c: path })
          notifyWaiters(state)
          notifyWatchers(state)
          return { pseq: state.pseq }
        }
        // The server compacts its own state; a client snapshot is acknowledged and dropped.
        if (kind === 's') return { stale: false, seq: state.seq }
        // The server always holds the document (seeded from the record), so nobody starts one.
        if (kind === 'i') fail(409, 'Die Notiz hat schon einen Stand.')
        fail(400, 'Ungültige Änderung.')
      })
    },

    /** Long poll for the browser page: answers when the text or the people changed. `rev` is opaque: any difference answers at once. */
    async watch(id, { rev, signal }) {
      const current = () => withShareLock(id, async () => {
        const record = await readRecord(id)
        if (!record) fail(404, 'Nicht gefunden.')
        if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
        if (record.mode !== 'edit') fail(400, 'Diese Freigabe wird nicht gemeinsam bearbeitet.')
        const state = await load(id)
        touch(state)
        return { record, state }
      })
      // Record revision plus live sequence: both only grow, so the sum changes with every edit.
      const bodyOf = ({ record, state }) => ({
        revision: (Number.isInteger(record.revision) ? record.revision : 1) + state.seq,
        notes: (Array.isArray(record.notes) ? record.notes : []).map((note) => {
          const entry = state.docs.get(note?.path)
          return { path: note.path, title: note.title ?? '', content: entry ? docText(entry) : note.content }
        }),
        present: presentNames(state),
      })
      const first = bodyOf(await current())
      if (first.revision !== rev) return first
      const state = shares.get(id)
      if (!state) return first
      const people = first.present.join('\n')
      await wait(state, state.watchers, () => state.stopped || presentNames(state).join('\n') !== people, () => null, signal)
      if (state.stopped) fail(410, 'Diese Freigabe wurde beendet.')
      const next = bodyOf(await current())
      if (next.revision === rev && next.present.join('\n') === people) return { revision: rev, unchanged: true, present: next.present }
      return next
    },

    /** Before a POST /edit merges into the record: put the live text of every note into the record first. Caller holds the lock. */
    async beforeRecordEdit(id) {
      const record = await readRecord(id)
      if (!record || record.stopped || record.mode !== 'edit') return
      const state = await loadAll(id, record)
      if (!state) return
      await flushReconciled(state)
      await materializeNow(state)
    },

    /**
     * After a POST /edit wrote the record (an older client's text, or a live client's ink with `liveText`): its
     * text goes into the documents of every note and the marker follows the record. Caller holds the lock.
     */
    async afterRecordEdit(id, record) {
      if (!record || record.stopped || record.mode !== 'edit') return
      const state = await loadAll(id, record)
      if (!state) return
      for (const note of Array.isArray(record.notes) ? record.notes : []) {
        const entry = state.docs.get(note?.path)
        if (entry) reconcile(state, entry, String(note.content ?? ''))
      }
      await flushReconciled(state)
      if (Number.isInteger(record.revision) && record.revision !== state.marker) {
        state.marker = record.revision
        await appendLog(state, { m: record.revision })
      }
    },

    /** The share was stopped: answer every waiting poll and delete the live state (the record keeps no notes either). Caller holds the lock. */
    async stop(id) {
      const state = shares.get(id)
      if (state) {
        state.stopped = true
        for (const timer of [state.materializeTimer, state.compactTimer]) if (timer) clearTimeout(timer)
        notifyWaiters(state)
        notifyWatchers(state)
        for (const entry of state.docs.values()) entry.doc.destroy()
        shares.delete(id)
      }
      await fs.rm(jsonPath(id), { force: true })
      await fs.rm(logPath(id), { force: true })
    },

    /** People in the note right now, for the session poll of older clients. */
    presentNames(id) {
      const state = shares.get(id)
      return state && !state.unloaded ? presentNames(state) : []
    },

    /** Writes pending text into the records (shutdown, tests). */
    async flushAll() {
      for (const state of [...shares.values()]) {
        await withShareLock(state.id, async () => {
          await materializeNow(state)
          await compactNow(state)
        })
      }
    },

    /** Frees shares nobody used for a while (their state stays on disk). */
    async sweep() {
      const at = now()
      for (const state of [...shares.values()]) {
        if (at - state.lastUse < limits.idleUnloadMs || state.waiters.size || state.watchers.size) continue
        await withShareLock(state.id, async () => {
          await materializeNow(state)
          await compactNow(state)
          unload(state)
        })
      }
    },

    /** Test hook: forget the in-memory state (as after a restart). */
    _forget() {
      for (const state of [...shares.values()]) unload(state)
    },
  }
}
