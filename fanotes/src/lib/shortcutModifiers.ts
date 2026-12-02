// Windows reports AltGr (German/Swiss/... layouts: `\`, `|`, `@`, `{`, `[`) as Ctrl+Alt. Such a key press types a
// character and must never be treated as a Ctrl/Cmd shortcut.
type ModifierEvent = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey'> & { getModifierState?: (key: string) => boolean }

export function isAltGraph(event: ModifierEvent): boolean {
  return Boolean(event.getModifierState?.('AltGraph'))
}

/** Ctrl or Cmd as the primary shortcut modifier; false while AltGr is held. */
export function isPrimaryModifier(event: ModifierEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !isAltGraph(event)
}
