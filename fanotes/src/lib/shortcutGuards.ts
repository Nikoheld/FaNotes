/** Helpers for the global keyboard shortcuts in App.tsx. */

/** A text field that is not the note editor: Ctrl+N or Ctrl+D typed there must not act on the note. */
export function isPlainTextField(target: EventTarget | null): boolean {
  const el = target as Element | null
  if (!el || typeof el.closest !== 'function') return false
  if (el.closest('.cm-editor, .markdown-editor')) return false
  return Boolean(el.closest('textarea, input, select, [contenteditable]:not([contenteditable="false"])'))
}

/**
 * event.key, or '' when missing. Synthetic keydown events (browser autofill, some IMEs and input tools)
 * arrive without a key, and calling string methods on undefined threw in the renderer.
 */
export function keyOf(event: { key?: string }): string {
  return typeof event.key === 'string' ? event.key : ''
}

/**
 * The lowercase letter a key stands for. Latin layouts use event.key; on other layouts (Russian, Greek)
 * event.key is not a-z, so the physical key (event.code "KeyN") decides.
 */
export function shortcutLetter(event: Pick<KeyboardEvent, 'key' | 'code'>): string {
  const key = keyOf(event).toLowerCase()
  if (/^[a-z]$/.test(key)) return key
  const match = /^Key([A-Z])$/.exec(event.code ?? '')
  return match && key.length === 1 ? match[1].toLowerCase() : key
}
