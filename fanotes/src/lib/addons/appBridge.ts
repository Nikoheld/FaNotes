import type { AppSettings, SearchHit, VaultEntry } from '../../types'
import { readPageStatsFromNote, stripFamdPayload } from '../famd'
import { noteTextFingerprint } from '../lateNoteWrite'
import { isStaleNoteError } from '../tabSaveFlow'
import { AddonApiError, addonNoteChanged } from './protocol'
import type { AddonHostBridge, AddonNetResponse, AddonNoteSummary } from './runtime'

// Glue between App.tsx and the add-on runtime. App hands over a small set of
// getters/actions (backed by refs so the bridge never goes stale) and this
// module shapes them into the AddonHostBridge the runtime validates against.
// Secrets never cross this boundary: settings.read() returns an explicit
// allow-list of display preferences only.

export type AppAddonDeps = {
  appVersion: string
  platform: string
  web: boolean
  language: () => string
  tree: () => VaultEntry[]
  activePath: () => string | null
  activeKind: () => string
  noteContent: (path: string) => string | null
  /** The text of an open note with the last keystrokes in it; null when it is not open. */
  openText: (path: string) => string | null
  updateOpenNote: (path: string, content: string) => boolean
  readFile: (path: string) => Promise<string>
  /** Refused (NOTE_STALE) when the file no longer holds the text with the mark `version`. */
  writeFile: (path: string, content: string, version: string) => Promise<unknown>
  createNote: (folder: string | undefined, name: string | undefined) => Promise<string>
  openNote: (path: string) => Promise<unknown>
  search: (query: string) => Promise<SearchHit[]>
  createFolder: (parent: string | undefined, name: string | undefined) => Promise<string>
  renameEntry: (path: string, name: string) => Promise<string>
  moveEntry: (path: string, folder: string) => Promise<string>
  trashEntry: (path: string) => Promise<void>
  refreshTree: () => Promise<unknown>
  editor: AddonHostBridge['editor']
  readInk: (path: string) => Promise<unknown>
  writeInk: (path: string, strokes: unknown, mode: 'append' | 'replace') => Promise<boolean>
  runRecognition: (request: { text?: string; language?: string; pngBase64?: string }) => Promise<{ text: string; language: string; source: string }>
  readCalendar: () => Promise<unknown>
  writeCalendar: AddonHostBridge['calendar']['write']
  readHomework: () => Promise<unknown>
  writeHomework: AddonHostBridge['homework']['write']
  pageStats: (path: string) => unknown | null
  settings: () => AppSettings
  writeClipboard: (text: string) => Promise<void>
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<AddonNetResponse>
  toast: (message: string, kind: 'info' | 'success' | 'error') => void
  confirm: (message: string, options: { title?: string; confirmLabel?: string }) => Promise<boolean>
  prompt: (message: string, options: { title?: string; placeholder?: string; value?: string; multiline?: boolean }) => Promise<string | null>
  openExternal: (url: string) => Promise<void>
  paletteActions: () => Array<{ id: string; label: string; group: string; run: () => void }>
}

const fileName = (path: string) => path.split('/').pop() ?? path
const parentPath = (path: string) => path.split('/').slice(0, -1).join('/')
const noteTitle = (path: string) => fileName(path).replace(/\.(md|markdown|pdf)$/iu, '')

const isNotePath = (path: string) => /\.(md|markdown|pdf)$/iu.test(path)

export const flattenNoteTree = (entries: VaultEntry[]): AddonNoteSummary[] => {
  const notes: AddonNoteSummary[] = []
  const walk = (nodes: VaultEntry[]) => {
    for (const node of nodes) {
      if (node.kind === 'file' && isNotePath(node.relativePath)) {
        notes.push({ path: node.relativePath, title: noteTitle(node.relativePath), folder: parentPath(node.relativePath), modifiedAt: node.modifiedAt ?? null, size: typeof node.size === 'number' ? node.size : null })
      }
      if (node.children) walk(node.children)
    }
  }
  walk(entries)
  return notes
}

const SAFE_SETTING_KEYS = [
  'uiLanguage', 'theme', 'workspaceBackground', 'accent', 'accentSecondary', 'uiFont', 'editorFont', 'editorFontSize', 'previewFontSize',
  'lineHeight', 'readableLineLength', 'contentWidth', 'showLineNumbers', 'spellcheck', 'autocorrect', 'autosaveDelay',
  'compactMode', 'glassEffects', 'reduceMotion', 'showWordCount', 'toolbarPosition', 'showOutline', 'defaultFolder', 'paperStyle',
  'viewZoomMax', 'viewZoomSpeed', 'penOnly', 'inkSmoothing',
] as const

/** Only display preferences; API keys, passwords, remote-support and vault paths are never exposed. */
export const safeSettingsView = (settings: AppSettings): Record<string, unknown> => {
  const view: Record<string, unknown> = {}
  const record = settings as unknown as Record<string, unknown>
  for (const key of SAFE_SETTING_KEYS) {
    const value = record[key]
    if (value === undefined) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') view[key] = value
  }
  return view
}

/**
 * The only built-in palette actions an add-on may run with the `commands` permission: navigation, views and search.
 * Everything that changes a note, creates or exports files, syncs, or opens settings is deliberately absent; an add-on
 * that needs to edit uses the editor / notes APIs, which carry their own permissions. New palette actions are
 * therefore blocked for add-ons until they are added here on purpose.
 */
export const ADDON_ALLOWED_APP_COMMANDS = new Set([
  'save',
  'search',
  'quick-open',
  'overview',
  'study',
  'flashcards',
  'homework',
  'calendar',
  'nav-back',
  'nav-forward',
  'reopen-tab',
  'sidebar',
  'inspector',
  'shortcuts',
  'toggle-theme',
])

/** Commands that existed once and are gone: an add-on that still asks for one gets a clear answer instead of a crash. */
export const ADDON_REMOVED_APP_COMMANDS = new Set(['daily', 'daily-previous', 'daily-next'])

export const addonMayRunAppCommand = (id: string) => (
  typeof id === 'string' && id.length > 0 && id.length <= 80 && !id.startsWith('addon:') && ADDON_ALLOWED_APP_COMMANDS.has(id)
)

export const stripTreeForAddons = (entries: VaultEntry[]): unknown => entries.map((entry) => ({
  name: entry.name,
  path: entry.relativePath,
  kind: entry.kind,
  extension: entry.extension,
  modifiedAt: entry.modifiedAt ?? null,
  size: entry.size ?? null,
  children: entry.children ? stripTreeForAddons(entry.children) : undefined,
}))

export const createAppAddonBridge = (deps: AppAddonDeps): AddonHostBridge => ({
  appVersion: deps.appVersion,
  platform: deps.platform,
  language: deps.language(),
  web: deps.web,
  notes: {
    list: async () => flattenNoteTree(deps.tree()),
    tree: async () => stripTreeForAddons(deps.tree()),
    read: async (path) => {
      const open = deps.noteContent(path)
      if (open !== null) return stripFamdPayload(open)
      return stripFamdPayload(await deps.readFile(path))
    },
    exists: async (path) => flattenNoteTree(deps.tree()).some((note) => note.path === path),
    write: async (path, content, seen) => {
      if (!/\.(md|markdown)$/iu.test(path)) throw new Error('Add-ons können nur Textnotizen schreiben.')
      const inOpenNote = () => {
        const open = deps.openText(path)
        if (open === null) return false
        if (seen && noteTextFingerprint(stripFamdPayload(open)) !== seen) throw addonNoteChanged()
        return deps.updateOpenNote(path, content)
      }
      if (inOpenNote()) return
      // An add-on that never read the note replaces the text that is there now, and no other.
      const version = seen ?? noteTextFingerprint(stripFamdPayload(await deps.readFile(path)))
      if (inOpenNote()) return
      try { await deps.writeFile(path, content, version) } catch (error) { throw isStaleNoteError(error) ? addonNoteChanged() : error }
    },
    create: async (folder, name, content) => {
      const path = await deps.createNote(folder ?? undefined, name ?? undefined)
      if (content) {
        if (!deps.updateOpenNote(path, content)) await deps.writeFile(path, content, noteTextFingerprint(stripFamdPayload(await deps.readFile(path))))
      }
      await deps.refreshTree().catch(() => undefined)
      return path
    },
    open: async (path) => { await deps.openNote(path) },
    search: async (query) => (await deps.search(query)).slice(0, 200).map((hit) => ({ path: hit.relativePath, title: hit.title, excerpt: hit.excerpt, matches: hit.matches, kind: hit.kind ?? 'note' })),
    active: () => {
      const path = deps.activePath()
      return path ? { path, title: noteTitle(path), kind: deps.activeKind() } : null
    },
  },
  vault: {
    createFolder: async (parent, name) => deps.createFolder(parent ?? undefined, name ?? undefined),
    rename: async (path, name) => deps.renameEntry(path, name),
    move: async (path, folder) => deps.moveEntry(path, folder ?? ''),
    trash: async (path) => deps.trashEntry(path),
  },
  editor: deps.editor,
  ink: {
    read: (path) => deps.readInk(path),
    write: (path, strokes, mode) => deps.writeInk(path, strokes, mode),
  },
  recognition: { run: (request) => deps.runRecognition(request) },
  calendar: {
    read: () => deps.readCalendar(),
    write: (document, mayReplace) => deps.writeCalendar(document, mayReplace),
  },
  homework: {
    read: () => deps.readHomework(),
    write: (document, mayReplace) => deps.writeHomework(document, mayReplace),
  },
  stats: {
    read: async (path) => {
      const live = deps.pageStats(path)
      if (live) return live
      const open = deps.noteContent(path)
      return readPageStatsFromNote(open ?? await deps.readFile(path))
    },
  },
  settings: { read: () => safeSettingsView(deps.settings()) },
  clipboard: { writeText: (text) => deps.writeClipboard(text) },
  net: { fetch: (url, init) => deps.fetch(url, init) },
  ui: {
    toast: (message, kind) => deps.toast(message, kind),
    confirm: (message, options) => deps.confirm(message, options),
    prompt: (message, options) => deps.prompt(message, options),
    openExternal: (url) => deps.openExternal(url),
  },
  commands: {
    execute: async (id, _args) => {
      if (ADDON_REMOVED_APP_COMMANDS.has(id)) throw new AddonApiError('E_NO_COMMAND', `Der Befehl "${id}" ist nicht mehr verfügbar: Die Tagesnotiz wurde aus FaNotes entfernt.`)
      if (!addonMayRunAppCommand(id)) throw new AddonApiError('E_PERMISSION', `Der Befehl "${id}" darf von Add-ons nicht ausgeführt werden.`)
      const action = deps.paletteActions().find((candidate) => candidate.id === id)
      if (!action) throw new AddonApiError('E_NO_COMMAND', `Unbekannter FaNotes-Befehl "${id}".`)
      action.run()
      return true
    },
    list: () => deps.paletteActions().map((action) => ({ id: action.id, label: action.label, group: action.group })),
  },
})
