import { defaultKeymap, historyField } from '@codemirror/commands'
import { searchKeymap } from '@codemirror/search'
import { EditorState, type Extension } from '@codemirror/state'
import type { KeyBinding } from '@codemirror/view'

/**
 * The app shortcuts own these keys: Ctrl+/ (shortcut overview), Ctrl+D (ink mode) and Alt+Left/Right (note history).
 * CodeMirror's own bindings would run as well, so they are dropped from the editor keymap.
 */
export function withoutAppShortcutKeys(bindings: readonly KeyBinding[]): KeyBinding[] {
  const blocked = new Set(['Mod-/', 'Mod-d', 'Alt-ArrowLeft', 'Alt-ArrowRight'])
  return bindings.map((binding) => (binding.key && blocked.has(binding.key) ? { ...binding, key: undefined } : binding))
    .filter((binding) => binding.key || binding.mac || binding.win || binding.linux)
}
export const editorDefaultKeymap = withoutAppShortcutKeys(defaultKeymap)
export const editorSearchKeymap = withoutAppShortcutKeys(searchKeymap)

/** Undo history per note path, kept in memory only so switching tabs does not lose it. */
const HISTORY_CACHE_LIMIT = 24
const historyCache = new Map<string, { doc: string; json: unknown }>()

export function rememberHistoryState(path: string, state: EditorState): void {
  if (!path) return
  historyCache.delete(path)
  historyCache.set(path, { doc: state.doc.toString(), json: state.toJSON({ history: historyField }) })
  while (historyCache.size > HISTORY_CACHE_LIMIT) historyCache.delete(historyCache.keys().next().value as string)
}

/** Only valid while the text is exactly what the history was recorded against. */
export function restoreHistoryState(path: string, content: string, extensions: Extension[]): EditorState | null {
  const cached = path ? historyCache.get(path) : undefined
  if (!cached || cached.doc !== content) return null
  try {
    return EditorState.fromJSON(cached.json, { extensions }, { history: historyField })
  } catch {
    return null
  }
}

/** Another note has this path now: its undo must not lead into the old one. */
export function forgetHistoryState(path: string): void { historyCache.delete(path) }

export function clearHistoryCacheForTests(): void { historyCache.clear() }

