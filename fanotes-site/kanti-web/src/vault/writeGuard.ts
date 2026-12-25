// The vault as the pages may write it: every write asks first, at the moment of the write, whether it may happen.
import { whileHeld } from '../lib/update'
import type { VaultBackend } from './backend'
import { VaultError } from './client'
import { isConverting } from './format'
import { ARCHIVE_PATHS, ArchivedNoteError, hasArchive } from './managed'

export const guardWrites = (backend: VaultBackend): VaultBackend => {
  const refuse = async (path: string) => {
    // What another device did since the page loaded.
    await backend.sync?.()
    const state = await backend.formatState?.()
    if (state && isConverting(state)) throw new VaultError('converting', 'The account is being converted.')
    if (state === 'unknown') throw new VaultError('unconfirmed', 'The server did not say where the account stands.')
    // A `.md` beside its archive would be a second task list or calendar.
    if (ARCHIVE_PATHS[path] && await hasArchive(backend, path)) throw new ArchivedNoteError(path)
  }
  return {
    read: (path) => backend.read(path),
    // Inside the change, so that it is asked again when the upload was stale and the change is applied anew.
    update: (path, mutate, options) => whileHeld(() => backend.update(path, async (current) => { await refuse(path); return mutate(current) }, options)),
    create: (path, bytes) => whileHeld(async () => {
      await refuse(path)
      // A note file beside `<name>.fanote` would be a second file of that note.
      const family = /\.(?:md|markdown|famd|pdf)$/iu.exec(path)
      if (family && (await backend.read(`${path.slice(0, -family[0].length)}.fanote`)).bytes !== null) throw new VaultError('conflict', 'A file with this name already exists.')
      await backend.create(path, bytes)
    }),
    remove: (path) => whileHeld(async () => { await refuse(path); await backend.remove(path) }),
    list: () => backend.list(),
    sync: async () => { await backend.sync?.() },
    formatState: backend.formatState && (() => backend.formatState!()),
    formatStamp: backend.formatStamp && (() => backend.formatStamp!()),
  }
}
