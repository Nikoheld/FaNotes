/**
 * True while the whole window is not the active one. Chromium blurs the focused element when the window loses
 * the activation, e.g. when the Windows emoji and symbol panel (Win+. / Win+;) opens, an IME candidate window
 * takes over, or the user switches to another program. The element keeps being the focused one and gets the text
 * the panel inserts, so a field that commits or closes on blur must ignore a blur like that: the caret would be
 * gone before the panel could type into it.
 */
export const windowIsInactive = (): boolean =>
  typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()
