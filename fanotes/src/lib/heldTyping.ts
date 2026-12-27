import { standardKeymap } from '@codemirror/commands'
import { EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers, type ViewUpdate } from '@codemirror/view'

/** Keys that change the text, and keys that only count once something is waiting (the order stays, Tab does not leave the note). */
const EDIT_KEYS = new Set(['Enter', 'Backspace', 'Delete'])
const LATER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'])

const plainText = (event: KeyboardEvent) => event.key.length === 1 && !event.metaKey
  && (event.getModifierState('AltGraph') || (!event.ctrlKey && !event.altKey))

/** Undo and redo wait in the order they were pressed. */
const historyKey = (event: KeyboardEvent) => (event.ctrlKey || event.metaKey) && !event.altKey && /^[zy]$/iu.test(event.key)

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
  /** A dead key (^ or ¨) was pressed: the next key's character comes with its keypress (ê), not with its keydown (e). */
  private dead = false

  /** Something began to wait or was added to what waits (App hands it over in case this window hangs). */
  onHeld: (() => void) | null = null

  get waiting() { return this.steps.length > 0 }

  private push(step: (typeof this.steps)[number]) {
    this.steps.push(step)
    this.onHeld?.()
  }

  readonly extension: Extension = [
    // Before every other key handler of the editor: they all do nothing in a locked note.
    Prec.highest(EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (!this.holding || event.isComposing) return false
        if (event.key === 'Dead' || (this.dead && plainText(event))) {
          // Not prevented: the character is still being put together.
          this.dead = true
          event.stopPropagation()
          return false
        }
        if (!/^(?:Shift|AltGraph|CapsLock)$/u.test(event.key)) this.dead = false
        if (!plainText(event) && !historyKey(event) && !EDIT_KEYS.has(event.key) && !(this.waiting && LATER_KEYS.has(event.key) && !(event.key === 'Tab' && (event.ctrlKey || event.altKey || event.metaKey)))) return false
        if (plainText(event)) this.hold(view, event.key)
        else { this.noteCaret(view); this.push({ at: null, event }) }
        event.preventDefault()
        // The locked editor is no editable element, so shortcuts of the page would take the key for theirs.
        event.stopPropagation()
        return true
      },
      keypress: (event, view) => {
        if (!this.holding || !this.dead || event.key.length !== 1) return false
        this.dead = false
        this.hold(view, event.key)
        event.stopPropagation()
        return true
      },
      // Text without a key of its own: the emoji panel, dictation, an on-screen keyboard. Keys that wait never get here.
      beforeinput: (event, view) => {
        if (!this.holding || event.isComposing || event.inputType !== 'insertText' || !event.data) return false
        this.hold(view, event.data)
        event.preventDefault()
        event.stopPropagation()
        return true
      },
      paste: (event, view) => {
        const text = this.holding ? event.clipboardData?.getData('text/plain') : ''
        if (!text) return false
        this.hold(view, text)
        event.preventDefault()
        event.stopPropagation()
        return true
      },
    })),
    // What the session (or a waiting key typed before) changes moves the places of the keys still waiting.
    EditorView.updateListener.of((update) => {
      if (update.docChanged && this.waiting) this.follow(update)
    }),
  ]

  private follow({ startState, state, changes }: ViewUpdate) {
    // A place that is the caret goes where the editor put the caret.
    const moved = (at: EditorSelection) => at.eq(startState.selection) ? state.selection : at.map(changes, 1)
    const steps: typeof this.steps = []
    for (let index = 0; index < this.steps.length; index += 1) {
      const step = this.steps[index]
      const at = step.at && moved(step.at)
      if (!step.at || !at || !this.holding || at.ranges.length !== step.at.ranges.length) { steps.push({ ...step, at }); continue }
      // The join changed the selected text: what was typed over it must not remove what nobody here has seen. It goes behind it.
      let changed = false
      const ranges = at.ranges.map((range, part) => {
        const before = step.at!.ranges[part]
        if (startState.sliceDoc(before.from, before.to) === state.sliceDoc(range.from, range.to)) return range
        changed = true
        return EditorSelection.cursor(range.to)
      })
      steps.push({ ...step, at: changed ? EditorSelection.create(ranges, at.mainIndex) : at })
      const next = this.steps[index + 1]?.event?.key
      if (changed && (next === 'Backspace' || next === 'Delete')) index += 1
    }
    this.steps = steps
    this.caret = this.caret && moved(this.caret)
  }

  /** Text for the note while it is locked (keys held during a switch from another note too). */
  hold(view: EditorView, text: string) {
    this.noteCaret(view)
    const last = this.steps[this.steps.length - 1]
    if (last?.text !== undefined) { last.text += text; this.onHeld?.() }
    else this.push({ at: null, text })
  }

  /** A key that waited during a switch from another note. */
  holdKey(view: EditorView, event: KeyboardEvent) {
    this.noteCaret(view)
    this.push({ at: null, event })
  }

  /** A caret that is not where the last waiting key left it is a step of its own. */
  private noteCaret(view: EditorView) {
    const now = view.state.selection
    if (this.waiting && this.caret?.eq(now)) return
    this.caret = now
    this.steps.push({ at: now })
  }

  /**
   * This person may not write the note (any more): what waited, typed into a copy of its text. Neither the editor nor the
   * session sees it. Null when nothing waited or it changes nothing.
   */
  setAside(view: EditorView): string | null {
    this.holding = false
    if (!this.waiting) return null
    this.noteCaret(view)
    const before = view.state.doc.toString()
    const copy = new EditorView({ state: EditorState.create({ doc: view.state.doc, selection: view.state.selection, extensions: [EditorState.allowMultipleSelections.of(true), this.extension, keymap.of(standardKeymap)] }) })
    this.finish(copy)
    const text = copy.state.doc.toString()
    copy.destroy()
    return text === before ? null : text
  }

  /** What `setAside` would give, and everything goes on waiting. */
  peek(view: EditorView): string | null {
    const { holding, steps, caret } = this
    this.steps = steps.map((step) => ({ ...step }))
    try {
      return this.setAside(view)
    } finally {
      this.holding = holding
      this.steps = steps
      this.caret = caret
    }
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
