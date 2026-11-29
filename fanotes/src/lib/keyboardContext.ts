/**
 * Shared keyboard context checks for global shortcuts and find-bar key handling, so every handler agrees on what
 * "a dialog is open" and "focus is in a text field" mean.
 */

/** A modal dialog or full-screen panel (settings, palette, confirm dialogs, ...) is currently mounted. */
export function isModalOpen(doc: Document = document): boolean {
  return Boolean(doc.querySelector('.modal-backdrop, [role="dialog"][aria-modal="true"]'))
}

/** The element takes typed text itself (plain fields, the CodeMirror editor, contenteditable blocks). */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false
  return Boolean((target as Element).closest('textarea, input, select, [contenteditable]:not([contenteditable="false"]), .cm-editor, .markdown-editor'))
}
