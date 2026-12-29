// Saving the text of a plain Markdown note that was edited on the notes page.
import type { VaultBackend } from './backend'
import { VaultError } from './client'
import { bytesOf, textOf } from './files'
import { splitPayload } from '../lib/famd'

/** What the editor shows of a file: its text without the drawing inside an old note, with the line breaks a text field uses. */
export const editableText = (file: string): string => splitPayload(file).text.replace(/\r\n?/gu, '\n')

/** The file with `draft` as its text: the drawing stays byte for byte, and a file with CRLF line breaks keeps them. */
export const withText = (file: string, draft: string): string => {
  const { text, drawing } = splitPayload(file)
  const crlf = text.split('\r\n').length - 1
  const lf = text.split('\n').length - 1 - crlf
  return `${crlf > lf ? draft.replace(/\r?\n/gu, '\r\n') : draft}${drawing}`
}

/**
 * The change is "replace the text I started from" (`base`, the whole file). If the text is no longer that, nothing is
 * written. A drawing that another device changed meanwhile is taken as it is now.
 * A file that is gone stays gone: it was deleted, or the account was converted and the note now is `<name>.fanote`.
 */
export const saveNoteText = async (backend: VaultBackend, path: string, base: string, draft: string): Promise<void> => {
  const startedFrom = splitPayload(base).text
  await backend.update(path, (current) => {
    if (current === null) throw new VaultError('gone', 'The note is gone.')
    const file = textOf(current)!
    const next = withText(file, draft)
    // The text is there already: an earlier save arrived and only its answer was lost.
    if (next === file) return null
    if (splitPayload(file).text !== startedFrom) throw new VaultError('conflict', 'The note was changed elsewhere.')
    return bytesOf(next)
  })
}
