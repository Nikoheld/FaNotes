// The one gate in front of every upload that happens by itself: live links and shared folders (share.ts), shares with a
// person (userShares.ts) and editable links (collab/publicShareLive.ts). Rule: only the exact file, the archive the
// share remembers, or one that is proven to be the note is sent, never a note that merely has the name now or that an alias names. Not sure: nothing is sent, the server
// keeps the last version, and the share says why (`SharePause`).
//
// electron/share-source.cjs finds the facts; this file decides. A caller reads the note between two looks at them
// (`readShareSource`), so a note that is swapped, or a vault that is changed, while it is read is not sent either.
// Not for exports, AI or opening a note: those may take the note the tree shows.
import type { ShareSourceAnswer } from '../../types'

/**
 * What a share remembers of its note on this device. `archive` + `created` name one note for life (`created` never changes and
 * tells two notes of one name apart). `file`: it was the loose file at the share's path. `beside`: the archive of the same name
 * that lay next to that file when it was last known to be the right one. `past`: the conversions of earlier files of this path that
 * were known then; one more means that the shared file itself may be the archive now, and the file another note. `gone`: the note was deleted, moved away or missing
 * since, so whatever has its name now must prove itself.
 */
export type ShareSource = { archive?: string; created?: string; file?: true; beside?: string; past?: string; gone?: true }

/**
 * Why a share stands still. `missing`: nothing there. `other`: something else has the name, or it is not sure. `unreadable`:
 * the note, or a part of it (handwriting that is damaged or not synced yet), cannot be read. `large`: more than a share holds.
 */
export type SharePause = 'missing' | 'other' | 'unreadable' | 'large'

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
  const source: ShareSource = {
    ...(archive && /\.fanote$/iu.test(archive) ? { archive, ...(created !== undefined ? { created } : {}) } : raw.file === true ? { file: true as const, ...(beside !== undefined ? { beside } : {}), ...(past !== undefined ? { past } : {}) } : {}),
    ...(raw.gone === true ? { gone: true as const } : {}),
  }
  return Object.keys(source).length ? source : undefined
}

export const parseSharePause = (value: unknown): SharePause | undefined => (value === 'missing' || value === 'other' || value === 'unreadable' || value === 'large' ? value : undefined)

/** `exact`: the share takes another file for its note (an archive it does not remember): only the very same content proves it. */
type Verdict = { go: 'send' | 'ask'; readPath: string; source: ShareSource; exact?: true } | { go: 'stop'; why: SharePause; source: ShareSource | undefined }

const looseSource = (answer: ShareSourceAnswer): ShareSource => ({ file: true, ...(answer.rival !== undefined ? { beside: answer.rival } : {}), ...(answer.past !== undefined ? { past: answer.past } : {}) })

/** The rule. `ask`: the name is right but the note is not certain; only the text the server has can prove it. */
export const judgeShareSource = (known: ShareSource | undefined, answer: ShareSourceAnswer): Verdict => {
  const stop = (why: SharePause, source = known): Verdict => ({ go: 'stop', why, source })
  if (answer.source === 'none') {
    if (answer.reason === 'unreadable') return stop('unreadable')
    // An archive is recognised when it is back; a loose file has nothing to recognise it by.
    return stop('missing', known?.archive ? known : { ...known, gone: true })
  }
  const readPath = answer.readPath ?? ''
  if (!readPath) return stop('unreadable')
  if (known?.archive) {
    // Converted back; the file there now need not be the one that was written then.
    if (answer.source === 'file' && answer.proven) return { go: 'ask', readPath, source: looseSource(answer), exact: true }
    if (answer.source !== 'archive' || answer.archive !== known.archive) return stop('other')
    if (known.created !== undefined && known.created !== answer.created) return stop('other')
    if (answer.hidden) return stop('other')
    // A share with a person knows only the archive's name at first (another device made the share, or an older version).
    // With its identity the archive is the note, also when it was in the trash since.
    const source = { archive: known.archive, created: answer.created ?? '' }
    return known.created ? { go: 'send', readPath, source } : { go: 'ask', readPath, source, exact: true }
  }
  if (answer.hidden) return stop('other')
  if (answer.source === 'folder') return { go: known?.gone ? 'ask' : 'send', readPath, source: { file: true } }
  if (answer.source === 'file') {
    const newRival = answer.rival !== undefined && known?.beside !== answer.rival
    const converted = answer.past !== undefined && known?.past !== answer.past
    return { go: known?.gone || newRival || converted ? 'ask' : 'send', readPath, source: looseSource(answer) }
  }
  // An archive this share does not remember. Only this device's own conversion of the shared file says enough alone, and that is one
  // the share has not heard of yet: an earlier one was of another file of this name, as is an archive that lay beside the file
  // already. An alias, or the name, says which archive to look at; its content has to be the shared one.
  const own = answer.proven && known?.file && !known.gone && answer.past !== undefined && known.past !== answer.past
    && known.beside !== answer.created && (answer.rival === undefined || known.beside === answer.rival)
  const source = { archive: answer.archive, created: answer.created ?? '' }
  return own ? { go: 'send', readPath, source } : { go: 'ask', readPath, source, exact: true }
}

const sameAnswer = (left: ShareSourceAnswer, right: ShareSourceAnswer) => (
  left.vaultId === right.vaultId && left.source === right.source && left.readPath === right.readPath
  && left.archive === right.archive && left.created === right.created && left.rival === right.rival && left.past === right.past && Boolean(left.hidden) === Boolean(right.hidden)
)

/** One look without reading the note. Null: another vault is open, or the desktop did not answer. */
export async function lookAtShareSource(input: { path: string; known: ShareSource | undefined; vaultId: string | null; rawArchive?: boolean }) {
  const answer = await shareSourceLookup()?.(input.path, input.known?.archive).catch(() => null)
  if (!answer || (input.vaultId !== null && answer.vaultId !== input.vaultId)) return null
  return judgeShareSource(input.known, input.rawArchive && answer.source === 'archive' ? { ...answer, hidden: false } : answer)
}

/**
 * Reads the shared note for an upload, or says why nothing may be sent. `read` gets the path the app reads the note under
 * (`doubt`: whether the note still has to be proven, so nothing remembered by path may be used) and must throw when anything of it cannot be read. `proves` compares what was read with what the server has; it is only asked
 * when the name alone does not decide, and its failure (offline) means no (`exact`: see Verdict).
 */
export async function readShareSource<T>(input: {
  path: string
  known: ShareSource | undefined
  /** The share's vault; null: the web app, which has one. */
  vaultId: string | null
  read: (readPath: string, doubt?: boolean) => Promise<T>
  proves?: (value: T, exact: boolean) => Promise<boolean>
  /** The caller reads the archive itself by its path (shares with a person): loose files of its name do not matter. */
  rawArchive?: boolean
}): Promise<ShareSourceOutcome<T>> {
  const lookUp = shareSourceLookup()
  if (!lookUp) return { ok: true, value: await input.read(input.path), source: input.known ?? {}, readPath: input.path }
  const look = async () => {
    const answer = await lookUp(input.path, input.known?.archive)
    return input.rawArchive && answer.source === 'archive' ? { ...answer, hidden: false } : answer
  }
  const before = await look().catch(() => null)
  if (!before) return { ok: false, why: 'moved' }
  if (input.vaultId !== null && before.vaultId !== input.vaultId) return { ok: false, why: 'vault' }
  const verdict = judgeShareSource(input.known, before)
  if (verdict.go === 'stop') return { ok: false, why: verdict.why, source: verdict.source }
  let value: T | undefined
  let failed: SharePause | null = null
  try { value = await input.read(verdict.readPath, verdict.go === 'ask') } catch (error) { failed = pauseOfError(error) }
  // The note may have been swapped, or the vault changed, while it was read.
  const after = await look().catch(() => null)
  if (!after || !sameAnswer(before, after)) return { ok: false, why: 'moved' }
  if (failed) return { ok: false, why: failed, source: input.known }
  if (verdict.go === 'ask' && !await (input.proves?.(value as T, verdict.exact === true) ?? Promise.resolve(false)).catch(() => false)) return { ok: false, why: 'other', source: input.known }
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
      : 'Wird nicht aktualisiert: Unter diesem Namen liegt vielleicht eine andere Notiz. Der letzte Stand bleibt geteilt.'
)

const isAt = (path: string, place: string) => path === place || path.startsWith(`${place}/`)
const movedPath = (path: string, from: string, to: string) => (isAt(path, from) ? `${to}${path.slice(from.length)}` : path)

/**
 * Whether the note of a share is the tree entry (or lies in the folder) `path`; `file` is that entry on disk (its archive). The
 * name alone does not decide: beside a remembered archive another note may have the share's path.
 */
export const isSourceAt = (sharePath: string, source: ShareSource | undefined, path: string, file: string) => (
  source?.archive ? isAt(source.archive, file) : isAt(sharePath, path) && (sharePath !== path || !source?.file || file === path)
)

/** The share's path and memory after a rename or move inside the app from `from` (on disk `file`) to `to`. */
export const movedSource = (sharePath: string, source: ShareSource | undefined, change: { from: string; file: string; to: string }): { path: string; source: ShareSource | undefined } => {
  const { from, file, to } = change
  // A share that remembers nothing may mean the archive of that name just as well: at the new path the note proves itself.
  if (!source?.archive) return { path: movedPath(sharePath, from, to), source: source?.file ? { file: true } : { gone: true } }
  const archive = source.archive === file && file !== from
    ? `${to.slice(0, to.length - (/\.[^./]+$/u.exec(to)?.[0].length ?? 0))}.fanote`
    : movedPath(source.archive, from, to)
  return { path: source.archive === file ? to : movedPath(sharePath, from, to), source: { archive, ...(source.created !== undefined ? { created: source.created } : {}) } }
}
