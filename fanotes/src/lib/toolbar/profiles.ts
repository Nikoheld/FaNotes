// Toolbar profiles: what a user changed against the default layout, per named profile, and which folder uses which.
//
// Stored in the vault as `.fanotes/toolbar.json` (synced between desktops, merged by the generic `.fanotes/` JSON
// merge in lib/sync/metaMerge.ts and its Kotlin twin; see the toolbar vectors in scripts/fixtures). The file keeps
// only the DIFFERENCES from the registry defaults, so items added by a later version appear at their default place
// in every profile and a profile written by a newer version loses nothing here: ids this build does not know stay in
// the lists, and are ignored when a layout is resolved.
//
//   { "version": 1,
//     "autoSubjects": false,   (only when the user turned the automatic subject profiles off)
//     "default":  { "updatedAt": "…", "surfaces": { "format": { "order": [...], "hidden": [...], "more": [...], "bar": [...] } } },
//     "profiles": { "<id>": { "name": "Mathe", "updatedAt": "…", "surfaces": { … } } },
//     "folders":  { "Mathe/Algebra": { "profile": "<id>", "updatedAt": "…" } } }
//
// A surface diff: `order` is the user's full order of the surface (items missing from it sit after their default
// predecessor), `hidden` ids are removed from the toolbar, `more` ids sit in the overflow menu although their default
// is the bar, `bar` ids sit on the bar although their default is the menu.
//
// Built-in subject profiles (lib/toolbar/subjects.ts) live in code under ids `builtin:<key>`. A top-level folder named
// like a subject ("Mathe") uses its built-in profile unless a folder on its way up has an assignment (explicit beats
// automatic beats default). Editing a built-in stores an override as `profiles["builtin:<key>"]`.
import { BUILTIN_PROFILE_PREFIX, builtinProfile, builtinProfileInfo, isBuiltinProfileId, subjectProfileIdForFolder } from './subjects'
import { TOOLBAR_SURFACES, toolbarItemAllowed, toolbarSurface, type ToolbarItemDef, type ToolbarPlace, type ToolbarPlacement, type ToolbarSurfaceId } from './registry'

export type SurfaceDiff = { order?: string[]; hidden?: string[]; more?: string[]; bar?: string[] }
export type ToolbarProfile = { name?: string; updatedAt?: string; surfaces?: Partial<Record<string, SurfaceDiff>>; [unknown: string]: unknown }
export type FolderAssignment = { profile: string; updatedAt?: string }
export type ToolbarDoc = {
  version: 1
  /** `false` turns the automatic subject profiles off; absent means on. */
  autoSubjects?: boolean
  default?: ToolbarProfile
  profiles?: Record<string, ToolbarProfile>
  folders?: Record<string, FolderAssignment>
  [unknown: string]: unknown
}

/** The id that names the default profile (also usable as a folder assignment that breaks out of an inherited one). */
export const DEFAULT_PROFILE_ID = 'default'

export const emptyToolbarDoc = (): ToolbarDoc => ({ version: 1 })

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const idList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) if (typeof item === 'string' && item && !out.includes(item)) out.push(item)
  return out
}

const cleanDiff = (value: unknown): SurfaceDiff | undefined => {
  if (!isRecord(value)) return undefined
  const diff: SurfaceDiff = {}
  for (const key of ['order', 'hidden', 'more', 'bar'] as const) {
    const list = idList(value[key])
    if (list?.length) diff[key] = list
  }
  return diff
}

const cleanProfile = (value: unknown): ToolbarProfile | undefined => {
  if (!isRecord(value)) return undefined
  const profile: ToolbarProfile = {}
  // Fields a newer version added stay as they are.
  for (const [key, extra] of Object.entries(value)) if (key !== 'name' && key !== 'updatedAt' && key !== 'surfaces') profile[key] = extra
  if (typeof value.name === 'string') profile.name = value.name.slice(0, 80)
  if (typeof value.updatedAt === 'string') profile.updatedAt = value.updatedAt
  if (isRecord(value.surfaces)) {
    const surfaces: Record<string, SurfaceDiff> = {}
    // Surfaces this build does not know are kept as they are.
    for (const [key, diff] of Object.entries(value.surfaces)) {
      const clean = cleanDiff(diff)
      if (clean) surfaces[key] = clean
    }
    profile.surfaces = surfaces
  }
  return profile
}

/** A tolerant read of the file: anything that is not valid is dropped, unknown ids and surfaces are kept. */
export const normalizeToolbarDoc = (raw: unknown): ToolbarDoc => {
  const doc: ToolbarDoc = { version: 1 }
  if (!isRecord(raw)) return doc
  for (const [key, extra] of Object.entries(raw)) if (!['version', 'autoSubjects', 'default', 'profiles', 'folders'].includes(key)) doc[key] = extra
  if (raw.autoSubjects === false) doc.autoSubjects = false
  const standard = cleanProfile(raw.default)
  if (standard) doc.default = standard
  if (isRecord(raw.profiles)) {
    const profiles: Record<string, ToolbarProfile> = {}
    for (const [id, value] of Object.entries(raw.profiles)) {
      const profile = id !== DEFAULT_PROFILE_ID ? cleanProfile(value) : undefined
      if (profile) profiles[id] = profile
    }
    doc.profiles = profiles
  }
  if (isRecord(raw.folders)) {
    const folders: Record<string, FolderAssignment> = {}
    for (const [folder, value] of Object.entries(raw.folders)) {
      if (!folder || !isRecord(value) || typeof value.profile !== 'string' || !value.profile) continue
      folders[folder] = { profile: value.profile, ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}) }
    }
    doc.folders = folders
  }
  return doc
}

const parentOf = (path: string) => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

export const normalizeVaultPath = (path: string) => path.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')

export type ActiveProfile = {
  /** `default` or the id of a profile (`builtin:<key>` for a built-in subject profile). */
  id: string
  name: string | null
  /** The folder whose assignment applies (for `auto`: the top-level subject folder); null when the default applies. */
  folder: string | null
  profile: ToolbarProfile | undefined
  /** Why it applies: the user assigned it (`explicit`, maybe on an ancestor), a subject name matched (`auto`), or neither. */
  source: 'explicit' | 'auto' | 'default'
}

/** A profile by id: the user's own or the user's override of a built-in, else the built-in itself. */
export const resolveProfile = (doc: ToolbarDoc, id: string): ToolbarProfile | undefined => (
  id === DEFAULT_PROFILE_ID ? doc.default : doc.profiles?.[id] ?? (isBuiltinProfileId(id) ? builtinProfile(id) : undefined)
)

/** Display name of a profile id (German; the UI translates the built-in names through the catalog). */
export const profileDisplayName = (doc: ToolbarDoc, id: string): string => (
  id === DEFAULT_PROFILE_ID ? 'Standard' : builtinProfileInfo(id)?.name ?? doc.profiles?.[id]?.name ?? 'Standard'
)

export const autoSubjectsEnabled = (doc: ToolbarDoc) => doc.autoSubjects !== false

/**
 * The profile of a note (or folder) path. Precedence: the assignment of the nearest ancestor folder (the note's own
 * folder counts; a folder given as `path` too) beats the built-in profile of the top-level subject folder (when the
 * name matches and the automatic profiles are on), which beats the default. An assignment that points to a deleted
 * profile is skipped. `auto: false` skips the subject step (the web build has no stored profiles).
 */
export const profileForPath = (doc: ToolbarDoc, path: string | null | undefined, { includeSelf = false, auto = true } = {}): ActiveProfile => {
  const folders = doc.folders ?? {}
  const start = path ? (includeSelf ? normalizeVaultPath(path) : parentOf(normalizeVaultPath(path))) : ''
  let folder = start
  while (folder) {
    const assignment = folders[folder]
    if (assignment) {
      if (assignment.profile === DEFAULT_PROFILE_ID) return { id: DEFAULT_PROFILE_ID, name: null, folder, profile: doc.default, source: 'explicit' }
      const profile = resolveProfile(doc, assignment.profile)
      if (profile) return { id: assignment.profile, name: profile.name ?? '', folder, profile, source: 'explicit' }
    }
    folder = parentOf(folder)
  }
  if (auto && start && autoSubjectsEnabled(doc)) {
    const top = start.split('/')[0]
    const id = subjectProfileIdForFolder(top)
    const profile = id ? resolveProfile(doc, id) : undefined
    if (id && profile) return { id, name: builtinProfileInfo(id)?.name ?? profile.name ?? '', folder: top, profile, source: 'auto' }
  }
  return { id: DEFAULT_PROFILE_ID, name: null, folder: null, profile: doc.default, source: 'default' }
}

export type ResolvedSurface = {
  surface: ToolbarSurfaceId
  /** Every known, non-retired item in the user's order. */
  order: string[]
  placement: Record<string, ToolbarPlacement>
  bar: string[]
  more: string[]
  hidden: string[]
}

const drawable = (surface: ToolbarSurfaceId): ToolbarItemDef[] => toolbarSurface(surface).items.filter((item) => !item.retired)

/** Items of the user's order that exist, the missing ones placed after their default predecessor. */
const resolveOrder = (items: readonly ToolbarItemDef[], userOrder: readonly string[] | undefined): string[] => {
  const known = new Set(items.map((item) => item.id))
  const out = (userOrder ?? []).filter((id, index, list) => known.has(id) && list.indexOf(id) === index)
  items.forEach((item, index) => {
    if (out.includes(item.id)) return
    const previous = index > 0 ? items[index - 1].id : null
    const at = previous === null ? 0 : out.indexOf(previous) + 1
    out.splice(at, 0, item.id)
  })
  return out
}

export const resolveSurface = (surface: ToolbarSurfaceId, diff: SurfaceDiff | undefined): ResolvedSurface => {
  const items = drawable(surface)
  const byId = new Map(items.map((item) => [item.id, item]))
  const order = resolveOrder(items, diff?.order)
  const hidden = new Set(diff?.hidden)
  const toMore = new Set(diff?.more)
  const toBar = new Set(diff?.bar)
  const placement: Record<string, ToolbarPlacement> = {}
  for (const id of order) {
    const item = byId.get(id)!
    const allowed = toolbarItemAllowed(item)
    let place: ToolbarPlacement = item.placement
    if (hidden.has(id)) place = 'hidden'
    else if (toMore.has(id) && allowed.includes('more')) place = 'more'
    else if (toBar.has(id) && allowed.includes('bar')) place = 'bar'
    if (place !== 'hidden' && !allowed.includes(place)) place = allowed[0]
    placement[id] = place
  }
  return {
    surface,
    order,
    placement,
    bar: order.filter((id) => placement[id] === 'bar'),
    more: order.filter((id) => placement[id] === 'more'),
    hidden: order.filter((id) => placement[id] === 'hidden'),
  }
}

export const defaultSurface = (surface: ToolbarSurfaceId) => resolveSurface(surface, undefined)

/**
 * The diff that produces `state` (order and placement of the known items), merged with the previous diff so that ids
 * this build does not know stay where they were. Empty lists are omitted: the default layout has an empty diff.
 */
export const diffFromLayout = (surface: ToolbarSurfaceId, state: { order: readonly string[]; placement: Readonly<Record<string, ToolbarPlacement>> }, previous?: SurfaceDiff): SurfaceDiff => {
  const items = drawable(surface)
  const known = new Set(toolbarSurface(surface).items.map((item) => item.id))
  const defaults = defaultSurface(surface)
  const diff: SurfaceDiff = {}
  const unknown = (list?: string[]) => (list ?? []).filter((id) => !known.has(id))
  if (state.order.join('\n') !== defaults.order.join('\n')) diff.order = [...state.order, ...unknown(previous?.order)]
  // Each list holds the items whose place differs from their default.
  const hidden = items.filter((item) => state.placement[item.id] === 'hidden' && item.placement !== 'hidden').map((item) => item.id)
  const more = items.filter((item) => state.placement[item.id] === 'more' && item.placement !== 'more').map((item) => item.id)
  const bar = items.filter((item) => state.placement[item.id] === 'bar' && item.placement !== 'bar').map((item) => item.id)
  // Retired items are no longer in `items`: a hidden retired id stays hidden.
  const retired = toolbarSurface(surface).items.filter((item) => item.retired).map((item) => item.id)
  const keep = (list: string[] | undefined) => (list ?? []).filter((id) => !known.has(id) || retired.includes(id))
  if (hidden.length || keep(previous?.hidden).length) diff.hidden = [...hidden, ...keep(previous?.hidden)]
  if (more.length || keep(previous?.more).length) diff.more = [...more, ...keep(previous?.more)]
  if (bar.length || keep(previous?.bar).length) diff.bar = [...bar, ...keep(previous?.bar)]
  return diff
}

/** The editable state (order and placement) of a resolved layout. */
export type LayoutState = { order: string[]; placement: Record<string, ToolbarPlacement> }

export const stateOf = (resolved: ResolvedSurface): LayoutState => ({ order: [...resolved.order], placement: { ...resolved.placement } })

/**
 * Moves `id` to `target`, before `beforeId` (an item of the target group) or at the end of the target group; with
 * `keepOrder` only the place changes.
 * Placement is refused when the item may not live there (a widget that has no menu form).
 */
export const moveLayoutItem = (surface: ToolbarSurfaceId, state: LayoutState, id: string, target: ToolbarPlacement, beforeId: string | null = null, keepOrder = false): LayoutState => {
  const item = toolbarSurface(surface).items.find((candidate) => candidate.id === id)
  if (!item || !state.order.includes(id)) return state
  if (target !== 'hidden' && !toolbarItemAllowed(item).includes(target)) return state
  // A change of place alone (the position buttons of the dialog) keeps the item where it is in the order, so hiding an
  // item and showing it again leaves no trace in the profile.
  if (keepOrder) return state.placement[id] === target ? state : { order: state.order, placement: { ...state.placement, [id]: target } }
  const order = state.order.filter((candidate) => candidate !== id)
  let at = order.length
  if (beforeId && beforeId !== id && order.includes(beforeId)) at = order.indexOf(beforeId)
  else {
    // After the last item of the target group; an empty group gets the item at the end of the list.
    const last = order.map((candidate) => state.placement[candidate]).lastIndexOf(target)
    at = last >= 0 ? last + 1 : order.length
  }
  order.splice(at, 0, id)
  return { order, placement: { ...state.placement, [id]: target } }
}

/** Moves an item one step up or down among the items of its own group. */
export const nudgeLayoutItem = (state: LayoutState, id: string, direction: -1 | 1): LayoutState => {
  const group = state.placement[id]
  const members = state.order.filter((candidate) => state.placement[candidate] === group)
  const index = members.indexOf(id)
  const swap = members[index + direction]
  if (index < 0 || swap === undefined) return state
  const order = [...state.order]
  const from = order.indexOf(id)
  const to = order.indexOf(swap)
  order.splice(from, 1)
  order.splice(to, 0, id)
  return { order, placement: state.placement }
}

// ---- document edits (pure: they return a new document) ----

const nowIso = (now?: Date) => (now ?? new Date()).toISOString()

const profileOf = resolveProfile

const withProfile = (doc: ToolbarDoc, id: string, profile: ToolbarProfile): ToolbarDoc => (
  id === DEFAULT_PROFILE_ID ? { ...doc, default: profile } : { ...doc, profiles: { ...doc.profiles, [id]: profile } }
)

/** Stores the layout of one surface in a profile (an empty diff removes the surface: back to the default). */
export const setProfileSurface = (doc: ToolbarDoc, profileId: string, surface: ToolbarSurfaceId, diff: SurfaceDiff, now?: Date): ToolbarDoc => {
  const profile = profileOf(doc, profileId) ?? {}
  const surfaces = { ...profile.surfaces }
  const empty = !diff.order && !diff.hidden && !diff.more && !diff.bar
  if (empty) delete surfaces[surface]
  else surfaces[surface] = diff
  return withProfile(doc, profileId, { ...profile, surfaces, updatedAt: nowIso(now) })
}

/** Back to the registry defaults: one surface, or all of them. */
export const resetProfile = (doc: ToolbarDoc, profileId: string, surface?: ToolbarSurfaceId, now?: Date): ToolbarDoc => {
  if (isBuiltinProfileId(profileId)) {
    // A built-in goes back to what ships: the override loses the surface (or goes away).
    const override = doc.profiles?.[profileId]
    const shipped = builtinProfile(profileId)
    if (!override || !shipped) return doc
    if (!surface) return deleteProfile(doc, profileId)
    const surfaces = { ...override.surfaces }
    if (shipped.surfaces?.[surface]) surfaces[surface] = JSON.parse(JSON.stringify(shipped.surfaces[surface]))
    else delete surfaces[surface]
    return withProfile(doc, profileId, { ...override, surfaces, updatedAt: nowIso(now) })
  }
  const profile = profileOf(doc, profileId) ?? {}
  const surfaces = surface ? { ...profile.surfaces } : {}
  if (surface) delete surfaces[surface]
  return withProfile(doc, profileId, { ...profile, surfaces, updatedAt: nowIso(now) })
}

export const newProfileId = (doc: ToolbarDoc, random: () => number = Math.random): string => {
  for (;;) {
    const id = `p${Math.floor(random() * 0xffffff).toString(36).padStart(4, '0')}${Date.now().toString(36).slice(-3)}`
    if (!doc.profiles?.[id]) return id
  }
}

/** A new named profile that starts as a copy of another one (usually the layout in use). */
export const createProfile = (doc: ToolbarDoc, name: string, from: ToolbarProfile | undefined, id = newProfileId(doc), now?: Date): { doc: ToolbarDoc; id: string } => {
  const clean = name.trim().slice(0, 80) || 'Profil'
  const copy = JSON.parse(JSON.stringify(from?.surfaces ?? {})) as ToolbarProfile['surfaces']
  return { doc: { ...doc, profiles: { ...doc.profiles, [id]: { name: clean, updatedAt: nowIso(now), surfaces: copy } } }, id }
}

export const renameProfile = (doc: ToolbarDoc, id: string, name: string, now?: Date): ToolbarDoc => {
  const profile = doc.profiles?.[id]
  const clean = name.trim().slice(0, 80)
  if (!profile || !clean) return doc
  return { ...doc, profiles: { ...doc.profiles, [id]: { ...profile, name: clean, updatedAt: nowIso(now) } } }
}

/** Deletes a profile; the folders that used it inherit again. */
export const deleteProfile = (doc: ToolbarDoc, id: string): ToolbarDoc => {
  if (!doc.profiles?.[id]) return doc
  const profiles = { ...doc.profiles }
  delete profiles[id]
  // Dropping the override of a built-in restores it; its folders keep using it.
  if (isBuiltinProfileId(id)) {
    const { profiles: _dropped, ...rest } = doc
    return Object.keys(profiles).length ? { ...doc, profiles } : (rest as ToolbarDoc)
  }
  const folders = Object.fromEntries(Object.entries(doc.folders ?? {}).filter(([, assignment]) => assignment.profile !== id))
  return { ...doc, profiles, folders }
}

/** Gives a folder (and everything below it) a profile; `null` goes back to inheriting. */
export const assignFolder = (doc: ToolbarDoc, folder: string, profileId: string | null, now?: Date): ToolbarDoc => {
  const key = normalizeVaultPath(folder)
  if (!key) return doc
  const folders = { ...doc.folders }
  if (profileId === null) delete folders[key]
  else folders[key] = { profile: profileId, updatedAt: nowIso(now) }
  return { ...doc, folders }
}

/** Follows a rename or move of a folder (`to === null` drops the assignments below it). */
export const retargetFolders = (doc: ToolbarDoc, from: string, to: string | null): ToolbarDoc => {
  const source = normalizeVaultPath(from)
  const target = to === null ? null : normalizeVaultPath(to)
  if (!doc.folders || !source) return doc
  let changed = false
  const folders: Record<string, FolderAssignment> = {}
  for (const [folder, assignment] of Object.entries(doc.folders)) {
    if (folder === source || folder.startsWith(`${source}/`)) {
      changed = true
      if (target !== null) folders[`${target}${folder.slice(source.length)}`] = assignment
      continue
    }
    folders[folder] = assignment
  }
  return changed ? { ...doc, folders } : doc
}

/**
 * Lazy clean-up: assignments of folders that no longer exist. A young assignment is kept (its folder may still be
 * on its way from another device). `exists` answers for a vault-relative folder path.
 */
export const pruneFolders = (doc: ToolbarDoc, exists: (folder: string) => boolean, now: Date = new Date(), graceMs = 7 * 24 * 3600 * 1000): ToolbarDoc => {
  if (!doc.folders) return doc
  let changed = false
  const folders: Record<string, FolderAssignment> = {}
  for (const [folder, assignment] of Object.entries(doc.folders)) {
    const stamp = assignment.updatedAt ? Date.parse(assignment.updatedAt) : NaN
    const young = Number.isFinite(stamp) && now.getTime() - stamp < graceMs
    if (!exists(folder) && !young) { changed = true; continue }
    folders[folder] = assignment
  }
  return changed ? { ...doc, folders } : doc
}

/** Folders that use a profile (for the dialog). */
export const foldersOfProfile = (doc: ToolbarDoc, id: string): string[] => (
  Object.entries(doc.folders ?? {}).filter(([, assignment]) => assignment.profile === id).map(([folder]) => folder).sort()
)

/** Turns the automatic subject profiles on or off (on is the default and stores nothing). */
export const setAutoSubjects = (doc: ToolbarDoc, on: boolean): ToolbarDoc => {
  if (autoSubjectsEnabled(doc) === on) return doc
  const next = { ...doc }
  if (on) delete next.autoSubjects
  else next.autoSubjects = false
  return next
}

export const toolbarDocIsEmpty = (doc: ToolbarDoc) => doc.autoSubjects !== false && !doc.default?.surfaces && !Object.keys(doc.profiles ?? {}).length && !Object.keys(doc.folders ?? {}).length

export const SURFACE_IDS: ToolbarSurfaceId[] = TOOLBAR_SURFACES.map((surface) => surface.id)
export type { ToolbarPlace }
export { BUILTIN_PROFILE_PREFIX, isBuiltinProfileId }
