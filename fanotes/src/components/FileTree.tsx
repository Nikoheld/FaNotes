import { originalName, originalPath } from '../../electron/windowsNames.mjs'
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { colorSwatchName } from '../lib/colorNames'
import { isForeignFilePath, isImageDocumentPath, officeKindOfPath } from '../lib/officeFiles'
import { useMenuKeyboard } from '../lib/useMenuKeyboard'
import { uiText, uiFormat } from '../i18n'
import {
  ArrowDownAZ,
  BookOpen,
  Check,
  Clock,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Copy,
  File,
  FileDown,
  Files,
  FileText,
  FileImage,
  Globe,
  FileInput,
  FileSpreadsheet,
  FileType2,
  Folder,
  FileArchive,
  FolderInput,
  SlidersHorizontal,
  FolderOpen,
  FolderPlus,
  Link2,
  MoreHorizontal,
  PackageOpen,
  Palette,
  Pencil,
  Plus,
  Pin,
  PinOff,
  Presentation,
  RefreshCw,
  Share2,
  Trash2,
  X,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import type { VaultEntry } from '../types'
import { readableError } from '../lib/fileErrors'
import { bestContrastText } from '../lib/colorContrast'
import { folderPathsIn, nextExpandedFolders } from '../lib/noteQoL'
import { compareTreeEntries, entryRecency } from '../lib/treeRecency.mjs'
import { keepRowsInPlace, markNoteOpenOrigin, revealRowInList, takeNoteOpenOrigin } from '../lib/sidebarCalm'
import { useRowInView, useRowsInView, type RowsInView } from '../lib/rowsInView'
import { windowIsInactive } from '../lib/windowFocus'
import { keyOf } from '../lib/shortcutGuards'
import { canPopOut } from '../lib/notePopout'
import { holdTypingForNewNote, noNewNote, takeNewNoteTyping, typingNotTaken, type HeldKey } from '../lib/editorHandoff'
import { sidebarDragIsOn, watchDrags, whenPointerLeavesSidebar, withoutSidebarDrag } from '../lib/sidebarDrag'
import { windowTop } from '../lib/windowTop'

type MaybePromise<T = void> = T | Promise<T>

export type FileTreeProps = {
  entries: VaultEntry[]
  activePath?: string | null
  /** The note shown in the second split pane, marked in the tree. */
  splitPath?: string | null
  /** Entries (and their folders) that arrived from outside and were not opened yet. */
  newPaths?: ReadonlySet<string>
  onOpen: (relativePath: string) => MaybePromise<unknown>
  /** Shift+click, Shift+Enter or the context menu open a note in the second pane. */
  onOpenInSplit?: (relativePath: string) => MaybePromise<unknown>
  /** Shows a note or PDF in a window of its own (desktop). */
  onPopOut?: (relativePath: string) => MaybePromise<unknown>
  /** Remember expanded folders under this key (per vault). */
  expansionStorageKey?: string
  onCreateNote: (parentPath?: string) => MaybePromise
  onCreateFolder: (parentPath?: string) => MaybePromise
  onImportPdf?: (parentPath?: string) => MaybePromise
  /** Desktop: the import action takes many file types (shown as "Importieren"), not only PDFs. */
  importAnyFile?: boolean
  /** Creates a writing-mode story in this folder. */
  onCreateStory?: (parentPath?: string) => MaybePromise
  /** Imports a DOCX, Markdown or text file as a new story in the folder. */
  onImportStory?: (parentPath?: string) => MaybePromise
  onAttachBook?: (parentPath: string) => MaybePromise
  onDetachBook?: (parentPath: string) => MaybePromise
  bookFolderPaths?: string[]
  localOnlyPaths?: string[]
  onToggleLocalOnly?: (relativePath: string) => void
  onSetFolderColor?: (relativePath: string, color: string | null) => MaybePromise
  /** Colours a note or PDF icon in the tree; `null` restores the default. */
  onSetFileColor?: (relativePath: string, color: string | null) => MaybePromise
  onEditFolderPath?: (relativePath: string) => MaybePromise
  /** Opens the toolbar profile choice of a folder (desktop). */
  onToolbarForFolder?: (relativePath: string) => void
  /** Shows what went wrong when the row itself cannot (its name field is closed). */
  onError?: (message: string) => void
  /** Double click: the note stays open in a tab of its own (a single click shows it in the preview tab). */
  onKeepOpen?: (relativePath: string) => void
  /** Resolves to the entry's new path when it was renamed. */
  onRename: (relativePath: string, nextName: string) => MaybePromise<string | void>
  /** Enter gave a new note its name: what is typed from now on is meant for its text. `onNewNoteNamed` follows once it has the name. */
  onNewNoteNaming?: () => void
  onNewNoteNamed?: (relativePath: string) => void
  /** Resolves to the entry's new path when it moved (it can be renamed to stay unique). */
  onMove: (relativePath: string, destFolder: string) => MaybePromise<string | void>
  /** Several are moved in one go: returns the `onMove` for these. */
  onMoveMany?: (relativePaths: string[]) => (relativePath: string, destFolder: string) => MaybePromise<string | void>
  onTrash: (relativePath: string) => MaybePromise
  /** Trashes several entries as one batch (one Undo); falls back to `onTrash` per entry. */
  onTrashMany?: (relativePaths: string[]) => MaybePromise
  /** Ctrl/Cmd+click, Shift+click and Shift+arrows select several rows to move or trash together (desktop). */
  multiSelect?: boolean
  /** Notes pinned to the top of the sidebar; the menu offers to pin or unpin. */
  pinnedPaths?: ReadonlySet<string>
  /** Per-folder pins are independent of the quick access list. Original names, not the local ones Windows needs. */
  folderPins?: ReadonlySet<string>
  onSetFolderPins?: (paths: string[], pinned: boolean) => void
  onTogglePin?: (relativePath: string) => void
  /** Files dragged in from the file manager; `destFolder` is '' for the vault root. */
  onDropFiles?: (files: File[], destFolder: string) => MaybePromise
  /** Word/PowerPoint files: convert again, or jump to the PDF note made from it. */
  onOfficeReconvert?: (relativePath: string) => MaybePromise
  onOfficeShowPdf?: (relativePath: string) => MaybePromise
  onDuplicate?: (relativePath: string) => MaybePromise
  /** Opens the searchable "Verschieben nach …" dialog for these entries. */
  onMoveTo?: (relativePaths: string[]) => void
  /** Desktop: writes the legacy files of a note stored as .fanote (`archivePath`) into a folder the user picks. */
  onExportLegacy?: (archivePath: string) => void
  /** Copies a folder with everything in it (desktop only). */
  onDuplicateFolder?: (relativePath: string) => MaybePromise
  /** Saves every text note of this folder as Markdown files in one ZIP. */
  onExportFolder?: (relativePath: string) => MaybePromise
  onCopyWikiLink?: (relativePath: string) => MaybePromise
  onCopyPath?: (relativePath: string) => MaybePromise
  /** Desktop only: extracts a read-only copy of a .fanote note (entries with `archivePath`) and opens the folder. */
  onShowContents?: (relativePath: string) => MaybePromise
  /** Upload this note, or every note in this folder, as a frozen copy, a live link, or an editable share. */
  onShare?: (relativePath: string, mode: 'copy' | 'live' | 'edit') => MaybePromise
  /** Share this note or folder end-to-end encrypted with a FaNotes username (desktop). */
  onShareWithUser?: (relativePath: string, kind: 'note' | 'folder') => void
  confirmTrash?: (message: string) => Promise<boolean>
  className?: string
  rootLabel?: string
  showHeader?: boolean
  /** When set, the collapse/expand-all button renders into this element (the sidebar search row) instead of its own row. */
  foldSlot?: HTMLElement | null
  showRootActions?: boolean
  emptyLabel?: string
  /** Expand this folder and its parents after creating a nested folder. */
  revealPath?: string | null
  /** Starts inline renaming of this entry once it appears in the tree (a freshly created note or folder). */
  renameRequest?: { path: string; token: number } | null
}

type ContextMenuState = {
  entry: VaultEntry
  x: number
  y: number
}

type RenameState = {
  entry: VaultEntry
  /** A note that was just made gets its first name. */
  newNote?: boolean
  /** Enter was pressed before the field was there. */
  enter?: boolean
  value: string
  error?: string
}

/** What was typed before the name field was there: the name so far, and after an Enter the keys that came after it. */
const typedName = (keys: readonly HeldKey[]): { text: string; clear: boolean; rest: HeldKey[] | null } => {
  let text = ''
  let clear = false
  for (const [index, key] of keys.entries()) {
    if (typeof key === 'string') text += key
    else if (key.key === 'Backspace') { text = [...text].slice(0, -1).join(''); clear = true }
    else if (key.key === 'Enter') return { text, clear, rest: keys.slice(index + 1) }
  }
  return { text, clear, rest: null }
}

const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })
const FOLDER_COLORS = [
  '#6b7280', '#2a6f97', '#337ea9', '#0f7b6c', '#448361',
  '#ba9b4a', '#d9730d', '#c4554d', '#9065b0', '#787774',
]
export type TreeSortMode = 'name' | 'modified'
const SORT_STORAGE_KEY = 'fanotes.treeSort.v1'
const sortedEntryCache = { name: new WeakMap<VaultEntry[], VaultEntry[]>(), modified: new WeakMap<VaultEntry[], { epoch: number; sorted: VaultEntry[] }>() }
/** "Zuletzt geändert" order with the times as the person last saw them (see `recencyOf` in the tree). */
type TreeOrder = { recencyOf: (entry: VaultEntry) => number; epoch: number }

function readSortMode(): TreeSortMode {
  try { return window.localStorage.getItem(SORT_STORAGE_KEY) === 'modified' ? 'modified' : 'name' } catch { return 'name' }
}

/** Folders first, then notes. By name, or newest change first (a folder's change is the newest one inside it). */
function sortedEntries(entries: VaultEntry[], mode: TreeSortMode = 'name', order?: TreeOrder) {
  if (mode === 'modified') {
    const cached = sortedEntryCache.modified.get(entries)
    if (cached && cached.epoch === (order?.epoch ?? 0)) return cached.sorted
    const sorted = [...entries].sort((left, right) => compareTreeEntries(left, right, mode, collator.compare, order?.recencyOf))
    sortedEntryCache.modified.set(entries, { epoch: order?.epoch ?? 0, sorted })
    return sorted
  }
  const cached = sortedEntryCache.name.get(entries)
  if (cached) return cached
  const sorted = [...entries].sort((left, right) => compareTreeEntries(left, right, mode, collator.compare))
  sortedEntryCache.name.set(entries, sorted)
  return sorted
}

function collectEntries(entries: VaultEntry[], into = new Map<string, VaultEntry>()) {
  for (const entry of entries) {
    into.set(entry.relativePath, entry)
    if (entry.children) collectEntries(entry.children, into)
  }
  return into
}
const collectPaths = (entries: VaultEntry[]) => [...collectEntries(entries).keys()]

function parentFolders(relativePath: string) {
  const parts = relativePath.split('/').filter(Boolean)
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'))
}

/** Scroll the sidebar list only (never an outer scroller), by the least amount, and only if the row is not fully visible. */
function revealTreeRow(row: HTMLElement | null | undefined, smooth = false) {
  revealRowInList(row, !smooth)
}

function displayName(entry: VaultEntry): string {
  // An old file that could not be converted beside the note of the same name: two entries, told apart in words.
  const name = originalName(entry.name)
  if (entry.besideOldFile) return name.replace(/\.fanote$/iu, '')
  if (entry.oldFile) return uiFormat('{p1} (alte Datei)', '{p1} (old file)', { p1: displayName({ ...entry, oldFile: undefined }) })
  return entry.kind === 'file' && /\.(md|markdown|famd|pdf|story)$/i.test(name)
    ? name.replace(/\.(md|markdown|famd|pdf|story)$/i, '')
    : name
}

/** A writing-mode project (`Name.story`), shown as one document. */
function isStoryEntry(entry: VaultEntry) {
  return entry.kind === 'file' && /\.story$/i.test(entry.name)
}

/** Word/PowerPoint file (desktop): opening it converts it to a PDF note. */
function officeKindOf(entry: VaultEntry) {
  return entry.kind === 'file' ? officeKindOfPath(entry.name) : null
}

/** A picture: on the desktop, opening it makes a PDF note of it. */
function isImageEntry(entry: VaultEntry) {
  return entry.kind === 'file' && isImageDocumentPath(entry.name)
}

/** A web page (desktop): opens read-only in the HTML view, never as a note. */
function isHtmlEntry(entry: VaultEntry) {
  return entry.kind === 'file' && /\.html?$/i.test(entry.name)
}

function isPdfEntry(entry: VaultEntry) {
  return entry.kind === 'file' && /\.pdf$/i.test(entry.name)
}

/** A file FaNotes has no view for (a ZIP, a text file, a HEIC photo, no extension): it is listed and opens outside. */
function isForeignEntry(entry: VaultEntry) {
  return entry.kind === 'file' && isForeignFilePath(entry.name)
}

function errorMessage(error: unknown) {
  return readableError(error, 'Umbenennen fehlgeschlagen.')
}

export const FANOTES_DRAG_TYPE = 'application/x-fanotes-entry'

function parentPath(relativePath: string) {
  const parts = relativePath.split('/').filter(Boolean)
  return parts.slice(0, -1).join('/')
}

function isSelfOrDescendant(candidate: string, ancestor: string) {
  return candidate === ancestor || candidate.startsWith(`${ancestor}/`)
}

/** A dragged item hovering a closed folder opens it after this long. */
const DROP_EXPAND_DELAY_MS = 600

function dropFolderFor(targetKind: 'file' | 'folder' | 'root', targetPath = '') {
  if (targetKind === 'root') return ''
  if (targetKind === 'folder') return targetPath
  return parentPath(targetPath)
}

function canMoveTo(sourcePath: string, sourceKind: VaultEntry['kind'], destFolder: string) {
  if (sourceKind === 'folder' && isSelfOrDescendant(destFolder, sourcePath)) return false
  return parentPath(sourcePath) !== destFolder
}

const readExpandedFolders = (storageKey: string | undefined): Set<string> => {
  if (!storageKey) return new Set()
  try {
    const raw = localStorage.getItem(storageKey)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

const writeExpandedFolders = (storageKey: string | undefined, expanded: Set<string>) => {
  if (!storageKey) return
  try {
    localStorage.setItem(storageKey, JSON.stringify([...expanded]))
  } catch {
    // Not remembering the folders is harmless.
  }
}

function parseDragSource(event: DragEvent): { path: string; kind: VaultEntry['kind'] } | null {
  const typed = event.dataTransfer.getData(FANOTES_DRAG_TYPE)
  if (typed) {
    try {
      const parsed = JSON.parse(typed) as { path?: unknown; kind?: unknown }
      if (typeof parsed.path === 'string' && (parsed.kind === 'file' || parsed.kind === 'folder')) {
        return { path: parsed.path, kind: parsed.kind }
      }
    } catch {
      return null
    }
  }
  const plain = event.dataTransfer.getData('text/plain').trim()
  return plain ? { path: plain, kind: 'file' } : null
}

type TreeRowApi = {
  click: (event: MouseEvent<HTMLButtonElement>, path: string) => void
  doubleClick: (path: string) => void
  mouseDown: (event: MouseEvent<HTMLButtonElement>) => void
  dragStart: (event: DragEvent, path: string) => void
  dragEnd: () => void
  keyDown: (event: KeyboardEvent, path: string) => void
  createIn: (path: string, kind: 'note' | 'folder', event: MouseEvent<HTMLButtonElement>) => void
  openMenu: (event: MouseEvent<HTMLButtonElement>, path: string) => void
  contextMenu: (event: MouseEvent<HTMLDivElement>, path: string) => void
  dragOver: (event: DragEvent, kind: VaultEntry['kind'], path: string) => void
  drop: (event: DragEvent, kind: VaultEntry['kind'], path: string) => void
}

type TreeRowProps = {
  entry: VaultEntry
  depth: number
  isExpanded: boolean
  isActive: boolean
  isNew: boolean
  isDropTarget: boolean
  isPinned: boolean
  isSelected: boolean
  ariaSelected: boolean | undefined
  multiSelect: boolean
  api: TreeRowApi
  view: RowsInView
}

/** The fields a row draws; children, sizes and times do not matter to it. */
const sameRowEntry = (left: VaultEntry, right: VaultEntry) => left === right || (
  left.relativePath === right.relativePath && left.name === right.name && left.kind === right.kind
  && left.color === right.color && left.oldFile === right.oldFile && left.besideOldFile === right.besideOldFile && left.locations?.length === right.locations?.length
)

/**
 * One row of the tree (button and inline actions). Memoised so that opening a folder, selecting or a sync
 * update re-renders only the rows whose own inputs changed instead of every visible row of a big vault.
 * Handlers come in through `api`, which is stable and always calls the latest closure of the tree.
 * Out of view a row is only its button with the name (same element, same height); icons and actions come when it is near.
 */
const TreeRow = memo(function TreeRow({ entry, depth, isExpanded, isActive, isNew, isDropTarget, isPinned, isSelected, ariaSelected, multiSelect, api, view }: TreeRowProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  const drawn = useRowInView(view, rowRef)
  const isFolder = entry.kind === 'folder'
  const depthStyle = {
    '--tree-depth': depth,
    ...(isFolder ? { '--folder-color': entry.color ?? 'var(--accent)' } : {}),
    ...(!isFolder && entry.color ? { '--file-color': entry.color } : {}),
  } as CSSProperties
  return (
    <div
      ref={rowRef}
      className={`file-tree__row ${drawn ? '' : 'is-far'} ${isFolder && isDropTarget ? 'is-drop-target' : ''} ${isSelected ? 'is-selected' : ''}`.trim()}
      aria-selected={ariaSelected}
      data-kind={entry.kind}
      data-new={isNew ? '' : undefined}
      data-colored={!isFolder && entry.color ? '' : undefined}
      onContextMenu={(event) => api.contextMenu(event, entry.relativePath)}
      onDragOver={(event) => api.dragOver(event, entry.kind, entry.relativePath)}
      onDrop={(event) => api.drop(event, entry.kind, entry.relativePath)}
      style={depthStyle}
    >
      <>
          <button
            aria-current={isActive ? 'page' : undefined}
            className="file-tree__entry-button"
            data-path={entry.relativePath}
            draggable
            onMouseDown={(event) => { if (isFolder) api.mouseDown(event) }}
            onClick={(event) => api.click(event, entry.relativePath)}
            onDoubleClick={() => { if (!isFolder) api.doubleClick(entry.relativePath) }}
            onDragStart={(event) => api.dragStart(event, entry.relativePath)}
            onDragEnd={api.dragEnd}
            onKeyDown={(event) => api.keyDown(event, entry.relativePath)}
            title={isFolder
              ? `${originalPath(entry.relativePath)}${entry.locations?.length ? ` · Verknüpfter Ordner (${entry.locations.length})` : ''} · Ziehen, um in einen Ordner oder auf die oberste Ebene zu legen`
              : `${originalPath(entry.relativePath)} · Umschalt+Klick öffnet rechts · Ziehen zum Verschieben${multiSelect ? ' · Strg+Klick wählt mehrere' : ''}`}
            type="button"
          >
            {drawn && <span className="file-tree__chevron" aria-hidden="true">
              {isFolder && <ChevronRight size={14} strokeWidth={2.2} />}
            </span>}
            {drawn && <span className="file-tree__icon" aria-hidden="true">
              {isFolder ? (
                isExpanded ? (
                  <FolderOpen size={16} />
                ) : (
                  <Folder size={16} />
                )
              ) : officeKindOf(entry) === 'word' ? (
                <FileType2 className="file-tree__office is-word" size={16} />
              ) : officeKindOf(entry) === 'powerpoint' ? (
                <Presentation className="file-tree__office is-powerpoint" size={16} />
              ) : officeKindOf(entry) === 'excel' ? (
                <FileSpreadsheet className="file-tree__office is-excel" size={16} />
              ) : isPdfEntry(entry) || isForeignEntry(entry) ? (
                <File size={16} />
              ) : isImageEntry(entry) ? (
                <FileImage size={16} />
              ) : isHtmlEntry(entry) ? (
                <Globe size={16} />
              ) : isStoryEntry(entry) ? (
                <BookOpen size={16} />
              ) : (
                <FileText size={16} />
              )}
            </span>}
            <span className="file-tree__name">{displayName(entry)}</span>
            {isPinned && <span className="sr-only">Oben angeheftet</span>}
            {isPinned && drawn && <Pin className="file-tree__pin" aria-hidden="true" size={12} />}
            {isNew && <span className="sr-only">{isFolder ? ', enthält neue Dateien' : ', neu'}</span>}
            {drawn && isFolder && entry.locations && entry.locations.length > 0 && (
              <FolderInput className="file-tree__location-mark" aria-hidden="true" size={12} />
            )}
          </button>

          {drawn && <span className="file-tree__inline-actions">
            {isFolder && (
              <>
                <button
                  aria-label={`Neue Notiz in ${displayName(entry)}`}
                  className="file-tree__mini-action"
                  onClick={(event) => api.createIn(entry.relativePath, 'note', event)}
                  title="Neue Notiz in diesem Ordner"
                  type="button"
                >
                  <Plus aria-hidden="true" size={14} />
                </button>
                <button
                  aria-label={`Neuer Unterordner in ${displayName(entry)}`}
                  className="file-tree__mini-action"
                  onClick={(event) => api.createIn(entry.relativePath, 'folder', event)}
                  title="Unterordner anlegen"
                  type="button"
                >
                  <FolderPlus aria-hidden="true" size={14} />
                </button>
              </>
            )}
            <button
              aria-label={`Aktionen für ${displayName(entry)}`}
              aria-haspopup="menu"
              className="file-tree__mini-action"
              onClick={(event) => api.openMenu(event, entry.relativePath)}
              title="Weitere Aktionen"
              type="button"
            >
              <MoreHorizontal aria-hidden="true" size={15} />
            </button>
          </span>}
      </>
    </div>
  )
}, (previous, next) => {
  const { entry: previousEntry, ...previousRest } = previous
  const { entry: nextEntry, ...nextRest } = next
  return sameRowEntry(previousEntry, nextEntry) && (Object.keys(previousRest) as Array<keyof typeof previousRest>).every((key) => previousRest[key] === nextRest[key])
})

/**
 * The list as it was when a row was picked up, until the drag is over: a list that arrives meanwhile (after a move just before,
 * or from the sync) would put another folder under the pointer. Another vault is shown at once.
 */
function useStillWhileDragged(entries: VaultEntry[], vaultKey: string | undefined) {
  const [, showLatest] = useReducer((turn: number) => turn + 1, 0)
  const shown = useRef({ entries, vaultKey })
  if (!sidebarDragIsOn() || shown.current.vaultKey !== vaultKey) shown.current = { entries, vaultKey }
  useEffect(() => (shown.current.entries === entries ? undefined : withoutSidebarDrag(showLatest)), [entries])
  return shown.current.entries
}

export const FileTree = memo(function FileTree({
  entries: latestEntries,
  activePath = null,
  splitPath = null,
  onOpen,
  onOpenInSplit,
  onPopOut,
  expansionStorageKey,
  onCreateNote,
  onCreateFolder,
  onImportPdf,
  importAnyFile,
  onCreateStory,
  onImportStory,
  onAttachBook,
  onDetachBook,
  bookFolderPaths = [],
  localOnlyPaths = [],
  onToggleLocalOnly,
  onSetFolderColor,
  onSetFileColor,
  onEditFolderPath,
  onToolbarForFolder,
  onError,
  onKeepOpen,
  onRename,
  onNewNoteNaming,
  onNewNoteNamed,
  onMove,
  onMoveMany,
  onTrash,
  onTrashMany,
  onDropFiles,
  multiSelect = false,
  pinnedPaths,
  folderPins,
  onSetFolderPins,
  onTogglePin,
  onOfficeReconvert,
  onOfficeShowPdf,
  onDuplicate,
  onMoveTo,
  onExportLegacy,
  onDuplicateFolder,
  onCopyWikiLink,
  onCopyPath,
  onShowContents,
  onExportFolder,
  onShare,
  onShareWithUser,
  confirmTrash,
  newPaths,
  className = '',
  rootLabel = 'Dateien',
  showHeader = true,
  foldSlot = null,
  showRootActions = true,
  emptyLabel = 'Noch keine Notizen vorhanden',
  revealPath = null,
  renameRequest = null,
}: FileTreeProps) {
  const entries = useStillWhileDragged(latestEntries, expansionStorageKey)
  const [expanded, setExpanded] = useState<Set<string>>(() => readExpandedFolders(expansionStorageKey))
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const closeContextMenu = useCallback(() => setContextMenu(null), [])
  const onContextMenuKeyDown = useMenuKeyboard(contextMenuRef, contextMenu !== null, closeContextMenu)
  const [menuSection, setMenuSection] = useState<{ menu: ContextMenuState | null; id: string } | null>(null)
  const [menuPlacement, setMenuPlacement] = useState<{ menu: ContextMenuState; left: number; top: number; maxHeight: number } | null>(null)
  const [renaming, setRenaming] = useState<RenameState | null>(null)
  const [renameBusy, setRenameBusy] = useState(false)
  const [dragPath, setDragPath] = useState<string | null>(null)
  const [dropFolder, setDropFolder] = useState<string | null>(null)
  /** The moves go one after the other; each entry waits for the one before. */
  const movesRef = useRef<Promise<void>>(Promise.resolve())
  const movedRef = useRef<Array<{ from: string; to: string }>>([])
  const renameInputRef = useRef<HTMLInputElement>(null)
  const treeRef = useRef<HTMLElement>(null)
  /** The row the pointer is down on; forgotten when the press ends or its drag begins (`dragstart` comes before `pointercancel`). */
  const pressedPathRef = useRef<string | null>(null)
  const rowsInView = useRowsInView(() => treeRef.current?.closest('.file-tree-wrap') ?? null)
  const treeScrollTop = useRef<number | null>(null)
  /** `since`: how many moves were done when the row was picked up; the later ones may have given it another path. */
  const dragSourceRef = useRef<{ path: string; kind: VaultEntry['kind']; since: number; items?: Array<{ path: string; kind: VaultEntry['kind'] }> } | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const anchorRef = useRef<string | null>(null)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const [sortMode, setSortMode] = useState<TreeSortMode>(readSortMode)
  // "Zuletzt geändert": a note that is saved while the person works elsewhere must not hop to the top of the list
  // under their eyes. Every entry keeps the time it had when the list was last settled; the order catches up when
  // the pointer leaves the sidebar, or when the person changes the sort. Entries seen for the first time use their time.
  const recencyMemory = useRef(new Map<string, number>())
  const [orderEpoch, setOrderEpoch] = useState(0)
  const treeOrder = useMemo<TreeOrder>(() => ({
    epoch: orderEpoch,
    recencyOf: (entry) => {
      const known = recencyMemory.current.get(entry.relativePath)
      if (known !== undefined) return known
      const live = entryRecency(entry)
      recencyMemory.current.set(entry.relativePath, live)
      return live
    },
  }), [orderEpoch])
  const settleOrder = useCallback(() => { recencyMemory.current = new Map(); setOrderEpoch((value) => value + 1) }, [])
  useEffect(() => {
    if (sortMode !== 'modified') return undefined
    const sidebar = treeRef.current?.closest('.sidebar')
    if (!sidebar) return undefined
    return whenPointerLeavesSidebar(sidebar, settleOrder)
  }, [settleOrder, sortMode])
  // Both orders already put folders first. A stable partition keeps that rule in each
  // group. Reuse it for unchanged branches, including during selection and scrolling.
  const orderEntries = useMemo(() => {
    const grouped = new WeakMap<VaultEntry[], VaultEntry[]>()
    return (items: VaultEntry[]) => {
      const sorted = sortedEntries(items, sortMode, treeOrder)
      if (!folderPins?.size) return sorted
      const cached = grouped.get(sorted)
      if (cached) return cached
      const top: VaultEntry[] = []
      const rest: VaultEntry[] = []
      for (const item of sorted) (folderPins.has(originalPath(item.relativePath)) ? top : rest).push(item)
      const result = top.length ? top.concat(rest) : sorted
      grouped.set(sorted, result)
      return result
    }
  }, [folderPins, sortMode, treeOrder])
  const orderedEntries = orderEntries(entries)
  const toggleSortMode = () => {
    const next: TreeSortMode = sortMode === 'name' ? 'modified' : 'name'
    settleOrder()
    setSortMode(next)
    try { window.localStorage.setItem(SORT_STORAGE_KEY, next) } catch { /* sorting still works for this session */ }
  }
  const folderList = useMemo(() => folderPathsIn(entries), [entries])
  const foldersOpen = folderList.some((path) => expanded.has(path))
  const foldLabel = foldersOpen ? 'Alle Ordner einklappen' : 'Alle Ordner aufklappen'

  // A vault switch hands over a new key: forget the old vault's folders.
  // `expanded` still holds the old vault's folders in the commit that brings the new key, so that commit
  // must not write them under the new key (an app close right then would keep the wrong folders).
  const storageKeyRef = useRef(expansionStorageKey)
  const skipWriteRef = useRef(false)
  useEffect(() => {
    if (storageKeyRef.current === expansionStorageKey) return
    storageKeyRef.current = expansionStorageKey
    skipWriteRef.current = true
    setExpanded(readExpandedFolders(expansionStorageKey))
  }, [expansionStorageKey])
  useEffect(() => {
    if (skipWriteRef.current) { skipWriteRef.current = false; return }
    writeExpandedFolders(expansionStorageKey, expanded)
  }, [expanded, expansionStorageKey])

  // The visible rows stay where they are when files arrive, change or leave, or the area above the list resizes.
  useEffect(() => {
    const scroller = treeRef.current?.closest<HTMLElement>('.file-tree-wrap')
    return scroller ? keepRowsInPlace(scroller) : undefined
  }, [])

  useEffect(watchDrags, [])

  // Reveal the active note only when it was opened from elsewhere (search, a link, the palette) and its row is
  // not visible. A tab switch or a click in the sidebar never opens, closes or scrolls anything: the person
  // already sees what they want, or deliberately looks at another part of the tree.
  useEffect(() => {
    if (!activePath) return undefined
    if (takeNoteOpenOrigin(activePath) !== 'other') return undefined
    let forget = () => {}
    // A row dragged at that moment (the note of the last time opens a little after the list is there) keeps every row
    // where it is: a folder that opens above would put another one under the pointer.
    const frame = window.requestAnimationFrame(() => { forget = withoutSidebarDrag(() => {
      const row = () => treeRef.current?.querySelector<HTMLElement>(`.file-tree__item.is-active > .file-tree__row`)
      const scroller = treeRef.current?.closest<HTMLElement>('.file-tree-wrap')
      const visible = (element: HTMLElement | null | undefined) => {
        if (!element || !scroller) return false
        const box = element.getBoundingClientRect()
        const area = scroller.getBoundingClientRect()
        return box.top >= area.top && box.bottom <= area.bottom
      }
      if (visible(row())) return
      // Only the folders that hide the row open, then the list moves once.
      setExpanded((current) => {
        const parents = parentFolders(activePath)
        if (parents.every((path) => current.has(path))) return current
        const next = new Set(current)
        parents.forEach((path) => next.add(path))
        return next
      })
      window.requestAnimationFrame(() => revealTreeRow(row(), true))
    }) })
    return () => { window.cancelAnimationFrame(frame); forget() }
  }, [activePath])

  useEffect(() => {
    if (!revealPath) return undefined
    // A row dragged at that moment keeps every row where it is (as above).
    return withoutSidebarDrag(() => setExpanded((current) => {
      const next = new Set(current)
      parentFolders(revealPath).forEach((path) => next.add(path))
      next.add(revealPath)
      return next
    }))
  }, [revealPath])

  // The row only exists once the refreshed tree arrives, which is after revealPath is set.
  // Scroll it into view once (the sidebar of a long tree may have it off-screen).
  const scrolledRevealRef = useRef<string | null>(null)
  useEffect(() => {
    if (!revealPath) { scrolledRevealRef.current = null; return undefined }
    if (scrolledRevealRef.current === revealPath) return undefined
    let forget = () => {}
    const frame = window.requestAnimationFrame(() => { forget = withoutSidebarDrag(() => {
      const button = treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(revealPath)}"]`)
      if (!button) return
      scrolledRevealRef.current = revealPath
      revealTreeRow(button.closest<HTMLElement>('.file-tree__row'), true)
    }) })
    return () => { window.cancelAnimationFrame(frame); forget() }
  }, [revealPath, entries])

  // A new note or folder asks for its name right away. The row exists only after the refreshed tree
  // arrives, and the editor may still be taking focus, so the field opens a moment later.
  const handledRenameRef = useRef(0)
  useEffect(() => {
    if (!renameRequest || handledRenameRef.current === renameRequest.token) return undefined
    if (Date.now() - renameRequest.token > 10000) return undefined
    const entry = collectEntries(entries).get(renameRequest.path)
    if (!entry) return undefined
    const timer = window.setTimeout(() => {
      handledRenameRef.current = renameRequest.token
      setExpanded((current) => {
        const next = new Set(current)
        parentFolders(entry.relativePath).forEach((path) => next.add(path))
        return next
      })
      setRenaming({ entry, value: originalName(entry.name), newNote: entry.kind === 'file' })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [renameRequest, entries])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    // A long menu scrolls itself; only the person scrolling the tree or page closes it. Not every scroll event: a note
    // that opens goes to its place, and the tree holds its rows still when files come and go, all without the person.
    const closeOnWheel = (event: Event) => {
      if (event.target instanceof Node && contextMenuRef.current?.contains(event.target)) return
      close()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('wheel', closeOnWheel, { capture: true, passive: true })
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('wheel', closeOnWheel, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [contextMenu])

  // Measure the open menu and keep all of it inside the window: shift it left
  // or up as needed, and let it scroll when it is taller than the window.
  useLayoutEffect(() => {
    if (!contextMenu) return
    const place = () => {
      const menu = contextMenuRef.current
      if (!menu) return
      const margin = 8
      const edge = margin + windowTop()
      const maxHeight = Math.max(120, window.innerHeight - edge - margin)
      const frame = menu.offsetHeight - menu.clientHeight
      const height = Math.min(menu.scrollHeight + frame, maxHeight)
      const width = menu.offsetWidth
      const left = Math.max(margin, Math.min(contextMenu.x, window.innerWidth - width - margin))
      const top = Math.max(edge, Math.min(contextMenu.y, window.innerHeight - height - margin))
      setMenuPlacement({ menu: contextMenu, left, top, maxHeight })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [contextMenu, menuSection])

  useEffect(() => {
    if (!renaming) return
    const input = renameInputRef.current
    if (!input) return
    input.focus()
    const extensionIndex =
      renaming.entry.kind === 'file' ? renaming.value.lastIndexOf('.') : -1
    input.setSelectionRange(0, extensionIndex > 0 ? extensionIndex : renaming.value.length)
    // What was typed while the new entry was being made is its name (lib/editorHandoff); after an Enter it is text of the new note.
    const { text, clear, rest } = typedName(takeNewNoteTyping())
    // In the field at once, the cursor behind it: the next key may come before the next drawing.
    if (text || clear) input.setRangeText(text, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end')
    const value = input.value
    if (rest && renaming.newNote) holdTypingForNewNote(rest)
    else if (rest) typingNotTaken(rest)
    if (text || clear || rest) setRenaming((current) => (current ? { ...current, value, enter: rest !== null } : current))
  }, [renaming?.entry.relativePath])
  useEffect(() => { if (renaming?.enter) renameInputRef.current?.form?.requestSubmit() }, [renaming?.enter])

  const rememberTreeScroll = (event: { button: number; currentTarget: EventTarget | null }) => {
    if (event.button !== 0 || !(event.currentTarget instanceof Element)) return
    const scroller = event.currentTarget.closest<HTMLElement>('.file-tree-wrap')
    if (!scroller) return
    // Record this before the browser focuses the row and pulls the list upward.
    treeScrollTop.current = scroller.scrollTop
    window.setTimeout(() => { treeScrollTop.current = null }, 0)
  }

  const holdTreeScroll = (apply: () => void) => {
    const scroller = treeRef.current?.closest<HTMLElement>('.file-tree-wrap')
    const top = treeScrollTop.current ?? scroller?.scrollTop ?? 0
    treeScrollTop.current = null
    apply()
    if (!scroller) return
    window.requestAnimationFrame(() => {
      scroller.scrollTop = top
    })
  }

  const toggleFolder = (path: string, forceOpen?: boolean) => {
    holdTreeScroll(() => {
      setExpanded((current) => {
        const next = new Set(current)
        const open = forceOpen ?? !next.has(path)
        if (open) next.add(path)
        else next.delete(path)
        return next
      })
    })
  }

  const beginRename = (entry: VaultEntry) => {
    setContextMenu(null)
    setRenaming({ entry, value: originalName(entry.name) })
  }

  /** The person is at work somewhere else by now (writing in a note): the list does not take the keyboard from there. */
  const focusIsElsewhere = () => document.activeElement !== null && document.activeElement !== document.body && !treeRef.current?.contains(document.activeElement)
  /** Puts keyboard focus on a tree row once it exists (the refreshed tree may arrive a moment later). */
  const focusRowByPath = (path: string) => {
    let tries = 0
    const attempt = () => {
      const button = visibleRowButtons().find((candidate) => candidate.dataset.path === path)
      if (focusIsElsewhere()) return
      if (button) button.focus()
      else if ((tries += 1) < 20) window.setTimeout(attempt, 50)
    }
    window.requestAnimationFrame(attempt)
  }
  const cancelRename = () => {
    const path = renaming?.entry.relativePath
    setRenaming(null)
    if (path) focusRowByPath(path)
  }
  /** The row to focus when `paths` leave the tree: the next visible row outside them, else the previous one. */
  const neighbourRowOutside = (paths: string[]) => {
    const rows = rowPaths()
    const inside = (row: string) => paths.some((path) => row === path || row.startsWith(`${path}/`))
    const first = rows.findIndex(inside)
    if (first < 0) return null
    return rows.slice(first).find((row) => !inside(row)) ?? [...rows.slice(0, first)].reverse().find((row) => !inside(row)) ?? null
  }

  const commitRename = async (event?: FormEvent) => {
    event?.preventDefault()
    // Enter or the check button keeps focus in the tree; a blur commit must not steal it from where the user went.
    const restoreFocus = Boolean(event)
    if (!renaming || renameBusy) return
    // The field itself: a name that waited for it is in there a moment before the next drawing.
    const nextName = (renameInputRef.current ?? renaming).value.trim()
    if (!nextName) {
      noNewNote()
      if (restoreFocus) setRenaming({ ...renaming, error: 'Der Name darf nicht leer sein.' })
      else setRenaming(null)
      return
    }
    // A new note goes on with its text. The list would take the letters as a search and a space would open the note it found.
    const intoText = restoreFocus && renaming.newNote === true && onNewNoteNamed !== undefined
    if (intoText) onNewNoteNaming?.()
    if (nextName === originalName(renaming.entry.name)) {
      setRenaming(null)
      if (intoText) onNewNoteNamed(renaming.entry.relativePath)
      else if (restoreFocus) focusRowByPath(renaming.entry.relativePath)
      return
    }

    setRenameBusy(true)
    try {
      const oldPath = renaming.entry.relativePath
      const openBefore = renaming.entry.kind === 'folder'
        ? [...expandedRef.current].filter((open) => open === oldPath || open.startsWith(`${oldPath}/`))
        : []
      const nextPath = await onRename(oldPath, nextName)
      // Open folders under a renamed folder get new paths; without this the folder collapses and stale paths stay saved.
      if (typeof nextPath === 'string' && nextPath && nextPath !== oldPath && openBefore.length) {
        setExpanded((current) => {
          const next = new Set(current)
          openBefore.forEach((open) => {
            next.delete(open)
            next.add(`${nextPath}${open.slice(oldPath.length)}`)
          })
          return next
        })
      }
      setRenaming(null)
      const now = typeof nextPath === 'string' && nextPath ? nextPath : oldPath
      if (intoText) onNewNoteNamed(now)
      else if (restoreFocus) focusRowByPath(now)
    } catch (error) {
      noNewNote()
      // The person went on somewhere else: the row takes its old name back and the reason shows in a message, not over the next row.
      if (!restoreFocus && onError) { setRenaming(null); onError(errorMessage(error)) } else {
        setRenaming((current) =>
          current ? { ...current, error: errorMessage(error) } : current,
        )
      }
    } finally {
      setRenameBusy(false)
    }
  }

  const clearSelection = useCallback(() => { setSelected((current) => (current.size ? new Set() : current)) }, [])
  const rowPaths = () => visibleRowButtons().map((button) => button.dataset.path ?? '').filter(Boolean)
  const selectRange = (from: string, to: string) => {
    const paths = rowPaths()
    const a = paths.indexOf(from)
    const b = paths.indexOf(to)
    if (a < 0 || b < 0) { setSelected(new Set([to])); return }
    setSelected(new Set(paths.slice(Math.min(a, b), Math.max(a, b) + 1)))
  }
  const toggleSelected = (path: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    anchorRef.current = path
  }
  /** The selection without entries that sit inside a selected folder (moving the folder moves them). */
  const topLevelSelection = () => {
    const items = [...selected]
    return items.filter((path) => !items.some((other) => other !== path && path.startsWith(`${other}/`)))
  }
  // Entries that disappear (moved, renamed, trashed, synced away) leave the selection.
  useEffect(() => {
    if (!selected.size) return
    const present = new Set(collectPaths(entries))
    if ([...selected].some((path) => !present.has(path))) setSelected(new Set([...selected].filter((path) => present.has(path))))
  }, [entries, selected])

  const requestTrashSelection = async (focusAfter = false) => {
    setContextMenu(null)
    const paths = topLevelSelection()
    if (!paths.length) return
    const message = paths.length === 1
      ? uiFormat('„{p1}“ in den Papierkorb verschieben?', 'Move “{p1}” to the trash?', { p1: originalName(paths[0].split('/').pop() ?? '') })
      : uiFormat('{p1} ausgewählte Einträge in den Papierkorb verschieben?', 'Move {p1} selected items to the trash?', { p1: paths.length })
    const confirmed = confirmTrash ? await confirmTrash(message) : false
    if (!confirmed) return
    const neighbour = focusAfter ? neighbourRowOutside(paths) : null
    clearSelection()
    if (onTrashMany && paths.length > 1) await onTrashMany(paths)
    else for (const path of paths) await onTrash(path)
    if (neighbour) focusRowByPath(neighbour)
  }

  const requestTrash = async (entry: VaultEntry, focusAfter = false) => {
    setContextMenu(null)
    const type = entry.kind === 'folder' ? 'Ordner' : 'Notiz'
    const message = `${type} „${displayName(entry)}“ in den Papierkorb verschieben?`
    const confirmed = confirmTrash
      ? await confirmTrash(message)
      : false
    if (!confirmed) return
    const neighbour = focusAfter ? neighbourRowOutside([entry.relativePath]) : null
    await onTrash(entry.relativePath)
    if (neighbour) focusRowByPath(neighbour)
  }

  useEffect(() => {
    if (dropFolder === null || dropFolder === '') return
    const timer = window.setTimeout(() => toggleFolder(dropFolder, true), DROP_EXPAND_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [dropFolder])

  const beginDrag = (entry: VaultEntry, event: DragEvent) => {
    if (renaming) {
      event.preventDefault()
      return
    }
    const kindOf = (path: string) => (collectEntries(entries).get(path)?.kind ?? 'file')
    const multi = selected.size > 1 && selected.has(entry.relativePath)
    const items = multi ? topLevelSelection().map((path) => ({ path, kind: kindOf(path) })) : undefined
    const payload = { path: entry.relativePath, kind: entry.kind }
    dragSourceRef.current = { ...payload, since: movedRef.current.length, ...(items ? { items } : {}) }
    // `links` lets an open note take the dropped notes as wiki links.
    event.dataTransfer.setData(FANOTES_DRAG_TYPE, JSON.stringify({ ...payload, links: (items ?? [payload]).filter((item) => item.kind === 'file').map((item) => item.path) }))
    event.dataTransfer.setData('text/plain', entry.relativePath)
    event.dataTransfer.effectAllowed = 'move'
    setDragPath(entry.relativePath)
    setDropFolder(null)
  }

  const endDrag = () => {
    dragSourceRef.current = null
    setDragPath(null)
    setDropFolder(null)
  }

  const destForSource = (
    source: { path: string; kind: VaultEntry['kind'] },
    targetKind: 'file' | 'folder' | 'root',
    targetPath = '',
  ) => {
    const dest = dropFolderFor(targetKind, targetPath)
    const items = dragSourceRef.current?.items
    if (items && dragSourceRef.current?.path === source.path) return items.some((item) => canMoveTo(item.path, item.kind, dest)) ? dest : null
    return canMoveTo(source.path, source.kind, dest) ? dest : null
  }

  const destForTarget = (targetKind: 'file' | 'folder' | 'root', targetPath = '') => {
    const source = dragSourceRef.current
    return source ? destForSource(source, targetKind, targetPath) : null
  }

  const handleDragOver = (
    event: DragEvent,
    targetKind: 'file' | 'folder' | 'root',
    targetPath = '',
  ) => {
    if (targetKind !== 'root') event.stopPropagation()
    if (onDropFiles && !dragSourceRef.current && event.dataTransfer.types.includes('Files')) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setDropFolder(dropFolderFor(targetKind, targetPath))
      return
    }
    const dest = destForTarget(targetKind, targetPath)
    if (dest === null) {
      setDropFolder(null)
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropFolder(dest)
  }

  const handleDrop = async (
    event: DragEvent,
    targetKind: 'file' | 'folder' | 'root',
    targetPath = '',
  ) => {
    if (targetKind !== 'root') event.stopPropagation()
    event.preventDefault()
    if (onDropFiles && !dragSourceRef.current && event.dataTransfer.files.length) {
      const files = [...event.dataTransfer.files]
      const folder = dropFolderFor(targetKind, targetPath)
      setDropFolder(null)
      if (folder) toggleFolder(folder, true)
      await Promise.resolve(onDropFiles(files, folder))
      return
    }
    const source = dragSourceRef.current ?? parseDragSource(event)
    const items = dragSourceRef.current?.items
    const since = dragSourceRef.current?.since ?? movedRef.current.length
    const dest = source
      ? (items ? destForSource(source, targetKind, targetPath) : canMoveTo(source.path, source.kind, dropFolderFor(targetKind, targetPath))
        ? dropFolderFor(targetKind, targetPath)
        : null)
      : null
    endDrag()
    if (!source || dest === null) return
    if (items) clearSelection()
    const moving = items ? items.filter((item) => canMoveTo(item.path, item.kind, dest)) : [source]
    // Asked for now, also when it has to wait: it belongs to the vault that is open at the drop.
    const move = onMoveMany?.(moving.map((item) => item.path)) ?? onMove
    // The one before may still be moving or its list being read. A drop at that moment used to be lost without a word.
    const turn = movesRef.current.then(async () => {
      for (const item of moving) await performMove(item, dest, move, since)
    })
    movesRef.current = turn.catch(() => undefined)
    await turn
  }

  /** Where an entry is now that was at `path` when `since` moves were done. */
  const pathNow = (path: string, since: number) => movedRef.current.slice(since).reduce((now, { from, to }) => (
    now === from ? to : now.startsWith(`${from}/`) ? `${to}${now.slice(from.length)}` : now
  ), path)

  /** Moves the entry and keeps the folders that were open (they get new paths). */
  const performMove = async (dropped: { path: string; kind: VaultEntry['kind'] }, folder: string, move: typeof onMove, since: number) => {
    const source = { path: pathNow(dropped.path, since), kind: dropped.kind }
    const dest = pathNow(folder, since)
    // Not while the next row is dragged already: the rows below would move under it.
    if (dest) withoutSidebarDrag(() => toggleFolder(dest, true))
    const openBefore = [...expandedRef.current].filter((open) => open === source.path || open.startsWith(`${source.path}/`))
    const nextPath = await move(source.path, dest)
    if (typeof nextPath !== 'string' || !nextPath || nextPath === source.path) return
    movedRef.current.push({ from: source.path, to: nextPath })
    if (!openBefore.length) return
    withoutSidebarDrag(() => setExpanded((current) => {
      const next = new Set(current)
      openBefore.forEach((open) => {
        next.delete(open)
        next.add(`${nextPath}${open.slice(source.path.length)}`)
      })
      return next
    }))
  }

  const createInFolder = (
    entry: VaultEntry,
    kind: 'note' | 'folder' | 'pdf' | 'book' | 'story',
    event?: MouseEvent,
  ) => {
    event?.stopPropagation()
    setContextMenu(null)
    toggleFolder(entry.relativePath, true)
    const action = kind === 'note' ? onCreateNote
      : kind === 'pdf' ? onImportPdf
        : kind === 'story' ? onCreateStory
        : kind === 'book' ? onAttachBook
          : onCreateFolder
    if (!action) return
    void Promise.resolve(action(entry.relativePath))
  }

  /** Visible rows in document order: what ArrowUp/ArrowDown walk. */
  const visibleRowButtons = () => (
    [...(treeRef.current?.querySelectorAll<HTMLButtonElement>('.file-tree__entry-button') ?? [])]
  )

  const focusRowAt = (offset: number, from: HTMLElement) => {
    const rows = visibleRowButtons()
    const index = rows.indexOf(from as HTMLButtonElement)
    if (index === -1) return
    const target = offset === Number.NEGATIVE_INFINITY ? rows[0]
      : offset === Number.POSITIVE_INFINITY ? rows[rows.length - 1]
        : rows[Math.min(rows.length - 1, Math.max(0, index + offset))]
    target?.focus({ preventScroll: true })
    revealTreeRow(target)
  }

  const typeAheadRef = useRef({ text: '', at: 0 })
  const handleRowKey = (event: KeyboardEvent, entry: VaultEntry) => {
    const row = event.currentTarget as HTMLElement
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      // Keyboard route to the same menu as the right click.
      event.preventDefault()
      const rect = row.getBoundingClientRect()
      setContextMenu({ entry, x: rect.left + 28, y: rect.bottom })
      return
    }
    // A space goes on with a name that is being typed ("ma 2"); on its own it opens the row.
    const searching = typeAheadRef.current.text !== '' && Date.now() - typeAheadRef.current.at <= 700
    if (keyOf(event).length === 1 && (event.key !== ' ' || searching) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Type-ahead like a file manager: "ma" jumps to the next row starting with "ma".
      const now = Date.now()
      const state = typeAheadRef.current
      state.text = now - state.at > 700 ? event.key.toLocaleLowerCase('de') : `${state.text}${event.key.toLocaleLowerCase('de')}`
      state.at = now
      const rows = visibleRowButtons()
      const start = rows.indexOf(row as HTMLButtonElement)
      const ordered = [...rows.slice(start + (state.text.length === 1 ? 1 : 0)), ...rows.slice(0, start + (state.text.length === 1 ? 1 : 0))]
      if (event.key === ' ') event.preventDefault()
      const match = ordered.find((button) => (button.textContent ?? '').trim().toLocaleLowerCase('de').startsWith(state.text))
      if (match) { event.preventDefault(); match.focus() }
      return
    }
    if (event.key === 'F2') {
      event.preventDefault()
      beginRename(entry)
      return
    }
    if (multiSelect && event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const paths = rowPaths()
      const index = paths.indexOf(entry.relativePath)
      const next = paths[index + (event.key === 'ArrowDown' ? 1 : -1)]
      if (!next) return
      if (!selected.size || !anchorRef.current) anchorRef.current = entry.relativePath
      selectRange(anchorRef.current, next)
      focusRowAt(event.key === 'ArrowDown' ? 1 : -1, row)
      return
    }
    if (event.key === 'Escape' && selected.size) {
      event.preventDefault()
      clearSelection()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusRowAt(event.key === 'ArrowDown' ? 1 : -1, row)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusRowAt(event.key === 'Home' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY, row)
      return
    }
    if (event.key === 'Delete') {
      event.preventDefault()
      if (selected.size > 1 && selected.has(entry.relativePath)) void requestTrashSelection(true)
      else void requestTrash(entry, true)
      return
    }
    if (event.key === 'Enter' && event.shiftKey && entry.kind === 'file' && onOpenInSplit) {
      event.preventDefault()
      void Promise.resolve(onOpenInSplit(entry.relativePath))
      return
    }
    if (entry.kind !== 'folder') {
      if (event.key === 'ArrowLeft') {
        // Jump to the containing folder, like a file manager.
        event.preventDefault()
        const parent = parentPath(entry.relativePath)
        if (!parent) return
        const rows = visibleRowButtons()
        rows.find((button) => button.dataset.path === parent)?.focus()
      }
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (expanded.has(entry.relativePath)) focusRowAt(1, row)
      else toggleFolder(entry.relativePath, true)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (expanded.has(entry.relativePath)) {
        toggleFolder(entry.relativePath, false)
        return
      }
      const parent = parentPath(entry.relativePath)
      if (parent) visibleRowButtons().find((button) => button.dataset.path === parent)?.focus()
    }
  }

  const renderColorPicker = (
    entry: VaultEntry,
    onSetColor: (relativePath: string, color: string | null) => MaybePromise,
    labels: { group: string; clear: string; bare?: boolean },
  ) => (
    <div className={`folder-color-menu${labels.bare ? ' is-bare' : ''}`}>
      {!labels.bare && <span><Palette aria-hidden="true" size={14} /> Darstellung</span>}
      <div className="folder-color-swatches" role="group" aria-label={labels.group}>
        {FOLDER_COLORS.map((color) => (
          <button
            aria-label={colorSwatchName(color)}
            aria-checked={entry.color === color}
            className={entry.color === color ? 'active' : ''}
            key={color}
            onClick={() => {
              const path = entry.relativePath
              setContextMenu(null)
              void Promise.resolve(onSetColor(path, color))
            }}
            role="menuitemradio"
            style={{ '--folder-swatch': color, '--folder-swatch-contrast': bestContrastText(color) } as CSSProperties}
            title={colorSwatchName(color)}
            type="button"
          >
            {entry.color === color && <Check size={12} />}
          </button>
        ))}
        <button
          aria-checked={!entry.color}
          aria-label={labels.clear}
          className="folder-color-clear"
          onClick={() => {
            const path = entry.relativePath
            setContextMenu(null)
            void Promise.resolve(onSetColor(path, null))
          }}
          role="menuitemradio"
          title="Standardfarbe"
          type="button"
        ><X size={12} /></button>
      </div>
    </div>
  )

  // A menu row that opens a group of rarer choices in place, so the folder menu stays short.
  const renderDisclosure = (id: string, icon: ReactNode, label: string, content: ReactNode) => {
    const isOpen = menuSection?.menu === contextMenu && menuSection.id === id
    return (
      <>
        <button
          aria-expanded={isOpen}
          className="file-tree__disclosure"
          onClick={() => setMenuSection(isOpen ? null : { menu: contextMenu, id })}
          role="menuitem"
          type="button"
        >
          {icon ?? <Ellipsis aria-hidden="true" size={15} />}
          <span>{label}</span>
          <ChevronDown aria-hidden="true" className="file-tree__disclosure-chevron" size={14} />
        </button>
        {isOpen && <div className="file-tree__submenu" role="group" aria-label={label}>{content}</div>}
      </>
    )
  }

  // The memoised rows call the tree through this stable object; it always runs the handlers of the latest render.
  const entryOf = (path: string) => collectEntries(entries).get(path)
  const latestRowApi = useRef<TreeRowApi>(null as unknown as TreeRowApi)
  latestRowApi.current = {
    click: (event, path) => {
      const entry = entryOf(path)
      if (!entry) return
      if (multiSelect && (event.ctrlKey || event.metaKey)) {
        toggleSelected(path)
        event.currentTarget.focus({ preventScroll: true })
        return
      }
      if (multiSelect && event.shiftKey && selected.size > 0) {
        selectRange(anchorRef.current ?? path, path)
        event.currentTarget.focus({ preventScroll: true })
        return
      }
      if (selected.size) clearSelection()
      anchorRef.current = path
      if (entry.kind === 'folder') {
        toggleFolder(path)
        event.currentTarget.focus({ preventScroll: true })
      } else if ((event.shiftKey || event.altKey) && onOpenInSplit) void Promise.resolve(onOpenInSplit(path))
      else { markNoteOpenOrigin('sidebar', path); void Promise.resolve(onOpen(path)) }
    },
    doubleClick: (path) => onKeepOpen?.(path),
    mouseDown: (event) => rememberTreeScroll(event),
    dragStart: (event, path) => {
      // The browser drags the row that is under the pointer now. If the rows moved since the press (a list shorter than
      // the window cannot hold them), the pressed note is still the one that goes along; if it is gone, nothing does.
      const pressed = pressedPathRef.current ?? path
      pressedPathRef.current = null
      const entry = entryOf(pressed)
      if (!entry) { event.preventDefault(); return }
      beginDrag(entry, event)
      const row = pressed === path ? null : treeRef.current?.querySelector(`[data-path="${CSS.escape(pressed)}"]`)
      if (row) event.dataTransfer.setDragImage(row, 20, 14)
    },
    dragEnd: () => endDrag(),
    keyDown: (event, path) => { const entry = entryOf(path); if (entry) handleRowKey(event, entry) },
    createIn: (path, kind, event) => { const entry = entryOf(path); if (entry) createInFolder(entry, kind, event) },
    openMenu: (event, path) => {
      const entry = entryOf(path)
      if (!entry) return
      event.stopPropagation()
      const rect = event.currentTarget.getBoundingClientRect()
      setContextMenu({ entry, x: rect.right, y: rect.bottom + 4 })
    },
    contextMenu: (event, path) => {
      const entry = entryOf(path)
      if (!entry) return
      event.preventDefault()
      if (selected.size && !selected.has(path)) clearSelection()
      setContextMenu({ entry, x: event.clientX, y: event.clientY })
    },
    dragOver: (event, kind, path) => handleDragOver(event, kind, path),
    drop: (event, kind, path) => { void handleDrop(event, kind, path) },
  }
  const rowApi = useMemo<TreeRowApi>(() => ({
    click: (event, path) => latestRowApi.current.click(event, path),
    doubleClick: (path) => latestRowApi.current.doubleClick(path),
    mouseDown: (event) => latestRowApi.current.mouseDown(event),
    dragStart: (event, path) => latestRowApi.current.dragStart(event, path),
    dragEnd: () => latestRowApi.current.dragEnd(),
    keyDown: (event, path) => latestRowApi.current.keyDown(event, path),
    createIn: (path, kind, event) => latestRowApi.current.createIn(path, kind, event),
    openMenu: (event, path) => latestRowApi.current.openMenu(event, path),
    contextMenu: (event, path) => latestRowApi.current.contextMenu(event, path),
    dragOver: (event, kind, path) => latestRowApi.current.dragOver(event, kind, path),
    drop: (event, kind, path) => latestRowApi.current.drop(event, kind, path),
  }), [])

  const renderEntry = (entry: VaultEntry, depth: number) => {
    const isFolder = entry.kind === 'folder'
    const isExpanded = isFolder && expanded.has(entry.relativePath)
    const isActive = !isFolder && activePath === entry.relativePath
    const isInSplit = !isFolder && splitPath === entry.relativePath
    const isRenaming = renaming?.entry.relativePath === entry.relativePath
    const children = isFolder ? orderEntries(entry.children ?? []) : []
    const depthStyle = {
      '--tree-depth': depth,
      ...(isFolder ? { '--folder-color': entry.color ?? 'var(--accent)' } : {}),
      ...(!isFolder && entry.color ? { '--file-color': entry.color } : {}),
    } as CSSProperties

    return (
      <li
        aria-expanded={isFolder ? isExpanded : undefined}
        className={`file-tree__item ${isActive ? 'is-active' : ''} ${isInSplit ? 'is-in-split' : ''} ${
          isExpanded ? 'is-expanded' : ''
        } ${dragPath === entry.relativePath ? 'is-dragging' : ''}`.trim()}
        key={entry.relativePath}
        role="treeitem"
      >
        {isRenaming ? (
        <div
          className={`file-tree__row ${
            isFolder && dropFolder === entry.relativePath ? 'is-drop-target' : ''
          } ${selected.has(entry.relativePath) ? 'is-selected' : ''}`.trim()}
          data-renaming={entry.relativePath}
          aria-selected={multiSelect && selected.size ? selected.has(entry.relativePath) : undefined}
          data-kind={entry.kind}
          data-new={newPaths?.has(entry.relativePath) ? '' : undefined}
          data-colored={!isFolder && entry.color ? '' : undefined}
          onContextMenu={(event) => {
            event.preventDefault()
            if (selected.size && !selected.has(entry.relativePath)) clearSelection()
            setContextMenu({ entry, x: event.clientX, y: event.clientY })
          }}
          onDragOver={(event) => handleDragOver(event, entry.kind, entry.relativePath)}
          onDrop={(event) => void handleDrop(event, entry.kind, entry.relativePath)}
          style={depthStyle}
        >
          <form className="file-tree__rename" onSubmit={commitRename}>
            <span className="file-tree__indent" aria-hidden="true" />
            <input
              aria-label={`${displayName(entry)} umbenennen`}
              className="file-tree__rename-input"
              disabled={renameBusy}
              onBlur={(event) => {
                // The symbol panel (Win+.) takes the window's activation: keep the field for the text it inserts.
                if (windowIsInactive()) return
                const nextTarget = event.relatedTarget
                const staysInsideForm =
                  nextTarget instanceof Node && event.currentTarget.form?.contains(nextTarget)
                if (!renameBusy && !staysInsideForm) void commitRename()
              }}
              onChange={(event) =>
                setRenaming((current) =>
                  current ? { ...current, value: event.target.value, error: undefined } : current,
                )
              }
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelRename()
                }
              }}
              ref={renameInputRef}
              title={renaming.error}
              value={renaming.value}
            />
            <button
              aria-label="Namen übernehmen"
              className="file-tree__mini-action"
              disabled={renameBusy}
              type="submit"
            >
              <Check aria-hidden="true" size={14} />
            </button>
            <button
              aria-label="Umbenennen abbrechen"
              className="file-tree__mini-action"
              disabled={renameBusy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setRenaming(null)}
              type="button"
            >
              <X aria-hidden="true" size={14} />
            </button>
            {renaming.error && (
              <span className="file-tree__rename-error" role="alert">
                {renaming.error}
              </span>
            )}
          </form>
        </div>
        ) : (
            <TreeRow
              entry={entry}
              depth={depth}
              isExpanded={isExpanded}
              isActive={isActive}
              isNew={Boolean(newPaths?.has(entry.relativePath))}
              isDropTarget={dropFolder === entry.relativePath}
              isPinned={Boolean(folderPins?.has(originalPath(entry.relativePath)))}
              isSelected={selected.has(entry.relativePath)}
              ariaSelected={multiSelect && selected.size ? selected.has(entry.relativePath) : undefined}
              multiSelect={multiSelect}
              api={rowApi}
              view={rowsInView}
            />
        )}

        {isFolder && isExpanded && (
          <ul className="file-tree__group" role="group" style={depthStyle}>
            {children.length > 0 ? (
              children.map((child) => renderEntry(child, depth + 1))
            ) : (
              <li
                className={`file-tree__folder-empty ${
                  dropFolder === entry.relativePath ? 'is-drop-target' : ''
                }`.trim()}
                onDragOver={(event) => handleDragOver(event, 'folder', entry.relativePath)}
                onDrop={(event) => void handleDrop(event, 'folder', entry.relativePath)}
                style={depthStyle}
              >
                <span>Leer</span>
                <button
                  type="button"
                  className="file-tree__empty-subfolder"
                  title="Unterordner anlegen"
                  onClick={(event) => createInFolder(entry, 'folder', event)}
                >
                  + Ordner
                </button>
                <button
                  type="button"
                  className="file-tree__empty-subfolder"
                  title="Notiz anlegen"
                  onClick={(event) => createInFolder(entry, 'note', event)}
                >
                  + Notiz
                </button>
              </li>
            )}
          </ul>
        )}
      </li>
    )
  }

  const foldButton = (
    <button
      type="button"
      className={foldSlot ? 'file-tree__fold-button is-compact' : 'file-tree__fold-button'}
      aria-label={foldLabel}
      title={foldLabel}
      onMouseDown={rememberTreeScroll}
      onClick={(event) => {
        holdTreeScroll(() => setExpanded(nextExpandedFolders(expanded, folderList)))
        event.currentTarget.focus({ preventScroll: true })
      }}
    >
      {foldersOpen ? <ChevronsDownUp aria-hidden="true" size={14} /> : <ChevronsUpDown aria-hidden="true" size={14} />}
      {foldSlot ? null : <span>{foldLabel}</span>}
    </button>
  )

  const pinTargets = contextMenu && selected.has(contextMenu.entry.relativePath)
    ? [...selected] : contextMenu ? [contextMenu.entry.relativePath] : []
  const unpin = pinTargets.length > 0 && pinTargets.every((path) => folderPins?.has(originalPath(path)))
  const sortLabel = sortMode === 'name' ? 'Sortierung: Name (A–Z). Klicken für zuletzt geändert zuerst.' : 'Sortierung: zuletzt geändert zuerst. Klicken für Name (A–Z).'
  const sortButton = (
    <button
      type="button"
      className={foldSlot ? 'file-tree__fold-button is-compact' : 'file-tree__fold-button'}
      aria-label={sortLabel}
      title={sortLabel}
      aria-pressed={sortMode === 'modified'}
      onMouseDown={rememberTreeScroll}
      onClick={(event) => {
        holdTreeScroll(toggleSortMode)
        event.currentTarget.focus({ preventScroll: true })
      }}
    >
      {sortMode === 'name' ? <ArrowDownAZ aria-hidden="true" size={14} /> : <Clock aria-hidden="true" size={14} />}
      {foldSlot ? null : <span>{sortMode === 'name' ? 'Name' : 'Geändert'}</span>}
    </button>
  )

  return (
    <section
      ref={treeRef}
      onPointerDownCapture={(event) => { pressedPathRef.current = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-path]')?.dataset.path ?? null : null }}
      onPointerUpCapture={() => { pressedPathRef.current = null }}
      onPointerCancelCapture={() => { pressedPathRef.current = null }}
      className={`file-tree ${className} ${dropFolder === '' ? 'is-drop-root' : ''}`.trim()}
      aria-label={rootLabel}
      onDragOver={(event) => handleDragOver(event, 'root')}
      onDrop={(event) => void handleDrop(event, 'root')}
      onDragLeave={(event) => {
        if (!dragSourceRef.current && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDropFolder(null)
      }}
    >
      {showHeader && (
        <div className="file-tree__header">
          <span className="file-tree__title">{rootLabel}</span>
          {showRootActions && (
            <span className="file-tree__root-actions">
              <button
                aria-label="Neue Notiz"
                className="file-tree__action"
                onClick={() => void Promise.resolve(onCreateNote())}
                title="Neue Notiz"
                type="button"
              >
                <Plus aria-hidden="true" size={16} />
              </button>
              <button
                aria-label="Neuer Ordner"
                className="file-tree__action"
                onClick={() => void Promise.resolve(onCreateFolder())}
                title="Neuer Ordner"
                type="button"
              >
                <FolderPlus aria-hidden="true" size={16} />
              </button>
              {onImportPdf && (
                <button
                  aria-label={importAnyFile ? 'Importieren' : 'PDF importieren'}
                  className="file-tree__action"
                  onClick={() => void Promise.resolve(onImportPdf())}
                  title={importAnyFile ? 'Importieren' : 'PDF importieren'}
                  type="button"
                >
                  {importAnyFile ? <FileInput aria-hidden="true" size={16} /> : <File aria-hidden="true" size={16} />}
                </button>
              )}
            </span>
          )}
        </div>
      )}

      {selected.size > 1 && (
        <div className="file-tree__selection-bar" role="toolbar" aria-label="Auswahl">
          <span>{uiFormat('{p1} ausgewählt', '{p1} selected', { p1: selected.size })}</span>
          {onMoveTo && <button type="button" onClick={() => onMoveTo([...selected])}><FolderInput aria-hidden="true" size={14} /> Verschieben nach …</button>}
          <button type="button" onClick={() => void requestTrashSelection()}><Trash2 aria-hidden="true" size={14} /> Papierkorb</button>
          <button type="button" aria-label="Auswahl aufheben" title="Auswahl aufheben (Esc)" onClick={clearSelection}><X aria-hidden="true" size={14} /></button>
        </div>
      )}

      {entries.length > 0 && (foldSlot ? createPortal(<>{sortButton}{folderList.length > 0 && foldButton}</>, foldSlot) : <div className="file-tree__fold">{sortButton}{folderList.length > 0 && foldButton}</div>)}

      {orderedEntries.length > 0 ? (
        <ul className="file-tree__root" role="tree">
          {orderedEntries.map((entry) => renderEntry(entry, 0))}
        </ul>
      ) : (
        <div className="file-tree__empty">
          <FileText aria-hidden="true" size={22} />
          <span>{emptyLabel}</span>
          {showRootActions && (
            <button type="button" onClick={() => void Promise.resolve(onCreateNote())}>
              Erste Notiz erstellen
            </button>
          )}
          {showRootActions && (
            <button type="button" className="is-quiet" onClick={() => void Promise.resolve(onCreateFolder())}>
              Ordner anlegen
            </button>
          )}
          {showRootActions && <small className="file-tree__empty-hint">Strg+N neue Notiz · Strg+P Befehle · Dateien hierher ziehen</small>}
        </div>
      )}

      {contextMenu && (
        <div
          aria-label={`Aktionen für ${displayName(contextMenu.entry)}`}
          className="file-tree__context-menu"
          onKeyDown={onContextMenuKeyDown}
          onPointerDown={(event) => event.stopPropagation()}
          ref={contextMenuRef}
          role="menu"
          style={menuPlacement?.menu === contextMenu
            ? { left: menuPlacement.left, top: menuPlacement.top, maxHeight: menuPlacement.maxHeight }
            : { left: contextMenu.x, top: contextMenu.y, visibility: 'hidden' }}
        >
          <div className="file-tree__menu-head">
            <span style={contextMenu.entry.color ? { '--folder-color': contextMenu.entry.color } as CSSProperties : undefined}>{contextMenu.entry.kind === 'folder' ? <FolderOpen size={16} /> : officeKindOf(contextMenu.entry) === 'word' ? <FileType2 size={16} /> : officeKindOf(contextMenu.entry) === 'powerpoint' ? <Presentation size={16} /> : officeKindOf(contextMenu.entry) === 'excel' ? <FileSpreadsheet size={16} /> : isPdfEntry(contextMenu.entry) ? <File size={16} /> : isImageEntry(contextMenu.entry) ? <FileImage size={16} /> : isHtmlEntry(contextMenu.entry) ? <Globe size={16} /> : isStoryEntry(contextMenu.entry) ? <BookOpen size={16} /> : <FileText size={16} />}</span>
            <div><small>{contextMenu.entry.kind === 'folder' ? 'Ordner' : officeKindOf(contextMenu.entry) === 'word' ? 'Word-Dokument' : officeKindOf(contextMenu.entry) === 'powerpoint' ? 'PowerPoint-Präsentation' : officeKindOf(contextMenu.entry) === 'excel' ? 'Excel-Tabelle' : isPdfEntry(contextMenu.entry) ? 'PDF-Notiz' : isImageEntry(contextMenu.entry) ? 'Bild' : isHtmlEntry(contextMenu.entry) ? 'Webseite' : onCreateStory && isStoryEntry(contextMenu.entry) ? 'Geschichte' : 'Notiz'}</small><strong data-i18n-ignore>{displayName(contextMenu.entry)}</strong></div>
          </div>
          {onSetFolderPins && (
            <button type="button" role="menuitem" onClick={() => {
              setContextMenu(null)
              onSetFolderPins(pinTargets, !unpin)
              focusRowByPath(contextMenu.entry.relativePath)
            }}>
              {unpin ? <PinOff aria-hidden="true" size={15} /> : <Pin aria-hidden="true" size={15} />}
              {unpin ? 'Nicht mehr oben anheften' : 'Oben anheften'}
            </button>
          )}
          {contextMenu.entry.kind === 'folder' && (
            <>
              <span className="file-tree__menu-label">Erstellen</span>
              <button onClick={() => createInFolder(contextMenu.entry, 'note')} role="menuitem" type="button">
                <Plus aria-hidden="true" size={15} />
                Neue Notiz
              </button>
              <button onClick={() => createInFolder(contextMenu.entry, 'folder')} role="menuitem" type="button">
                <FolderPlus aria-hidden="true" size={15} />
                Neuer Unterordner
              </button>
              {onImportPdf && (
              <button onClick={() => createInFolder(contextMenu.entry, 'pdf')} role="menuitem" type="button">
                {importAnyFile ? <FileInput aria-hidden="true" size={15} /> : <File aria-hidden="true" size={15} />}
                {importAnyFile ? 'Importieren' : 'PDF importieren'}
              </button>
              )}
              {onCreateStory && (
              <button onClick={() => createInFolder(contextMenu.entry, 'story')} role="menuitem" type="button">
                <BookOpen aria-hidden="true" size={15} />
                Neue Geschichte
              </button>
              )}
              {(onImportStory || onAttachBook) && renderDisclosure('more', null, 'Mehr', (
                <>
                  {onImportStory && (
                  <button
                    onClick={() => { setContextMenu(null); void Promise.resolve(onImportStory(contextMenu.entry.relativePath)) }}
                    role="menuitem"
                    type="button"
                  >
                    <BookOpen aria-hidden="true" size={15} />
                    Geschichte importieren …
                  </button>
                  )}
                  {onAttachBook && (
                  <button onClick={() => createInFolder(contextMenu.entry, 'book')} role="menuitem" type="button">
                    <FileText aria-hidden="true" size={15} />
                    Buch hinzufügen
                  </button>
                  )}
                </>
              ))}
              <span className="file-tree__menu-separator" role="separator" />
              <span className="file-tree__menu-label">Ordnereinstellungen</span>
              {onSetFolderColor && renderDisclosure('color', <span className="file-tree__color-dot" style={{ background: contextMenu.entry.color ?? 'var(--border-strong)' }} aria-hidden="true" />, 'Ordnerfarbe', renderColorPicker(contextMenu.entry, onSetFolderColor, {
                group: 'Ordnerfarbe wählen',
                clear: 'Ordnerfarbe entfernen',
                bare: true,
              }))}
              {onEditFolderPath && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onEditFolderPath(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <FolderInput aria-hidden="true" size={15} />
                  Ordnerpfad …
                </button>
              )}
              {onToolbarForFolder && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    onToolbarForFolder(path)
                  }}
                  role="menuitem"
                  type="button"
                >
                  <SlidersHorizontal aria-hidden="true" size={15} />
                  Werkzeugleiste für diesen Ordner …
                </button>
              )}
              {onToggleLocalOnly && (
              <button
                onClick={() => {
                  const path = contextMenu.entry.relativePath
                  setContextMenu(null)
                  onToggleLocalOnly(path)
                }}
                role="menuitem"
                type="button"
              >
                <Folder aria-hidden="true" size={15} />
                {localOnlyPaths.includes(contextMenu.entry.relativePath) ? 'Wieder synchronisieren' : 'Nur auf diesem Gerät'}
              </button>
              )}
              {onDetachBook && bookFolderPaths.includes(contextMenu.entry.relativePath) && (
              <button
                onClick={() => {
                  const path = contextMenu.entry.relativePath
                  setContextMenu(null)
                  void Promise.resolve(onDetachBook(path))
                }}
                role="menuitem"
                type="button"
              >
                <X aria-hidden="true" size={15} />
                Buch entfernen
              </button>
              )}
              <span className="file-tree__menu-separator" role="separator" />
            </>
          )}
          {contextMenu.entry.kind === 'file' && !isForeignEntry(contextMenu.entry) && onOpenInSplit && (
            <>
              <span className="file-tree__menu-label">Öffnen</span>
              <button
                onClick={() => {
                  const path = contextMenu.entry.relativePath
                  setContextMenu(null)
                  void Promise.resolve(onOpenInSplit(path))
                }}
                role="menuitem"
                type="button"
              >
                <Columns2 aria-hidden="true" size={15} />
                Rechts öffnen
              </button>
              {onPopOut && canPopOut(contextMenu.entry.relativePath) && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onPopOut(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <SquareArrowOutUpRight aria-hidden="true" size={15} />
                  In eigenem Fenster öffnen
                </button>
              )}
              <span className="file-tree__menu-separator" role="separator" />
            </>
          )}
          {contextMenu.entry.kind === 'file' && onSetFileColor && (
            <>
              {renderColorPicker(contextMenu.entry, onSetFileColor, {
                group: 'Dokumentfarbe wählen',
                clear: 'Dokumentfarbe entfernen',
              })}
              <span className="file-tree__menu-separator" role="separator" />
            </>
          )}
          {contextMenu.entry.kind === 'file' && !isForeignEntry(contextMenu.entry) && onTogglePin && !officeKindOf(contextMenu.entry) && !isHtmlEntry(contextMenu.entry) && !(onOfficeShowPdf && isImageEntry(contextMenu.entry)) && (
            <button
              onClick={() => {
                const path = contextMenu.entry.relativePath
                setContextMenu(null)
                onTogglePin(path)
              }}
              role="menuitem"
              type="button"
            >
              {pinnedPaths?.has(contextMenu.entry.relativePath) ? <PinOff aria-hidden="true" size={15} /> : <Pin aria-hidden="true" size={15} />}
              {pinnedPaths?.has(contextMenu.entry.relativePath) ? 'Von der Leiste lösen' : 'An die Leiste anheften'}
            </button>
          )}
          {contextMenu.entry.kind === 'file' && (officeKindOf(contextMenu.entry) || isImageEntry(contextMenu.entry)) && (onOfficeReconvert || onOfficeShowPdf) && (
            <>
              <span className="file-tree__menu-label">PDF-Notiz</span>
              {onOfficeShowPdf && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onOfficeShowPdf(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <File aria-hidden="true" size={15} />
                  Zugehöriges PDF zeigen
                </button>
              )}
              {onOfficeReconvert && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onOfficeReconvert(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <RefreshCw aria-hidden="true" size={15} />
                  Neu umwandeln
                </button>
              )}
              <span className="file-tree__menu-separator" role="separator" />
            </>
          )}
          {onMoveTo && (
            <button
              onClick={() => {
                const path = contextMenu.entry.relativePath
                setContextMenu(null)
                onMoveTo(selected.size > 1 && selected.has(path) ? [...selected] : [path])
              }}
              role="menuitem"
              type="button"
            >
              <FolderInput aria-hidden="true" size={15} />
              Verschieben nach …
            </button>
          )}
          {onExportLegacy && contextMenu.entry.kind === 'file' && contextMenu.entry.archivePath && (
            <button
              onClick={() => {
                const archivePath = contextMenu.entry.archivePath
                setContextMenu(null)
                if (archivePath) onExportLegacy(archivePath)
              }}
              role="menuitem"
              type="button"
            >
              <FileArchive aria-hidden="true" size={15} />
              Im alten Format exportieren
            </button>
          )}
          {(onDuplicate || onDuplicateFolder || onCopyWikiLink || onCopyPath || onShowContents) && (
            <>
              <span className="file-tree__menu-label">Kopieren</span>
              {contextMenu.entry.kind === 'file' && !isForeignEntry(contextMenu.entry) && onDuplicate && !isPdfEntry(contextMenu.entry) && !officeKindOf(contextMenu.entry) && !isHtmlEntry(contextMenu.entry) && !isStoryEntry(contextMenu.entry) && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onDuplicate(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <Files aria-hidden="true" size={15} />
                  Notiz duplizieren
                </button>
              )}
              {contextMenu.entry.kind === 'folder' && onDuplicateFolder && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onDuplicateFolder(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <Files aria-hidden="true" size={15} />
                  Ordner duplizieren
                </button>
              )}
              {contextMenu.entry.kind === 'folder' && onExportFolder && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onExportFolder(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <FileDown aria-hidden="true" size={15} />
                  Ordner als ZIP exportieren
                </button>
              )}
              {contextMenu.entry.kind === 'file' && !isForeignEntry(contextMenu.entry) && onCopyWikiLink && !officeKindOf(contextMenu.entry) && !isHtmlEntry(contextMenu.entry) && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onCopyWikiLink(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <Link2 aria-hidden="true" size={15} />
                  Wiki-Link kopieren
                </button>
              )}
              {onCopyPath && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onCopyPath(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <Copy aria-hidden="true" size={15} />
                  Pfad kopieren
                </button>
              )}
              {contextMenu.entry.kind === 'file' && contextMenu.entry.archivePath && onShowContents && (
                <button
                  onClick={() => {
                    const path = contextMenu.entry.relativePath
                    setContextMenu(null)
                    void Promise.resolve(onShowContents(path))
                  }}
                  role="menuitem"
                  type="button"
                >
                  <PackageOpen aria-hidden="true" size={15} />
                  Inhalt anzeigen
                </button>
              )}
              <span className="file-tree__menu-separator" role="separator" />
            </>
          )}
          {onShare && (contextMenu.entry.kind === 'folder' || !isStoryEntry(contextMenu.entry)) && (
            <>
              {renderDisclosure('share', <Share2 aria-hidden="true" size={15} />, 'Teilen', (
                <>
              {onShareWithUser && !contextMenu.entry.relativePath.startsWith('Mit mir geteilt') && (
                <button
                  className="file-tree__share-choice"
                  onClick={() => {
                    const entry = contextMenu.entry
                    setContextMenu(null)
                    onShareWithUser(entry.relativePath, entry.kind === 'folder' ? 'folder' : 'note')
                  }}
                  role="menuitem"
                  type="button"
                >
                  <Share2 aria-hidden="true" size={15} />
                  <span>
                    <strong>Mit FaNotes-Benutzer teilen …</strong>
                    <small>Direkt an einen Benutzernamen, Ende-zu-Ende verschlüsselt, sofort bei ihm.</small>
                  </span>
                </button>
              )}
              <button
                className="file-tree__share-choice"
                onClick={() => {
                  const path = contextMenu.entry.relativePath
                  setContextMenu(null)
                  void Promise.resolve(onShare(path, 'copy'))
                }}
                role="menuitem"
                type="button"
              >
                <Share2 aria-hidden="true" size={15} />
                <span>
                  <strong>Kopie</strong>
                  <small>Eine Kopie bleibt so, wie sie hochgeladen wurde.</small>
                </span>
              </button>
              <button
                className="file-tree__share-choice"
                onClick={() => {
                  const path = contextMenu.entry.relativePath
                  setContextMenu(null)
                  void Promise.resolve(onShare(path, 'live'))
                }}
                role="menuitem"
                type="button"
              >
                <Share2 aria-hidden="true" size={15} />
                <span>
                  <strong>Live</strong>
                  <small>Eine Live-Freigabe zeigt spätere Änderungen.</small>
                </span>
              </button>
              <button
                className="file-tree__share-choice"
                onClick={() => {
                  const path = contextMenu.entry.relativePath
                  setContextMenu(null)
                  void Promise.resolve(onShare(path, 'edit'))
                }}
                role="menuitem"
                type="button"
              >
                <Share2 aria-hidden="true" size={15} />
                <span>
                  <strong>Gemeinsam</strong>
                  <small>Andere können diese Freigabe gleichzeitig bearbeiten.</small>
                </span>
              </button>
                </>
              ))}
              <span className="file-tree__menu-separator" role="separator" />
            </>
          )}
          <span className="file-tree__menu-label">Verwalten</span>
          <button
            onClick={() => beginRename(contextMenu.entry)}
            role="menuitem"
            type="button"
          >
            <Pencil aria-hidden="true" size={15} />
            Umbenennen
          </button>
          <button
            className="is-danger"
            onClick={() => {
              // Right-clicking a row inside a multi-selection acts on the whole selection, like Delete.
              if (selected.size > 1 && selected.has(contextMenu.entry.relativePath)) void requestTrashSelection()
              else void requestTrash(contextMenu.entry)
            }}
            role="menuitem"
            type="button"
          >
            <Trash2 aria-hidden="true" size={15} />
            In Papierkorb
          </button>
        </div>
      )}
    </section>
  )
})

export default FileTree
