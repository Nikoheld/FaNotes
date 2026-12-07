import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { indentLess, indentMore } from '@codemirror/commands'
import { deleteMarkupBackward, insertNewlineContinueMarkupCommand, markdown } from '@codemirror/lang-markdown'
import { noteMarkdownExtensions } from './wordFormat'
import type { TextFieldEdit } from './noteTextFieldFormat'

/**
 * Typing in an inserted text box behaves like the note editor: the same CodeMirror Markdown commands run on
 * the text of the box (a headless editor state), and the result is written back as plain Markdown. Nothing is
 * stored but the text itself, so Android, the web app and the site viewer read it as before.
 */

type Command = (target: { state: EditorState; dispatch: (transaction: ReturnType<EditorState['update']>) => void }) => boolean

const run = (text: string, start: number, end: number, command: Command): TextFieldEdit | null => {
  const from = Math.max(0, Math.min(start, text.length))
  const to = Math.max(from, Math.min(end, text.length))
  const state = EditorState.create({
    doc: text,
    selection: { anchor: from, head: to },
    extensions: [markdown({ extensions: noteMarkdownExtensions })],
  })
  // The commands read the syntax tree: have it complete up to the end of the box.
  ensureSyntaxTree(state, text.length, 500)
  let next: EditorState | null = null
  if (!command({ state, dispatch: (transaction) => { next = transaction.state } }) || !next) return null
  const done = next as EditorState
  const selection = done.selection.main
  return { text: done.doc.toString(), start: selection.from, end: selection.to }
}

const LIST_LINE = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/u

/** The Enter key: a new list item (`- `, `* `, `1. `, `- [ ] `) or quote line; Enter on an empty item ends the list. Null elsewhere. */
export function enterInTextField(text: string, start: number, end: number): TextFieldEdit | null {
  if (start !== end) return null
  const edit = run(text, start, end, insertNewlineContinueMarkupCommand({ nonTightLists: false }) as Command)
  return edit && edit.text !== text ? edit : null
}

/** Backspace right behind a list or quote marker removes the marker (like the note editor). Null elsewhere. */
export function backspaceInTextField(text: string, start: number, end: number): TextFieldEdit | null {
  if (start !== end || start === 0) return null
  const edit = run(text, start, end, deleteMarkupBackward as Command)
  return edit && edit.text !== text ? edit : null
}

/** Tab / Shift+Tab on list items (every line of the selection): one level in or out. Null when no selected line is a list item. */
export function indentInTextField(text: string, start: number, end: number, outdent: boolean): TextFieldEdit | null {
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end
  const from = text.lastIndexOf('\n', Math.max(0, start) - 1) + 1
  const to = text.indexOf('\n', last)
  if (!text.slice(from, to === -1 ? text.length : to).split('\n').some((line) => LIST_LINE.test(line))) return null
  const edit = run(text, start, end, (outdent ? indentLess : indentMore) as Command)
  return edit && edit.text !== text ? edit : null
}
