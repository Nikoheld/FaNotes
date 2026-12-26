// Live co-editing for editable link shares (fanotes.fasrv.ch/share/?id=…, "Gemeinsam"): which local notes
// belong to which share, the long poll that brings everyone's edits, and the merge of edits made while no
// live session ran (the app was closed, offline, or an older version that did not upload anything).
//
// Every bound note keeps a live session while the app runs, also when it is not open in the editor: a
// Yjs document (liveChannel.ts, unencrypted: the server of a link share holds the readable text anyway,
// see fanotes-site/share-live.mjs) that follows the share. Open in the editor, y-codemirror binds the
// editor to it and the editor's autosave writes the file. Not open, this module writes the file itself.
//
// `basis` is the text that was last both in the local file and acknowledged by the server. Local edits
// made without a session are the difference between the file and the basis; they are merged with what
// the others wrote meanwhile (three-way, line based: neither side's lines are dropped) and sent as live
// edits. A binding without a basis (a share made by a version that did not record one) keeps every
// line of both copies.
import { liveMayJoin } from '../noteInsert/liveGate'
import type { LiveChannel, LivePort, LiveSendBody } from './liveChannel'
import type { LiveNote } from './liveNotes'
import type { LiveNoteInfo, LiveOpenOutcome } from '../sync/userShares'
import { mergeShareText, mergeShareTextWithoutBase, textEdits } from '../sync/shareMerge.mjs'
import { notePrint } from '../sync/share'
import { againWhenReplaced, NoteInUseError } from '../lateNoteWrite'
import { isStaleNoteError } from '../tabSaveFlow'
import { isSourceAt, lookAtShareSource, movedSource, PAGE_KNOWN_MS, parseSharePause, parseShareSource, readShareSource, ShareIncompleteError, shareSourceLookup, type SharePause, type ShareSource } from '../sync/shareSource'
import { famdEncodingForSave, parseFamd, serializeFamd, stripFamdPayload } from '../famd'
import { coveringFrame, framesFit, pageAround, pageFrameOf, placeStroke, readSheetTag, type PageFrame } from '../../../electron/inkStrokeMatch.mjs'

type PageStroke = { points: Array<{ x: number; y: number }> } & Record<string, unknown>

/** A page for a file that has none yet: as large as the largest one the live strokes were written on. */
const widestPage = (doc: { getMap: (name: string) => { forEach: (visit: (entry: unknown) => void) => void } }) => {
  let widest: PageFrame | null = null
  doc.getMap('strokes').forEach((entry) => {
    const json = (entry as { get?: (key: string) => unknown }).get?.('j')
    let frame: PageFrame | null = null
    try { frame = typeof json === 'string' ? readSheetTag(JSON.parse(json)) : null } catch { /* not a stroke */ }
    if (frame) widest = widest ? (framesFit(widest, frame) ? coveringFrame(widest, frame) : widest) : frame
  })
  return widest as PageFrame | null
}

export type PublicShareRole = 'owner' | 'editor'

export type PublicShareBinding = {
  shareId: string
  /** The note's path inside the share. */
  sharePath: string
  /** The local note (vault-relative). */
  vaultPath: string
  role: PublicShareRole
  /** The name the others see. */
  name: string
  /** Editor token from POST /join. */
  token: string
  /** Text last both in the file and on the server; null when unknown. */
  basis: string | null
  /**
   * Loose ids of the strokes last both in the file and on the server (liveInk.ts looseIdOf): a stroke erased
   * while no session ran is in here but gone from the file, so it is erased in the share too.
   */
  inkBasis?: string[]
  stopped?: boolean
  /** Which note `vaultPath` was (shareSource.ts): another note of that name never joins the share. */
  source?: ShareSource
  /** Why the note does not follow the share right now. The share keeps its last version. */
  paused?: SharePause
}

/** The note is not there, or it is not certain to be the shared one: no session. (`unreadable` passes: it is only not sent.) */
const standsStill = (binding: PublicShareBinding) => binding.paused === 'missing' || binding.paused === 'other' || binding.paused === 'unchecked'

/** The handwriting page and text boxes of a note, as the host reads and writes them (not open in the editor). */
export type PublicSharePage = {
  /** Drawing document (strokes 0-1 of the page) or null when the note has no page yet. */
  drawing: Record<string, unknown> | null
  fields: Array<{ id: string; text: string } & Record<string, unknown>>
}

/**
 * Who joins a share. `viaAccount`: the name is the signed-in FaNotes account's username and the sync session proves
 * it. `account` + `ownerId`: a name claimed earlier with the device's profile secret. Neither: an unverified name.
 */
export type PublicShareIdentity = { name: string; account?: string; ownerId?: string; viaAccount?: boolean }

export type PublicShareHost = {
  vaultId(): Promise<string>
  readState(id: string): Promise<string | null>
  writeState(id: string, json: string | null): Promise<void>
  /** The note's file text, or null when it does not exist. */
  readFile(path: string): Promise<string | null>
  /** Writes `text` over the version `over`. When the file holds another one by now, it is refused (NOTE_STALE) and stays. */
  writeFile(path: string, text: string, over: string): Promise<void>
  /** The file was replaced at every try: the newer version stays, the others' text comes in with the file's next change. */
  onBusy?(error: Error): void
  /** Which note the tree shows under this path, for a new binding (share.ts chooseShareSource). */
  pickSource?(path: string): Promise<ShareSource | undefined>
  origin(): string
  fetch?: typeof fetch
  /** This module wrote the file (a note not open in the editor): open views reload it. */
  onWritten?(path: string): void
  /** The share was stopped by its owner. */
  onStopped?(binding: PublicShareBinding): void
  /**
   * Handwriting and text boxes of a note that is not open (null: the host cannot write this note's page on its
   * own, e.g. a PDF with blank side pages, whose page is split on save). Without these the page merges when opened.
   */
  readPage?(path: string): Promise<PublicSharePage | null>
  writePage?(path: string, page: { drawing?: Record<string, unknown>; fields?: PublicSharePage['fields'] }): Promise<void>
  /** The note is open in an editor right now (its board writes the page). */
  isOpen?(path: string): boolean
  /**
   * The verified FaNotes username, for joining again when the server refuses the stored token (a verified join of
   * the same name elsewhere withdrew tokens handed out before it). Null without a username.
   */
  identity?(): PublicShareIdentity | null
  /** The name claimed with the profile secret before the account owned the username (its bindings keep working). */
  legacyIdentity?(): PublicShareIdentity | null
  /** The signed-in account's session headers (the proof for `viaAccount`); null when signed out. */
  authHeaders?(): Record<string, string> | null
}

export class ShareNameTakenError extends Error {
  constructor() {
    super('Dieser Name wird in dieser Freigabe schon verwendet.')
    this.name = 'ShareNameTakenError'
  }
}

class ShareHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const SHARE_ID = /^[a-f0-9]{32}$/u
const POLL_RETRY_MIN_MS = 1_000
const POLL_RETRY_MAX_MS = 30_000
const OPEN_RETRY_MS = 15_000
const FILE_WRITE_MS = 300
const PAGE_WRITE_MS = 600
const BASIS_CHECK_MS = 1_500
const PERSIST_MS = 400
const REJOIN_MS = 60_000
const MERGE_ORIGIN = 'public-share-merge'

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/** Whether a binding is the note, or lies in the folder, `path` of the tree (`file`: that entry on disk, its archive). */
const isBindingAt = (binding: PublicShareBinding, path: string, file?: string) => (
  file === undefined ? binding.vaultPath === path || binding.vaultPath.startsWith(`${path}/`) : isSourceAt(binding.vaultPath, binding.source, path, file)
)

const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const randomId = () => {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return `d${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

const cleanName = (value: unknown) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80) : '')

const sanitizeBinding = (value: unknown): PublicShareBinding | null => {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const shareId = typeof raw.shareId === 'string' && SHARE_ID.test(raw.shareId) ? raw.shareId : ''
  const sharePath = typeof raw.sharePath === 'string' && raw.sharePath.length <= 512 ? raw.sharePath : ''
  const vaultPath = typeof raw.vaultPath === 'string' && raw.vaultPath.length <= 1024 ? raw.vaultPath : ''
  const name = cleanName(raw.name)
  const token = typeof raw.token === 'string' && /^[A-Za-z0-9_-]{32,64}$/u.test(raw.token) ? raw.token : ''
  if (!shareId || !sharePath || !vaultPath || !name || !token) return null
  const source = parseShareSource(raw.source)
  const paused = parseSharePause(raw.paused)
  return {
    shareId,
    sharePath,
    vaultPath,
    role: raw.role === 'owner' ? 'owner' : 'editor',
    name,
    token,
    basis: typeof raw.basis === 'string' ? raw.basis : null,
    ...(Array.isArray(raw.inkBasis) ? { inkBasis: raw.inkBasis.filter((id): id is string => typeof id === 'string' && id.length <= 48).slice(0, 40_000) } : {}),
    ...(raw.stopped === true ? { stopped: true } : {}),
    ...(source ? { source } : {}),
    ...(paused ? { paused } : {}),
  }
}

/**
 * Visible markdown of a note file: the FaMD payload (page statistics, embedded ink) is local, not shared.
 * A plain note comes back exactly as it is (stripFamdPayload also trims the end, which would make every
 * comparison with the live text fail).
 */
const visibleText = (file: string) => {
  const stripped = stripFamdPayload(file)
  return stripped === file.trimEnd() ? file : stripped
}

/** Equal apart from trailing blank lines (the editor drops them on load). */
const sameText = (left: string, right: string) => left === right || left.trimEnd() === right.trimEnd()

/** The file with its visible text replaced and its FaMD payload kept. */
const withVisibleText = (file: string, text: string) => {
  const parsed = parseFamd(file)
  return parsed.payload ? serializeFamd(text, parsed.payload, famdEncodingForSave(file)) : text
}

/**
 * The text both sides end up with. `basis` null: no known common ancestor (keep all lines of both; a joined
 * copy starts as the share's text, so there the share wins).
 */
export const mergeLocalIntoShare = (input: { remote: string; local: string; basis: string | null; role: PublicShareRole }) => {
  const { remote, local, basis, role } = input
  if (local === remote) return remote
  if (basis === null) return role === 'owner' ? mergeShareTextWithoutBase(remote, local) : remote
  if (local === basis) return remote
  if (remote === basis) return local
  return mergeShareText(basis, remote, local)
}

type Session = {
  binding: PublicShareBinding
  note: LiveNote | null
  opening: Promise<void> | null
  attached: number
  /** The live note the editor attachments count for: a note that closed and opened again starts from zero. */
  attachedNote: LiveNote | null
  /** The visible text this module last wrote into the file (to tell its own writes from others'). */
  lastWritten: string | null
  fileTimer: ReturnType<typeof setTimeout> | null
  basisTimer: ReturnType<typeof setTimeout> | null
  retryTimer: ReturnType<typeof setTimeout> | null
  closed: boolean
  /** The server keeps this note's handwriting and text boxes live (share-live.mjs answers `ink: 1`). */
  inkLive: boolean
  pageTimer: ReturnType<typeof setTimeout> | null
  pageWriting: Promise<void> | null
  pageAgain: boolean
}

type Pump = {
  shareId: string
  channels: Set<LiveChannel>
  since: number
  pseq: number
  running: boolean
  abort: AbortController | null
}

export class PublicShareLive {
  private host: PublicShareHost | null = null
  private stateId = ''
  /** The vault the bindings belong to; a note is only read for them while it is open. */
  private vaultId: string | null = null
  private bindings: PublicShareBinding[] = []
  private readonly sessions = new Map<string, Session>()
  private readonly pumps = new Map<string, Pump>()
  private readonly listeners = new Set<() => void>()
  private readonly waiters = new Map<string, Set<() => void>>()
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private loaded: Promise<void> = Promise.resolve()
  private version = 0
  private readonly rejoined = new Map<string, number>()
  /** This app run's id: the server leaves this client's own updates out of its polls. */
  readonly clientId = randomId()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getState = () => this.version

  private changed() {
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }

  /** Starts with the bindings stored for this vault. Call again after the vault changed. */
  attach(host: PublicShareHost) {
    this.detach()
    this.host = host
    this.loaded = this.load(host).catch((error) => { console.warn('[share-live] bindings could not be read', error) })
    return this.loaded
  }

  /** Closes every session (vault switch, quit). Pending edits go out first. */
  detach() {
    // A binding change still waiting to be stored goes out now, under this vault's id: once the host changes it
    // would be written under the next vault's id (or the next vault's empty list under this one's).
    if (this.persistTimer) void this.persistNow()
    for (const session of [...this.sessions.values()]) void this.closeSession(session)
    for (const pump of this.pumps.values()) pump.abort?.abort()
    this.pumps.clear()
    this.bindings = []
    this.host = null
    this.stateId = ''
    this.vaultId = null
  }

  ready() { return this.loaded }

  private async load(host: PublicShareHost) {
    // The state id is set only once this vault's list is read: until then nothing is stored.
    const vaultId = await host.vaultId()
    const stateId = await sha256Hex(`public-share-live:${vaultId}`)
    const raw = await host.readState(stateId)
    let list: unknown[] = []
    try { list = raw ? (JSON.parse(raw) as { bindings?: unknown[] }).bindings ?? [] : [] } catch { list = [] }
    if (this.host !== host) return
    this.stateId = stateId
    this.vaultId = vaultId
    this.bindings = list.flatMap((item) => { const binding = sanitizeBinding(item); return binding ? [binding] : [] })
    this.changed()
    for (const binding of this.bindings) if (!binding.stopped && !standsStill(binding)) this.ensureSession(binding)
    void this.recheck()
  }

  private persist() {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.persistNow()
    }, PERSIST_MS)
  }

  async persistNow() {
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = null }
    const host = this.host
    if (!host || !this.stateId) return
    // Host, id and list are taken now, before anything waits.
    await host.writeState(this.stateId, JSON.stringify({ v: 1, bindings: this.bindings })).catch(() => undefined)
  }

  // ── Bindings ────────────────────────────────────────────────────────────

  list(): readonly PublicShareBinding[] { return this.bindings }

  bindingFor(path: string) {
    return this.bindings.find((binding) => binding.vaultPath === path && !binding.stopped && !standsStill(binding)) ?? null
  }

  /** The bindings that follow their share now: not stopped, and their note is known to be the shared one. */
  following() { return this.bindings.filter((binding) => !binding.stopped && !standsStill(binding)) }

  /** Why the notes of this share stand still, for its line in the settings. */
  pausedFor(shareId: string): SharePause | null {
    return this.bindings.find((binding) => binding.shareId === shareId && !binding.stopped && binding.paused)?.paused ?? null
  }

  /** Whether the note at this path belongs to a share but is not certain to be the shared one. */
  isPaused(path: string) { return this.bindings.some((binding) => binding.vaultPath === path && !binding.stopped && standsStill(binding)) }

  isBound(path: string | null | undefined) { return Boolean(path && this.bindingFor(path)) }

  hasShare(shareId: string) { return this.bindings.some((binding) => binding.shareId === shareId && !binding.stopped) }

  /** The share note this vault note is (for useLiveNote). */
  liveInfoFor(path: string): LiveNoteInfo | null {
    const binding = this.bindingFor(path)
    if (!binding) return null
    return {
      shareId: binding.shareId,
      rel: binding.sharePath,
      canWrite: true,
      role: binding.role === 'owner' ? 'owner' : 'recipient',
      peer: '',
      username: binding.name,
      deviceId: this.clientId,
    }
  }

  private url(shareId: string, suffix = '') {
    const origin = (this.host?.origin() ?? 'https://fanotes.fasrv.ch').replace(/\/$/u, '')
    return `${origin}/api/v1/share/${shareId}${suffix}`
  }

  private async request(url: string, init: Omit<RequestInit, 'headers'> & { token?: string; signal?: AbortSignal; headers?: Record<string, string> } = {}) {
    const fetchImpl = this.host?.fetch ?? fetch
    const headers: Record<string, string> = { Accept: 'application/json', 'X-FaNotes-Share': '1', ...init.headers }
    if (init.body) headers['Content-Type'] = 'application/json'
    if (init.token) headers['X-FaNotes-Share-Token'] = init.token
    const response = await fetchImpl(url, { method: init.method ?? 'GET', headers, body: init.body, cache: 'no-store', signal: init.signal })
    const text = await response.text()
    let body: Record<string, unknown> | null = null
    try { body = text ? JSON.parse(text) as Record<string, unknown> : null } catch { body = null }
    if (!response.ok) {
      const error = new ShareHttpError(response.status, typeof body?.error === 'string' ? body.error : `Die Freigabe antwortete mit ${response.status}.`)
      if (response.status === 409 && body?.taken === true) throw Object.assign(new ShareNameTakenError(), { status: 409 })
      throw error
    }
    return body ?? {}
  }

  /** Joins a share as an editor and returns the editor token. A name somebody else holds on this share fails with ShareNameTakenError. */
  async join(shareId: string, identity: PublicShareIdentity, token = ''): Promise<{ token: string; editors: string[] }> {
    if (!SHARE_ID.test(shareId)) throw new Error('Ungültige Freigabe.')
    const name = cleanName(identity.name)
    if (!name) throw new Error('Der Name fehlt.')
    const auth = identity.viaAccount ? this.host?.authHeaders?.() ?? null : null
    if (identity.viaAccount && !auth) throw new Error('Bitte erneut anmelden.')
    const body = await this.request(this.url(shareId, '/join'), {
      method: 'POST',
      token,
      ...(auth ? { headers: auth } : {}),
      body: JSON.stringify({ name, ...(auth ? { viaAccount: true } : {}), ...(identity.account ? { account: identity.account } : {}), ...(identity.ownerId ? { ownerId: identity.ownerId } : {}), token: true }),
    })
    const issued = typeof body.token === 'string' ? body.token : ''
    if (!issued) throw new Error('Diese Freigabe unterstützt noch kein gemeinsames Bearbeiten.')
    const editors = Array.isArray(body.editors)
      ? body.editors.flatMap((entry) => { const value = cleanName((entry as { name?: unknown })?.name); return value ? [value] : [] })
      : []
    return { token: issued, editors }
  }

  /**
   * Binds a local note to a share note and starts its live session. Replaces an older binding of the same note. `picked`: the
   * person chose this note just now, so what the tree shows there is the one; otherwise it has to be found by the share's memory.
   */
  async bind(binding: PublicShareBinding, picked = true) {
    const host = this.host
    await this.loaded
    const source = binding.source ?? (picked ? await host?.pickSource?.(binding.vaultPath).catch(() => undefined) : undefined)
    if (source) binding = { ...binding, source }
    // The vault changed meanwhile: this binding was meant for the previous one.
    if (host && this.host !== host) return
    const clean = sanitizeBinding(binding)
    if (!clean) throw new Error('Ungültige Freigabe.')
    const previous = this.sessions.get(clean.vaultPath)
    if (previous) await this.closeSession(previous)
    // A share whose own note went missing keeps its binding: the note at its old path is another one.
    this.bindings = [...this.bindings.filter((item) => item.vaultPath !== clean.vaultPath || (standsStill(item) && item.shareId !== clean.shareId)), clean]
    this.changed()
    await this.persistNow()
    if (!clean.stopped && !standsStill(clean)) this.ensureSession(clean)
  }

  /** Stops following a share for this note (the note stays as it is). */
  async unbind(vaultPath: string) {
    const session = this.sessions.get(vaultPath)
    if (session) await this.closeSession(session)
    this.bindings = this.bindings.filter((binding) => binding.vaultPath !== vaultPath)
    this.changed()
    await this.persistNow()
  }

  /**
   * The note, or a folder of notes, went to the trash: its bindings end (a new note at the same path must not
   * follow the old share) and are returned, so an undo can restore them with restoreBindings. `file`: the entry on disk.
   */
  async unbindUnder(path: string, file?: string): Promise<PublicShareBinding[]> {
    await this.loaded
    const gone = this.bindings.filter((binding) => isBindingAt(binding, path, file))
    if (!gone.length) return []
    for (const binding of gone) {
      const session = this.sessions.get(binding.vaultPath)
      if (session) await this.closeSession(session)
    }
    this.bindings = this.bindings.filter((binding) => !gone.includes(binding))
    this.changed()
    await this.persistNow()
    return gone.map((binding) => ({ ...binding }))
  }

  /** The trashed notes came back (undo): their bindings return, unless the path was bound anew meanwhile. */
  async restoreBindings(list: readonly PublicShareBinding[]) {
    const host = this.host
    await this.loaded
    if (!host || this.host !== host) return
    for (const binding of list) {
      if (this.bindings.some((item) => item.vaultPath === binding.vaultPath)) continue
      if (binding.stopped) {
        const clean = sanitizeBinding(binding)
        if (clean) this.bindings = [...this.bindings, clean]
        continue
      }
      await this.bind(binding, false)
    }
    this.changed()
    await this.persistNow()
  }

  /** A bound note, or a folder holding bound notes, was renamed or moved in the vault. `file`: the entry on disk before that. */
  async renamed(from: string, to: string, file?: string) {
    if (from === to) return
    const moved = this.bindings.filter((item) => isBindingAt(item, from, file) && !((item.paused === 'other' || item.paused === 'unchecked') && !item.source?.archive && !item.source?.maybe))
    for (const binding of moved) {
      const session = this.sessions.get(binding.vaultPath)
      if (session) await this.closeSession(session)
      this.bindings = this.bindings.filter((item) => item !== binding)
      const moved = file === undefined ? { path: `${to}${binding.vaultPath.slice(from.length)}`, source: binding.source } : movedSource(binding.vaultPath, binding.source, { from, file, to })
      await this.bind({ ...binding, vaultPath: moved.path, source: moved.source, paused: undefined }, false)
    }
  }

  // ── Which note it is ────────────────────────────────────────────────────

  private async pause(binding: PublicShareBinding, why: SharePause, source: ShareSource | undefined) {
    if (!this.bindings.includes(binding)) return
    if (binding.paused === why && JSON.stringify(binding.source) === JSON.stringify(source)) return
    binding.paused = why
    binding.source = source
    this.persist()
    const session = this.sessions.get(binding.vaultPath)
    if (standsStill(binding) && session?.binding === binding) await this.closeSession(session)
    this.changed()
  }

  /** Prints of the pages the server gave: any version of a share's page is one its note had, so asking again can wait. */
  private readonly pages = new Map<string, { at: number; print: string }>()

  /**
   * The fingerprints that prove the note at `path` (proveShareSource): its text and handwriting against what was last both in the
   * file and on the server. Only a binding that never knew that has to ask the server.
   */
  private proof(binding: PublicShareBinding, path: () => string) {
    const strokes = binding.inkBasis ?? []
    return {
      mine: async () => {
        const host = this.host
        const file = await host?.readFile(path())
        if (!host || typeof file !== 'string') throw new Error('The note cannot be read.')
        const { looseIdOf } = await import('./liveInk')
        const drawn = host.readPage ? (await host.readPage(path()))?.drawing?.strokes : undefined
        const here = Array.isArray(drawn) ? drawn as Array<Parameters<typeof looseIdOf>[0]> : []
        return [await notePrint({ text: visibleText(file), strokes: here.map((stroke) => looseIdOf(stroke)) })]
      },
      page: async () => {
        if (binding.basis !== null) return [await notePrint({ text: binding.basis, strokes })]
        const key = `${binding.shareId}\n${binding.sharePath}`
        const known = this.pages.get(key)
        if (known && Date.now() - known.at < PAGE_KNOWN_MS) return [known.print]
        const page = await this.request(this.url(binding.shareId))
        if (!Array.isArray(page.notes)) throw new Error('The page of the share could not be read.')
        const note = (page.notes as Array<{ path?: unknown; content?: unknown }>).find((item) => item?.path === binding.sharePath)
        const print = typeof note?.content === 'string' ? await notePrint({ text: visibleText(note.content), strokes }) : ''
        this.pages.set(key, { at: Date.now(), print })
        return [print]
      },
    }
  }

  /** Shares whose note's text can be read but not its handwriting: the text goes on, the page is left alone, the settings say so. */
  private readonly unreadPages = new Set<string>()

  /**
   * Reads the bound note for the share, before anything of it is sent and before anything is written into it. Null: it is not
   * certain to be that note (the binding stands still then), it cannot be read now, or it moved and its session starts anew.
   */
  private async readBound<T>(binding: PublicShareBinding, read: (path: string) => Promise<T | null>): Promise<T | null> {
    if (!shareSourceLookup()) return read(binding.vaultPath)
    let path = binding.vaultPath
    const outcome = await readShareSource({
      path,
      known: binding.source,
      vaultId: this.vaultId,
      read: async (readPath) => {
        path = readPath
        const value = await read(readPath)
        if (value === null) throw new Error('The note cannot be read.')
        return value
      },
      proof: this.proof(binding, () => path),
    })
    if (!this.bindings.includes(binding)) return null
    if (!outcome.ok) {
      if ('source' in outcome && outcome.why !== 'wait') await this.pause(binding, outcome.why, outcome.source)
      return null
    }
    if (outcome.readPath !== binding.vaultPath && this.bindingFor(outcome.readPath)) return null
    const paused = this.unreadPages.has(binding.shareId) ? 'unreadable' as const : undefined
    if (binding.paused !== paused || JSON.stringify(binding.source) !== JSON.stringify(outcome.source)) {
      const shown = binding.paused !== paused
      binding.source = outcome.source
      if (paused) binding.paused = paused
      else delete binding.paused
      this.persist()
      if (shown) this.changed()
    }
    if (outcome.readPath === binding.vaultPath) return outcome.value
    // The converter gave the note another name: its session goes on there.
    const session = this.sessions.get(binding.vaultPath)
    if (session?.binding === binding) await this.closeSession(session)
    this.bindings = this.bindings.filter((item) => item !== binding)
    await this.bind({ ...binding, vaultPath: outcome.readPath }, false)
    return null
  }

  /**
   * Looks at the bound notes again (the tree changed, a note is about to be opened or reloaded): one that was replaced leaves
   * its share before its text can get there, one that is back follows it again.
   */
  async recheck(paths?: readonly string[]) {
    await this.loaded
    if (paths && !this.bindings.some((item) => paths.includes(item.vaultPath))) return
    if (!shareSourceLookup()) return
    for (const binding of this.bindings.filter((item) => !item.stopped && (!paths || paths.includes(item.vaultPath)))) {
      const verdict = await lookAtShareSource({ path: binding.vaultPath, known: binding.source, vaultId: this.vaultId })
      if (!verdict || !this.bindings.includes(binding)) continue
      if (verdict.go === 'stop') { await this.pause(binding, verdict.why, verdict.source); continue }
      const occupied = standsStill(binding) && this.bindingFor(verdict.readPath)
      if (occupied) continue
      if (verdict.go === 'send' && !binding.paused && verdict.readPath === binding.vaultPath) continue
      // Nothing joins the share while the server is asked.
      if (verdict.go === 'ask' && !standsStill(binding)) await this.pause(binding, 'unchecked', binding.source)
      const settled = this.readBound(binding, (path) => this.host?.readFile(path) ?? Promise.resolve(null)).then((read) => {
        if (read === null || this.bindingFor(binding.vaultPath) !== binding) return
        const session = this.ensureSession(binding)
        // Its handwriting may be readable again.
        if (this.unreadPages.has(binding.shareId) && session.inkLive) this.schedulePageWrite(session)
      }).catch(() => undefined)
      // Opening a note does not wait for that answer.
      if (!paths) await settled
    }
  }

  /**
   * Another note is about to be shown at this path: its shares stand still until `recheck` has found their own note there again.
   * Does not wait for the last edits of the old note to go out.
   */
  async leaveNote(path: string) {
    await this.loaded
    for (const binding of this.bindings.filter((item) => item.vaultPath === path && !item.stopped && !standsStill(item))) void this.pause(binding, 'unchecked', binding.source)
    this.changed()
  }

  // ── Sessions ────────────────────────────────────────────────────────────

  private ensureSession(binding: PublicShareBinding) {
    let session = this.sessions.get(binding.vaultPath)
    if (session && (session.note || session.opening)) return session
    if (!session) {
      session = { binding, note: null, opening: null, attached: 0, attachedNote: null, lastWritten: null, fileTimer: null, basisTimer: null, retryTimer: null, closed: false, inkLive: false, pageTimer: null, pageWriting: null, pageAgain: false }
      this.sessions.set(binding.vaultPath, session)
    }
    session.binding = binding
    const current = session
    current.opening = this.openSession(current).catch((error) => {
      console.warn('[share-live] session could not start', error instanceof Error ? error.message : error)
      this.retrySession(current)
    }).finally(() => { current.opening = null })
    return current
  }

  private retrySession(session: Session) {
    if (session.closed || session.retryTimer) return
    session.retryTimer = setTimeout(() => {
      session.retryTimer = null
      if (!session.closed && !session.note && this.bindingFor(session.binding.vaultPath) === session.binding) this.ensureSession(session.binding)
    }, OPEN_RETRY_MS)
  }

  private port(session: Session): LivePort {
    const { shareId, sharePath } = session.binding
    return {
      send: async (body: LiveSendBody) => {
        try {
          return await this.request(this.url(shareId, '/live/send'), {
            method: 'POST',
            token: session.binding.token,
            body: JSON.stringify({ c: sharePath, k: body.k, d: body.d, f: this.clientId, ...(body.upTo !== undefined ? { upTo: body.upTo } : {}) }),
          }) as { q?: number; seq?: number; stale?: boolean }
        } catch (error) {
          if (error instanceof ShareHttpError && error.status === 410) this.shareStopped(shareId)
          if (error instanceof ShareHttpError && error.status === 403) void this.rejoin(shareId)
          throw error
        }
      },
      fetch: async (since: number) => {
        const body = await this.request(this.url(shareId, `/live/state?c=${encodeURIComponent(sharePath)}&since=${Math.max(0, Math.floor(since))}`))
        // The poll starts where the first snapshot ends.
        const pump = this.pumpObject(shareId)
        if (pump.since === 0 && Number.isInteger(body.seq)) pump.since = body.seq as number
        if (body.ink === 1) session.inkLive = true
        return body as unknown as Awaited<ReturnType<LivePort['fetch']>>
      },
    }
  }

  private async openSession(session: Session) {
    await liveMayJoin(session.binding.vaultPath)
    const host = this.host
    if (!host || session.closed) return
    const [{ LiveChannel }, { LiveNote }, { liveUserFor }] = await Promise.all([
      import('./liveChannel'),
      import('./liveNotes'),
      import('./liveAwareness'),
    ])
    const binding = session.binding
    const channel = new LiveChannel({
      port: this.port(session),
      keys: null,
      channel: binding.sharePath,
      deviceId: this.clientId,
      canWrite: true,
      serverCompacts: true,
      openTimeoutMs: 6_000,
    })
    channel.awareness.setLocalState({ user: liveUserFor(binding.name), cursor: null, pen: null })
    const result = await channel.open('', false)
    if (!result.ok || session.closed) {
      await channel.close()
      if (!session.closed) this.retrySession(session)
      return
    }
    const info = this.liveInfoFor(binding.vaultPath)
    if (!info) { await channel.close(); return }
    const note = new LiveNote(info, channel)
    note.text = result.text
    note.inkLive = session.inkLive
    session.note = note
    const pump = this.pumpObject(binding.shareId)
    pump.channels.add(channel)
    this.pumpFor(binding.shareId)
    // Updates delivered to the other notes of this share before this one was in the poll.
    void channel.catchUp()
    channel.doc.on('update', () => this.scheduleBasisCheck(session))
    channel.onRemote(() => {
      if (session.attached) return
      this.scheduleFileWrite(session)
      if (session.inkLive) this.schedulePageWrite(session)
    })
    note.onClosed(() => {
      pump.channels.delete(channel)
      if (session.note !== note) return
      session.note = null
      // The editor held this note; it attaches to the next one again (useLiveNote joins anew).
      session.attached = 0
      session.attachedNote = null
      this.changed()
      if (!session.closed) this.retrySession(session)
    })
    // Edits made while no session ran: the file against the basis.
    const file = await this.readBound(binding, (path) => host.readFile(path)).catch(() => null)
    if (session.closed) return
    if (file === null && shareSourceLookup()) {
      // Not readable or on the move right now (a missing or replaced note closed the session above): it starts again in a while.
      await note.close().catch(() => undefined)
      return
    }
    if (file === null) {
      // The local note is not there (deleted, moved outside FaNotes, or not readable right now): this run
      // leaves it alone. The binding stays, so a note that comes back follows the share on the next start.
      await this.closeSession(session)
      return
    }
    this.mergeLocal(session, visibleText(file))
    // The file may be edited before the write below: then that edit is merged, not written over.
    session.lastWritten = visibleText(file)
    if (!session.attached) await this.writeFile(session)
    // Handwriting and text boxes made while no session ran join the share; what others drew comes into the file.
    if (session.inkLive) await this.syncPage(session).catch((error) => console.warn('[share-live] page could not be merged', error instanceof Error ? error.message : error))
    this.changed()
    for (const wake of [...(this.waiters.get(binding.shareId) ?? [])]) wake()
  }

  /** Puts local text into the live document (three-way against `base`: the last text both sides are known to have had). */
  private mergeLocal(session: Session, local: string, base = session.binding.basis) {
    const note = session.note
    if (!note) return
    const ytext = note.ytext
    const remote = ytext.toString()
    // A share made by an older version may hold a FaMD payload in its text; it leaves the shared text here.
    const shared = visibleText(remote)
    if (sameText(local, shared) && shared === remote) return
    const merged = mergeLocalIntoShare({ remote: shared, local, basis: base, role: session.binding.role })
    if (merged === remote) return
    const edits = textEdits(remote, merged)
    note.channel.doc.transact(() => {
      for (let index = edits.length - 1; index >= 0; index -= 1) {
        const edit = edits[index]
        if (edit.to > edit.from) ytext.delete(edit.from, edit.to - edit.from)
        if (edit.insert) ytext.insert(edit.from, edit.insert)
      }
    }, MERGE_ORIGIN)
  }

  private scheduleFileWrite(session: Session) {
    if (session.fileTimer || session.closed) return
    session.fileTimer = setTimeout(() => {
      session.fileTimer = null
      if (!session.attached) void this.writeFile(session).catch(() => undefined)
    }, FILE_WRITE_MS)
  }

  /** Not open in the editor: the file follows the live text (and an edit made to the file meanwhile is merged first). */
  private async writeFile(session: Session) {
    try { await againWhenReplaced(() => this.writeFileOnce(session)) } catch (error) {
      if (!(error instanceof NoteInUseError)) throw error
      this.host?.onBusy?.(error)
    }
  }

  private async writeFileOnce(session: Session) {
    const host = this.host
    const note = session.note
    if (!host || !note || session.attached) return
    const path = session.binding.vaultPath
    const file = await this.readBound(session.binding, (target) => host.readFile(target))
    if (session.attached || session.closed || session.note !== note) return
    if (file === null) {
      // Not readable or on the move right now: what the others wrote meanwhile comes into the file later.
      if (shareSourceLookup() && !session.fileTimer) session.fileTimer = setTimeout(() => { session.fileTimer = null; if (!session.attached) void this.writeFile(session).catch(() => undefined) }, OPEN_RETRY_MS)
      return
    }
    let visible = visibleText(file)
    if (session.lastWritten !== null && !sameText(visible, session.lastWritten) && !sameText(visible, note.ytext.toString())) {
      // Somebody wrote the file since (sync from another device, an outside editor): merge that first, against the text the
      // file had before. The basis may be older, and what was deleted since would come back.
      this.mergeLocal(session, visible, session.lastWritten)
    }
    const text = note.ytext.toString()
    if (!sameText(visible, text)) {
      // Edited while the note was looked up: merged on the next round, not written over.
      if (shareSourceLookup() && await host.readFile(path) !== file) { this.scheduleFileWrite(session); return }
      try { await host.writeFile(path, withVisibleText(file, text), file) } catch (error) {
        // Replaced since it was read: the next try sees that the file is not this one any more and merges it.
        if (isStaleNoteError(error)) session.lastWritten = visible
        throw error
      }
      visible = text
      host.onWritten?.(path)
    }
    session.lastWritten = text
    this.advanceBasis(session, visible)
  }

  private schedulePageWrite(session: Session) {
    if (session.pageTimer || session.closed) return
    session.pageTimer = setTimeout(() => {
      session.pageTimer = null
      if (!session.attached) void this.syncPage(session).catch(() => undefined)
    }, PAGE_WRITE_MS)
  }

  /**
   * The note's page against the live document, without the editor: strokes erased locally while no session ran
   * (in the ink basis, gone from the file) are erased in the share, local strokes and boxes the share lacks join it,
   * and the file gets everything the share has. Strokes are matched by content (liveInk.ts), so nothing doubles.
   */
  private async syncPage(session: Session) {
    if (session.pageWriting) {
      // Something arrived while the page was being merged: merge again once that run is done.
      session.pageAgain = true
      return session.pageWriting
    }
    session.pageAgain = false
    const run = (async () => {
      const host = this.host
      const note = session.note
      if (!host?.readPage || !host.writePage || !note || session.closed) return
      const path = session.binding.vaultPath
      const { binding } = session
      const read = await this.readBound(binding, async (target) => {
        try {
          const page = await host.readPage!(target)
          // Handwriting that was there and is not found at all now is not synced yet or damaged; erased handwriting leaves its page.
          if (page && !page.drawing && binding.inkBasis?.length) throw new ShareIncompleteError('unreadable')
          this.unreadPages.delete(binding.shareId)
          return { page }
        } catch (error) {
          this.unreadPages.add(binding.shareId)
          throw error
        }
      })
      const page = read?.page
      if (!page || session.closed || session.note !== note) return
      const [{ LiveInk, looseIdOf }, { LiveFields }] = await Promise.all([import('./liveInk'), import('./liveFields')])
      const strokes = Array.isArray(page.drawing?.strokes) ? (page.drawing.strokes as PageStroke[]).filter((stroke) => stroke && Array.isArray(stroke.points)) : []
      const meta = note.channel.doc.getMap('meta')
      // The page of the file: its strokes are fractions of it, those of the document may have been written on another one.
      const sheet = page.drawing ? pageFrameOf(page.drawing) : widestPage(note.channel.doc)
      const ink = new LiveInk<PageStroke>(note.channel.doc, () => undefined, undefined, { frame: () => sheet, hints: () => note.pageHints() })
      const fields = new LiveFields(note.channel.doc, () => undefined)
      try {
        ink.eraseMissing(strokes, new Set(session.binding.inkBasis ?? []))
        const merged = ink.attach(strokes)
        const mergedFields = fields.attach(page.fields)
        // The page size the strokes are 0-1 of, for the share record and the browser (the board sets it when open).
        const width = Number(page.drawing?.sourceWidth)
        const height = Number(page.drawing?.sourceHeight)
        if (width > 0 && height > 0 && !note.channel.doc.getMap('meta').has('w')) note.setPage({ w: width, h: height })
        const open = host.isOpen?.(path) === true || session.attached > 0
        const sameStrokes = merged.length === strokes.length && merged.every((stroke, index) => stroke === strokes[index])
        // Strokes past the edge of this page: it becomes large enough for them. With sections the board does that when the note is opened.
        const wide = sheet && pageAround(sheet, merged)
        if (!open && page.drawing && wide !== sheet && Array.isArray(page.drawing.sections) && page.drawing.sections.length) return
        const placed = sheet && wide && wide !== sheet ? merged.map((stroke) => placeStroke(stroke, sheet, wide)) : merged
        const sameFields = JSON.stringify(mergedFields) === JSON.stringify(page.fields)
        if (!open && (!sameStrokes || !sameFields)) {
          const box = wide && (wide !== sheet || !page.drawing) ? { sourceWidth: wide.w, sourceHeight: wide.h, ...(wide.pdf ? {} : { sourceOriginX: wide.ox, sourceOriginY: wide.oy }) } : {}
          const drawing = page.drawing
            // The undo steps name strokes by their place in the list: they do not fit another one.
            ? { ...page.drawing, ...box, inkHistory: undefined, strokes: placed, updatedAt: new Date().toISOString() }
            : merged.length
              ? { schemaVersion: 1, title: 'Handschrift', sourceWidth: Number(meta.get('w')) || 900, sourceHeight: Number(meta.get('h')) || 1273, ...box, strokes: placed, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
              : undefined
          await host.writePage(path, { ...(!sameStrokes && drawing ? { drawing } : {}), ...(!sameFields ? { fields: mergedFields } : {}) })
          host.onWritten?.(path)
        }
        if (!open || sameStrokes) {
          session.binding.inkBasis = placed.map((stroke) => looseIdOf(stroke))
          this.persist()
        }
      } finally {
        ink.destroy()
        fields.destroy()
      }
    })()
    session.pageWriting = run
    try { await run } finally {
      session.pageWriting = null
      if (session.pageAgain && !session.closed) this.schedulePageWrite(session)
    }
  }

  /** Whether the server keeps this note's handwriting live (the board binds to the live document then). */
  inkLiveFor(path: string | null | undefined) {
    if (!path) return false
    const session = this.sessions.get(path)
    return Boolean(session?.inkLive && session.note)
  }

  private scheduleBasisCheck(session: Session) {
    if (session.basisTimer || session.closed) return
    session.basisTimer = setTimeout(() => {
      session.basisTimer = null
      void this.checkBasis(session).catch(() => undefined)
    }, BASIS_CHECK_MS)
  }

  private async checkBasis(session: Session) {
    const note = session.note
    if (!note || !this.host) return
    if (note.channel.hasUnsent) { this.scheduleBasisCheck(session); return }
    const file = await this.host.readFile(session.binding.vaultPath)
    if (file !== null) this.advanceBasis(session, visibleText(file))
  }

  /** The basis moves only to text that is in the file and acknowledged by the server. */
  private advanceBasis(session: Session, fileVisible: string) {
    const note = session.note
    if (!note || note.status !== 'live' || note.channel.hasUnsent) return
    if (!sameText(note.ytext.toString(), fileVisible) || session.binding.basis === fileVisible) return
    session.binding.basis = fileVisible
    this.persist()
  }

  private async closeSession(session: Session) {
    session.closed = true
    this.sessions.delete(session.binding.vaultPath)
    for (const timer of [session.fileTimer, session.basisTimer, session.retryTimer, session.pageTimer]) if (timer) clearTimeout(timer)
    const note = session.note
    session.note = null
    if (note) await note.close().catch(() => undefined)
    const pump = this.pumps.get(session.binding.shareId)
    if (pump && ![...this.sessions.values()].some((other) => other.binding.shareId === session.binding.shareId)) {
      pump.abort?.abort()
      this.pumps.delete(session.binding.shareId)
    }
  }

  // ── The poll ────────────────────────────────────────────────────────────

  private pumpObject(shareId: string) {
    let pump = this.pumps.get(shareId)
    if (!pump) {
      pump = { shareId, channels: new Set(), since: 0, pseq: 0, running: false, abort: null }
      this.pumps.set(shareId, pump)
    }
    return pump
  }

  private pumpFor(shareId: string) {
    const pump = this.pumpObject(shareId)
    if (!pump.running) void this.runPump(pump)
    return pump
  }

  private async runPump(pump: Pump) {
    pump.running = true
    let delay = POLL_RETRY_MIN_MS
    let offline = false
    try {
      while (this.pumps.get(pump.shareId) === pump && pump.channels.size) {
        const controller = new AbortController()
        pump.abort = controller
        try {
          const body = await this.request(this.url(pump.shareId, `/live/poll?since=${pump.since}&p=${pump.pseq}&f=${this.clientId}`), { signal: controller.signal })
          const events = Array.isArray(body.events) ? body.events as Array<{ c: string; k: string; q?: number; f?: string; d?: string; big?: boolean }> : []
          for (const event of events) for (const channel of [...pump.channels]) await channel.handlePush(event)
          if (body.reset === true) for (const channel of [...pump.channels]) void channel.catchUp(true)
          if (Number.isInteger(body.seq)) pump.since = body.seq as number
          if (Number.isInteger(body.pseq)) pump.pseq = body.pseq as number
          if (offline) {
            offline = false
            for (const channel of [...pump.channels]) void channel.resync()
          }
          delay = POLL_RETRY_MIN_MS
        } catch (error) {
          if (controller.signal.aborted) return
          if (error instanceof ShareHttpError && (error.status === 410 || error.status === 404)) {
            this.shareStopped(pump.shareId)
            return
          }
          offline = true
          await sleep(delay)
          delay = Math.min(POLL_RETRY_MAX_MS, delay * 2)
        }
      }
    } finally {
      pump.running = false
      pump.abort = null
    }
  }

  /**
   * The server refused this device's token (403): a verified join of the same username elsewhere withdrew the
   * tokens handed out before it. With the verified username the device joins again and keeps its bindings; the
   * channel's retry then sends the waiting edits. At most once a minute per share.
   */
  private async rejoin(shareId: string) {
    const bound = this.bindings.filter((binding) => binding.shareId === shareId && !binding.stopped)
    if (!bound.length) return
    // The binding's own name decides which proof applies: the account's username, or the older profile name.
    const identity = [this.host?.identity?.(), this.host?.legacyIdentity?.()]
      .find((candidate) => candidate && cleanName(candidate.name) === bound[0].name && (candidate.viaAccount || (candidate.account && candidate.ownerId))) ?? null
    const at = Date.now()
    if (!identity) return
    if (at - (this.rejoined.get(shareId) ?? 0) < REJOIN_MS) return
    this.rejoined.set(shareId, at)
    try {
      const { token } = await this.join(shareId, identity, bound[0].token)
      let changed = false
      for (const binding of this.bindings) {
        if (binding.shareId !== shareId || binding.token === token) continue
        binding.token = token
        changed = true
      }
      if (changed) this.persist()
    } catch (error) {
      console.warn('[share-live] could not join the share again', error instanceof Error ? error.message : error)
    }
  }

  private shareStopped(shareId: string) {
    let any = false
    for (const binding of this.bindings) {
      if (binding.shareId !== shareId || binding.stopped) continue
      binding.stopped = true
      any = true
      const session = this.sessions.get(binding.vaultPath)
      if (session) void this.closeSession(session)
      this.host?.onStopped?.(binding)
    }
    if (!any) return
    this.changed()
    void this.persistNow()
  }

  // ── The editor (useLiveNote) ───────────────────────────────────────────

  /** Calls `wake` when a session of the share opens. */
  waitForLive(shareId: string, wake: () => void) {
    const set = this.waiters.get(shareId) ?? new Set<() => void>()
    set.add(wake)
    this.waiters.set(shareId, set)
    return () => { set.delete(wake) }
  }

  /**
   * The live note for the editor. `read(path)` returns the text of exactly that note (null: not known, nothing is merged and the
   * join is given up). What the editor has beyond the basis is merged in. `signal` says the join was given up: nothing
   * is written then. The caller joins again.
   */
  async openLive(path: string, read: (path: string) => string | null, options: { text?: boolean; signal?: AbortSignal } = {}): Promise<LiveOpenOutcome> {
    await this.loaded
    const binding = this.bindingFor(path)
    if (!binding) return { note: null, reason: 'unavailable' }
    const gaveUp = () => Boolean(options.signal?.aborted) || this.bindingFor(path) !== binding
    const aborted: LiveOpenOutcome = { note: null, reason: 'aborted' }
    const session = this.ensureSession(binding)
    if (session.opening) await session.opening
    if (gaveUp()) return aborted
    if (!session.note) return { note: null, reason: 'offline' }
    // The editor's text joins only while the note is still the shared one.
    const file = await (shareSourceLookup() ? this.readBound(binding, (target) => this.host?.readFile(target) ?? Promise.resolve(null)) : this.host?.readFile(path) ?? Promise.resolve(null)).catch(() => null)
    if (shareSourceLookup() && file === null) return binding.paused === 'unreadable' ? { note: null, reason: 'offline' } : aborted
    if (gaveUp()) return aborted
    if (!session.note) return { note: null, reason: 'offline' }
    // A view without a text editor (a PDF note: its text is the .famd body with the text marks): the file stays
    // this module's, saves arrive through noteSaved, and the board binds the ink.
    if (options.text === false) { session.note.path = path; return { note: session.note } }
    // Read after everything that waited above: text typed until now is part of it.
    const localText = read(path)
    if (localText === null) return aborted
    this.mergeLocal(session, visibleText(localText))
    // The editor starts from the file as it is: what the sync writes later is compared with that. A file that differs (typing
    // not saved yet, or a version the editor has not seen) is not taken for known.
    if (file !== null && sameText(visibleText(file), visibleText(localText))) session.lastWritten = visibleText(file)
    session.note.openedWith = localText
    session.note.path = path
    // Attachments of a note that closed meanwhile were never released (release() matches the current note).
    if (session.attachedNote !== session.note) {
      session.attached = 0
      session.attachedNote = session.note
    }
    session.attached += 1
    if (session.fileTimer) { clearTimeout(session.fileTimer); session.fileTimer = null }
    return { note: session.note }
  }

  /** The editor let go of the note: this module writes the file again when others type. */
  release(note: LiveNote, options: { text?: boolean } = {}) {
    if (options.text === false) return
    for (const session of this.sessions.values()) {
      if (session.note !== note) continue
      session.attached = Math.max(0, session.attached - 1)
      if (!session.attached) {
        // The editor saved what it had (`lastWritten`); whatever arrived after that goes into the file now.
        this.scheduleFileWrite(session)
        if (session.inkLive) this.schedulePageWrite(session)
      }
    }
  }

  /** The app saved a bound note (visible markdown). */
  noteSaved(path: string, text: string) {
    const session = this.sessions.get(path)
    if (!session?.note) return
    if (session.attached) {
      session.lastWritten = visibleText(text)
      this.advanceBasis(session, visibleText(text))
      if (session.binding.basis !== visibleText(text)) this.scheduleBasisCheck(session)
      return
    }
    // Saved while not bound to the editor (another view of the note): that text joins the live document.
    const join = () => {
      this.mergeLocal(session, visibleText(text))
      session.lastWritten = visibleText(text)
      this.scheduleFileWrite(session)
    }
    const host = this.host
    if (!shareSourceLookup() || !host) { join(); return }
    const { note } = session
    void this.readBound(session.binding, (target) => host.readFile(target)).then((file) => {
      if (file !== null && !session.closed && !session.attached && session.note === note) join()
    }).catch(() => undefined)
  }

  /** Files changed outside the editor (vault watcher). */
  filesChanged(paths: readonly string[]) {
    for (const path of paths) {
      // A PDF note's text is the body of its .famd.
      const session = this.sessions.get(path) ?? (/\.famd$/iu.test(path) ? this.sessions.get(path.replace(/\.famd$/iu, '.pdf')) : undefined)
      if (session?.note && !session.attached) this.scheduleFileWrite(session)
    }
    void this.recheck()
  }

  /** Whether the note's live document is open here, with or without its editor. */
  isLive(path: string) { return Boolean(this.sessions.get(path)?.note) }

  /** Test hook: the sessions' live notes. */
  _noteFor(path: string) { return this.sessions.get(path)?.note ?? null }
}

export const publicShareLive = new PublicShareLive()
