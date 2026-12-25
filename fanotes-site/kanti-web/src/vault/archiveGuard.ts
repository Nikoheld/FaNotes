// Tasks and calendar of a vault that keeps them as `.fanote` archives. This app cannot read or write those archives,
// and a `.md` written beside one would be a second task list or calendar that the other apps never read (Kotlin
// vault/FanoteManagedNotes.kt: the archive wins). So nothing writes the `.md` while its archive exists.
import type { VaultBackend } from './backend'
import { VaultError } from './client'
import { CALENDAR_NOTE_PATH, HOMEWORK_NOTE_PATH } from './files'

const ARCHIVES: Record<string, string> = { [HOMEWORK_NOTE_PATH]: 'Hausaufgaben.fanote', [CALENDAR_NOTE_PATH]: 'Kalender.fanote' }

export class ArchivedNoteError extends Error {
  constructor(readonly path: string) {
    super(`${path} is kept as a .fanote archive in this vault.`)
    this.name = 'ArchivedNoteError'
  }
}

/** Whether the managed note `path` has an archive in the vault. A damaged archive is there all the same. */
export const hasArchive = async (backend: VaultBackend, path: string): Promise<boolean> => {
  const archive = ARCHIVES[path]
  if (!archive) return false
  try { return (await backend.read(archive)).bytes !== null } catch (problem) {
    if (problem instanceof VaultError && problem.code === 'corrupt') return true
    throw problem
  }
}

/** The vault as the pages may write it. */
export const guardArchivedNotes = (backend: VaultBackend): VaultBackend => {
  const refuse = async (path: string) => {
    if (!ARCHIVES[path]) return
    // Looked up at the moment of the write: another device may have made the archive since the page loaded.
    await backend.sync?.()
    if (await hasArchive(backend, path)) throw new ArchivedNoteError(path)
  }
  return {
    read: (path) => backend.read(path),
    // Inside the change, so that it is asked again when the upload was stale and the change is applied anew.
    update: (path, mutate) => backend.update(path, async (current) => { await refuse(path); return mutate(current) }),
    create: async (path, bytes) => { await refuse(path); await backend.create(path, bytes) },
    remove: (path) => backend.remove(path),
    list: () => backend.list(),
    sync: async () => { await backend.sync?.() },
  }
}
