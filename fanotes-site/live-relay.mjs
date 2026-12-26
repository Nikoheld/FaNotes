// Live collaboration relay for shared notes. The server only relays and buffers
// ciphertext: every message is encrypted on the sending device with a key
// derived from the share key (which the server never sees), so the server
// cannot read or alter note text, ink or cursors. Per share there is one
// ordered sequence; messages belong to an opaque "channel" (one per note, named
// by an HMAC the client computes).
//
//   POST /shares/:id/live/:channel   { k, d, upTo? }   send (edit permission)
//   GET  /shares/:id/live/:channel?since=N              catch up (any accepted party)
//   SSE  event "live" on GET /events                    push to the parties
//
// Kinds:
//   u  update    buffered, ordered, pushed
//   p  presence  relayed to open streams only, never stored
//   i  init      first writer wins: stored as the channel snapshot, 409 when state exists
//   s  snapshot  compaction: replaces the buffered updates up to `upTo`
//
// A note with several collaborators is one "room": the owner picks a room id and a
// random room key, wraps the key under each accepted share's key (the server only sees
// the wrapped bytes) and registers the mapping on every share of the note. Everyone who
// holds an accepted share of the note posts and fetches through their own share URL, but
// the messages land in the one room, and pushes go to every member. Revoking a member
// means the owner rotates: a new room and key for the remaining shares, so the removed
// member neither receives nor can decrypt anything sent afterwards.
//
//   GET /shares/:id/live-room?channel=C   -> { room, wrap, gen } | { room: null }
//   GET /shares/:id/live-rooms            -> every mapping of this share
//   PUT /shares/:id/live-room             { channel, room, wrap }  first writer wins, the owner may overwrite
//
// A room belongs to the owner of the share it was first registered on. Only that owner puts it on another share, always
// on a share of their own; a recipient only registers a room no other share has. A message for a room goes through a
// share that maps it, never through another one: the apps match pushed messages by room id alone.
//
// The merged text itself is persisted by the clients through the normal share
// file path (see user-shares.mjs), so the note also works for people who are not
// online at the same time. This buffer only has to bridge short gaps and let a
// joining client rebuild the live state, so it is bounded.
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { diskHasRoom } from './disk-guard.mjs'

const CHANNEL = /^[a-f0-9]{32}$/u
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u
const KINDS = new Set(['u', 'p', 'i', 's'])
const num = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}
const limits = () => ({
  update: num('FANOTES_LIVE_MAX_UPDATE_BYTES', 256 * 1024),
  presence: num('FANOTES_LIVE_MAX_PRESENCE_BYTES', 8 * 1024),
  snapshot: num('FANOTES_LIVE_MAX_SNAPSHOT_BYTES', 8 * 1024 * 1024),
  buffer: num('FANOTES_LIVE_MAX_BUFFER_BYTES', 16 * 1024 * 1024),
  updatesPerChannel: num('FANOTES_LIVE_MAX_UPDATES', 4000),
  channels: num('FANOTES_LIVE_MAX_CHANNELS', 32),
  /** Updates above this size are not inlined in the push event; the client fetches them. */
  inline: num('FANOTES_LIVE_INLINE_BYTES', 48 * 1024),
  updateRate: num('FANOTES_LIVE_UPDATES_PER_10S', 900),
  presenceRate: num('FANOTES_LIVE_PRESENCE_PER_10S', 300),
  // Bounds over channels: one share (or room), all live buffers of the shares an account owns (in memory and on
  // disk), and all buffers in memory together. A sender over the first two is asked to compact (snapshot).
  state: num('FANOTES_LIVE_MAX_STATE_BYTES', 32 * 1024 * 1024),
  account: num('FANOTES_LIVE_MAX_ACCOUNT_BYTES', 64 * 1024 * 1024),
  total: num('FANOTES_LIVE_MAX_TOTAL_BYTES', 256 * 1024 * 1024),
  /** A buffer nobody used for this long leaves memory (it stays on disk and is read again when needed). */
  idleMs: num('FANOTES_LIVE_IDLE_MS', 10 * 60_000),
})

/** @type {Map<string, { seq: number, channels: Map<string, { snap: {q:number,d:string}|null, updates: Array<{q:number,d:string}>, bytes: number }>, dirty: boolean, timer: any, dir: string }>} */
const shares = new Map()

// What the buffers hold: per state key (share id or room id) its owner account and bytes, the bytes per owner, and
// the bytes of the states in memory. States on disk that were not read since the start are counted from their file
// size (seeded once, see seedUsage).
const usage = new Map()
const ownerBytes = new Map()
let loadedBytes = 0
let seeded = ''

const setUsage = (key, owner, bytes) => {
  const previous = usage.get(key)
  if (previous) ownerBytes.set(previous.owner, Math.max(0, (ownerBytes.get(previous.owner) ?? 0) - previous.bytes))
  if (bytes > 0 && owner) {
    usage.set(key, { owner, bytes })
    ownerBytes.set(owner, (ownerBytes.get(owner) ?? 0) + bytes)
  } else {
    usage.delete(key)
  }
}

const stateBytes = (state) => {
  let total = 0
  for (const channel of state.channels.values()) total += channel.bytes
  return total
}

/** After a change of the state's channels: keep the counters in step. */
const recount = (key, state) => {
  const bytes = stateBytes(state)
  loadedBytes = Math.max(0, loadedBytes + bytes - (state.bytes ?? 0))
  state.bytes = bytes
  setUsage(key, state.owner, bytes)
}

const dropState = (key) => {
  const state = shares.get(key)
  if (!state) return
  if (state.timer) clearTimeout(state.timer)
  loadedBytes = Math.max(0, loadedBytes - (state.bytes ?? 0))
  shares.delete(key)
}

const evictIdle = (now = Date.now()) => {
  for (const [key, state] of shares) {
    if (state.timer || state.dirty || state.writing || now - (state.usedAt ?? 0) < limits().idleMs) continue
    dropState(key)
  }
}
const evictTimer = setInterval(() => evictIdle(), 60_000)
evictTimer.unref?.()

const approxBytes = (base64) => Math.floor((base64.length * 3) / 4)

const validData = (value, minBytes, maxBytes) => {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0 || !BASE64.test(value)) return false
  const bytes = approxBytes(value)
  return bytes >= minBytes && bytes <= maxBytes
}

const liveFile = (dir) => join(dir, 'live.json')

/** What the disk holds. No file is an empty state; a file that cannot be read is an error, never an empty state. */
const readStored = async (directory) => {
  const target = liveFile(directory)
  let text
  try {
    text = await fs.readFile(target, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    // Cut off by a power failure: it is kept beside the new one, and the devices still hold their documents.
    await fs.rename(target, `${target}.damaged-${Date.now()}`)
    console.warn('Live relay: a damaged buffer was set aside.')
    return null
  }
}

/** One read per state at a time: two requests that both read the file would each get their own copy, and one loses. */
const loading = new Map()

const stateFor = async (dir, shareId, owner = '') => {
  for (;;) {
    const state = shares.get(shareId)
    if (state && state.dir === dir) {
      state.usedAt = Date.now()
      if (owner && !state.owner) { state.owner = owner; setUsage(shareId, owner, state.bytes ?? 0) }
      return state
    }
    if (state) dropState(shareId)
    const running = loading.get(shareId)
    if (running && running.dir === dir) {
      await running.promise
      continue
    }
    const entry = { dir, promise: null }
    loading.set(shareId, entry)
    entry.promise = loadState(dir, shareId, owner, entry).finally(() => { if (loading.get(shareId) === entry) loading.delete(shareId) })
    await entry.promise
  }
}

const loadState = async (dir, shareId, owner, entry) => {
  const stored = await readStored(join(dir, shareId))
  // Forgotten (the share ended) while the file was read: what was read is not published.
  if (loading.get(shareId) !== entry) return
  const state = { seq: Number(stored?.seq) || 0, channels: new Map(), dirty: false, timer: null, writing: null, dir, owner, bytes: 0, usedAt: Date.now() }
  for (const [name, value] of Object.entries(stored?.channels ?? {})) {
    if (!CHANNEL.test(name) || !value || !Array.isArray(value.updates)) continue
    const bytes = value.updates.reduce((sum, item) => sum + approxBytes(item.d), 0) + (value.snap ? approxBytes(value.snap.d) : 0)
    state.channels.set(name, { snap: value.snap ?? null, updates: value.updates, bytes })
  }
  shares.set(shareId, state)
  recount(shareId, state)
}

/** Once per data directory: the live buffers on disk, counted for their owners by file size. */
const seedUsage = async (host) => {
  const marker = `${host.dir()}|${host.roomDir()}`
  if (seeded === marker) return
  seeded = marker
  const all = await host.allShares()
  for (const share of all) {
    if (usage.has(share.id) || shares.has(share.id)) continue
    const stat = await fs.stat(liveFile(join(host.dir(), share.id))).catch(() => null)
    if (stat?.isFile()) setUsage(share.id, share.ownerId, Math.floor((stat.size * 3) / 4))
  }
  const rooms = await fs.readdir(host.roomDir()).catch(() => [])
  for (const room of rooms) {
    if (!CHANNEL.test(room) || usage.has(room) || shares.has(room)) continue
    const owner = all.find((share) => roomMapping(share, room))?.ownerId
    const stat = await fs.stat(liveFile(join(host.roomDir(), room))).catch(() => null)
    if (owner && stat?.isFile()) setUsage(room, owner, Math.floor((stat.size * 3) / 4))
  }
}

const writeState = async (state, shareId) => {
  // Forgotten meanwhile (the share ended): its directory must not come back.
  if (!state.dirty || shares.get(shareId) !== state) return
  state.dirty = false
  const channels = {}
  for (const [name, channel] of state.channels) channels[name] = { snap: channel.snap, updates: channel.updates }
  const target = liveFile(join(state.dir, shareId))
  const temporary = `${target}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.mkdir(join(state.dir, shareId), { recursive: true, mode: 0o700 })
    await fs.writeFile(temporary, `${JSON.stringify({ seq: state.seq, channels })}\n`, { mode: 0o600 })
    await fs.rename(temporary, target)
  } catch {
    // The share may have been revoked in the meantime (directory removed).
    await fs.rm(temporary, { force: true }).catch(() => {})
  }
}

/** One write per state at a time, in order: an older copy never lands on a newer one. */
const queueWrite = (state, shareId) => {
  const run = (state.writing ?? Promise.resolve()).then(() => writeState(state, shareId)).finally(() => { if (state.writing === run) state.writing = null })
  state.writing = run
  return run
}

let stopping = false

const persist = (state, shareId) => {
  state.dirty = true
  recount(shareId, state)
  if (state.timer) return
  // The file is the whole state: a big one is written less often (750 ms, plus 100 ms per MiB, at most 10 s).
  const delay = stopping ? 0 : Math.min(10_000, 750 + Math.floor((state.bytes ?? 0) / (1024 * 1024)) * 100)
  state.timer = setTimeout(() => {
    state.timer = null
    void queueWrite(state, shareId)
  }, delay)
  state.timer.unref?.()
}

/** Shutdown: writes what was confirmed and is not on disk yet; from here on every change is written at once. */
export const flushLiveRelay = async () => {
  stopping = true
  await Promise.all([...shares].map(([key, state]) => {
    if (state.timer) { clearTimeout(state.timer); state.timer = null }
    return queueWrite(state, key)
  }))
}

/**
 * The share was revoked or deleted: drop everything buffered for it. The memory is empty at once; the promise ends when
 * the read and the write that were already under way are over, so only then may the caller remove the folder. Neither
 * takes a lock: waiting for them while holding one is safe.
 */
export const forgetLiveShare = async (shareId) => {
  const underWay = [loading.get(shareId)?.promise, shares.get(shareId)?.writing]
  loading.delete(shareId)
  dropState(shareId)
  setUsage(shareId, '', 0)
  await Promise.allSettled(underWay)
}

export const resetLiveForTests = () => {
  for (const state of shares.values()) if (state.timer) clearTimeout(state.timer)
  shares.clear()
  loading.clear()
  stopping = false
  usage.clear()
  ownerBytes.clear()
  loadedBytes = 0
  seeded = ''
}

/** Test hook: what the relay holds (bytes in memory, bytes per owner account). */
export const liveRelayUsage = (owner = '') => ({ loaded: loadedBytes, owner: ownerBytes.get(owner) ?? 0, states: shares.size })

/** Test hook: forget idle buffers now, as the timer does after FANOTES_LIVE_IDLE_MS. */
export const evictIdleLiveForTests = (now) => evictIdle(now)

const readBody = async (request, limit, fail) => {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) fail(413, 'Die Nachricht ist zu groß.')
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) fail(413, 'Die Nachricht ist zu groß.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const ROOM_ID = /^[a-f0-9]{32}$/u

const roomLock = (room) => `live:room:${room}`
export const shareLiveLock = (shareId) => `live:${shareId}`

const roomMapping = (share, channel) => {
  for (const mapping of Object.values(share.liveRooms ?? {})) if (mapping.room === channel) return mapping
  return null
}

/** A room this share does not map, but another one does, or that was withdrawn: nothing goes in or out through this share. */
const closedHere = async (host, share, channel) => {
  if (roomMapping(share, channel)) return false
  for (const other of await host.allShares()) {
    if (roomMapping(other, channel) || other.withdrawnLiveRooms?.includes(channel)) return true
  }
  return false
}

/**
 * Rooms registered before the server checked who may do that (their mappings have no `by`). Which mapping was the wrong one
 * cannot be told from the records, so nothing is guessed: a room that is on shares of two owners, or that gives one person
 * both a read-only and a writable way in, is withdrawn from every share. The apps then start a new room from the note's
 * text, as after a key change. The old buffer stays on disk. Returns the changed shares; the caller stores them.
 */
export const withdrawDoubtfulRooms = (list) => {
  const rooms = new Map()
  for (const share of list) {
    for (const mapping of Object.values(share.liveRooms ?? {})) {
      const users = rooms.get(mapping.room) ?? []
      users.push({ share, checked: Boolean(mapping.by) })
      rooms.set(mapping.room, users)
    }
  }
  const changed = new Set()
  for (const [room, users] of rooms) {
    if (users.length < 2 || users.every((user) => user.checked)) continue
    const owners = new Set(users.map(({ share }) => share.ownerId))
    const writers = new Set(users.filter(({ share }) => share.permission === 'edit').map(({ share }) => share.recipientId))
    if (owners.size < 2 && !users.some(({ share }) => share.permission !== 'edit' && writers.has(share.recipientId))) continue
    for (const { share } of users) {
      share.liveRooms = Object.fromEntries(Object.entries(share.liveRooms).filter(([, mapping]) => mapping.room !== room))
      share.withdrawnLiveRooms = [...new Set([...(share.withdrawnLiveRooms ?? []), room])]
      changed.add(share)
    }
  }
  return [...changed]
}

/** Accounts that currently belong to a room: owner and recipient of every accepted share that maps it. */
const roomAccounts = async (host, room) => {
  const accounts = new Set()
  for (const share of await host.allShares()) {
    if (share.status !== 'accepted') continue
    if (!roomMapping(share, room)) continue
    accounts.add(share.ownerId)
    if (share.recipientId) accounts.add(share.recipientId)
  }
  return [...accounts]
}

/** Where a message for `channel` goes: the room it maps to, or the share's own channel (two people). */
const targetFor = async (host, share, channel) => {
  if (roomMapping(share, channel)) {
    return { key: channel, dir: host.roomDir(), lock: roomLock(channel), accounts: await roomAccounts(host, channel) }
  }
  return { key: share.id, dir: host.dir(), lock: shareLiveLock(share.id), accounts: parties(share) }
}

const channelOf = (fail, raw) => {
  if (!CHANNEL.test(raw)) fail(404, 'Diesen Kanal gibt es nicht.')
  return raw
}

const parties = (share) => {
  const list = [share.ownerId]
  if (share.recipientId && share.status === 'accepted') list.push(share.recipientId)
  return list
}

/**
 * POST. `host` brings the share helpers of user-shares.mjs so this module does not import it.
 */
export const postLive = async ({ auth, deps, request, id, channel: rawChannel }, host) => {
  const { fail, rateLimit } = deps
  const channelName = channelOf(fail, rawChannel)
  const max = limits()
  // Cheap checks first: a flood is stopped before the body is read.
  const { share } = await host.authorize(deps, auth, id, true)
  const text = await readBody(request, Math.ceil((max.snapshot * 4) / 3) + 512, fail)
  let body
  try { body = JSON.parse(text) } catch { body = null }
  if (!body || typeof body !== 'object' || !KINDS.has(body.k)) fail(400, 'Die Nachricht ist ungültig.')
  const kind = body.k
  if (kind === 'p') rateLimit(`live:p:${auth.account.id}`, max.presenceRate, 10_000)
  else rateLimit(`live:u:${auth.account.id}`, max.updateRate, 10_000)
  const cap = kind === 'p' ? max.presence : (kind === 'u' ? max.update : max.snapshot)
  if (typeof body.d === 'string' && body.d.length > Math.ceil((cap * 4) / 3) + 4) fail(413, 'Die Nachricht ist zu groß.')
  if (!validData(body.d, 17, cap)) fail(400, 'Die Nachricht ist ungültig.')

  const from = auth.deviceId ?? ''
  if (await closedHere(host, share, channelName)) fail(404, 'Diesen Kanal gibt es nicht.')
  const target = await targetFor(host, share, channelName)
  if (kind === 'p') {
    const data = { id, c: channelName, k: 'p', d: body.d, f: from }
    let delivered = 0
    for (const account of target.accounts) delivered += host.pushToAccount(account, 'live', data)
    deps.sendJson(200, { ok: true, delivered })
    return
  }

  await seedUsage(host)
  const result = await host.withLock(target.lock, async () => {
    // Permission is checked again inside the lock: a revoke or a downgrade wins over a queued message.
    const current = await host.authorize(deps, auth, id, true)
    if (target.key !== id ? !roomMapping(current.share, channelName) : await closedHere(host, current.share, channelName)) fail(404, 'Diesen Kanal gibt es nicht.')
    const state = await stateFor(target.dir, target.key, current.share.ownerId)
    let channel = state.channels.get(channelName)
    if (!channel) {
      if (state.channels.size >= max.channels) fail(413, 'Diese Freigabe hat zu viele offene Notizen.')
      channel = { snap: null, updates: [], bytes: 0 }
      state.channels.set(channelName, channel)
    }
    const size = approxBytes(body.d)
    if (kind !== 's') {
      // Growth: within this share's and its owner's budgets (else the sender compacts), and within memory.
      if ((state.bytes ?? 0) + size > max.state || (ownerBytes.get(state.owner) ?? 0) + size > max.account) {
        return kind === 'i' ? { busy: true, seq: state.seq } : { full: true, seq: state.seq }
      }
      if (loadedBytes + size > max.total) return { busy: true, seq: state.seq }
      if (!await diskHasRoom(target.dir, size)) return { busy: true, seq: state.seq }
    }
    if (kind === 'i') {
      if (channel.snap || channel.updates.length) return { exists: true, seq: state.seq }
      state.seq += 1
      channel.snap = { q: state.seq, d: body.d }
      channel.bytes = size
      persist(state, target.key)
      return { share: current.share, q: state.seq, seq: state.seq }
    }
    if (kind === 's') {
      const upTo = Number(body.upTo)
      if (!Number.isInteger(upTo) || upTo < 0 || upTo > state.seq) fail(400, 'Die Nachricht ist ungültig.')
      if (channel.snap && upTo < channel.snap.q) return { share: current.share, q: channel.snap.q, seq: state.seq, stale: true }
      state.seq += 1
      channel.snap = { q: upTo, d: body.d }
      channel.updates = channel.updates.filter((item) => item.q > upTo)
      channel.bytes = size + channel.updates.reduce((sum, item) => sum + approxBytes(item.d), 0)
      persist(state, target.key)
      return { share: current.share, q: upTo, seq: state.seq, compacted: true }
    }
    if (channel.updates.length >= max.updatesPerChannel || channel.bytes + size > max.buffer) {
      // The sender must send a snapshot first; nothing is dropped silently.
      return { full: true, seq: state.seq }
    }
    state.seq += 1
    channel.updates.push({ q: state.seq, d: body.d })
    channel.bytes += size
    persist(state, target.key)
    return { share: current.share, q: state.seq, seq: state.seq }
  })
  if (result.exists) { deps.sendJson(409, { error: 'Für diese Notiz läuft bereits eine Sitzung.', exists: true, seq: result.seq }); return }
  if (result.full) { deps.sendJson(413, { error: 'Der Zwischenspeicher ist voll. Bitte zuerst verdichten.', compact: true, seq: result.seq }); return }
  if (result.busy) { deps.sendJson(503, { error: 'Der Server ist gerade ausgelastet. Bitte später erneut versuchen.', retryAfter: 30, seq: result.seq }); return }
  if (kind !== 's') {
    const inline = approxBytes(body.d) <= max.inline
    const data = { id, c: channelName, k: kind, q: result.q, f: from, ...(inline ? { d: body.d } : { big: true }) }
    for (const account of target.accounts) host.pushToAccount(account, 'live', data)
  } else if (!result.stale) {
    const data = { id, c: channelName, k: 's', q: result.q, f: from, big: true }
    for (const account of target.accounts) host.pushToAccount(account, 'live', data)
  }
  deps.sendJson(200, { ok: true, q: result.q, seq: result.seq, ...(result.stale ? { stale: true } : {}) })
}

export const getLive = async ({ auth, deps, id, channel: rawChannel, url }, host) => {
  const { fail, rateLimit } = deps
  const channelName = channelOf(fail, rawChannel)
  rateLimit(`live:get:${auth.account.id}`, 240, 60_000)
  const { share } = await host.authorize(deps, auth, id, false)
  if (await closedHere(host, share, channelName)) fail(404, 'Diesen Kanal gibt es nicht.')
  const target = await targetFor(host, share, channelName)
  const state = await stateFor(target.dir, target.key, share.ownerId)
  const channel = state.channels.get(channelName)
  const since = Math.max(0, Math.trunc(Number(url.searchParams.get('since') || 0)) || 0)
  if (!channel) {
    deps.sendJson(200, { seq: state.seq, snapshot: null, updates: [] })
    return
  }
  const snapshot = channel.snap && channel.snap.q >= since ? { q: channel.snap.q, d: channel.snap.d } : null
  deps.sendJson(200, {
    seq: state.seq,
    // The snapshot is only sent when the caller may be missing what it replaced.
    snapshot: snapshot && (since === 0 || since < channel.snap.q) ? snapshot : null,
    updates: channel.updates.filter((item) => item.q > since),
  })
}


// ── Rooms ───────────────────────────────────────────────────────────────────

const validWrap = (wrap) => wrap && typeof wrap === 'object' && validData(wrap.iv, 12, 16) && validData(wrap.data, 32, 256)

export const getLiveRoom = async ({ auth, deps, id, url }, host) => {
  deps.rateLimit(`live:room:${auth.account.id}`, 120, 60_000)
  const channel = url.searchParams.get('channel') ?? ''
  if (!CHANNEL.test(channel)) deps.fail(404, 'Diesen Kanal gibt es nicht.')
  const { share } = await host.authorize(deps, auth, id, false)
  const mapping = share.liveRooms?.[channel]
  deps.sendJson(200, mapping ? { room: mapping.room, wrap: mapping.wrap, gen: mapping.gen } : { room: null })
}

export const listLiveRooms = async ({ auth, deps, id }, host) => {
  deps.rateLimit(`live:room:${auth.account.id}`, 120, 60_000)
  const { share } = await host.authorize(deps, auth, id, false)
  deps.sendJson(200, { rooms: Object.entries(share.liveRooms ?? {}).map(([channel, mapping]) => ({ channel, room: mapping.room, wrap: mapping.wrap, gen: mapping.gen })) })
}

/**
 * Removes a room's buffer when no share maps it any more. Under the room's lock: a message being taken in is finished
 * first, and the next one finds no mapping. A caller may hold the 'index' lock, nobody waits for that one in here.
 */
export const sweepLiveRoom = async (host, room) => {
  if (!ROOM_ID.test(room)) return
  await host.withLock(roomLock(room), async () => {
    for (const share of await host.allShares()) if (roomMapping(share, room)) return
    await forgetLiveShare(room)
    await fs.rm(join(host.roomDir(), room), { recursive: true, force: true })
      .catch((error) => console.warn('Live rooms: the buffer of an ended room could not be removed:', error?.code ?? 'unknown'))
  })
}

export const putLiveRoom = async ({ auth, deps, id, request }, host) => {
  const { fail, rateLimit } = deps
  rateLimit(`live:room:put:${auth.account.id}`, 60, 60_000)
  const text = await readBody(request, 4096, fail)
  let body
  try { body = JSON.parse(text) } catch { body = null }
  if (!body || !CHANNEL.test(body.channel) || !ROOM_ID.test(body.room) || !validWrap(body.wrap)) fail(400, 'Die Raum-Angaben sind ungültig.')
  // The lock of all share records: whether another share has this room cannot change between the check and the save.
  const outcome = await host.withLock('index', async () => {
    const { share, isOwner } = await host.authorize(deps, auth, id, true)
    const existing = share.liveRooms?.[body.channel]
    if (existing && !isOwner) return { conflict: true }
    if (existing && existing.room === body.room && JSON.stringify(existing.wrap) === JSON.stringify({ iv: body.wrap.iv, data: body.wrap.data })) return { share, same: true }
    if (!existing && Object.keys(share.liveRooms ?? {}).length >= limits().channels) fail(413, 'Diese Freigabe hat zu viele offene Notizen.')
    // Who knows a room id knows it from a share they may only read, perhaps: it does not become theirs on another share.
    for (const other of await host.allShares()) {
      if (other.withdrawnLiveRooms?.includes(body.room)) fail(403, 'Dieser Raum gehört zu einer anderen Freigabe.')
      if (other.id !== id && roomMapping(other, body.room) && !(isOwner && other.ownerId === share.ownerId)) fail(403, 'Dieser Raum gehört zu einer anderen Freigabe.')
    }
    const before = share.liveRooms
    share.liveRooms = { ...(share.liveRooms ?? {}), [body.channel]: { room: body.room, wrap: { iv: body.wrap.iv, data: body.wrap.data }, gen: (existing?.gen ?? 0) + 1, by: isOwner ? 'owner' : 'recipient' } }
    try {
      await host.saveShare(share)
    } catch (error) {
      share.liveRooms = before
      throw error
    }
    return { share, previous: existing?.room }
  })
  if (outcome.conflict) { deps.sendJson(409, { error: 'Für diese Notiz gibt es schon einen Raum.', exists: true }); return }
  if (!outcome.same) {
    if (outcome.previous && outcome.previous !== body.room) await sweepLiveRoom(host, outcome.previous)
    const data = { id, c: body.channel, change: 'room', f: auth.deviceId ?? '' }
    for (const account of parties(outcome.share)) host.pushToAccount(account, 'live-room', data)
  }
  deps.sendJson(200, { ok: true })
}
