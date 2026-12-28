/**
 * Undo and redo for what happens to a whole text box: taken off, moved, made wider. Its text has the undo of its editor.
 * A step applies only to what this window left: a box that another device or window changed, moved or brought back since is
 * left alone, and the step is dropped. Lives as long as the note is open.
 */
import { sameNoteTextFieldWords } from '../../electron/noteTextFieldMerge.mjs'
import { NOTE_TEXT_FIELD_LIMIT, patchNoteTextField, type NoteTextField } from './noteTextField'
import type { NoteDepths } from './noteInsert/steps'

/** Where the key was pressed. Only the editor's own steps count for the text, only the board's for the pen. */
export type BoxStepFrom = 'text' | 'ink' | 'page'
/** `after` null: the box was taken off. `depths`: how many steps the text and the ink had then, which gives the step its place between them. */
type BoxStep = { at: number; depths: NoteDepths; before: NoteTextField; after: NoteTextField | null }
type Ask = {
  fields: readonly NoteTextField[]
  from: BoxStepFrom
  depths: NoteDepths
  /** Only a step of this box, while its text is what it was at that step (the key was pressed in the box). */
  only?: string
  /** Only a step newer (undo) or older (redo) than this moment, when another history of the note has one of then. */
  than?: number
}

const STEP_LIMIT = 100
const near = (left: number | undefined, right: number | undefined) => Math.abs((left ?? 0) - (right ?? 0)) < 1e-6
const samePlace = (left: NoteTextField, right: NoteTextField) => left.page === right.page && Boolean(left.side) === Boolean(right.side)
  && near(left.x, right.x) && near(left.y, right.y) && near(left.width, right.width) && near(left.aspect, right.aspect)
const placeOf = ({ page, side, x, y, width, aspect, form }: NoteTextField) => ({ page, side, x, y, width, aspect, form })

export const createBoxHistory = () => {
  let undo: BoxStep[] = []
  let redo: BoxStep[] = []
  /** The steps as they were before the opened page grew on screen only (HeldPlaces). */
  let stored: { undo: BoxStep[]; redo: BoxStep[] } | null = null

  const applies = (step: BoxStep, direction: 'undo' | 'redo', fields: readonly NoteTextField[]) => {
    const box = fields.find((field) => field.id === step.before.id)
    if (!step.after) return direction === 'undo' ? !box : Boolean(box) && sameNoteTextFieldWords(box!, step.before)
    return Boolean(box) && samePlace(box!, direction === 'undo' ? step.after : step.before)
  }
  const isNext = (step: BoxStep, direction: 'undo' | 'redo', { fields, from, depths, only, than }: Ask) => {
    if (than !== undefined && (direction === 'undo' ? step.at <= than : step.at >= than)) return false
    if (only !== undefined && !(step.after && step.before.id === only && fields.find((field) => field.id === only)?.text === step.after.text)) return false
    if (from === 'page') return true
    const [then, now] = [step.depths[from]?.undo ?? 0, depths[from]?.undo ?? 0]
    // Fewer steps than then: that history was dropped or begun anew, nothing in it is newer than this step.
    return direction === 'undo' ? now <= then : now === then
  }

  return {
    clear() { undo = []; redo = []; stored = null },
    add(before: NoteTextField, after: NoteTextField | null, depths: NoteDepths) {
      if (after && samePlace(before, after)) return
      undo = [...undo, { at: Date.now(), depths, before, after }].slice(-STEP_LIMIT)
      redo = []
    },
    /** Something new was written, drawn or marked: what was taken back before it cannot come back. */
    endRedo() { redo = [] },
    /** The sheet grew: every place moves with it, as the boxes do. `held`: on screen only so far. */
    grow(place: (fields: readonly NoteTextField[]) => readonly NoteTextField[], held: boolean) {
      if (held) stored ??= { undo, redo }
      const moved = (steps: BoxStep[]) => steps.map((step) => ({ ...step, before: place([step.before])[0], after: step.after && place([step.after])[0] }))
      undo = moved(undo)
      redo = moved(redo)
    },
    /** The places that were on screen only are the file's now (`kept`), or the page is shown as in the file again. */
    endHeld(kept: boolean) {
      if (stored && !kept) ({ undo, redo } = stored)
      stored = null
    },
    /** Boxes moved in another way (a section was folded or moved): places from before mean another spot now. */
    dropPlaces() {
      undo = undo.filter((step) => !step.after)
      redo = redo.filter((step) => !step.after)
    },
    /** When the next step of this direction was made; undefined without one. */
    nextAt: (direction: 'undo' | 'redo') => (direction === 'undo' ? undo : redo).at(-1)?.at,
    /** Puts the last step back: it could not be done now (the file with the box cannot be read). */
    putBack(direction: 'undo' | 'redo') {
      const [from, to] = direction === 'undo' ? [redo, undo] : [undo, redo]
      const step = from.pop()
      if (step) to.push(step)
    },
    /** The note's boxes after the step; null when no step is next. `moves`: not when that step brings a box back. */
    step(direction: 'undo' | 'redo', ask: Ask, moves = false): NoteTextField[] | null {
      const from = direction === 'undo' ? undo : redo
      for (let step = from.at(-1); step; step = from.at(-1)) {
        if (!applies(step, direction, ask.fields)) { from.pop(); continue }
        if (!isNext(step, direction, ask)) return null
        const { before, after } = step
        if (moves && direction === 'undo' && !after) return null
        if (direction === 'undo' && !after && ask.fields.length >= NOTE_TEXT_FIELD_LIMIT) return null
        from.pop()
        ;(direction === 'undo' ? redo : undo).push(step)
        if (after) return patchNoteTextField(ask.fields, before.id, placeOf(direction === 'undo' ? before : after))
        if (direction === 'redo') return ask.fields.filter((field) => field.id !== before.id)
        // Under its own id, so that what another device still writes into the box joins it instead of standing beside it as a
        // second one. Newer than the note of its deletion.
        return [...ask.fields, { ...before, updatedAt: Math.max(Date.now(), before.updatedAt ?? 0) + 2 }]
      }
      return null
    },
  }
}
