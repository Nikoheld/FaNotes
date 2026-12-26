/**
 * Pure helpers behind the workspace navigation: the visited-note history
 * (back/forward), the split-view layout, tab ordering and pinning, the
 * remembered workspace (open tabs, split, layout) per vault, and the fuzzy
 * note ranking of the quick switcher. Nothing here touches the DOM, so the
 * check scripts exercise every rule directly.
 */

// ─── Visited-note history ────────────────────────────────────────────────────

export type NoteHistory = {
  entries: string[]
  index: number
}

export const EMPTY_NOTE_HISTORY: NoteHistory = { entries: [], index: -1 }

/** Enough to walk back through a study session, small enough to never matter. */
export const NOTE_HISTORY_LIMIT = 120

/** Record a visit: drops any forward entries, skips a repeat of the current note. */
export const visitNote = (history: NoteHistory, path: string): NoteHistory => {
  if (!path) return history
  if (history.entries[history.index] === path) return history
  const kept = history.entries.slice(0, history.index + 1)
  kept.push(path)
  const overflow = Math.max(0, kept.length - NOTE_HISTORY_LIMIT)
  const entries = overflow ? kept.slice(overflow) : kept
  return { entries, index: entries.length - 1 }
}

export const canGoBack = (history: NoteHistory) => history.index > 0
export const canGoForward = (history: NoteHistory) => history.index >= 0 && history.index < history.entries.length - 1

/**
 * Step through the history, skipping entries that no longer exist (closed or
 * trashed notes stay in the list so a reopened note keeps its place).
 */
export const stepNoteHistory = (
  history: NoteHistory,
  direction: -1 | 1,
  exists: (path: string) => boolean = () => true,
): { history: NoteHistory; path: string | null } => {
  let index = history.index + direction
  while (index >= 0 && index < history.entries.length) {
    const path = history.entries[index]
    if (exists(path)) return { history: { ...history, index }, path }
    index += direction
  }
  return { history, path: null }
}

/** Rename or move: every visit of the old path (or a note inside a moved folder) follows. */
export const remapNoteHistory = (history: NoteHistory, from: string, to: string): NoteHistory => {
  const entries = history.entries.map((entry) => remapPath(entry, from, to) ?? entry)
  return collapseHistoryRepeats({ entries, index: history.index })
}

/** Trash: forget every visit of the path (or of notes inside a trashed folder). */
export const forgetNoteHistory = (history: NoteHistory, path: string): NoteHistory => {
  const entries: string[] = []
  let index = -1
  history.entries.forEach((entry, position) => {
    if (isSelfOrInside(entry, path)) return
    entries.push(entry)
    if (position <= history.index) index = entries.length - 1
  })
  return collapseHistoryRepeats({ entries, index })
}

const collapseHistoryRepeats = (history: NoteHistory): NoteHistory => {
  const entries: string[] = []
  let index = -1
  history.entries.forEach((entry, position) => {
    if (entries[entries.length - 1] === entry) {
      if (position <= history.index) index = entries.length - 1
      return
    }
    entries.push(entry)
    if (position <= history.index) index = entries.length - 1
  })
  return { entries, index: Math.min(index, entries.length - 1) }
}

// ─── Paths ──────────────────────────────────────────────────────────────────

export const isSelfOrInside = (candidate: string, ancestor: string) => (
  candidate === ancestor || candidate.startsWith(`${ancestor}/`)
)

/** The path after `from` was renamed/moved to `to`, or null when unaffected. */
export const remapPath = (path: string, from: string, to: string): string | null => (
  isSelfOrInside(path, from) ? `${to}${path.slice(from.length)}` : null
)

/** A path-keyed map after `from` was renamed/moved to `to`: keys inside it follow, the rest stays (the same object when nothing moves). */
export const remapPathKeys = <T,>(map: Record<string, T>, from: string, to: string): Record<string, T> => {
  if (!Object.keys(map).some((key) => isSelfOrInside(key, from))) return map
  const next: Record<string, T> = {}
  for (const [key, value] of Object.entries(map)) next[remapPath(key, from, to) ?? key] = value
  return next
}

/** A path-keyed map without `path` and everything inside it (the same object when nothing goes). */
export const dropPathKeys = <T,>(map: Record<string, T>, path: string): Record<string, T> => {
  if (!Object.keys(map).some((key) => isSelfOrInside(key, path))) return map
  return Object.fromEntries(Object.entries(map).filter(([key]) => !isSelfOrInside(key, path)))
}

/**
 * Pins after the watcher saw files go away outside the app. Only a pin whose path is really gone from the fresh
 * tree is dropped, and never one that is open in a tab (that note follows its file through the tab logic).
 * With a truncated change list every pin is checked against the tree.
 */
export const pinsAfterExternalRemoval = (
  pins: string[],
  removed: string[],
  present: ReadonlySet<string>,
  openPaths: ReadonlySet<string>,
  truncated = false,
): string[] => {
  const kept = pins.filter((pin) => (
    present.has(pin) || openPaths.has(pin) || !(truncated || removed.some((path) => isSelfOrInside(pin, path)))
  ))
  return kept.length === pins.length ? pins : kept
}

export const folderSegments = (path: string) => path.split('/').filter(Boolean).slice(0, -1)

/** Breadcrumb trail: each folder with the path that reveals it, then the note itself. */
export const breadcrumbsFor = (path: string): { label: string; path: string; isNote: boolean }[] => {
  const parts = path.split('/').filter(Boolean)
  return parts.map((part, index) => {
    const isNote = index === parts.length - 1
    return {
      label: isNote ? part.replace(/\.(md|markdown|famd|pdf)$/i, '') : part,
      path: parts.slice(0, index + 1).join('/'),
      isNote,
    }
  })
}

// ─── Split view ─────────────────────────────────────────────────────────────

export type SplitOrientation = 'columns' | 'rows'

export type SplitLayout = {
  ratio: number
  orientation: SplitOrientation
}

export const SPLIT_MIN_RATIO = 0.2
export const SPLIT_MAX_RATIO = 0.8
export const SPLIT_RATIO_STEP = 0.05
export const DEFAULT_SPLIT_LAYOUT: SplitLayout = { ratio: 0.5, orientation: 'columns' }
export const SPLIT_LAYOUT_STORAGE_KEY = 'fanotes.splitLayout.v1'

export type EditorPane = 'main' | 'split'

/** Date insert and the format toolbar follow the pane the user is writing in. */
export const editorPaneForCommand = (focused: EditorPane, splitOpen: boolean): EditorPane => (
  focused === 'split' && splitOpen ? 'split' : 'main'
)

export const clampSplitRatio = (ratio: number) => {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_LAYOUT.ratio
  return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, ratio))
}

/** Where the divider lands for a pointer inside the split container. */
export const splitRatioFromPointer = (
  container: { left: number; top: number; width: number; height: number },
  pointer: { x: number; y: number },
  orientation: SplitOrientation,
) => {
  const along = orientation === 'columns'
    ? (pointer.x - container.left) / Math.max(1, container.width)
    : (pointer.y - container.top) / Math.max(1, container.height)
  return clampSplitRatio(along)
}

/**
 * First pane size in CSS px, snapped to whole device pixels. A pure-percentage
 * grid track lands the second pane on a half pixel (e.g. 528.5 px); its
 * composited scroller is then composited at a fractional offset and the text
 * inside goes soft. Snapping keeps both sheets and the divider on the pixel
 * grid at every device scale.
 */
export const splitFirstPaneSize = (
  containerSize: number,
  dividerSize: number,
  ratio: number,
  devicePixelRatio: number,
) => {
  const available = Math.max(0, (Number.isFinite(containerSize) ? containerSize : 0) - Math.max(0, dividerSize))
  return snapToDevicePixels(available * clampSplitRatio(ratio), devicePixelRatio)
}

export type SplitDropZone = 'left' | 'right' | 'top' | 'bottom'

/**
 * Which edge of the editor a dragged note was dropped on. The outer quarter
 * of each side counts as an edge; the middle (and anything outside) is no
 * split drop. The nearer edge wins in a corner.
 */
export const splitDropZone = (
  rect: { left: number; top: number; width: number; height: number },
  point: { x: number; y: number },
  edge = 0.25,
): SplitDropZone | null => {
  if (rect.width <= 0 || rect.height <= 0) return null
  const x = (point.x - rect.left) / rect.width
  const y = (point.y - rect.top) / rect.height
  if (x < 0 || x > 1 || y < 0 || y > 1) return null
  const candidates: Array<[SplitDropZone, number]> = [['left', x], ['right', 1 - x], ['top', y], ['bottom', 1 - y]]
  const [zone, distance] = candidates.reduce((best, next) => (next[1] < best[1] ? next : best))
  return distance <= edge ? zone : null
}

/** A drop zone as layout: the orientation it asks for and whether the dropped note takes the first pane. */
export const splitPlacementForZone = (zone: SplitDropZone): { orientation: SplitOrientation; first: boolean } => ({
  orientation: zone === 'left' || zone === 'right' ? 'columns' : 'rows',
  first: zone === 'left' || zone === 'top',
})

/**
 * Zoom that shows a whole sheet column in a pane narrower than the sheet.
 * Never above 100 %, and not so small that the text stops being readable.
 */
export const splitFitZoom = (paneWidth: number, sheetWidth = 820, gutter = 24) => {
  if (!Number.isFinite(paneWidth) || paneWidth <= 0) return 1
  return Math.round(Math.min(1, Math.max(0.4, (paneWidth - gutter) / sheetWidth)) * 100) / 100
}

/** CSS px rounded to the nearest whole device pixel (the divider track uses it too). */
export const snapToDevicePixels = (cssPx: number, devicePixelRatio: number) => {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  const value = Number.isFinite(cssPx) ? cssPx : 0
  return Math.round(value * dpr) / dpr
}

export const nudgeSplitRatio = (ratio: number, direction: -1 | 1) => (
  clampSplitRatio(Math.round((ratio + direction * SPLIT_RATIO_STEP) * 100) / 100)
)

export const normalizeSplitLayout = (value: unknown): SplitLayout => {
  if (!value || typeof value !== 'object') return DEFAULT_SPLIT_LAYOUT
  const raw = value as Partial<Record<keyof SplitLayout, unknown>>
  return {
    ratio: clampSplitRatio(typeof raw.ratio === 'number' ? raw.ratio : Number.NaN),
    orientation: raw.orientation === 'rows' ? 'rows' : 'columns',
  }
}

export const loadSplitLayout = (storage: Pick<Storage, 'getItem'> | null = safeStorage()): SplitLayout => {
  try {
    const raw = storage?.getItem(SPLIT_LAYOUT_STORAGE_KEY)
    return raw ? normalizeSplitLayout(JSON.parse(raw)) : DEFAULT_SPLIT_LAYOUT
  } catch {
    return DEFAULT_SPLIT_LAYOUT
  }
}

export const saveSplitLayout = (layout: SplitLayout, storage: Pick<Storage, 'setItem'> | null = safeStorage()) => {
  try {
    storage?.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify(normalizeSplitLayout(layout)))
  } catch {
    // Private mode or a full quota: the layout simply is not remembered.
  }
}

// ─── Tabs ───────────────────────────────────────────────────────────────────

export type TabLike = { path: string; pinned?: boolean; preview?: boolean }

/**
 * The preview tab: a click in the sidebar shows a note there, and the next such click takes its place. It becomes a normal
 * tab when it is edited, double-clicked or pinned. There is at most one, and nothing else ever closes a tab of the user.
 */
export const keepTab = <T extends TabLike>(tabs: T[], path: string): T[] => (
  tabs.some((tab) => tab.path === path && tab.preview) ? tabs.map((tab) => tab.path === path ? { ...tab, preview: undefined } : tab) : tabs
)

/** Adds a tab, a preview at the place of the preview tab before it (that one is closed by the caller, after saving). */
export const addTab = <T extends TabLike>(tabs: T[], tab: T, replaces: string | null = null): T[] => {
  if (tabs.some((item) => item.path === tab.path)) return tabs
  const at = replaces === null ? -1 : tabs.findIndex((item) => item.path === replaces)
  return at === -1 ? [...tabs, tab] : [...tabs.slice(0, at + 1), tab, ...tabs.slice(at + 1)]
}

/** Pinned tabs sit first in their existing order; the rest keep theirs. */
export const sortPinnedFirst = <T extends TabLike>(tabs: T[]): T[] => {
  const pinned = tabs.filter((tab) => tab.pinned)
  if (!pinned.length) return tabs
  const rest = tabs.filter((tab) => !tab.pinned)
  return [...pinned, ...rest]
}

/**
 * Drop `fromPath` in front of `toPath` (or at the end when `toPath` is null).
 * A pinned tab stays in the pinned block and an unpinned one outside it.
 */
export const reorderTabs = <T extends TabLike>(tabs: T[], fromPath: string, toPath: string | null): T[] => {
  const fromIndex = tabs.findIndex((tab) => tab.path === fromPath)
  if (fromIndex === -1 || fromPath === toPath) return tabs
  const moving = tabs[fromIndex]
  const without = tabs.filter((tab) => tab.path !== fromPath)
  let insertAt = toPath === null ? without.length : without.findIndex((tab) => tab.path === toPath)
  if (insertAt === -1) insertAt = without.length
  const target = without[insertAt]
  if (target && Boolean(target.pinned) !== Boolean(moving.pinned)) return tabs
  if (!target && without.length && Boolean(without[without.length - 1].pinned) !== Boolean(moving.pinned)) return tabs
  const next = without.slice()
  next.splice(insertAt, 0, moving)
  return next
}

export const togglePinnedTab = <T extends TabLike>(tabs: T[], path: string): T[] => (
  sortPinnedFirst(tabs.map((tab) => tab.path === path ? { ...tab, pinned: !tab.pinned, preview: undefined } : tab))
)

/** Ctrl+1..8 pick that tab, Ctrl+9 always the last one (browser convention). */
export const tabIndexForDigit = (digit: number, count: number): number | null => {
  if (!count || !Number.isInteger(digit) || digit < 1 || digit > 9) return null
  if (digit === 9) return count - 1
  return digit <= count ? digit - 1 : null
}

/** Tabs to close for "close others" / "close to the right"; pinned tabs stay. */
export const tabsToClose = <T extends TabLike>(tabs: T[], anchor: string, scope: 'others' | 'right'): string[] => {
  const anchorIndex = tabs.findIndex((tab) => tab.path === anchor)
  if (anchorIndex === -1) return []
  return tabs
    .filter((tab, index) => !tab.pinned && tab.path !== anchor && (scope === 'others' || index > anchorIndex))
    .map((tab) => tab.path)
}

/**
 * Which note takes over when the active tab closes. The neighbour is skipped
 * when it is the split note (the same note must never fill both panes); the
 * split note itself takes over only when it is the last one left, and the
 * split then closes.
 */
export const closeTabSuccessor = (
  paths: string[],
  closing: string,
  split: string | null,
): { active: string | null; split: string | null } => {
  const index = paths.indexOf(closing)
  const remaining = paths.filter((path) => path !== closing)
  const keptSplit = split && split !== closing && remaining.includes(split) ? split : null
  const candidates = remaining.filter((path) => path !== keptSplit)
  if (!candidates.length) return { active: keptSplit, split: null }
  // The tab that slides into the closed slot, else the previous one.
  const slot = Math.min(Math.max(index, 0), remaining.length - 1)
  const ordered = [...remaining.slice(slot), ...remaining.slice(0, slot).reverse()]
  return { active: ordered.find((path) => path !== keptSplit) ?? candidates[0], split: keptSplit }
}

/** The note a vault opens with: its remembered workspace's active note beats the global last-open path. */
export const preferredVaultNote = (memory: Pick<WorkspaceMemory, 'active'> | null | undefined, lastOpenNotePath: string | null | undefined) => (
  memory?.active ?? lastOpenNotePath
)

export const CLOSED_TABS_LIMIT = 20

export const rememberClosedTab = (stack: string[], path: string): string[] => (
  [path, ...stack.filter((entry) => entry !== path)].slice(0, CLOSED_TABS_LIMIT)
)

// ─── Remembered workspace ───────────────────────────────────────────────────

export type WorkspaceMemory = {
  tabs: string[]
  pinned: string[]
  active: string | null
  split: string | null
  /** Notes with a window of their own; they are in `tabs` only when the tab bar shows them too. */
  popouts?: string[]
  /** The tab that was only a preview (one of `tabs`); earlier versions open it as a normal tab. */
  preview?: string | null
}

export const WORKSPACE_STORAGE_PREFIX = 'fanotes.workspace.v1:'

export const workspaceStorageKey = (vaultPath: string) => `${WORKSPACE_STORAGE_PREFIX}${vaultPath || 'default'}`

export const normalizeWorkspaceMemory = (value: unknown): WorkspaceMemory | null => {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof WorkspaceMemory, unknown>>
  const strings = (list: unknown) => Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
  const tabs = [...new Set(strings(raw.tabs))]
  return {
    tabs,
    pinned: strings(raw.pinned).filter((path) => tabs.includes(path)),
    active: typeof raw.active === 'string' && tabs.includes(raw.active) ? raw.active : null,
    split: typeof raw.split === 'string' && tabs.includes(raw.split) ? raw.split : null,
    ...(Array.isArray(raw.popouts) && raw.popouts.length ? { popouts: [...new Set(strings(raw.popouts))] } : {}),
    ...(typeof raw.preview === 'string' && tabs.includes(raw.preview) ? { preview: raw.preview } : {}),
  }
}

/** Forget notes that no longer exist in the vault; the split needs two distinct notes. */
export const pruneWorkspaceMemory = (memory: WorkspaceMemory, exists: (path: string) => boolean): WorkspaceMemory => {
  const tabs = memory.tabs.filter(exists)
  const active = memory.active && tabs.includes(memory.active) ? memory.active : null
  const split = memory.split && tabs.includes(memory.split) && memory.split !== active ? memory.split : null
  const popouts = memory.popouts?.filter(exists) ?? []
  return { tabs, pinned: memory.pinned.filter((path) => tabs.includes(path)), active, split, ...(popouts.length ? { popouts } : {}), ...(memory.preview && tabs.includes(memory.preview) ? { preview: memory.preview } : {}) }
}

export const loadWorkspaceMemory = (vaultPath: string, storage: Pick<Storage, 'getItem'> | null = safeStorage()): WorkspaceMemory | null => {
  try {
    const raw = storage?.getItem(workspaceStorageKey(vaultPath))
    return raw ? normalizeWorkspaceMemory(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

export const saveWorkspaceMemory = (vaultPath: string, memory: WorkspaceMemory, storage: Pick<Storage, 'setItem'> | null = safeStorage()) => {
  try {
    storage?.setItem(workspaceStorageKey(vaultPath), JSON.stringify(memory))
  } catch {
    // Not remembering the tabs is the worst case here.
  }
}

// ─── Quick switcher ─────────────────────────────────────────────────────────

export type SwitcherNote = {
  path: string
  title: string
  folder: string
}

export const switcherNoteFor = (path: string): SwitcherNote => {
  const parts = path.split('/').filter(Boolean)
  const name = parts[parts.length - 1] ?? path
  return {
    path,
    title: name.replace(/\.(md|markdown|famd|pdf)$/i, ''),
    folder: parts.slice(0, -1).join(' › '),
  }
}

// German folding on both sides: "Übung" = "uebung" = "ubung" (the latter as a subsequence), "Straße" = "strasse".
const normalizeForMatch = (text: string) => text
  .toLocaleLowerCase('de')
  .replace(/ä/gu, 'ae').replace(/ö/gu, 'oe').replace(/ü/gu, 'ue').replace(/ß/gu, 'ss')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')

const WORD_START = /[\s\-_./›(]/

/** `fuzzyScore` for a needle and haystack that are already normalized. */
const fuzzyScoreNormalized = (needle: string, haystack: string): number => {
  if (!needle) return 1
  const at = haystack.indexOf(needle)
  if (at !== -1) {
    const wordStart = at === 0 || WORD_START.test(haystack[at - 1]!)
    return 1000 - at * 2 + (wordStart ? 200 : 0) + Math.min(200, needle.length * 20)
  }
  let score = 0
  let position = 0
  let previousHit = -2
  for (const char of needle) {
    const hit = haystack.indexOf(char, position)
    if (hit === -1) return 0
    const wordStart = hit === 0 || WORD_START.test(haystack[hit - 1]!)
    score += 10 + (wordStart ? 25 : 0) + (hit === previousHit + 1 ? 15 : 0) - Math.min(8, hit - position)
    previousHit = hit
    position = hit + 1
  }
  return Math.max(1, score)
}

/**
 * Subsequence match with a bias for word starts and tight runs. 0 = no match.
 * Higher is better; a title match outranks the same match deep in a folder.
 */
export const fuzzyScore = (query: string, text: string): number => (
  fuzzyScoreNormalized(normalizeForMatch(query).replace(/\s+/g, ''), normalizeForMatch(text))
)

/** What a match in one piece is worth at least (see `fuzzyScoreNormalized`); several words that match scattered stay below. */
const PIECE_SCORE = 800
/** Same name in every language the app gave a conflict copy: "Name (Konflikt Gerät 2026-12-25 10-30)". */
const CONFLICT_COPY = / \((?:Konflikt|Conflict|Conflit|Conflitto)\b[^()]*\)$/iu

type SwitcherEntry = { note: SwitcherNote; titleKey: string; pathKey: string; titleTight: string; pathTight: string; copy: boolean }
/** Folded title and path of every note seen, so a keystroke does not normalize the whole vault again. */
const SWITCHER_CACHE_LIMIT = 50_000
const switcherEntries = new Map<string, SwitcherEntry>()
const switcherEntryFor = (path: string): SwitcherEntry => {
  let entry = switcherEntries.get(path)
  if (!entry) {
    if (switcherEntries.size >= SWITCHER_CACHE_LIMIT) switcherEntries.clear()
    const note = switcherNoteFor(path)
    const titleKey = normalizeForMatch(note.title).replace(/\s+/g, ' ')
    const pathKey = normalizeForMatch(path).replace(/\s+/g, ' ')
    entry = { note, titleKey, pathKey, titleTight: titleKey.replace(/ /g, ''), pathTight: pathKey.replace(/ /g, ''), copy: CONFLICT_COPY.test(note.title) }
    switcherEntries.set(path, entry)
  }
  return entry
}

const switcherCollator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })

/**
 * Rank notes for the switcher: with an empty query the most recently visited
 * notes come first, then the rest alphabetically; with a query the best fuzzy
 * match on title, then path, decides, recency breaking ties.
 */
export const rankSwitcherNotes = (
  paths: readonly string[],
  query: string,
  recent: readonly string[] = [],
  limit = 40,
): SwitcherNote[] => {
  const recency = new Map<string, number>()
  recent.forEach((path, index) => { if (!recency.has(path)) recency.set(path, index) })
  const entries = paths.map(switcherEntryFor)
  const trimmed = query.trim()
  if (!trimmed) {
    return entries
      .map((entry) => entry.note)
      .sort((left, right) => {
        const leftRecent = recency.get(left.path) ?? Number.POSITIVE_INFINITY
        const rightRecent = recency.get(right.path) ?? Number.POSITIVE_INFINITY
        if (leftRecent !== rightRecent) return leftRecent - rightRecent
        return switcherCollator.compare(left.title, right.title) || switcherCollator.compare(left.path, right.path)
      })
      .slice(0, limit)
  }
  // Spaces count on both sides or on neither: "topic 21" is part of "Topic 21", and "topic21" finds it as well.
  const words = normalizeForMatch(trimmed).replace(/\s+/g, ' ')
  const needle = words.replace(/ /g, '')
  const wantsCopies = /konflikt|conflict/iu.test(trimmed)
  const scoreOf = (key: string, tight: string) => {
    const whole = fuzzyScoreNormalized(words, key)
    // Found as typed, spaces included. In one piece only without the spaces, it ranks right below that.
    if (whole >= PIECE_SCORE || words === needle) return whole
    return tight.includes(needle) ? PIECE_SCORE : Math.min(PIECE_SCORE - 1, fuzzyScoreNormalized(needle, key))
  }
  const scored: Array<{ note: SwitcherNote; copy: boolean; exact: boolean; score: number }> = []
  for (const entry of entries) {
    const score = Math.max(scoreOf(entry.titleKey, entry.titleTight) * 2, scoreOf(entry.pathKey, entry.pathTight))
    // A conflict copy has the words of its note in its name: it never stands before a real note, unless it is asked for.
    if (score > 0) scored.push({ note: entry.note, copy: entry.copy && !wantsCopies, exact: entry.titleTight === needle, score })
  }
  return scored
    .sort((left, right) => {
      if (left.copy !== right.copy) return left.copy ? 1 : -1
      if (left.exact !== right.exact) return left.exact ? -1 : 1
      if (left.score !== right.score) return right.score - left.score
      const leftRecent = recency.get(left.note.path) ?? Number.POSITIVE_INFINITY
      const rightRecent = recency.get(right.note.path) ?? Number.POSITIVE_INFINITY
      return leftRecent - rightRecent
    })
    .slice(0, limit)
    .map((entry) => entry.note)
}

// ─── Storage ────────────────────────────────────────────────────────────────

const safeStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
