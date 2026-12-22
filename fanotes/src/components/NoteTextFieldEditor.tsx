import { useEffect, useRef } from 'react'
import MarkdownEditor, { type MarkdownEditorHandle, type MarkdownEditorSettings } from './MarkdownEditor'
import { registerNoteTextFieldEditor } from '../lib/noteTextFieldEditors'
import { NOTE_TEXT_FIELD_MAX_CHARS } from '../lib/noteTextField'
import { uiText } from '../i18n'
import './noteTextFieldEditor.css'

export type NoteTextFieldEditorProps = {
  id: string
  text: string
  settings: MarkdownEditorSettings
  /** The open note: relative pictures resolve against its folder. */
  notePath: string
  /** Folded headings are remembered under it, on this device. */
  foldKey?: string
  /** Undo history key: kept while the box is not being edited. */
  historyKey: string
  /** Where the caret goes when the editor opens. */
  caret: number | 'all' | 'end'
  /** The editor opened on a click in a table cell (offset in the text, row, column, and the click's screen point). */
  table?: { offset: number; row: number; column: number; x: number; y: number }
  onChange: (id: string, text: string) => void
  /** Escape: leave the box. */
  onEscape: () => void
  onOpenLink?: (href: string) => void
  /** A window that only shows the note: the text can be selected and copied, not changed. */
  readOnly?: boolean
}

/**
 * The editor of the one text box being edited: the same CodeMirror editor as a note (live preview, tables, lists, math, links,
 * spelling, autocorrect, undo, Word-like keys), built when the box takes the keyboard and destroyed when it lets go.
 */
export function NoteTextFieldEditor({ id, text, settings, notePath, foldKey, historyKey, caret, table, onChange, onEscape, onOpenLink, readOnly = false }: NoteTextFieldEditorProps) {
  const handle = useRef<MarkdownEditorHandle>(null)
  // The toolbar of the sheet formats the box through this handle while it is being edited.
  useEffect(() => (handle.current ? registerNoteTextFieldEditor(id, handle.current) : undefined), [id])
  const escape = useRef(onEscape)
  escape.current = onEscape
  const report = useRef(onChange)
  report.current = onChange
  return (
    <MarkdownEditor
      ref={handle}
      content={text}
      onChange={(next) => report.current(id, next)}
      onSave={(next) => report.current(id, next)}
      settings={{ ...settings, showLineNumbers: false }}
      paperMode
      readOnly={readOnly}
      notePath={notePath}
      foldKey={foldKey}
      onOpenLink={onOpenLink}
      ariaLabel={uiText('Textfeld', 'Text field')}
      embedded={{ onEscape: () => escape.current(), caret, table, historyKey, maxChars: NOTE_TEXT_FIELD_MAX_CHARS, placeholder: uiText('Text eingeben …', 'Type here …') }}
    />
  )
}
