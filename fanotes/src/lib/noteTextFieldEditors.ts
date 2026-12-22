import type { ComponentType } from 'react'
import type { NoteTextFieldEditorProps } from '../components/NoteTextFieldEditor'
import type { MarkdownEditorHandle } from '../components/MarkdownEditor'

/**
 * The editors of text boxes on a sheet. A box is shown as rendered Markdown; only the box being edited has an editor
 * (the note editor, components/NoteTextFieldEditor.tsx), so a page with 100 boxes holds at most one.
 */

let loaded: ComponentType<NoteTextFieldEditorProps> | null = null
let loading: Promise<ComponentType<NoteTextFieldEditorProps>> | null = null

/** Starts loading the editor (a separate chunk shared with the note editor). Safe to call again. */
export const loadNoteTextFieldEditor = (): Promise<ComponentType<NoteTextFieldEditorProps>> => {
  loading ??= import('../components/NoteTextFieldEditor').then((module) => {
    loaded = module.NoteTextFieldEditor
    return loaded
  }, (error: unknown) => {
    // A failed load (offline update, missing chunk) is tried again on the next call; the box falls back to a plain field.
    loading = null
    throw error
  })
  return loading
}

/** The editor component once it is loaded, else null (the box then edits in a plain field for that edit). */
export const loadedNoteTextFieldEditor = () => loaded

const editors = new Map<string, MarkdownEditorHandle>()

export const registerNoteTextFieldEditor = (id: string, handle: MarkdownEditorHandle): (() => void) => {
  editors.set(id, handle)
  return () => { if (editors.get(id) === handle) editors.delete(id) }
}

/** The handle of the editor of box `id` while it is being edited (toolbar actions go through it). */
export const noteTextFieldEditor = (id: string): MarkdownEditorHandle | undefined => editors.get(id)

/** Hands every pending keystroke of an open box editor to the app now (save, window close, rescue copy). */
export const flushNoteTextFieldEditors = () => {
  for (const handle of editors.values()) handle.flushChanges()
}

/** The editor of the box that has the keyboard right now (a shortcut such as the date stamp writes into it, not into the note). */
export const focusedNoteTextFieldEditor = (): MarkdownEditorHandle | undefined => {
  const id = document.activeElement?.closest('[data-note-text-field-editor]')?.getAttribute('data-note-text-field-editor')
  return id ? editors.get(id) : undefined
}

/** The note's own editor, not the editor of a box being edited on the same sheet. */
export const NOTE_EDITOR_SELECTOR = '.markdown-editor:not(.is-embedded)'
export const NOTE_TEXT_SELECTOR = '.markdown-editor:not(.is-embedded) .cm-content'
