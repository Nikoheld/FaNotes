/**
 * With the pen in hand, a click on the note that is on the screen already (its row in the list, its tab). The row keeps the
 * focus, so that F2, Delete and the arrows stay the list's own and never touch the ink. But the person went back to the page:
 * letters and digits are the pen's keys, not a search in the list. The first other key on the row gives the letters back to it.
 */
let chosen: Element | null = null

/** The note on the screen was chosen again, with the control that has the focus now. */
export const openNoteChosen = () => {
  const control = document.activeElement
  chosen = control instanceof HTMLButtonElement && control.matches('.file-tree__entry-button, .quick-access__note, .note-tab-main') ? control : null
}

/** Whether this key, pressed on that control, is meant for the pen on the page. */
export const isPenKeyFromList = (event: KeyboardEvent): boolean => {
  if (!chosen) return false
  if (event.target !== chosen) { chosen = null; return false }
  if (/^(?:Shift|AltGraph|CapsLock|Control|Meta|Alt)$/u.test(event.key)) return false
  // Ctrl+S and the like belong to neither.
  if (event.ctrlKey || event.metaKey || event.altKey) return false
  chosen = null
  return event.key.length === 1 && event.key !== ' ' && !event.isComposing
}
