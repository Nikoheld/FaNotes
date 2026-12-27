// A shared note opened for live co-editing: the encrypted channel, the ink CRDT,
// and the people who are in the note right now. Loaded on demand (Yjs and
// y-codemirror.next stay out of the main bundle until a shared note is opened).
import * as Y from 'yjs'
import type { LiveNoteInfo, LiveOpenOutcome } from '../sync/userShares'
import type { SyncKeys } from '../sync/crypto'
import { mergeShareText, textEdits } from '../sync/shareMerge.mjs'
import { fileUpdate } from './fileIntoLive'
import { LiveChannel, LOCAL_ORIGIN, type LiveFile, type LivePort, type LiveStatus, type LiveStore } from './liveChannel'
import { liveUserFor, type LivePen } from './liveAwareness'
import { LiveInk, type InkLike, type InkRemoteChange, type LivePage } from './liveInk'

export type LivePerson = { id: number; name: string; color: string; pen: LivePen | null }

export class LiveNote {
  readonly channel: LiveChannel
  ink: LiveInk<InkLike> | null = null
  /**
   * An editable link share whose server keeps handwriting and text boxes in the live document too (share-live.mjs
   * answers `ink: 1`). False for older servers: there the share's own merge (shareEdit.ts) carries them.
   */
  inkLive = false
  /** The local text could not be taken over by the live state (it was kept as a copy by the caller). */
  diverged: string | null = null
  /** The vault path of the note this live note belongs to (set by whoever joined it): an editor binds only its own note. */
  path: string | null = null
  /** The local text this note was opened with (read as late as possible); typing after it is merged in when the editor takes over. */
  openedWith: string | null = null
  text = ''
  private readonly peopleListeners = new Set<() => void>()
  private readonly closedListeners = new Set<() => void>()
  private cachedPeople: LivePerson[] = []
  private readonly watch: () => void

  constructor(readonly info: LiveNoteInfo, channel: LiveChannel) {
    this.channel = channel
    this.watch = () => {
      this.cachedPeople = this.computePeople()
      for (const listener of [...this.peopleListeners]) listener()
    }
    channel.awareness.on('change', this.watch)
    // The channel also closes without the note's own close(): a rotated room key, a removed share, withdrawn access.
    channel.onClosed(() => { void this.close() })
  }

  /**
   * The editor is about to take over the shared text. Whatever was typed since `openedWith` was read must not be
   * lost: it is merged into the shared text (three-way, line based: nothing is dropped), or, when this person cannot
   * write, handed back to be kept as a copy. Returns null when nothing was typed since.
   */
  mergeLateTyping(current: string): { merged: string } | { aside: string } | null {
    const base = this.openedWith
    this.openedWith = null
    const shared = this.ytext.toString()
    if (base === null || current === base || current === shared) return null
    if (!this.canWrite) return { aside: current }
    this.mergeText(base, current)
    // The editor adopts this text next; what it typed is in it now.
    return { merged: this.ytext.toString() }
  }

  /** Merges another version of the text into the shared one (three-way, line based: nothing is dropped). `base`: what both began with. */
  mergeText(base: string, other: string) {
    const shared = this.ytext.toString()
    const merged = mergeShareText(base, shared, other)
    if (merged === shared) return
    const edits = textEdits(shared, merged)
    this.channel.doc.transact(() => {
      for (let index = edits.length - 1; index >= 0; index -= 1) {
        const edit = edits[index]
        if (edit.to > edit.from) this.ytext.delete(edit.from, edit.to - edit.from)
        if (edit.insert) this.ytext.insert(edit.from, edit.insert)
      }
    }, LOCAL_ORIGIN)
  }

  /**
   * Merges a file that was written without the session into the shared text. `base`: what both had last, null when it is not known.
   * Everybody in the session may read the same file at the same moment: they all make the very same edit, so it is there once.
   */
  mergeFile(base: string | null, other: string) {
    const update = fileUpdate(this.channel.doc, null, base, other)
    if (update) Y.applyUpdate(this.channel.doc, update, LOCAL_ORIGIN)
  }

  get status(): LiveStatus { return this.channel.status }
  get canWrite() { return this.info.canWrite }
  get awareness() { return this.channel.awareness }
  get ytext() { return this.channel.text }

  private computePeople(): LivePerson[] {
    const people: LivePerson[] = []
    for (const [id, state] of this.channel.awareness.getStates()) {
      if (id === this.channel.doc.clientID || !state.user) continue
      people.push({ id, name: state.user.name, color: state.user.color, pen: state.pen ?? null })
    }
    return people.sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Other people in the note (stable array between changes, for useSyncExternalStore). */
  people = () => this.cachedPeople

  onPeople(listener: () => void) {
    this.peopleListeners.add(listener)
    return () => { this.peopleListeners.delete(listener) }
  }

  /** The session is over (or ending): its text goes nowhere any more. */
  get closed() { return this.closing !== null || this.channel.isClosed }

  onClosed(listener: () => void) {
    this.closedListeners.add(listener)
  }

  /** The pen position in page coordinates, or null when the pen is up and away. */
  setPen(pen: LivePen | null) {
    this.channel.awareness.setLocalStateField('pen', pen)
  }

  /**
   * The page the strokes are 0-1 of (and, for a PDF note, where its pages sit, 0-1 of the page), so the share
   * record and the browser can draw them. Written only when it changed.
   */
  setPage(page: { w: number; h: number; pages?: string }) {
    if (!this.canWrite) return
    const meta = this.channel.doc.getMap('meta')
    const w = Math.round(page.w)
    const h = Math.round(page.h)
    if (!(w > 0) || !(h > 0)) return
    if (meta.get('w') === w && meta.get('h') === h && (page.pages === undefined || meta.get('pages') === page.pages)) return
    this.channel.doc.transact(() => {
      if (meta.get('w') !== w) meta.set('w', w)
      if (meta.get('h') !== h) meta.set('h', h)
      if (page.pages !== undefined && meta.get('pages') !== page.pages) meta.set('pages', page.pages)
    }, 'live-page')
  }

  /** The page size the last writer of a link share told, for strokes that do not name their page. */
  pageHints() {
    const meta = this.channel.doc.getMap('meta')
    const [w, h] = [Number(meta.get('w')), Number(meta.get('h'))]
    return w > 0 && h > 0 ? [{ w, h }] : []
  }

  /** Binds the ink of the open page. Remote changes arrive through `onRemote`. */
  attachInk<S extends InkLike>(onRemote: (change: InkRemoteChange<S>) => void, revive?: (value: Record<string, unknown>, framed: boolean) => S, page?: Omit<LivePage<S>, 'hints'>): LiveInk<S> {
    this.ink?.destroy()
    const ink = new LiveInk<S>(this.channel.doc, onRemote, revive, page ? { ...page, hints: () => this.pageHints() } : null)
    this.ink = ink as unknown as LiveInk<InkLike>
    return ink
  }

  private closing: Promise<void> | null = null

  close(): Promise<void> {
    this.closing ??= this.shutDown()
    return this.closing
  }

  private async shutDown() {
    this.channel.awareness.off('change', this.watch)
    this.ink?.destroy()
    this.ink = null
    await this.channel.close()
    for (const listener of [...this.closedListeners]) listener()
    this.closedListeners.clear()
    this.peopleListeners.clear()
  }
}

export type OpenLiveNoteDeps = { info: LiveNoteInfo; port: LivePort; keys: SyncKeys; channelId: string; store: LiveStore }

export const openLiveNote = async (deps: OpenLiveNoteDeps, localText: string, localModified: boolean, giveUp?: () => boolean, file?: LiveFile): Promise<LiveOpenOutcome> => {
  const channel = new LiveChannel({ port: deps.port, keys: deps.keys, channel: deps.channelId, deviceId: deps.info.deviceId, canWrite: deps.info.canWrite, store: deps.store })
  channel.awareness.setLocalState({ user: liveUserFor(deps.info.username), cursor: null, pen: null })
  const result = await channel.open(localText, localModified, giveUp, file)
  if (!result.ok) {
    await channel.close()
    return { note: null, reason: result.reason }
  }
  const note = new LiveNote(deps.info, channel)
  note.text = result.text
  note.diverged = result.diverged
  note.openedWith = localText
  return { note }
}
