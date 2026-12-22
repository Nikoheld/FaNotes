import { EditorSelection, Prec, type Extension } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'

/** Keys that change the text, and keys that only move the caret (kept once something is waiting, so the order stays). */
const EDIT_KEYS = new Set(['Enter', 'Backspace', 'Delete'])
const MOVE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'])

const plainText = (event: KeyboardEvent) => event.key.length === 1 && !event.metaKey
  && (event.getModifierState('AltGraph') || (!event.ctrlKey && !event.altKey))

/**
 * Typing while a shared note is being joined. The editor is locked then, because the session may bring another text. The
 * keys wait here with the caret they were typed at, and are typed into the joined text as ordinary input. Nothing is
 * written into the note before that, so the join sees (and merges) only the text without them.
 */
export class HeldTyping {
  /** The note is being joined: keys that reach the editor wait. */
  holding = false
  /** `at` is set where the caret was put by something else than the waiting keys (a click). */
  private steps: { at: EditorSelection | null; text?: string; event?: KeyboardEvent }[] = []
  private caret: EditorSelection | null = null

  get waiting() { return this.steps.length > 0 }

  readonly extension: Extension = [
    // Before every other key handler of the editor: they all do nothing in a locked note.
    Prec.highest(EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (!this.holding || event.isComposing) return false
        if (!plainText(event) && !EDIT_KEYS.has(event.key) && !(this.waiting && MOVE_KEYS.has(event.key))) return false
        if (plainText(event)) this.hold(view, event.key)
        else { this.noteCaret(view); this.steps.push({ at: null, event }) }
        event.preventDefault()
        // The locked editor is no editable element, so shortcuts of the page would take the key for theirs.
        event.stopPropagation()
        return true
      },
    })),
    // What the session (or a waiting key typed before) changes moves the places of the keys still waiting.
    EditorView.updateListener.of((update) => {
      if (!update.docChanged || !this.waiting) return
      const { startState, state, changes } = update
      // A place that is the caret goes where the editor put the caret.
      const moved = (at: EditorSelection | null) => at && (at.eq(startState.selection) ? state.selection : at.map(changes, 1))
      this.caret = moved(this.caret)
      for (const step of this.steps) step.at = moved(step.at)
    }),
  ]

  /** Text for the note while it is locked (keys held during a switch from another note too). */
  hold(view: EditorView, text: string) {
    this.noteCaret(view)
    this.steps.push({ at: null, text })
  }

  /** A caret that is not where the last waiting key left it is a step of its own. */
  private noteCaret(view: EditorView) {
    const now = view.state.selection
    if (this.waiting && this.caret?.eq(now)) return
    this.caret = now
    this.steps.push({ at: now })
  }

  /** The note can be edited again: types what waited, once. */
  finish(view: EditorView) {
    this.holding = false
    if (!this.waiting) return
    this.noteCaret(view)
    while (this.steps.length > 0) {
      const { at, text, event } = this.steps.shift()!
      if (at) view.dispatch({ selection: at })
      if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' })
      if (event) runScopeHandlers(view, event, 'editor')
    }
    this.caret = null
    if (view.hasFocus) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main) })
  }
}
