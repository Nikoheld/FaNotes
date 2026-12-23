import { mergeNoteTextFields, noteTextFieldsEqual, noteTextFieldsKnown } from '../../electron/noteTextFieldMerge.mjs'
import { parseNoteTextFields, type NoteTextField } from './noteTextField'

/**
 * Browser only: a tab that closes while a text box save is still waiting for IndexedDB loses
 * that save, because the page is gone before the read inside the merge returns. While the page
 * goes away the open note's boxes are therefore also written here, synchronously, together with
 * the disk state they were compared with. The first read or write that shows the stored boxes of
 * the note folds them back in, and the first save that reaches the disk afterwards removes the copy.
 */
const KEY = 'fanotes-text-field-rescue:'

export type NoteTextFieldRescue = { fields: NoteTextField[]; base: NoteTextField[]; at: number }

const storage = (): Storage | null => {
  try { return globalThis.localStorage ?? null } catch { return null }
}

/** `base` null: the stored boxes are not known yet, so an earlier copy was not folded in either and stays beside the boxes made since. */
export const writeNoteTextFieldRescue = (path: string, made: readonly NoteTextField[], known: readonly NoteTextField[] | null): void => {
  const earlier = known ? null : readNoteTextFieldRescue(path)
  const ids = new Set(made.map((field) => field.id))
  const fields = earlier ? [...earlier.fields.filter((field) => !ids.has(field.id)), ...made] : made
  const base = known ?? earlier?.base ?? []
  try { storage()?.setItem(KEY + path, JSON.stringify({ fields, base, at: Date.now() })) } catch { /* storage full or blocked */ }
}

export const readNoteTextFieldRescue = (path: string): NoteTextFieldRescue | null => {
  try {
    const raw = storage()?.getItem(KEY + path)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<NoteTextFieldRescue>
    return { fields: parseNoteTextFields(value.fields), base: parseNoteTextFields(value.base), at: Number(value.at) || 0 }
  } catch { return null }
}

/**
 * The kept boxes folded into the ones stored now, and what the next save has to compare with. Null when there are none
 * or the disk has them all already (the copy is gone then).
 */
export const foldNoteTextFieldRescue = (path: string, stored: readonly NoteTextField[]): { fields: NoteTextField[]; known: NoteTextField[] } | null => {
  const rescue = readNoteTextFieldRescue(path)
  if (!rescue) return null
  const fields = parseNoteTextFields(mergeNoteTextFields(rescue.base, rescue.fields, stored))
  if (noteTextFieldsEqual(fields, stored)) {
    clearNoteTextFieldRescue(path)
    return null
  }
  return { fields, known: noteTextFieldsKnown(rescue.base, fields, stored) }
}

export const clearNoteTextFieldRescue = (path: string): void => {
  try { storage()?.removeItem(KEY + path) } catch { /* nothing to clear */ }
}
