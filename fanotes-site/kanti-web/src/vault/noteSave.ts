// Saving the text of a plain Markdown note that was edited on the notes page.
import type { VaultBackend } from './backend'
import { VaultError } from './client'
import { bytesOf, textOf } from './files'

/**
 * The change is "replace the text I started from". If the file is no longer what I started from, nothing is written.
 * A file that is gone stays gone: it was deleted, or the account was converted and the note now is `<name>.fanote`.
 */
export const saveNoteText = async (backend: VaultBackend, path: string, base: string, draft: string): Promise<void> => {
  await backend.update(path, (current) => {
    if (current === null) throw new VaultError('gone', 'The note is gone.')
    // The text is there already: an earlier save arrived and only its answer was lost.
    if (textOf(current) === draft) return null
    if (textOf(current) !== base) throw new VaultError('conflict', 'The note was changed elsewhere.')
    return bytesOf(draft)
  })
}
