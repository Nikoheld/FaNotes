import { isolateHistory, undo, undoDepth } from '@codemirror/commands'
import { runScopeHandlers, type EditorView } from '@codemirror/view'
import type { HeldKey } from './editorHandoff'
import { minimalReplacement } from './textReplacement'

/** Types what waited during a switch from another note at the caret of `view`. One undo takes all of it back. */
export const typeHeldKeys = (view: EditorView, keys: readonly HeldKey[]) => {
  const before = view.state
  const depth = undoDepth(before)
  let text = ''
  const type = () => {
    if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type', annotations: isolateHistory.of('before'), scrollIntoView: true })
    text = ''
  }
  for (const key of keys) {
    if (typeof key === 'string') { text += key; continue }
    type()
    runScopeHandlers(view, key, 'editor')
  }
  type()
  if (undoDepth(view.state) <= depth + 1) return
  // Enter and Backspace made steps of their own: back to the start, and the result as one change.
  const { doc, selection } = view.state
  while (undoDepth(view.state) > depth && undo(view));
  if (!view.state.doc.eq(before.doc)) return
  const { from, to, insert } = minimalReplacement(before.doc.toString(), doc.toString())
  view.dispatch({ changes: { from, to, insert }, selection, userEvent: 'input.type', annotations: isolateHistory.of('before'), filter: false, scrollIntoView: true })
}
