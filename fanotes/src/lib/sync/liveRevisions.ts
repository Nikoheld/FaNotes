import type { LiveNote } from '../collab/liveNotes'
import { hasEdit, mergeFileText, plainLines as plain, shortHash, withoutEnd } from './liveText'

/** How long after the last other person left the session a file of an older version still counts as the session's text. */
const PEOPLE_MS = 60_000
/** How long after a session ended its last saves (ink, an archive) still count as the session's. */
const LEFT_MS = 10_000

/** The states of the session's text that are remembered: the newest ones, by number and by their characters together. */
const STATES_MAX = 400
const STATES_MAX_CHARS = 4_000_000

/** How long a revision from outside the session waits for its writer to join. */
const JOIN_MS = 3_000

/**
 * True when every character of `part` is in `whole`, in that order. By itself this proves nothing about short texts ("no" is in
 * many sentences): use it only for texts that are known to come from the same session.
 */
const holdsAll = (whole: string, part: string) => {
  let at = 0
  for (let index = 0; index < part.length; index += 1) {
    at = whole.indexOf(part[index], at) + 1
    if (at === 0) return false
  }
  return true
}

/**
 * A revision of a file on the server that this device did not write, as the session of the note knows it.
 * 'session': its text comes from the session. 'late': the same, but not all of it may have arrived here yet.
 * 'merged': it was written without the session, and its text is merged into the session now. 'copied': it is kept as a copy.
 */
type SeenRevision = { revision: number; kind: 'session' | 'late' | 'merged' | 'copied'; base: string | null; text: string }

/**
 * What the file sync knows about one note that is edited live: which revisions of its files on the server are contained in the
 * session, so the session's file may be written over them. A revision nobody here has read is never written over.
 */
export class LiveRevisions {
  private readonly seen = new Map<string, SeenRevision>()
  private readonly firstSeen = new Map<string, { revision: number; at: number }>()
  private readonly synced: string[] = []
  /** Texts the session had here (`withoutEnd`), oldest first: a file that is exactly one of them is an earlier save of the session. */
  private readonly states = new Set<string>()
  private statesChars = 0
  /** The same states as short hashes, for the next start: a file that is one of them holds nothing the session did not have. */
  private readonly hashes = new Map<string, number>()
  /** Files uploaded while the room was out of reach: they are uploaded again, as the session's, once it is back. */
  private readonly unconfirmed = new Set<string>()
  private peopleAt = 0
  private left: { at: number; text: string; online: boolean } | null = null

  constructor(readonly note: LiveNote, readonly room: string, startTexts: Array<string | null>) {
    for (const text of startTexts) if (text !== null) this.synced.push(text)
    const people = () => { if (note.people().length) this.peopleAt = Date.now() }
    note.onPeople(people)
    people()
    this.addState()
    note.ytext.observe(() => { this.addState() })
    let online = false
    note.channel.onStatus((status) => {
      if (status === 'closed') this.left = { at: Date.now(), text: note.ytext.toString(), online: online && !note.channel.hasWaiting }
      else online = status === 'live'
    })
    online = note.channel.status === 'live'
  }

  private addState() {
    const text = withoutEnd(this.note.ytext.toString())
    if (this.states.has(text)) return
    this.states.add(text)
    this.statesChars += text.length
    for (const oldest of this.states) {
      if (this.states.size <= 1 || (this.states.size <= STATES_MAX && this.statesChars <= STATES_MAX_CHARS)) break
      this.states.delete(oldest)
      this.statesChars -= oldest.length
    }
  }

  /** Short hashes of the texts the session had here (`shortHash`), oldest first. */
  stateHashes(): number[] {
    for (const text of this.states) if (!this.hashes.has(text)) this.hashes.set(text, shortHash(text))
    for (const text of this.hashes.keys()) if (!this.states.has(text)) this.hashes.delete(text)
    return [...this.hashes.values()]
  }

  /** True for a text the session had here. */
  had(text: string) { return this.states.has(withoutEnd(text)) }

  /** Texts that may be the one both sides had last (the caller compares the hash). */
  get syncedTexts(): readonly string[] { return this.synced }

  addSynced(text: string) {
    this.synced.unshift(text)
    this.synced.length = Math.min(this.synced.length, 4)
  }

  /**
   * Somebody who saved without the session may be about to join it and bring the same edit along: it is waited for once, or it
   * would be in the text twice. Returns how long still.
   */
  waitFor(fileId: string, revision: number) {
    const now = Date.now()
    if (this.firstSeen.get(fileId)?.revision !== revision) this.firstSeen.set(fileId, { revision, at: now })
    return Math.max(0, this.firstSeen.get(fileId)!.at + JOIN_MS - now)
  }

  /** How long until the last saves of a session that just ended are no longer waited for. */
  get settlesIn() { return this.left ? Math.max(0, this.left.at + LEFT_MS - Date.now()) : 0 }

  /** The session ended a moment ago with everything sent: the last saves here, and of those still in it, may be on their way. */
  get settling() { return this.left !== null && this.left.online && Date.now() - this.left.at < LEFT_MS }

  /** True when this is the text the session ended with here. */
  isLast(text: string) { return this.left !== null && withoutEnd(text) === withoutEnd(this.left.text) }

  uploaded(fileId: string, origin: string) {
    if (origin.startsWith('~')) this.unconfirmed.add(fileId)
    else this.unconfirmed.delete(fileId)
  }

  mustConfirm(fileId: string) { return !this.left && this.unconfirmed.has(fileId) && this.note.channel.status === 'live' }

  /**
   * `live` of the metadata for a file that is uploaded now; `text` is null for a file that is not the note's text. `inside`: the text in
   * an archive. One the session never had was written after it, however short after.
   */
  origin(text: string | null, inside: string | null = null) {
    if (!this.left) return this.note.channel.status === 'live' ? this.room : `~${this.room}`
    // The last save of the session, or one a moment older that is only uploaded now. Any other text was written without it.
    const own = text === null ? this.settlesIn > 0 && (inside === null || this.had(inside)) : this.isLast(text) || (this.settlesIn > 0 && this.had(text))
    return own && this.left.online ? this.room : ''
  }

  knows(fileId: string, revision: number) { return this.seen.get(fileId)?.revision === revision }

  /**
   * Takes a revision in. `base`: the text both sides had last, null when it is not known (then the lines of both stay). Returns false when the session
   * cannot take the text: then the caller keeps it as a copy and says so with `copied`.
   */
  read(fileId: string, revision: number, live: string | undefined, text: string | null, base: string | null): boolean {
    const known = (kind: SeenRevision['kind']) => { this.seen.set(fileId, { revision, kind, base, text: text ?? '' }); return true }
    if (live === this.room) return known('session')
    if (live === `~${this.room}`) return known('late')
    // An older version does not say where its text comes from: with other people in the session it is the session's.
    const together = Date.now() - this.peopleAt < PEOPLE_MS
    if (live === undefined && together) return known('session')
    if (text === null) return false
    const shared = this.note.ytext.toString()
    const other = plain(text)
    // Somebody who was in the session a moment ago: their file is an earlier state of its text.
    if (withoutEnd(other) === withoutEnd(shared) || (together && this.had(other))) return known('merged')
    if (base === null || !hasEdit(plain(base), shared, other)) this.note.mergeFile(base === null ? null : plain(base), other)
    return known('merged')
  }

  /** Archives whose text was read (the archive itself, with its handwriting, is kept as a copy before it is written over). */
  private readonly texts = new Map<string, number>()
  /** The text of the archive this device uploaded or received last, with the archive's checksum. */
  private archive: { sha256: string; text: string } | null = null

  readText(fileId: string, revision: number) { return this.texts.get(fileId) === revision }

  archiveSynced(sha256: string, text: string) { this.archive = { sha256, text } }

  archiveText(sha256: string | undefined) { return this.archive && this.archive.sha256 === sha256 ? this.archive.text : null }

  /** Takes the text of an archive in that was written without the session. `base` as in `read`; without it the lines of both stay. */
  readArchive(fileId: string, revision: number, live: string | undefined, text: string, base: string | null) {
    this.texts.set(fileId, revision)
    if (live === this.room || live === `~${this.room}`) return
    const together = Date.now() - this.peopleAt < PEOPLE_MS
    if (together && (live === undefined || this.had(text))) return
    this.note.mergeFile(base === null ? null : plain(base), plain(text))
  }

  /**
   * After the session: a revision of the note's text that this device did not see during it, against the file here.
   * Only a file that is exactly what the session ended with here says anything; one that was changed since may be built on an
   * older text. 'here': the revision is an earlier state of the session. 'there': it holds all of the file. null: not certain.
   */
  compare(live: string | undefined, text: string, fileText: string): 'here' | 'there' | null {
    if (!this.left?.online || live !== this.room) return null
    const [file, other] = [withoutEnd(fileText), withoutEnd(text)]
    if (this.states.has(other) && this.isLast(file)) return 'here'
    return this.isLast(file) && holdsAll(other, file) ? 'there' : null
  }

  copied(fileId: string, revision: number) { this.seen.set(fileId, { revision, kind: 'copied', base: null, text: '' }) }

  /** True when a file with this text (null: not the note's text) may replace the revision: nothing of it is lost. */
  covers(fileId: string, revision: number, fileText: string | null): boolean {
    const seen = this.seen.get(fileId)
    if (seen?.revision !== revision) return false
    if (seen.kind === 'copied') return true
    const shared = this.left?.text ?? this.note.ytext.toString()
    const holds = (text: string) => {
      if (seen.base === null) return withoutEnd(seen.text) === withoutEnd(text) || (seen.kind === 'merged' && mergeFileText(null, text, plain(seen.text)) === text)
      const base = plain(seen.base)
      return mergeFileText(base, text, plain(seen.text)) === text || hasEdit(base, text, plain(seen.text))
    }
    if (seen.kind === 'merged') return fileText !== null && (withoutEnd(fileText) === withoutEnd(shared) || holds(plain(fileText)))
    // The session's own text: this device has it once it has caught up with the room.
    if (seen.kind === 'session' && (this.left ? this.left.online : this.note.channel.status === 'live')) return !this.left || fileText === null || withoutEnd(fileText) === withoutEnd(shared)
    return fileText !== null && holds(plain(fileText))
  }
}
