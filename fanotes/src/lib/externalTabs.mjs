// What to do with an open note when its file changes outside FaNotes (Explorer,
// another editor, a sync tool). Everything here is pure: no DOM, no IPC. App
// gathers the facts (what the tab holds, what the file holds now) and carries
// the decision out, so the rules can be checked in plain Node.

import { noteTextFingerprint, normalizeNoteText, sameNoteText } from '../../electron/noteTextMark.mjs'

export { noteTextFingerprint, normalizeNoteText, sameNoteText }

/** The vault watcher cuts each list at this many paths; a list this long may be incomplete. */
export const WATCH_LIST_LIMIT = 500
/** How many of this app's own recent writes per note are remembered, so an autosave never looks like an outside edit. */
export const OWN_WRITE_MEMORY = 4
/** Without a matching file signature, rename candidates are only read when there are at most this many. */
export const BLIND_RENAME_LIMIT = 6

/** The newest-first list of own writes with `body` added. */
export const rememberOwnWrite = (list, body) => {
  const mark = noteTextFingerprint(body)
  return [mark, ...(Array.isArray(list) ? list : []).filter((entry) => entry !== mark)].slice(0, OWN_WRITE_MEMORY)
}

export const isOwnWrite = (list, text) => (Array.isArray(list) ? list : []).includes(noteTextFingerprint(text))

/**
 * The versions (fingerprints) a save made from `savedContent` may find in the file: that text, or an own write after it
 * that is still on its way. Anything else is an edit the tab has not seen, and the save must not replace it.
 */
export const savableVersions = (list, savedContent) => {
  const base = noteTextFingerprint(savedContent)
  const writes = Array.isArray(list) ? list : []
  const at = writes.indexOf(base)
  return [base, ...(at < 0 ? writes : writes.slice(0, at))]
}

/** The file holds `savedContent` or an own write after it: a save made from the tab may replace it. */
export const isSavedVersion = (list, savedContent, text) => savableVersions(list, savedContent).includes(noteTextFingerprint(text))

/**
 * The change list of the vault watcher as App may rely on it. The payload crosses
 * IPC unchecked; a list that reached the cap may be incomplete.
 */
export const normalizeVaultChange = (raw) => {
  const source = raw && typeof raw === 'object' ? raw : {}
  const list = (value) => (Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry).slice(0, WATCH_LIST_LIMIT) : [])
  const capped = [source.added, source.removed, source.changed].some((value) => Array.isArray(value) && value.length >= WATCH_LIST_LIMIT)
  return {
    added: list(source.added),
    removed: list(source.removed),
    changed: list(source.changed),
    unreliable: capped || source.truncated === true || !raw || typeof raw !== 'object',
  }
}

const NOTE_FILE = /\.(md|markdown|famd|pdf)$/iu

export const noteStemOf = (path) => String(path).replace(NOTE_FILE, '')

/** `md` for Markdown notes, `famd` for handwriting notes, `pdf` for PDF notes, '' for everything else. */
export const noteFamily = (path) => {
  const extension = /\.([^./\\]+)$/u.exec(String(path))?.[1]?.toLowerCase() ?? ''
  if (extension === 'md' || extension === 'markdown') return 'md'
  if (extension === 'famd' || extension === 'pdf') return extension
  return ''
}

/** The vault paths that make up one open tab: its note and the `.famd` companion that holds the ink, links and text fields. */
export const tabVaultPaths = (path) => {
  const companion = `${noteStemOf(path)}.famd`
  return companion === path ? [path] : [path, companion]
}

/** The open notes a change list is about. A list that may be incomplete, or no list at all, means all of them. */
export const implicatedTabPaths = (tabPaths, change) => {
  if (!change || change.unreliable) return [...tabPaths]
  const named = new Set([...change.added, ...change.removed, ...change.changed])
  return tabPaths.filter((path) => tabVaultPaths(path).some((candidate) => named.has(candidate)))
}

/**
 * What to do with one open note, given what its file holds now.
 *
 * `content` is the text the editor holds (typed text not yet saved included),
 * `savedContent` the text last read from or written to the file, `ownWrites` the
 * fingerprints of what this app wrote lately, `disk` what the file holds now
 * (`null` when it could not be read) and `hold` why the tab was paused earlier.
 *
 * The answer is one of
 *  - `none`      leave the tab alone,
 *  - `reload`    nothing unsaved: take the text from the file,
 *  - `adopt`     the unsaved text already equals the file: it counts as saved,
 *  - `release`   the file agrees with what the tab was based on again: lift the pause,
 *  - `deleted`   the file is gone: keep the text, pause saving,
 *  - `merge`     unsaved text and an outside edit in different places: `content` holds both,
 *  - `conflict`  both changed the same words: keep the text, pause saving.
 * Neither side is ever overwritten by a decision. `merge(base, mine, theirs)` puts two edits together, or returns null
 * (src/lib/arrivedText.ts); without it every such case is a conflict.
 */
export const decideTabReconcile = (facts) => {
  const { content, savedContent, disk, hold = null, heldExternal = null } = facts
  const ownWrites = Array.isArray(facts.ownWrites) ? facts.ownWrites : []
  if (!disk) return { action: 'none' }
  if (!disk.exists) return hold === 'deleted' ? { action: 'none' } : { action: 'deleted' }
  const onDisk = disk.content
  // The file is what this tab last read or wrote (the watcher also reports the app's own autosaves). Only a version the
  // next save may replace counts (savableVersions): an older own write that came back (a history restore, an older
  // version from the sync) is someone else's edit now, else every save were refused while this said "nothing to do".
  if (isSavedVersion(ownWrites, savedContent, onDisk)) return hold ? { action: 'release' } : { action: 'none' }
  // Somebody else wrote it. The typed text may already be the same.
  if (sameNoteText(onDisk, content)) return { action: 'adopt' }
  if (sameNoteText(content, savedContent)) return { action: 'reload', content: onDisk }
  if (hold === 'conflict' && heldExternal !== null && sameNoteText(heldExternal, onDisk)) return { action: 'none' }
  const merged = typeof facts.merge === 'function' ? facts.merge(savedContent, content, onDisk) : null
  if (typeof merged === 'string') return { action: 'merge', content: merged, external: onDisk }
  // The same words on both sides: only a choice by the user may settle this.
  return { action: 'conflict', external: onDisk }
}

/**
 * May a save that nobody typed (statistics only, `content` is what the tab was loaded with) write `content`
 * over the file? Not when the file already holds another text: the sync or another program replaced it and the
 * tab has not reloaded yet, so writing would put the old text back over the newer one. Not when the file is
 * gone either: sync applied a remote delete and the tab is not on hold yet, so writing would recreate the deleted
 * note (untracked, it would be uploaded as a new one). An untyped save carries no user text, so skipping loses
 * nothing; the tab check puts the tab on hold. A text of the app's own that is not `content` counts as another one too: it is
 * newer (an undone insertion, what was typed and saved since). `write` for an unreadable file (`disk` null, no opinion), for one that still holds `content`, or when
 * the text was typed (`content` differs from `savedContent`): that case is settled by the check on the first keystroke.
 */
export const decideUntypedSave = (facts) => {
  const { content, savedContent, disk } = facts
  if (!sameNoteText(content, savedContent)) return { action: 'write' }
  if (!disk) return { action: 'write' }
  if (!disk.exists) return { action: 'skip' }
  return { action: sameNoteText(content, disk.content) ? 'write' : 'skip' }
}

const sameSignature = (left, right) => Boolean(
  left && right && left.modifiedAt && left.modifiedAt === right.modifiedAt
  && typeof left.size === 'number' && left.size === right.size,
)

/**
 * Where a note that vanished may have gone, from the paths that appeared in the
 * same change. `before` is the file's signature (modifiedAt, size) from the tree
 * before the change, `after` the signatures of the new tree. A rename keeps
 * both. Without a matching signature a few candidates of the same kind are
 * offered anyway; the caller then compares the text. A PDF has no text to
 * compare, so only a signature match counts for it.
 */
export const renameCandidates = ({ from, added, before = null, after = new Map(), taken = [] }) => {
  const family = noteFamily(from)
  if (!family) return []
  const blocked = new Set(taken)
  const same = (Array.isArray(added) ? added : []).filter((path) => path !== from && !blocked.has(path) && noteFamily(path) === family)
  const strict = before ? same.filter((path) => sameSignature(before, after.get(path))) : []
  if (strict.length) return strict
  return family !== 'pdf' && same.length <= BLIND_RENAME_LIMIT ? same : []
}

/**
 * Renaming only `a.md` outside FaNotes leaves its `.famd` companion (ink, links,
 * text fields) behind as `a.famd`, and the tree then lists it as a note of its
 * own. Where that file belongs after the rename so that it follows the note, or
 * null when there is nothing to move. Whether the files exist is for the caller.
 */
export const companionToFollow = ({ from, to }) => {
  const stale = `${noteStemOf(from)}.famd`
  const fresh = `${noteStemOf(to)}.famd`
  return stale === from || stale === fresh ? null : { from: stale, to: fresh }
}

/** The note a conflict copy is made of: Markdown notes keep their name, other notes (handwriting, PDF) become a `.md` file of their text. */
export const conflictCopyBase = (path) => (noteFamily(path) === 'md' ? path : `${noteStemOf(path)}.md`)

/** The device name a conflict copy carries (the same default the sync engine uses). */
export const conflictDeviceName = (configured, platform) => {
  const name = typeof configured === 'string' ? configured.trim() : ''
  if (name) return name
  if (platform === 'web' || platform === 'browser-preview') return 'Browser'
  if (platform === 'win32') return 'Windows-Gerät'
  if (platform === 'darwin') return 'Mac'
  if (platform === 'linux') return 'Linux-Gerät'
  return 'Gerät'
}

/**
 * Does this save carry nothing but page statistics? Such a save is no edit (the sync does not wait for it) and never
 * creates a file that is gone. In doubt no: then it is saved like something typed.
 * For a PDF the text decides, `savedContent` is what its tab last read or saved: closing a tab or quitting saves its
 * statistics and its last typed text the same way. For the other notes the main process compares the text with the file.
 */
export const isStatisticsOnlySave = ({ untyped, quiet, historyInk, pdf, content, savedContent }) => {
  if (!untyped || historyInk) return false
  return pdf ? typeof savedContent === 'string' && content === savedContent : Boolean(quiet)
}
