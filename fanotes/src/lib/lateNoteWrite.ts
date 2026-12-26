// Writing into a note that is not open: its text is read, changed and written back. The sync, an add-on, another program or
// the user (the note is opened and typed in) may write the same note between the two. So the write names the version it was
// made from, the main process checks that on the file under its lock (note-save-guard.cjs), and when it refuses, the change is
// made once more on the newer text. After a few tries the newer file stays as it is and the caller is told.
import { noteTextFingerprint } from './externalTabs.mjs'
import { isStaleNoteError } from './tabSaveFlow'

const ATTEMPTS = 3

export { noteTextFingerprint }

/** The note kept changing: nothing was written. */
export class NoteInUseError extends Error {
  constructor() { super('Die Notiz wird gerade bearbeitet. Versuche es gleich noch einmal. Es wurde nichts überschrieben.') }
}

export type LateNoteIo = {
  read: (path: string) => Promise<string>
  write: (path: string, text: string, guard: { expect: string[] }) => Promise<unknown>
  /** The note is open: its text there is changed instead (its own save writes it). False when it is not open. */
  inOpenNote: (path: string, change: (text: string) => string) => boolean
}

/** Runs `attempt` until the file was not replaced under it, at most three times. */
export const againWhenReplaced = async <T>(attempt: () => Promise<T>): Promise<T> => {
  for (let round = 1; ; round += 1) {
    try {
      return await attempt()
    } catch (error) {
      if (!isStaleNoteError(error)) throw error
      if (round >= ATTEMPTS) throw new NoteInUseError()
    }
  }
}

export const rewriteNoteText = (io: LateNoteIo, path: string, change: (text: string) => string): Promise<void> => againWhenReplaced(async () => {
  if (io.inOpenNote(path, change)) return
  const text = await io.read(path)
  // Opened while it was read.
  if (io.inOpenNote(path, change)) return
  const next = change(text)
  if (next !== text) await io.write(path, next, { expect: [noteTextFingerprint(text)] })
})
