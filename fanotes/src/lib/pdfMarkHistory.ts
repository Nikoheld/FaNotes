/**
 * Undo and redo for the text marks of a PDF note, like the tablet's (desk/PdfMarkHistory.kt). A step stores what an edit took
 * off and put on, and undo applies the inverse to the marks the note has now: marks that came or went some other way in
 * between (sync, the eraser of the pen) are kept.
 *
 * The steps belong to a note, not to a name: they follow it when it is renamed or moved, and end with the trash, another folder
 * of notes and the last view of the note. Another program or device can put another file under the name at any time, so a step
 * is only taken when the note is provably the one it was made in (`checked` for the PDF, `sameText` for the text); else all
 * its steps are dropped. A step too few is harmless, one in the wrong note is not.
 */
import { noteMoveTurn, notePathNow } from './noteMoves'
import { applyPdfMarkEdit, type PdfNoteMarkEdit } from './pdfMarkEdit'
import { readPdfMarks, writePdfMarks, type PdfTextMark } from './pdfTextMarks'

/** What the PDF view asks for: an edit, or a step back or forward. */
export type PdfNoteMarkRequest = PdfNoteMarkEdit | { kind: 'undo' } | { kind: 'redo' }

/** What says which note a path holds: its PDF file as it is on disk, and when the note was made. Null: that cannot be read. */
export type PdfNoteProof = { file: string; made: string | null } | null
type Step = { removed: PdfTextMark[]; added: PdfTextMark[]; at: number; proof: Promise<PdfNoteProof> }
type Note = {
  /** The name the note had at `turn` (lib/noteMoves.ts). */
  path: string
  turn: number
  undo: Step[]
  redo: Step[]
  /** The marks and the other text as the last edit or step left them. */
  marks: PdfTextMark[]
  text: string
  /** The note was made at the same time as the one of the steps, by the last check. */
  sameMade: boolean
}
const STEP_LIMIT = 100
/** How long a key waits for a drive that does not answer. Then the steps are dropped. */
const PROOF_WAIT_MS = 1000
const COMMENT = /<!--[\s\S]*?-->/gu

export const createPdfMarkHistory = (proofOf: (path: string) => Promise<PdfNoteProof> = async () => ({ file: '', made: null })) => {
  let notes: Note[] = []
  let busy = 0
  let queue: Promise<void> = Promise.resolve()
  const keyOf = (mark: PdfTextMark) => JSON.stringify([mark.id, mark.page, mark.quote, mark.kind, mark.nth, mark.color, mark.pre, mark.post])
  const without = (marks: readonly PdfTextMark[], gone: readonly PdfTextMark[]) => {
    const keys = new Set(gone.map(keyOf))
    return marks.filter((mark) => !keys.has(keyOf(mark)))
  }
  const textOf = (content: string) => content.replace(COMMENT, '').trim()
  /** The note that is at `path` now; notes that are gone are forgotten on the way. */
  const at = (path: string) => {
    const now = noteMoveTurn()
    notes = notes.filter((note) => {
      const moved = note.turn === now ? note.path : notePathNow(note.path, note.turn)
      if (moved === null) return false
      note.path = moved
      note.turn = now
      return true
    })
    return notes.find((note) => note.path === path)
  }
  const forget = (gone: Note) => { notes = notes.filter((note) => note !== gone) }
  const prove = (path: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PROOF_WAIT_MS) })
    return Promise.race([proofOf(path).catch(() => null), late]).finally(() => clearTimeout(timer))
  }
  /** Whether `content` is still the text of the note: untouched, or with one of its marks, or in a note made at the same time. */
  const sameText = (note: Note, content: string, marks: readonly PdfTextMark[]) => {
    if (textOf(content) !== note.text) return false
    if (note.sameMade || (marks.length === note.marks.length && !without(marks, note.marks).length)) return true
    const ids = new Set(note.marks.map((mark) => mark.id))
    return marks.some((mark) => ids.has(mark.id))
  }
  const check = async (path: string, direction: 'undo' | 'redo') => {
    const note = at(path)
    const step = note?.[direction].at(-1)
    if (!note || !step) return
    const [then, now] = await Promise.all([step.proof, prove(path)])
    if (!then || !now || then.file !== now.file || (then.made && now.made && then.made !== now.made)) { forget(note); return }
    note.sameMade = Boolean(then.made && now.made)
  }
  return {
    /** When the next step of this direction was made; undefined without one. */
    nextAt: (path: string, direction: 'undo' | 'redo') => at(path)?.[direction].at(-1)?.at,
    /** Something else was done in the note: what was taken back before it cannot come back. */
    endRedo(path: string) { const note = at(path); if (note) note.redo = [] },
    /** Only notes that are still open somewhere keep their steps. */
    keep(open: ReadonlySet<string>) { at(''); notes = notes.filter((note) => open.has(note.path)) },
    /** The note's file is gone, or another one took its name. */
    forget(path: string) { const note = at(path); if (note) forget(note) },
    /**
     * Before `apply`: settled once the PDF at `path` is known to be the one of the next step (or the steps are dropped). Null when
     * there is nothing to look at. What is asked for one after the other comes in that order.
     */
    checked(path: string, kind: PdfNoteMarkRequest['kind']): Promise<void> | null {
      const direction = kind === 'undo' || kind === 'redo' ? kind : null
      if (!busy && !(direction && at(path)?.[direction].length)) return null
      busy += 1
      queue = queue.then(() => (direction ? check(path, direction) : undefined)).finally(() => { busy -= 1 })
      return queue
    },
    /** The note's text after `request`; null when nothing changes. */
    apply(path: string, content: string, request: PdfNoteMarkRequest): string | null {
      const known = at(path)
      if (request.kind !== 'undo' && request.kind !== 'redo') {
        const next = applyPdfMarkEdit(content, request)
        if (next === null) return null
        const [before, after] = [readPdfMarks(content), readPdfMarks(next)]
        const note = known ?? { path, turn: noteMoveTurn(), undo: [], redo: [], marks: [], text: '', sameMade: false }
        if (!known) notes.push(note)
        else if (note.undo.length && !sameText(note, content, before)) note.undo = []
        note.undo = [...note.undo, { removed: without(before, after), added: without(after, before), at: Date.now(), proof: prove(path) }].slice(-STEP_LIMIT)
        Object.assign(note, { redo: [], marks: after, text: textOf(next) })
        return next
      }
      if (!known) return null
      const marks = readPdfMarks(content)
      if (!sameText(known, content, marks)) { forget(known); return null }
      const [from, to] = request.kind === 'undo' ? [known.undo, known.redo] : [known.redo, known.undo]
      for (let step = from.pop(); step; step = from.pop()) {
        to.push(step)
        const [off, on] = request.kind === 'undo' ? [step.added, step.removed] : [step.removed, step.added]
        const rest = without(marks, off)
        // Recoloured or cut elsewhere since: that mark is not this step's any more, and it is never there twice.
        const taken = new Set(rest.map((mark) => mark.id))
        if (without(on, marks).some((mark) => mark.id !== undefined && taken.has(mark.id))) continue
        const next = [...rest, ...without(on, marks)]
        // Taken off some other way already: the step before it is the one that is meant.
        if (next.length === marks.length && !without(next, marks).length) continue
        const text = writePdfMarks(content, next)
        known.marks = readPdfMarks(text)
        return text
      }
      return null
    },
  }
}

/** When the note was made, from the file it is in now; null when that is not known. */
export const noteMade = async (path: string): Promise<string | null> => {
  const stats = await window.fanotes.readNotePageStats?.(path)
  const made = stats && typeof stats === 'object' && 'createdAt' in stats ? stats.createdAt : null
  return typeof made === 'string' ? made : null
}

export const pdfNoteProof = async (path: string): Promise<PdfNoteProof> => {
  // No such call in the browser version, where no other program reaches the files.
  const [file, made] = await Promise.all([window.fanotes.notePdfFile?.(path) ?? '', noteMade(path).catch(() => null)])
  return { file, made }
}

/** The one history of this window: the note, its second pane and its own window share it. */
export const pdfMarkHistory = createPdfMarkHistory(pdfNoteProof)
