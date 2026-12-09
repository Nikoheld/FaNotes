// One floating menu at a time near the caret. The AI actions never open as a second menu next to another one:
// the menus that answer a right-click (spelling suggestions, the note/PDF page menu) offer an "AI actions" entry that
// closes them and opens the AI list at the same spot, and every AI box keeps clear of the menus that are open.
export type AiMenuAnchor = { left: number; top: number; bottom: number }
type Opener = (anchor: AiMenuAnchor, source: 'note' | 'pdf') => boolean

let opener: Opener | null = null

/** AiActions registers itself while a provider is connected. Returns the unregister function. */
export const registerAiMenuOpener = (next: Opener): (() => void) => {
  opener = next
  return () => { if (opener === next) opener = null }
}

export const aiMenuAvailable = (): boolean => opener !== null
export const openAiMenuAt = (anchor: AiMenuAnchor, source: 'note' | 'pdf'): boolean => opener?.(anchor, source) ?? false

export const CLOSE_FLOATING_MENUS_EVENT = 'fanotes:close-floating-menus'
/** Asks every other floating menu (spelling suggestions, page menu) to close. */
export const closeFloatingMenus = (): void => { window.dispatchEvent(new Event(CLOSE_FLOATING_MENUS_EVENT)) }

/** Menus that answer for the caret: while one is open, the selection pill stays away. */
export const EXCLUSIVE_MENUS = '.cm-spelling-menu, .pdf-picture-menu, .file-tree__context-menu, .cm-touch-menu, .math-popover, .ftb-popover, .note-tags-popover, .editor-more-menu, .share-presence-popover, [role="menu"]:not(.ai-actions-menu)'
/** Toolbars that may stay open next to the text: AI boxes are placed so they never cover them. */
export const AVOIDED_TOOLBARS = '.cm-table-toolbar, [role="toolbar"]:not(.ai-actions-pill):not(.cm-touch-menu)'

const isShown = (element: Element): boolean => {
  const rect = element.getBoundingClientRect()
  if (rect.width < 4 || rect.height < 4) return false
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
  }
  return true
}

export const visibleRects = (selector: string): DOMRect[] => [...document.querySelectorAll(selector)].filter(isShown).map((element) => element.getBoundingClientRect())
export const exclusiveMenuOpen = (): boolean => visibleRects(EXCLUSIVE_MENUS).length > 0
