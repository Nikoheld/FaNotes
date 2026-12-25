// Where the task list and the calendar live: in `Hausaufgaben.fanote`/`Kalender.fanote` when that exists, else in the
// `.md` (as the desktop and Kotlin vault/FanoteManagedNotes.kt). A save writes exactly one of the two, the one it has
// just read; the other is never touched.
import type { VaultBackend } from './backend'
import { VaultError } from './client'
import { CALENDAR_NOTE_PATH, HOMEWORK_NOTE_PATH, bytesOf, textOf } from './files'
import { ManagedArchiveError, changeArchiveNote, newArchiveNote, readArchiveNote } from './managedArchive'

export const ARCHIVE_PATHS: Record<string, string> = { [HOMEWORK_NOTE_PATH]: 'Hausaufgaben.fanote', [CALENDAR_NOTE_PATH]: 'Kalender.fanote' }

export class ArchivedNoteError extends Error {
  constructor(readonly path: string) {
    super(`${path} is kept as a .fanote archive in this vault.`)
    this.name = 'ArchivedNoteError'
  }
}

/** What was decided before the write no longer holds: decide again. */
class Moved extends Error {}

/** The archive bytes, or null when there is none. A file that arrives damaged is there all the same. */
const readArchive = async (backend: VaultBackend, path: string): Promise<Uint8Array | null> => {
  try { return (await backend.read(path)).bytes } catch (problem) {
    if (problem instanceof VaultError && problem.code === 'corrupt') throw new ManagedArchiveError('damaged', problem.message)
    throw problem
  }
}

/** Whether the managed note `path` has an archive in the vault. */
export const hasArchive = async (backend: VaultBackend, path: string): Promise<boolean> => {
  const archive = ARCHIVE_PATHS[path]
  if (!archive) return false
  try { return (await readArchive(backend, archive)) !== null } catch (problem) {
    if (problem instanceof ManagedArchiveError) return true
    throw problem
  }
}

export interface ManagedNote {
  /** Null when there is no such note yet. */
  text: string | null
  /** An archive holds the note and an older `.md` lies beside it: the FaNotes apps unite the two. */
  secondFile: boolean
}

/** Throws ManagedArchiveError for an archive that cannot be read: never an empty list in its place. */
export const readManaged = async (backend: VaultBackend, path: string): Promise<ManagedNote> => {
  let archive = await readArchive(backend, ARCHIVE_PATHS[path])
  if (archive === null) {
    const md = (await backend.read(path)).bytes
    if (md !== null) return { text: textOf(md), secondFile: false }
    // Neither: the account may have been converted between the two looks. Look once more before saying "empty".
    await backend.sync?.()
    archive = await readArchive(backend, ARCHIVE_PATHS[path])
    if (archive === null) return { text: textOf((await backend.read(path)).bytes), secondFile: false }
  }
  const [text, md] = await Promise.all([readArchiveNote(archive), backend.read(path).then((file) => file.bytes !== null, () => true)])
  return { text, secondFile: md }
}

const ATTEMPTS = 3

/**
 * Applies `change` to the note's fresh text and writes it where the note lives, against the revision that was read.
 * Every attempt, also the one after a 409 inside `backend.update`, looks again which file that is. Resolves to the
 * written text, or null when `change` left it.
 */
export const editManaged = async (backend: VaultBackend, path: string, change: (text: string | null) => string | null, now: () => Date = () => new Date()): Promise<string | null> => {
  const archivePath = ARCHIVE_PATHS[path]
  const title = path.replace(/\.md$/u, '')
  for (let attempt = 1; ; attempt += 1) {
    await backend.sync?.()
    const decidedOn = await backend.formatStamp?.()
    // Asked again with what the check just before the write heard: another state or conversion run decides anew.
    const stillHolds = async () => { if ((await backend.formatStamp?.()) !== decidedOn) throw new Moved() }
    let written: string | null = null
    try {
      const inArchive = (await readArchive(backend, archivePath)) !== null
      const md = inArchive ? null : (await backend.read(path)).bytes
      if (inArchive) {
        await backend.update(archivePath, async (current) => {
          await stillHolds()
          if (current === null) throw new Moved()
          return changeArchiveNote(current, (text) => { written = change(text); return written }, now())
        })
      } else if (md === null && (await backend.formatState?.()) === 'converted') {
        // No list yet in an account that uses archives: the first one is an archive.
        await backend.update(archivePath, async (current) => {
          await backend.sync?.()
          await stillHolds()
          if (current !== null || (await backend.read(path)).bytes !== null) throw new Moved()
          written = change(null)
          return written === null ? null : newArchiveNote(title, written, now())
        }, { anew: true })
      } else {
        await backend.update(path, async (current) => {
          await stillHolds()
          // Gone since it was read (the account was converted meanwhile): it must not come back.
          if ((current === null && md !== null) || await hasArchive(backend, path)) throw new Moved()
          written = change(textOf(current))
          return written === null ? null : bytesOf(written)
        }, { anew: md === null })
      }
      return written
    } catch (problem) {
      if (!(problem instanceof Moved) && !(problem instanceof ArchivedNoteError)) throw problem
      if (attempt === ATTEMPTS) throw new VaultError('conflict', 'The file was changed elsewhere again and again. Nothing was overwritten.')
    }
  }
}
