// The one gate in front of every upload that happens by itself: live links and shared folders (share.ts), shares with a
// person (userShares.ts) and editable links (collab/publicShareLive.ts). Rule: only the exact file, the archive the share
// remembers, or one that holds exactly what the server has is sent, never a note that merely has the name now, that an alias
// names or that is much alike. Not sure: nothing is sent, the server keeps the last version, and the share says why (`SharePause`).
//
// electron/share-source.cjs finds the facts; this file decides. A caller reads the note between two looks at them
// (`readShareSource`), so a note that is swapped, or a vault that is changed, while it is read is not sent either.
// Not for exports, AI or opening a note: those may take the note the tree shows.
import type { ShareSourceAnswer } from '../../types'
import { hashText } from '../diagnostics.mjs'

/**
 * What a share remembers of its note on this device. `archive` + `created` name one note for life (`created` never changes and
 * tells two notes of one name apart). `file`: it was the loose file at the share's path. `beside`: the archive of the same name
 * that lay next to that file when it was last known to be the right one. `past`: the conversions of earlier files of this path that
 * were known then; one more means that the shared file itself may be the archive now, and the file another note. `gone`: the note was deleted, moved away or missing
 * since, so whatever has its name now must prove itself. `held`: which notes were in a shared folder (short hashes, no names; '' for an
 * empty one), `lost`: since when some are missing (`left`: how many of `held` were there then,
 * `most`: enough were left, `shrunk`: too few, and the page went out with only those, so it holds too little to speak for the folder); see `judgeFolder`. `maybe`: see ShareCandidate.
 */
export type ShareSource = { archive?: string; created?: string; file?: true; held?: string; lost?: { at: number; left: number; most?: true; shrunk?: true }; beside?: string; past?: string; gone?: true; maybe?: ShareCandidate }

/**
 * The archive a share found when the server did not answer, and what was in it then (`print`). Never proof by itself: once the
 * server answers, its page has to be exactly that. The note may have been edited in between, `created` says it is still this one.
 */
export type ShareCandidate = { archive: string; created: string; print: string }

/**
 * Why a share stands still. `missing`: nothing there. `other`: something else has the name, or it is not sure. `unreadable`:
 * the note, or a part of it (handwriting that is damaged or not synced yet), cannot be read. `large`: more than a share holds.
 * `unchecked`: only the server could say whether it is the note, and it did not answer yet. `reverted`: a share with a person holds
 * the note's archive, and the conversion was undone here.
 */
export type SharePause = 'missing' | 'other' | 'unreadable' | 'large' | 'unchecked' | 'reverted'

/** The note was not read whole, or would not go out whole: it is not sent at all. */
export class ShareIncompleteError extends Error {
  constructor(readonly pause: 'unreadable' | 'large') {
    super(pause === 'large' ? 'Die Notiz ist für eine Freigabe zu groß und wurde nicht geteilt.' : 'Die Notiz ist nicht vollständig lesbar (beschädigt oder noch nicht synchronisiert) und wurde nicht geteilt.')
  }
}

/** The state of a share whose note could not be read with this error. */
export const pauseOfError = (error: unknown): 'unreadable' | 'large' => (error instanceof ShareIncompleteError ? error.pause : 'unreadable')

/** `vault`: the open vault is not the share's; `moved`: the note changed place while it was read. Neither is a state of the share: the next upload looks again. */
export type ShareSourceOutcome<T> =
  /** `readPath`: the path the app reads the note under now (it differs from the share's after a conversion gave it another name). */
  | { ok: true; value: T; source: ShareSource; readPath: string }
  | { ok: false; why: SharePause; source: ShareSource | undefined }
  /** Notes of the folder just went away: it is not certain yet whether that is all (judgeFolder). To be tried again. */
  | { ok: false; why: 'wait'; source: ShareSource }
  | { ok: false; why: 'vault' | 'moved' }

/** The lookup of the desktop app; null where there is none (the web app has one vault and does not convert notes). */
export const shareSourceLookup = () => {
  const lookUp = typeof window !== 'undefined' ? window.fanotes?.shareSource : undefined
  return lookUp ?? null
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value.length <= max ? value : undefined)

/** A stored `ShareSource`, or undefined when nothing usable is stored. */
export const parseShareSource = (value: unknown): ShareSource | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const archive = text(raw.archive, 1024)
  const created = text(raw.created, 64)
  const beside = text(raw.beside, 64)
  const past = text(raw.past, 64)
  const held = typeof raw.held === 'string' && raw.held.length <= 4096 && /^(?:[0-9a-f]{12}(?:\.[0-9a-f]{12})?(?: |$))*$/u.test(raw.held) ? raw.held : undefined
  const missing = (raw.lost && typeof raw.lost === 'object' ? raw.lost : {}) as Record<string, unknown>
  const lost = held && Number.isFinite(missing.at) && Number.isFinite(missing.left) ? { at: missing.at as number, left: missing.left as number, ...(missing.shrunk === true ? { shrunk: true as const } : {}), ...(missing.most === true ? { most: true as const } : {}) } : undefined
  const maybe = (raw.maybe && typeof raw.maybe === 'object' ? raw.maybe : {}) as Record<string, unknown>
  const [maybeArchive, maybeCreated, print] = [text(maybe.archive, 1024), text(maybe.created, 64), text(maybe.print, 64)]
  const source: ShareSource = {
    ...(archive && /\.fanote$/iu.test(archive) ? { archive, ...(created !== undefined ? { created } : {}) } : raw.file === true ? { file: true as const, ...(held !== undefined ? { held } : {}), ...(lost ? { lost } : {}), ...(beside !== undefined ? { beside } : {}), ...(past !== undefined ? { past } : {}) } : {}),
    ...(raw.gone === true ? { gone: true as const } : {}),
    ...(maybeArchive && /\.fanote$/iu.test(maybeArchive) && maybeCreated && print ? { maybe: { archive: maybeArchive, created: maybeCreated, print } } : {}),
  }
  return Object.keys(source).length ? source : undefined
}

/**
 * The share stands still because what lies at its path is not certain to be its note, or because nothing lay there. What is renamed or
 * deleted in a folder of that name then does not change what the share remembers.
 */
export const isDoubt = (why: SharePause | undefined) => why === 'other' || why === 'unchecked' || why === 'unreadable' || why === 'missing' || why === 'reverted'

export const parseSharePause = (value: unknown): SharePause | undefined => (value === 'missing' || value === 'other' || value === 'unreadable' || value === 'large' || value === 'unchecked' ? value : undefined)

/**
 * `tidied`, with `ask` for a folder: most of its notes are gone, and this is what the share remembers when nothing new is in it.
 * `settled`: it has been so for a while. `own`: see ShareSourceAnswer.
 */
type Verdict = { go: 'send' | 'ask' | 'wait'; readPath: string; source: ShareSource; back?: readonly string[]; tidied?: { source: ShareSource; settled: boolean; own: NonNullable<ShareSourceAnswer['own']> } } | { go: 'stop'; why: SharePause; source: ShareSource | undefined }

const looseSource = (answer: ShareSourceAnswer): ShareSource => ({ file: true, ...(answer.held !== undefined ? { held: answer.held } : {}), ...(answer.rival !== undefined ? { beside: answer.rival } : {}), ...(answer.past !== undefined ? { past: answer.past } : {}) })

/** As many as electron/share-source.cjs remembers. */
const HELD_NOTES = 64
const notesIn = (held: string | undefined) => (held ? held.split(' ') : [])
/** Notes went away: as long as this it can still be the sync, which empties a folder note by note before it fills it with others. */
const FOLDER_SETTLES_MS = 50_000
/** Until then the ones that went away still count, so that nothing takes a folder over step by step. */
const FOLDER_FORGETS_MS = 60 * 60_000

/**
 * Whether the folder at the path is the shared one: it is while it holds more than half of the notes the share remembers. An
 * archive is known by its identity, wherever it is in the folder. A loose file has only its place; edits, here or on another device,
 * change everything else. With an archive among them half is enough: one of two notes was deleted on another device. What the app
 * itself renames or deletes is taken along at once (`movedInFolder`).
 * Too few: it goes on when the page of the server proves the folder, or when nothing new is in it, only remembered archives and what
 * is on the page exactly like that (`proveShareSource`). Then nothing becomes public that is not. Else only the person can say so.
 * An archive the app wrote back after its file was gone, or saved as a conflict copy, is no remembered one, though it is the same note: the
 * folder it was written into can be another one. It counts from the next memory on.
 * An archive that cannot be read is a missing one, whatever its place says. When the folder would be the shared one only with those, nothing
 * is decided: it stands still as `unreadable` and remembers what it did, until they can be read.
 * While notes are missing they still count, for an hour, so that nothing takes the folder over step by step. With too few of them they
 * count until they are back or the person says so. The tablet app has the same rule (`judgeShareFolder`, ShareFolder.kt).
 * Nothing remembered: a share made before this, or while the folder was empty. The folder at its path is taken, as a loose file is:
 * the version before sent it with every save, and it is remembered from now on.
 */
const judgeFolder = (known: ShareSource | undefined, answer: ShareSourceAnswer, readPath: string, now: number): Verdict => {
  const { archives = 0, files = 0, unreadable = 0, unsure = 0 } = answer.kept ?? {}
  const all = notesIn(known?.held).length
  const before = all - unsure
  const fresh: ShareSource = answer.held !== undefined ? looseSource(answer) : { file: true, ...(known?.held !== undefined ? { held: known.held } : {}) }
  // The drive of a linked folder in it is away: the page would lose its notes.
  if (answer.away) return { go: 'stop', why: 'unreadable', source: known }
  if (!all) return { go: known?.gone ? 'ask' : 'send', readPath, source: fresh }
  const left = archives + files
  if (before && left >= before) return { go: 'send', readPath, source: fresh }
  // `most` stays through what the app itself deletes: a loss that was small enough does not count again because less is left.
  const accepted = (count: number) => Boolean(known?.lost?.most && count >= known.lost.left)
  const most = (archives ? left * 2 >= before : left * 2 > before) || accepted(left)
  if (unreadable && !(most && left) && ((left + unreadable) * 2 >= all || accepted(left + unreadable))) return { go: 'stop', why: 'unreadable', source: known }
  const lost = known?.lost && known.lost.left === left && known.lost.at <= now ? known.lost : { at: now, left, ...(known?.lost?.shrunk ? { shrunk: true as const } : {}), ...(most ? { most: true as const } : {}) }
  const settled = now - lost.at >= FOLDER_SETTLES_MS
  const source = { file: true as const, held: known?.held, lost }
  // The page would be compared with what the app read before the replacement.
  if (!most && answer.stale) return { go: 'stop', why: 'other', source: known }
  if (!most) return { go: 'ask', readPath, source: fresh, back: answer.back, tidied: { source, settled, own: answer.own ?? [] } }
  return { go: settled ? 'send' : 'wait', readPath, source: now - lost.at >= FOLDER_FORGETS_MS ? fresh : source }
}

/**
 * A folder goes out with too few of its notes because nothing new is in it. The page holds only those from now on, and the one note that is
 * left would prove any folder: so it decides nothing until the memory is renewed, all notes back or enough of them for an hour.
 */
export const shrunkTo = (source: ShareSource): ShareSource => (source.lost ? { ...source, lost: { ...source.lost, shrunk: true } } : source)

/** The rule. `ask`: the name is right but the note is not certain; only what the server has can prove it (`proveShareSource`). */
export const judgeShareSource = (known: ShareSource | undefined, answer: ShareSourceAnswer, now = Date.now()): Verdict => {
  const stop = (why: SharePause, source = known): Verdict => ({ go: 'stop', why, source })
  if (answer.source === 'none') {
    if (answer.reason === 'unreadable' && !answer.gone) return stop('unreadable')
    // An archive is recognised when it is back, and a folder by its notes; a loose file has nothing to recognise it by.
    return stop(answer.gone ? 'unreadable' : 'missing', known?.archive || known?.held ? known : { ...known, gone: true })
  }
  const readPath = answer.readPath ?? ''
  if (!readPath) return stop('unreadable')
  if (known?.archive) {
    // Converted back; the file there now need not be the one that was written then.
    if (answer.source === 'file' && answer.proven) return { go: 'ask', readPath, source: looseSource(answer) }
    if (answer.source !== 'archive' || answer.archive !== known.archive) return stop('other')
    if (known.created !== undefined && known.created !== answer.created) return stop('other')
    if (answer.hidden) return stop('other')
    if (answer.stale) return stop('unreadable')
    // A share with a person knows only the archive's name at first (another device made the share, or an older version).
    // With its identity the archive is the note, also when it was in the trash since.
    const source = { archive: known.archive, created: answer.created ?? '' }
    return known.created ? { go: 'send', readPath, source } : { go: 'ask', readPath, source }
  }
  if (answer.hidden) return stop('other')
  if (answer.source === 'folder') return judgeFolder(known, answer, readPath, now)
  if (answer.source === 'file') {
    const newRival = answer.rival !== undefined && known?.beside !== answer.rival
    // The list of old names can arrive while the shared file still lies here and is being edited: the very same file is no new note.
    const converted = answer.past !== undefined && known?.past !== answer.past && !(known && answer.pasts?.includes(known.past ?? ''))
    return { go: known?.gone || newRival || converted ? 'ask' : 'send', readPath, source: looseSource(answer) }
  }
  if (answer.stale) return stop('unreadable')
  // An archive this share does not remember. Only this device's own conversion of the shared file says enough alone, and that is one
  // the share has not heard of yet: an earlier one was of another file of this name, as is an archive that lay beside the file
  // already. An alias, or the name, says which archive to look at; its content has to be the shared one.
  const own = answer.proven && known?.file && !known.gone && answer.past !== undefined && known.past !== answer.past
    && known.beside !== answer.created && (answer.rival === undefined || known.beside === answer.rival)
  const source = { archive: answer.archive, created: answer.created ?? '' }
  return own ? { go: 'send', readPath, source } : { go: 'ask', readPath, source }
}

const sameAnswer = (left: ShareSourceAnswer, right: ShareSourceAnswer) => (
  left.vaultId === right.vaultId && left.source === right.source && left.readPath === right.readPath
  && left.archive === right.archive && left.created === right.created && left.rival === right.rival && left.past === right.past && Boolean(left.hidden) === Boolean(right.hidden) && Boolean(left.stale) === Boolean(right.stale)
)

/** How long a page the server gave is good for a proof: any version of it is one the shared note had. */
export const PAGE_KNOWN_MS = 60 * 60_000

/** One look without reading the note. Null: another vault is open, or the desktop did not answer. */
export async function lookAtShareSource(input: { path: string; known: ShareSource | undefined; vaultId: string | null; rawArchive?: boolean }) {
  const answer = await shareSourceLookup()?.(input.path, input.known?.archive, input.known?.held).catch(() => null)
  if (!answer || (input.vaultId !== null && answer.vaultId !== input.vaultId)) return null
  return judgeShareSource(input.known, input.rawArchive && answer.source === 'archive' ? { ...answer, hidden: false } : answer)
}

/** The server says that the page has ended. The share stands still as for another note, but the candidate stays: the page may be back. */
export class SharePageGone extends Error {}

/** Everything that would go out of a folder, and everything that is on its page: exact prints, '' for an archive that is `own`. */
export type FolderProof = { mine: readonly string[]; page: () => Promise<readonly string[]> }

/**
 * The proof of a note that is not certain. `mine`: the fingerprints of what lies there now (one, or one per note of a folder);
 * `page`: those of what the server has; '' where the content cannot tell the note from others. It must throw when the server gives no answer:
 * that is not "another note", and the archive found now is kept as a candidate. So it is with a SharePageGone. More than half of a
 * folder's notes must be the same, and it decides nothing once it holds only what was left (`shrunkTo`). `folder`: for a folder with too few of its notes; nothing new in it is enough.
 */
export async function proveShareSource(known: ShareSource | undefined, found: ShareSource, mine: readonly string[], page: () => Promise<readonly string[]>, folder?: FolderProof & { tidied: ShareSource }): Promise<{ ok: true; source: ShareSource; tidied?: true } | { ok: false; why: 'other' | 'unchecked'; source: ShareSource | undefined }> {
  const { maybe: before, ...rest } = known ?? {}
  const settled = Object.keys(rest).length ? rest : undefined
  if (folder?.mine.length && folder.mine.every((print) => !print)) return { ok: true, source: folder.tidied, tidied: true }
  const maybe = before && before.archive === found.archive && before.created === found.created ? before
    : found.archive && found.created && mine.length === 1 && mine[0] ? { archive: found.archive, created: found.created, print: mine[0] } : undefined
  let theirs: readonly string[]
  let all: readonly string[] = []
  try {
    theirs = (await page()).filter(Boolean)
    if (folder) all = await folder.page()
  } catch (error) {
    return { ok: false, why: error instanceof SharePageGone ? 'other' : 'unchecked', source: maybe ? { ...rest, maybe } : settled }
  }
  const same = (here: readonly string[]) => !known?.lost?.shrunk && theirs.filter((print) => here.includes(print)).length * 2 > theirs.length
  if (same(mine) || (maybe && same([maybe.print]))) return { ok: true, source: found }
  if (folder?.mine.length && folder.mine.every((print) => !print || all.includes(print))) return { ok: true, source: folder.tidied, tidied: true }
  return { ok: false, why: 'other', source: settled }
}

/**
 * Reads the shared note for an upload, or says why nothing may be sent. `read` gets the path the app reads the note under
 * (`doubt`: whether the note still has to be proven, so nothing remembered by path may be used) and must throw when
 * anything of it cannot be read. `proof` (see proveShareSource) is only asked when the name alone does not decide.
 */
export async function readShareSource<T>(input: {
  path: string
  known: ShareSource | undefined
  /** The share's vault; null: the web app, which has one. */
  vaultId: string | null
  read: (readPath: string, doubt?: boolean) => Promise<T>
  proof?: {
    /** `back`: see ShareSourceAnswer; these notes get ''. */
    mine: (value: T, back: ReadonlySet<string>) => Promise<readonly string[]>
    page: () => Promise<readonly string[]>
    /** See FolderProof. `own`: the paths of the archives that certainly are remembered ones. */
    folder?: { mine: (value: T, own: ReadonlySet<string>) => Promise<readonly string[]>; page: () => Promise<readonly string[]> }
  }
  /** The caller reads the archive itself by its path (shares with a person): loose files of its name do not matter. */
  rawArchive?: boolean
}): Promise<ShareSourceOutcome<T>> {
  const lookUp = shareSourceLookup()
  if (!lookUp) return { ok: true, value: await input.read(input.path), source: input.known ?? {}, readPath: input.path }
  const look = async (held: string | undefined = input.known?.held) => {
    const answer = await lookUp(input.path, input.known?.archive, held)
    return input.rawArchive && answer.source === 'archive' ? { ...answer, hidden: false } : answer
  }
  const before = await look().catch(() => null)
  if (!before) return { ok: false, why: 'moved' }
  if (input.vaultId !== null && before.vaultId !== input.vaultId) return { ok: false, why: 'vault' }
  const verdict = judgeShareSource(input.known, before)
  if (verdict.go === 'stop') return { ok: false, why: verdict.why, source: verdict.source }
  if (verdict.go === 'wait') return { ok: false, why: 'wait', source: verdict.source }
  let value: T | undefined
  let failed: SharePause | null = null
  try { value = await input.read(verdict.readPath, verdict.go === 'ask') } catch (error) { failed = pauseOfError(error) }
  // The note may have been swapped, or the vault changed, while it was read.
  const after = await look(verdict.tidied ? undefined : verdict.source.held).catch(() => null)
  if (!after || !sameAnswer(before, after)) return { ok: false, why: 'moved' }
  if (after.source === 'folder' && (verdict.tidied ? JSON.stringify([before.held, before.own]) !== JSON.stringify([after.held, after.own]) : judgeShareSource(verdict.source, after).go !== 'send')) return { ok: false, why: 'moved' }
  if (failed) return { ok: false, why: failed, source: input.known }
  if (verdict.go === 'ask') {
    const mine = await Promise.resolve(input.proof?.mine(value as T, new Set((verdict.back ?? []).map((path) => path.normalize('NFC')))) ?? []).catch(() => null)
    const { tidied } = verdict
    const folder = input.proof?.folder
    const whole = tidied && folder ? await folder.mine(value as T, new Set(tidied.own.map(({ path }) => path.normalize('NFC')))).catch(() => null) : []
    if (!mine || !whole) return { ok: false, why: 'unreadable', source: input.known }
    const proven = await proveShareSource(input.known, verdict.source, mine, input.proof?.page ?? (async () => []), tidied && folder ? { mine: whole, page: folder.page, tidied: tidied.source } : undefined)
    if (!proven.ok) return proven
    if (proven.tidied && !tidied?.settled) return { ok: false, why: 'wait', source: proven.source }
    return { ok: true, value: value as T, source: proven.tidied ? shrunkTo(proven.source) : proven.source, readPath: verdict.readPath }
  }
  return { ok: true, value: value as T, source: verdict.source, readPath: verdict.readPath }
}

type TreeEntry = { relativePath: string; kind: 'file' | 'folder'; archivePath?: string; children?: readonly TreeEntry[] }

/** What a new share remembers: the note the person picked in the tree, so the entry there decides which one it is. */
export const pickedShareSource = (tree: readonly TreeEntry[], path: string): ShareSource => {
  for (const entry of tree) {
    if (entry.relativePath === path) return entry.archivePath ? { archive: entry.archivePath } : { file: true }
    if (entry.children && path.startsWith(`${entry.relativePath}/`)) return pickedShareSource(entry.children, path)
  }
  return { file: true }
}

export type ChosenShareSource = { vaultId: string | null; source: ShareSource }

/** The note a person picks to share: what the share remembers of it. `archive`: from its tree entry. Undefined without the desktop's lookup. */
export const chosenShareSource = async (path: string, archive: string | undefined): Promise<ChosenShareSource | undefined> => {
  const answer = await shareSourceLookup()?.(path, archive)
  if (!answer) return undefined
  // Gone or converted since the tree was read, a damaged archive: the read that follows says what is wrong.
  if (archive ? answer.source !== 'archive' : answer.source !== 'file' && answer.source !== 'folder') return undefined
  return { vaultId: answer.vaultId, source: archive ? { archive, created: answer.created ?? '' } : looseSource(answer) }
}

/**
 * The note or folder a share dialog was opened for. It can stay open while the note is converted, renamed or moved, and another one can
 * get its name: so it keeps which note it is, not only where it was. `chosen` is undefined where notes are not looked up (the web app).
 * `seen`: which file a loose note is, `content`: what was in the archive (share-source.cjs).
 */
export type SharePick = { path: string; archive?: string; chosen?: ChosenShareSource; seen?: string; content?: string }

const pickOf = (path: string, archive: string | undefined, answer: ShareSourceAnswer): SharePick | null => {
  if (archive ? answer.source !== 'archive' : answer.source !== 'file' && answer.source !== 'folder') return null
  return {
    path, ...(archive ? { archive } : {}), ...(answer.seen ? { seen: answer.seen } : {}), ...(answer.content ? { content: answer.content } : {}),
    chosen: { vaultId: answer.vaultId, source: archive ? { archive, created: answer.created ?? '' } : looseSource(answer) },
  }
}

/** Which note lies at `path` now. `archive`: from the tree the person looks at; `tree`: read again when that is not true any more. Null: neither. */
export const pickShare = async (path: string, archive: string | undefined, tree: () => Promise<readonly TreeEntry[]>): Promise<SharePick | null> => {
  const lookUp = shareSourceLookup()
  if (!lookUp) return { path, ...(archive ? { archive } : {}) }
  const pickAt = async (file: string | undefined) => {
    const answer = await lookUp(path, file).catch(() => null)
    return answer ? pickOf(path, file, answer) : null
  }
  const picked = await pickAt(archive)
  if (picked) return picked
  const now = await tree().catch(() => null)
  return now ? pickAt(pickedShareSource(now, path).archive) : null
}

const allFiles = (tree: readonly TreeEntry[]): TreeEntry[] => tree.flatMap((entry) => (entry.kind === 'folder' ? allFiles(entry.children ?? []) : [entry]))
/** So many files are asked for at a time when the note is not at its place. */
const SEARCH_AT_ONCE = 8

/**
 * Where the picked note is now, looked up with every click. Never another note: null when it is not certain. A loose note is known by its
 * file, also when this device made an archive of it since; an archive by its identity where it was, and anywhere else only with the same
 * content as well, because notes copied in one go can have the same `created`. A folder by its notes, at its place.
 */
export const findPickedShare = async (pick: SharePick, tree: () => Promise<readonly TreeEntry[]>): Promise<SharePick | null> => {
  const lookUp = shareSourceLookup()
  const { chosen } = pick
  if (!lookUp || !chosen) return lookUp ? null : pick
  const { archive, created, held } = chosen.source
  const answer = await lookUp(pick.path, archive, held).catch(() => null)
  if (!answer || answer.vaultId !== chosen.vaultId) return null
  if (held !== undefined) {
    const verdict = answer.source === 'folder' ? judgeShareSource(chosen.source, answer) : null
    return verdict?.go === 'send' || verdict?.go === 'wait' ? { ...pick, chosen: { ...chosen, source: verdict.source } } : null
  }
  /** The picked note, when the answer about `path` is certainly about it. */
  const same = (path: string, at: ShareSourceAnswer): SharePick | null => {
    if (at.vaultId !== chosen.vaultId) return null
    if (archive) return at.source === 'archive' && at.archive && created && at.created === created && (at.archive === archive || Boolean(pick.content && at.content === pick.content)) ? pickOf(path, at.archive, at) : null
    if (!pick.seen || at.seen !== pick.seen) return null
    return at.source === 'archive' ? pickOf(at.readPath ?? path, at.archive, at) : pickOf(path, undefined, at)
  }
  const there = same(pick.path, answer)
  if (there) return there
  // Not readable now, or its drive is away: that is not "somewhere else".
  if (answer.source === 'none' && answer.reason === 'unreadable') return null
  const files = allFiles(await tree().catch(() => [])).filter((file) => !archive || file.archivePath)
  const found = new Map<string, SharePick>()
  let next = 0
  await Promise.all(Array.from({ length: SEARCH_AT_ONCE }, async () => {
    while (next < files.length) {
      const file = files[next++]
      const at = await lookUp(file.relativePath, archive ? file.archivePath : undefined, undefined, undefined, pick.seen).catch(() => null)
      const hit = at && same(file.relativePath, at)
      if (hit) found.set(hit.archive ?? hit.path, hit)
    }
  }))
  // Two that say so: nobody knows which one is meant.
  return found.size === 1 ? [...found.values()][0] : null
}

export const SHARE_CHANGED_MESSAGE = 'Die Notiz hat sich gerade geändert. Bitte erneut teilen.'

/**
 * The line a share that stands still shows (German; translated through en.json), in the words of the tablet app. `vault`: the
 * share belongs to a vault that is not open, so nothing here can update it.
 */
export const sharePauseLabel = (why: SharePause | 'vault'): string => (
  why === 'vault' ? 'Wird nicht aktualisiert: gehört nicht zum geöffneten Vault.' :
  why === 'missing'
    ? 'Wird nicht aktualisiert: nicht mehr gefunden. Der letzte Stand bleibt geteilt.'
    : why === 'unreadable'
      ? 'Wird nicht aktualisiert: gerade nicht vollständig lesbar. Der letzte Stand bleibt geteilt.'
      : why === 'large'
      ? 'Wird nicht aktualisiert: für eine Freigabe zu groß. Der letzte Stand bleibt geteilt.'
      : why === 'reverted'
      ? 'Pausiert: Die Umwandlung dieser Notiz wurde rückgängig gemacht. Nichts ist verloren, der letzte Stand bleibt geteilt. Teile die Notiz neu, damit Änderungen wieder ankommen.'
      : why === 'unchecked'
      ? 'Wird nicht aktualisiert: konnte noch nicht geprüft werden (keine Antwort vom Server). Der letzte Stand bleibt geteilt.'
      : 'Wird nicht aktualisiert: Unter diesem Namen liegt vielleicht eine andere Notiz. Der letzte Stand bleibt geteilt.'
)

const isAt = (path: string, place: string) => path === place || path.startsWith(`${place}/`)
const movedPath = (path: string, from: string, to: string) => (isAt(path, from) ? `${to}${path.slice(from.length)}` : path)

/**
 * Whether the note of a share is the tree entry (or lies in the folder) `path`; `file` is that entry on disk (its archive). The
 * name alone does not decide: beside a remembered archive another note may have the share's path.
 */
export const isSourceAt = (sharePath: string, source: ShareSource | undefined, path: string, file: string) => (
  source?.maybe && isAt(source.maybe.archive, file) ? true : source?.archive ? isAt(source.archive, file) : isAt(sharePath, path) && (sharePath !== path || !source?.file || file === path)
)

/** The share's path and memory after a rename or move inside the app from `from` (on disk `file`) to `to`. */
export const movedSource = (sharePath: string, source: ShareSource | undefined, change: { from: string; file: string; to: string }): { path: string; source: ShareSource | undefined } => {
  const { from, file, to } = change
  const movedArchive = (archive: string) => (archive === file && file !== from
    ? `${to.slice(0, to.length - (/\.[^./]+$/u.exec(to)?.[0].length ?? 0))}.fanote`
    : movedPath(archive, from, to))
  // Not checked yet: the archive it may be goes along, and still has to be proven.
  if (source?.maybe && isAt(source.maybe.archive, file)) return { path: source.maybe.archive === file ? to : movedPath(sharePath, from, to), source: { ...source, maybe: { ...source.maybe, archive: movedArchive(source.maybe.archive) } } }
  // A share that remembers nothing may mean the archive of that name just as well: at the new path the note proves itself.
  if (!source?.archive) return { path: movedPath(sharePath, from, to), source: source?.file ? { file: true, ...(source.held !== undefined ? { held: source.held } : {}), ...(source.lost ? { lost: source.lost } : {}) } : { gone: true } }
  return { path: source.archive === file ? to : movedPath(sharePath, from, to), source: { archive: movedArchive(source.archive), ...(source.created !== undefined ? { created: source.created } : {}) } }
}

/** What lies in shared folders, by their path, as a share remembers it (`ShareSource.held`); see `lookIntoFolders`. */
export type FoldersThere = ReadonlyMap<string, string>
/** A shared folder and what its share remembers of it. */
export type FolderMemory = { root: string; held: string }
/** What a rename or deletion still waits for looks. Several in one go share it: they do not wait longer than one. */
export type LookBudget = { left: number }
export const lookBudget = (): LookBudget => ({ left: 2_000 })

/** Whether `path` lies in the folder `root`: a change there can change what a share of the folder remembers. */
export const isInFolder = (root: string, path: string) => path !== root && isAt(path, root)
const placeIn = (root: string, path: string) => hashText(path.slice(root.length + 1).normalize('NFC'))

/**
 * What the app is about to rename or delete in shared folders, as it lies there right now, for `movedInFolder`. `file`: the entry on
 * disk, `inside`: the files below it. Only what a share remembers is asked for, at most a few dozen files whatever the folder holds.
 */
export const lookIntoFolders = async (folders: readonly FolderMemory[], changes: readonly { file: string; inside?: readonly string[] }[], vaultId: string | undefined, budget = lookBudget()): Promise<FoldersThere> => {
  const there = new Map<string, string>()
  const lookup = shareSourceLookup()
  const wanted = new Map<string, Set<string>>()
  for (const { root, held } of folders) {
    const places = new Set(notesIn(held).map((entry) => entry.split('.')[0]))
    for (const { file, inside = [] } of changes) {
      if (isInFolder(root, file)) for (const path of [file, ...inside]) if (places.has(placeIn(root, path))) wanted.set(root, (wanted.get(root) ?? new Set()).add(path))
    }
  }
  if (!lookup || !vaultId || !wanted.size || budget.left <= 0) return there
  const started = performance.now()
  const looks = Promise.all([...wanted].map(async ([root, files]) => {
    const answer = await lookup(root, undefined, undefined, [...files]).catch(() => null)
    if (answer?.vaultId === vaultId && answer.there !== undefined) there.set(root, answer.there)
  }))
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([looks, new Promise((resolve) => { timer = setTimeout(resolve, budget.left) })])
  clearTimeout(timer)
  budget.left -= performance.now() - started
  // (An answer that comes after the change says nothing about before.)
  return new Map(there)
}

/**
 * What a shared folder remembers after the app itself renamed, moved or deleted (no `to`) a note or folder in it, so that this is
 * not taken for another folder. `file`: the entry on disk, `inside`: the files below it when it is a folder, `there`: what lay in the shared
 * folders right before (`lookIntoFolders`). Another folder can have the path since the last look: only what was there exactly as
 * remembered moves or goes. A memory without notes would take any folder for the shared one, so without `there` it stays as it is.
 * A note the app wrote back after its file was gone still moves with a rename in the folder: its entry only gets the new place and proves as
 * little there as before. It never goes with a deletion. (The tablet app has the same rule.)
 */
export const movedInFolder = (root: string, source: ShareSource | undefined, change: { from: string; file: string; to?: string; inside?: readonly string[]; there?: FoldersThere }): ShareSource | undefined => {
  const { from, file, to, inside } = change
  const there = new Set(notesIn(change.there?.get(root)))
  if (!source?.held || from === root || !isAt(from, root)) return source
  const place = (path: string) => placeIn(root, path)
  const target = to === undefined || !isAt(to, root) ? undefined
    : file === from ? to : `${to.slice(0, to.length - (/\.[^./]+$/u.exec(to)?.[0].length ?? 0))}.fanote`
  const places = new Map([file, ...inside ?? []].map((path) => [place(path), target === undefined ? '' : place(movedPath(path, file, target))]))
  const held = notesIn(source.held).flatMap((entry) => {
    const [at, note] = entry.split('.')
    const next = places.get(at)
    return next === undefined || !(there.has(entry) || (next && there.has(entry.replace('.', '~')))) ? [entry] : next ? [note ? `${next}.${note}` : next] : []
  }).join(' ')
  const gone = notesIn(source.held).length - notesIn(held).length
  return held === source.held ? source : {
    ...source, held, ...(source.lost ? { lost: { ...source.lost, left: Math.max(0, source.lost.left - gone) } } : {}),
  }
}

/** Whether a shared folder remembers which note the archive at `file` is. With more notes than it remembers, also when it cannot know. */
export const remembersArchive = (root: string, source: ShareSource | undefined, file: string) => {
  const entries = notesIn(source?.held)
  const place = hashText(file.slice(root.length + 1).normalize('NFC'))
  return entries.some((entry) => entry.startsWith(`${place}.`)) || (entries.length >= HELD_NOTES && entries.every((entry) => entry.slice(0, place.length) < place))
}

/** The files on disk below the folder `path` of the tree. */
export const filesInFolder = (tree: readonly TreeEntry[], path: string): string[] => {
  const below = (entries: readonly TreeEntry[]): string[] => entries.flatMap((entry) => [entry.archivePath ?? entry.relativePath, ...below(entry.children ?? [])])
  for (const entry of tree) {
    if (entry.relativePath === path) return below(entry.children ?? [])
    if (entry.children && path.startsWith(`${entry.relativePath}/`)) return filesInFolder(entry.children, path)
  }
  return []
}
