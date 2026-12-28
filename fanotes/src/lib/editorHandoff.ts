/**
 * Typing while another note is being opened.
 *
 * Opening a note takes a moment: with much handwriting, or on a slow computer, some seconds. The person has chosen the note
 * and types on. What is typed then belongs to the chosen note, also while the old one is still on the screen. So the keys
 * wait here from the choice (a click in the list, a tab, Ctrl+digit, the quick switcher) until the text editor of exactly
 * that note is there and types them. They never go into another note: when the opening ends without the note, another one is
 * chosen, or nothing comes within WAIT_MS, `onTypingLost` says what was not taken.
 *
 * Only typing in flight waits: keys that reach the text of a note, the page body, a note tab or the control the note was
 * chosen with. A field or a dialog the person goes to keeps its keys, shortcuts work as always, and whoever walks the list
 * with the keyboard is not typing into a note. A PDF, a web page or a story has no text editor here: its keys are only kept away
 * from the old note, until that one is really gone from the screen.
 */
const WAIT_MS = 15_000
/** An editor that lost the focus this recently (a click on a tab, a folder, a note in the list) is still the one the person types in. */
const RECENT_EDITOR_MS = 30_000
/** The focus after a tab click: the tab button, or nothing (the page body). */
const isTabOrBody = (element: Element | null) => element === null || element === document.body || element.closest('.note-tab-main') !== null

/** What waits: text, or a key that does more than add a character (Enter, Backspace, and once something waits the arrows and undo). */
export type HeldKey = string | KeyboardEvent

interface Opening {
  path: string
  /** False for a PDF and everything else without a text editor. */
  text: boolean
  keys: HeldKey[]
  /** The control outside the notes that has the focus because the note was chosen with it (a row of the list). */
  chosenWith: Element | null
  timer: number
  /** The note is being made or named: its path is not known yet, and no editor may take the keys by itself (`holdTypingForNewNote`). */
  made?: boolean
}

let opening: Opening | null = null
/** The note chosen last, until it goes on the screen: whether somebody was typing is known from the choice. */
let chosenPath: string | null = null
/** A dead key (^ or ¨) was pressed: the character comes with the keypress or the input after it (ê), not with the next keydown (e). */
let dead = false
let editorBlurredAt = -Infinity
let lastInput: 'pointer' | 'key' = 'pointer'
/** Something was clicked or a shortcut pressed since the note was chosen. A focus that comes back by itself (a closed dialog) is no wish. */
let actedSince = false
/** The person went to a field or a dialog after choosing the note. */
let wentToField: Element | null = null
let tellLost: (text: string) => void = () => undefined

const FIELD = 'input, textarea, select, [aria-modal="true"]'
if (typeof window !== 'undefined') {
  window.addEventListener('focusout', (event) => {
    if (event.target instanceof Element && event.target.closest('.cm-content')) editorBlurredAt = performance.now()
  }, true)
  window.addEventListener('focusin', (event) => {
    const field = event.target instanceof Element && !event.target.closest('.cm-content') ? event.target.closest(FIELD) : null
    wentToField = actedSince ? field : null
  }, true)
  window.addEventListener('pointerdown', (event) => {
    lastInput = 'pointer'
    actedSince = true
    // A click while a note is being made goes somewhere else: nothing waits for that note any longer.
    if (opening?.made) typingNotTaken(endOpening())
    // Whoever draws is not typing: a letter after that is a shortcut of the pen tools.
    if (event.pointerType === 'pen') editorBlurredAt = -Infinity
  }, true)
  window.addEventListener('keydown', (event) => {
    lastInput = 'key'
    if (event.key === 'Tab' || event.ctrlKey || event.metaKey || event.altKey) actedSince = true
  }, true)
}

/** Lets the held-note-typing check follow a key through the hand-over: it sets `window.__handoffTrace` to an array. */
export const traceHandoff = (what: string) => {
  const sink = (window as unknown as { __handoffTrace?: string[] }).__handoffTrace
  if (Array.isArray(sink)) sink.push(`${Math.round(performance.now())}ms ${what}`)
}

/** Says what no note took. The app shows it. */
export const onTypingLost = (tell: (text: string) => void) => { tellLost = tell }
const LOST_SHOWN = 60
/** These keys came for a note that does not take them. */
export const typingNotTaken = (keys: readonly HeldKey[]) => {
  let text = ''
  for (const key of keys) {
    if (typeof key === 'string') text += key
    else if (key.key === 'Backspace') text = [...text].slice(0, -1).join('')
    else if (key.key === 'Enter') text += ' '
  }
  const line = [...text.replace(/\s+/gu, ' ').trim()]
  if (line.length > 0) tellLost(line.length > LOST_SHOWN ? `${line.slice(0, LOST_SHOWN).join('').trimEnd()}…` : line.join(''))
}

const plainText = (event: KeyboardEvent) => event.key.length === 1 && !event.metaKey
  && (event.getModifierState('AltGraph') || (!event.ctrlKey && !event.altKey))
const historyKey = (event: KeyboardEvent) => (event.ctrlKey || event.metaKey) && !event.altKey && /^[zy]$/iu.test(event.key)
const LATER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'])

/** Where a key lands: in a note's text, around it (nothing has the focus, or a tab), or on the control the note was chosen with. */
const placeOf = (target: EventTarget | null): 'text' | 'around' | 'chosen' | null => {
  if (!(target instanceof Element) || target === document.body || target === document.documentElement) return 'around'
  if (target.closest('[aria-modal="true"]')) return null
  if (target.closest('.cm-content')) return 'text'
  if (isTabOrBody(target)) return 'around'
  const chosenWith = opening?.chosenWith
  if (!chosenWith) return null
  // The list draws its rows anew now and then.
  return target === chosenWith || (chosenWith.matches('.file-tree__entry-button') && target.matches('.file-tree__entry-button')) ? 'chosen' : null
}
const waitingPlace = (event: Event) => {
  const place = opening ? placeOf(event.target) : null
  return place && (opening!.text || place === 'text') ? place : null
}

const keep = (event: Event, key: HeldKey) => {
  event.preventDefault()
  // The list, the old editor and the shortcuts of the page never see it.
  event.stopPropagation()
  opening!.keys.push(key)
  traceHandoff(`held ${typeof key === 'string' ? key : key.key}`)
}

const onKey = (event: KeyboardEvent) => {
  const place = waitingPlace(event)
  // A composition stays whole where it began.
  if (!place || event.isComposing || event.keyCode === 229) return
  if (event.key === 'Dead' || (dead && plainText(event))) {
    dead = true
    event.stopPropagation()
    return
  }
  if (!/^(?:Shift|AltGraph|CapsLock)$/u.test(event.key)) dead = false
  const waiting = opening!.keys.length > 0
  const command = event.ctrlKey || event.metaKey || event.altKey
  if (plainText(event)) { keep(event, event.key); return }
  if (event.key === 'Enter' && !command) { keep(event, event); return }
  if (event.key === 'Backspace' && !event.altKey && !event.metaKey) { keep(event, event); return }
  // On a row of the list Delete is the list's own, like the arrows and F2, unless the person is typing already.
  if (event.key === 'Delete' && !event.altKey && !event.metaKey && (waiting || place === 'text')) { keep(event, event); return }
  if (event.key === 'Tab' && !command && place === 'text') { keep(event, event); return }
  if (waiting && ((LATER_KEYS.has(event.key) && !(event.key === 'Tab' && command)) || historyKey(event))) { keep(event, event); return }
  if (place === 'chosen' && !command && !/^(?:Shift|AltGraph|CapsLock)$/u.test(event.key)) typingNotTaken(endOpening())
}
const onKeyPress = (event: KeyboardEvent) => {
  if (!dead || event.key.length !== 1 || !waitingPlace(event)) return
  dead = false
  keep(event, event.key)
}
// Text without a key of its own: the emoji panel, dictation, the character of a dead key.
const onBeforeInput = (event: InputEvent) => {
  if (event.isComposing || event.inputType !== 'insertText' || !event.data || !waitingPlace(event)) return
  dead = false
  keep(event, event.data)
}
const onPaste = (event: ClipboardEvent) => {
  const text = waitingPlace(event) ? event.clipboardData?.getData('text/plain') : ''
  if (text) keep(event, text)
}

const NEW_NOTE = '\u0000new'

/** Nothing waits any more. Returns what did. */
const endOpening = (): HeldKey[] => {
  if (!opening) return []
  const { keys, timer } = opening
  window.clearTimeout(timer)
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('keypress', onKeyPress, true)
  window.removeEventListener('beforeinput', onBeforeInput, true)
  window.removeEventListener('paste', onPaste, true)
  opening = null
  dead = false
  return keys
}

/**
 * The person asked for a new note, or gave one its name: what they type from now on is meant for it. Until the note is made, has
 * its name and is on the screen the keys wait here; the old note, the list and the new note's heading get none of them.
 * `first`: keys that came before. Ended by `newNoteIs`, `takeNewNoteTyping` or `noNewNote`, and by a click.
 */
export const holdTypingForNewNote = (first: readonly HeldKey[] = []) => {
  const waiting = endOpening()
  actedSince = false
  wentToField = null
  beginWaiting(NEW_NOTE, true, document.activeElement, [...waiting, ...first], true)
}
export const newNoteWaits = () => opening?.made === true
/** The new note is at `path`: its editor takes what waits, at the caret the note opens with. */
export const newNoteIs = (path: string) => { if (opening?.made) { opening.path = path; opening.made = false } }
/** What waits for the new note, for whoever puts it into the right place. */
export const takeNewNoteTyping = (): HeldKey[] => (opening?.made ? endOpening() : [])
/** There is no new note after all, or it takes no text. */
export const noNewNote = () => typingNotTaken(takeNewNoteTyping())

/** What was typed was meant for a note that is gone from here: the next editor takes neither the focus nor keys. */
export const forgetTyping = () => {
  typingNotTaken(endOpening())
  editorBlurredAt = -Infinity
}

/**
 * The person chose the note at `path`: from now on what they type waits for it. `text` is false when it has no text editor (a
 * PDF). `writing` is false while the pen tools are out: a letter is one of their shortcuts then.
 */
export const noteChosen = (path: string, text: boolean, writing = true) => {
  actedSince = false
  wentToField = null
  chosenPath = path
  startWaiting(path, text, writing)
}
const startWaiting = (path: string, text: boolean, writing: boolean) => {
  if (opening?.path === path || opening?.made) return
  const goesOn = opening !== null
  const chosenWith = opening?.chosenWith ?? null
  typingNotTaken(endOpening())
  const focused = document.activeElement
  const recent = performance.now() - editorBlurredAt < RECENT_EDITOR_MS
  const inText = focused?.closest('.cm-content') && !focused.closest('[aria-modal="true"]')
  const byPointer = lastInput === 'pointer' && focused !== null && focused.matches('button, a, [role="button"], [tabindex]') && !focused.closest(FIELD)
  const typing = goesOn || inText || (writing && recent && (isTabOrBody(focused) || byPointer || focused?.closest('.command-palette')))
  traceHandoff(`chosen text=${text} typing=${Boolean(typing)} active=${focused?.tagName}.${String(focused?.className).slice(0, 14)}`)
  if (!typing) return
  beginWaiting(path, text, byPointer && !isTabOrBody(focused) && !inText ? focused : chosenWith)
}
const beginWaiting = (path: string, text: boolean, chosenWith: Element | null, keys: HeldKey[] = [], made = false) => {
  opening = {
    path, text, keys, chosenWith, made,
    timer: window.setTimeout(() => { traceHandoff('gave up'); chosenPath = null; typingNotTaken(endOpening()) }, WAIT_MS),
  }
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('keypress', onKeyPress, true)
  window.addEventListener('beforeinput', onBeforeInput, true)
  window.addEventListener('paste', onPaste, true)
}

/** The note at `path` was chosen and needs no switch (it is on the screen, or it opens elsewhere): what waits for another one ends. */
export const noSwitchTo = (path: string) => { if (opening && opening.path !== path && !opening.made) typingNotTaken(endOpening()) }

/** The chosen note got another name while it was being opened. */
export const chosenNoteMoved = (from: string, to: string) => {
  if (opening?.path === from) opening.path = to
  if (chosenPath === from) chosenPath = to
}

/** The opening of the note at `path` ended without it, or without a text editor. */
export const noteNotOpened = (path: string) => { if (opening?.path === path) typingNotTaken(endOpening()) }

/**
 * The file at `path` opens without a note editor of its own (a web page, a story). The old note stays for a moment and can still get
 * the keyboard back: it gets no key until it is gone or something else has the keyboard.
 */
export const openedWithoutEditor = (path: string) => {
  const old = [...document.querySelectorAll('.cm-content')]
  const watch = () => {
    if (opening?.path !== path) return
    if (old.some((editor) => editor.isConnected) && placeOf(document.activeElement) !== null) window.setTimeout(watch, 16)
    else typingNotTaken(endOpening())
  }
  watch()
}

/**
 * The note at `path` goes on the screen with the next drawing. A note the person chose waits since then or not at all; only one
 * that the app opens is looked at here. `text` is false when it has no text editor (a PDF): the old one keeps the keyboard until
 * that drawing is done, so its keys are kept away until then (`noteNotOpened`).
 */
export const expectTextEditor = (path: string, text: boolean, writing = true) => {
  const chosen = chosenPath === path
  chosenPath = null
  if (!text || !chosen) startWaiting(path, text, writing)
}

/**
 * The text editor of the note at `path` is there. Returns what waited for it, or null when nobody was typing. `focus` is false
 * when the person went to a field or a dialog meanwhile.
 */
export const textEditorArrived = (path: string | undefined): { keys: HeldKey[]; focus: boolean } | null => {
  if (!opening || opening.path !== path || !opening.text) return null
  const focus = placeOf(document.activeElement) !== null
  return { keys: endOpening(), focus }
}

/** After choosing the note that just appeared the person went to a field or a dialog, and is still there: it keeps the keyboard. */
export const personIsInField = () => wentToField !== null && wentToField.isConnected && wentToField.contains(document.activeElement)

/**
 * After a hand-over: for a short time the new editor wins the focus back when it falls to the page body (the tab button that
 * had it blurs a moment after the mount) and takes plain keys that reach the body or the tab button. A click anywhere ends it.
 */
export const guardEditorFocus = (focusEditor: () => void, typeInEditor: (keys: HeldKey[]) => void, stillMounted: () => boolean) => {
  // Counted from the moment the editor really has the keyboard: a sheet that is not laid out yet cannot take it.
  const latest = performance.now() + WAIT_MS
  let until = latest
  const hasKeyboard = () => {
    if (until === latest && document.activeElement?.closest('.cm-content')) until = Math.min(latest, performance.now() + 1500)
  }
  let ended = false
  let swallowMouseDown = false
  const end = () => {
    if (ended) return
    ended = true
    window.removeEventListener('focusout', onOut, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('pointerdown', onPointer, true)
    window.removeEventListener('mousedown', onMouse, true)
  }
  // The sheet stays hidden (and unclickable) while its remembered camera is restored (PaperView). A click on the picture or the
  // empty page that is shown meanwhile hits nothing and would drop the focus to the page body, so the keys that follow would
  // go nowhere: keep the focus where it is. A click on a control, or anywhere outside the hidden sheet, works as usual.
  const hitsHiddenSheet = (event: PointerEvent) => {
    const sheet = document.querySelector('.paper-view[data-camera-restoring]')
    if (!sheet || !(event.target instanceof Element)) return false
    const box = sheet.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return false
    return event.target.closest('button, a, input, textarea, select, summary, [tabindex], [contenteditable], [role]') === null
  }
  const onPointer = (event: PointerEvent) => {
    if (live() && hitsHiddenSheet(event)) { swallowMouseDown = true; traceHandoff('click on the hidden sheet keeps the focus'); return }
    end()
  }
  const onMouse = (event: MouseEvent) => {
    if (!swallowMouseDown) return
    swallowMouseDown = false
    event.preventDefault()
  }
  const live = () => { hasKeyboard(); return !ended && stillMounted() && performance.now() < until }
  const onOut = () => {
    queueMicrotask(() => {
      if (!live()) { if (!ended && !stillMounted()) end(); return }
      if (document.activeElement === null || document.activeElement === document.body) { traceHandoff('refocus after blur'); focusEditor() }
    })
  }
  const onKey = (event: KeyboardEvent) => {
    if (!live()) { end(); return }
    const target = event.target
    if (!(target instanceof Element) || !isTabOrBody(target)) return
    const special = (event.key === 'Enter' || event.key === 'Backspace') && !event.ctrlKey && !event.metaKey && !event.altKey
    if ((!plainText(event) && !special) || event.isComposing) return
    event.preventDefault()
    traceHandoff(`typed ${event.key} for a key on ${target.tagName}`)
    focusEditor()
    typeInEditor([special ? event : event.key])
  }
  window.addEventListener('focusout', onOut, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('pointerdown', onPointer, true)
  window.addEventListener('mousedown', onMouse, true)
  const watch = () => { if (live()) window.setTimeout(watch, 250); else end() }
  watch()
}
