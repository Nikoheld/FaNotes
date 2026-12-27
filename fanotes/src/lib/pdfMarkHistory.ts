/**
 * Undo and redo for the text marks of a PDF note, like the tablet's (desk/PdfMarkHistory.kt). A step stores what an edit took
 * off and put on, and undo applies the inverse to the marks the note has now: marks that came or went some other way in
 * between (sync, the eraser of the pen) are kept. Lives as long as the window.
 */
import { applyPdfMarkEdit, type PdfNoteMarkEdit } from './pdfMarkEdit'
import { readPdfMarks, writePdfMarks, type PdfTextMark } from './pdfTextMarks'

/** What the PDF view asks for: an edit, or a step back or forward. */
export type PdfNoteMarkRequest = PdfNoteMarkEdit | { kind: 'undo' } | { kind: 'redo' }

type Step = { removed: PdfTextMark[]; added: PdfTextMark[]; at: number }
const STEP_LIMIT = 100

export const createPdfMarkHistory = () => {
  const notes = new Map<string, { undo: Step[]; redo: Step[] }>()
  const keyOf = (mark: PdfTextMark) => JSON.stringify([mark.id, mark.page, mark.quote, mark.kind, mark.nth, mark.color, mark.pre, mark.post])
  const without = (marks: readonly PdfTextMark[], gone: readonly PdfTextMark[]) => {
    const keys = new Set(gone.map(keyOf))
    return marks.filter((mark) => !keys.has(keyOf(mark)))
  }
  return {
    /** When the next step of this direction was made; undefined without one. */
    nextAt: (path: string, direction: 'undo' | 'redo') => notes.get(path)?.[direction].at(-1)?.at,
    /** Something else was done in the note: what was taken back before it cannot come back. */
    endRedo(path: string) { const steps = notes.get(path); if (steps) steps.redo = [] },
    /** The note's text after `request`; null when nothing changes. */
    apply(path: string, content: string, request: PdfNoteMarkRequest): string | null {
      const steps = notes.get(path)
      if (request.kind !== 'undo' && request.kind !== 'redo') {
        const next = applyPdfMarkEdit(content, request)
        if (next === null) return null
        const [before, after] = [readPdfMarks(content), readPdfMarks(next)]
        const undo = [...(steps?.undo ?? []), { removed: without(before, after), added: without(after, before), at: Date.now() }]
        notes.set(path, { undo: undo.slice(-STEP_LIMIT), redo: [] })
        return next
      }
      const [from, to] = request.kind === 'undo' ? [steps?.undo, steps?.redo] : [steps?.redo, steps?.undo]
      for (let step = from?.pop(); step && to; step = from?.pop()) {
        to.push(step)
        const [off, on] = request.kind === 'undo' ? [step.added, step.removed] : [step.removed, step.added]
        const marks = readPdfMarks(content)
        const rest = without(marks, off)
        // Recoloured or cut elsewhere since: that mark is not this step's any more, and it is never there twice.
        const taken = new Set(rest.map((mark) => mark.id))
        if (without(on, marks).some((mark) => mark.id !== undefined && taken.has(mark.id))) continue
        const next = [...rest, ...without(on, marks)]
        // Taken off some other way already: the step before it is the one that is meant.
        if (next.length === marks.length && !without(next, marks).length) continue
        return writePdfMarks(content, next)
      }
      return null
    },
  }
}

/** The one history of this window: the note, its second pane and its own window share it. */
export const pdfMarkHistory = createPdfMarkHistory()
