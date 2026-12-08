// Built-in subject toolbar profiles: read-only templates shipped with the app (never stored in `toolbar.json`), and the
// rule that picks one for a top-level vault folder ("Mathe" gets Mathematik) when the user assigned nothing else.
//
// A built-in profile has a stable id `builtin:<key>` (never rename: users assign it to folders and override it). It is
// described as a bar list and a menu list per surface; every other item of the surface goes to the overflow menu (or
// stays on the bar when it has no menu form), so the bar stays one slim row. The result is a plain surface diff, the
// same shape a user profile stores. A user edit of a built-in is saved as an override: `profiles["builtin:<key>"]`.
// Older apps read that as a normal profile and never apply a built-in on their own, so the file stays compatible.
import { toolbarSurface, toolbarItemAllowed, type ToolbarSurfaceId } from './registry'
import type { SurfaceDiff, ToolbarProfile } from './profiles'

export const BUILTIN_PROFILE_PREFIX = 'builtin:'
export const isBuiltinProfileId = (id: string) => id.startsWith(BUILTIN_PROFILE_PREFIX)

type Spec = { bar: readonly string[]; more?: readonly string[]; hidden?: readonly string[] }
type Specs = Partial<Record<ToolbarSurfaceId, Spec>>

export type BuiltinProfile = {
  id: string
  /** German name (UI string, translated through the i18n catalog). */
  name: string
  /** The subject names this profile belongs to, as shown in the dialog. */
  subjects: string
  /** Folder names that select it, already normalized (see `normalizeFolderName`). */
  aliases: readonly string[]
  surfaces: Specs
}

/** The diff that gives `spec` on a surface: listed bar items first, then the listed menu items, then the rest in menu. */
const diffOf = (surface: ToolbarSurfaceId, spec: Spec): SurfaceDiff => {
  const items = toolbarSurface(surface).items.filter((item) => !item.retired)
  const known = new Set(items.map((item) => item.id))
  const wanted = (list: readonly string[] | undefined) => (list ?? []).filter((id, index, all) => known.has(id) && all.indexOf(id) === index)
  const bar = wanted(spec.bar)
  const hide = wanted(spec.hidden)
  const more = wanted(spec.more).filter((id) => !bar.includes(id) && !hide.includes(id))
  const rest = items.map((item) => item.id).filter((id) => !bar.includes(id) && !more.includes(id) && !hide.includes(id))
  const order = [...bar, ...more, ...rest]
  const place = new Map<string, 'bar' | 'more' | 'hidden'>()
  for (const id of bar) place.set(id, 'bar')
  for (const id of hide) place.set(id, 'hidden')
  for (const id of [...more, ...rest]) {
    const item = items.find((entry) => entry.id === id)!
    // What a surface hides by default (zoom to width) stays hidden unless the profile lists it.
    place.set(id, item.placement === 'hidden' && !more.includes(id) ? 'hidden' : toolbarItemAllowed(item).includes('more') ? 'more' : 'bar')
  }
  const diff: SurfaceDiff = {}
  const defaults = items.map((item) => item.id)
  if (order.join('\n') !== defaults.join('\n')) diff.order = order
  for (const target of ['hidden', 'more', 'bar'] as const) {
    const list = items.filter((item) => place.get(item.id) === target && item.placement !== target).map((item) => item.id)
    if (list.length) diff[target] = list
  }
  return diff
}

const FORMAT_TEXT = ['heading', 'bold', 'italic', 'underline']
const LISTS = ['bulletList', 'numberedList']

export const BUILTIN_PROFILES: readonly BuiltinProfile[] = [
  {
    id: 'builtin:math', name: 'Mathematik', subjects: 'Mathematik, Mathe, AMAT',
    aliases: ['mathematik', 'mathe', 'math', 'maths', 'mathematics', 'm', 'amat', 'anwendungen der mathematik', 'angewandte mathematik', 'applied mathematics', 'algebra', 'geometrie', 'analysis'],
    surfaces: {
      format: { bar: [...FORMAT_TEXT, 'highlight', 'superscript', 'subscript', 'mathBlock', ...LISTS], more: ['latex', 'table', 'strike', 'inlineCode', 'link', 'checklist', 'quote'] },
      ink: { bar: ['write', 'draw', 'eraser', 'lasso', 'figures', 'ruler', 'setSquare', 'compass', 'constructionMode', 'graph'], more: ['constructionLayers', 'constructionVisible', 'fill', 'midpoint', 'mathSolver', 'mathChecker', 'textToHandwriting'] },
      pdf: { bar: ['search', 'thumbs', 'sidePages'], more: ['markSelection'] },
    },
  },
  {
    id: 'builtin:physics', name: 'Physik', subjects: 'Physik, Physics',
    aliases: ['physik', 'phys', 'phy', 'ph', 'physics'],
    surfaces: {
      format: { bar: [...FORMAT_TEXT, 'highlight', 'superscript', 'subscript', 'mathBlock', ...LISTS], more: ['latex', 'table', 'strike', 'link', 'checklist', 'quote'] },
      ink: { bar: ['write', 'draw', 'eraser', 'lasso', 'figures', 'ruler', 'setSquare', 'graph'], more: ['compass', 'constructionMode', 'constructionLayers', 'constructionVisible', 'midpoint', 'fill', 'mathSolver', 'mathChecker', 'textToHandwriting'] },
      pdf: { bar: ['search', 'thumbs', 'sidePages'], more: ['markSelection'] },
    },
  },
  {
    id: 'builtin:chemistry', name: 'Chemie', subjects: 'Chemie, Chemistry',
    aliases: ['chemie', 'chem', 'che', 'chemistry'],
    surfaces: {
      format: { bar: [...FORMAT_TEXT, 'subscript', 'superscript', 'highlight', ...LISTS], more: ['mathBlock', 'latex', 'table', 'strike', 'link', 'checklist', 'quote'] },
      ink: { bar: ['write', 'draw', 'eraser', 'lasso', 'figures', 'ruler', 'fill'], more: ['setSquare', 'compass', 'graph', 'textToHandwriting'] },
      pdf: { bar: ['search', 'thumbs', 'sidePages'], more: ['markSelection'] },
    },
  },
  {
    id: 'builtin:biology', name: 'Biologie', subjects: 'Biologie, Biology',
    aliases: ['biologie', 'bio', 'biol', 'biology'],
    surfaces: {
      format: { bar: [...FORMAT_TEXT, 'highlight', ...LISTS, 'checklist'], more: ['table', 'strike', 'link', 'quote', 'subscript', 'superscript'] },
      ink: { bar: ['draw', 'write', 'fill', 'eraser', 'lasso', 'figures'], more: ['ruler', 'textToHandwriting'] },
      pdf: { bar: ['search', 'markSelection', 'thumbs', 'sidePages'], more: [] },
    },
  },
  {
    id: 'builtin:languages', name: 'Sprachen', subjects: 'Deutsch, Englisch, Französisch, Italienisch, Spanisch, Latein',
    aliases: [
      'deutsch', 'deu', 'd', 'german', 'ger', 'englisch', 'eng', 'engl', 'e', 'english', 'franzosisch', 'franz', 'frz', 'f', 'fr', 'french', 'francais',
      'italienisch', 'ital', 'italian', 'italiano', 'spanisch', 'span', 'spa', 'spanish', 'espanol', 'latein', 'lat', 'latin',
      'sprachen', 'sprache', 'fremdsprachen', 'languages', 'language',
    ],
    surfaces: {
      format: { bar: [...FORMAT_TEXT, 'strike', 'highlight', 'quote', ...LISTS, 'link'], more: ['checklist', 'inlineCode', 'subscript', 'superscript'] },
      ink: { bar: ['write', 'draw', 'eraser', 'lasso', 'textToHandwriting'], more: ['figures', 'ruler', 'fill', 'setSquare', 'compass', 'graph', 'midpoint'] },
      pdf: { bar: ['search', 'markSelection', 'thumbs'], more: ['sidePages'] },
    },
  },
  {
    id: 'builtin:humanities', name: 'Geschichte und Gesellschaft', subjects: 'Geschichte, Geografie, Wirtschaft & Recht, Philosophie, Religion, Politik',
    aliases: [
      'geschichte', 'gesch', 'history', 'hist', 'geografie', 'geographie', 'geo', 'geography', 'wirtschaft', 'wirtschaft und recht', 'wirtschaft recht', 'w und r', 'w r', 'wr',
      'wirtschaftsrecht', 'recht', 'economics', 'economics and law', 'law', 'philosophie', 'philo', 'phil', 'philosophy', 'ethik', 'ethics', 'religion', 'reli', 'politik', 'politics',
      'gesellschaft', 'sozialkunde', 'psychologie', 'psycho', 'psychology', 'padagogik', 'bwl', 'vwl',
    ],
    surfaces: {
      format: { bar: [...FORMAT_TEXT, 'highlight', 'quote', ...LISTS, 'checklist', 'link'], more: ['strike', 'table', 'subscript', 'superscript'] },
      ink: { bar: ['write', 'draw', 'eraser', 'lasso', 'figures'], more: ['ruler', 'textToHandwriting', 'fill', 'setSquare', 'compass', 'graph', 'midpoint'] },
      pdf: { bar: ['search', 'markSelection', 'thumbs'], more: ['sidePages'] },
    },
  },
  {
    id: 'builtin:computing', name: 'Informatik', subjects: 'Informatik, Computer Science',
    aliases: ['informatik', 'info', 'inf', 'informatics', 'computer science', 'computerscience', 'cs', 'programmieren', 'programming', 'coding'],
    surfaces: {
      format: { bar: ['heading', 'bold', 'italic', 'inlineCode', 'codeBlock', 'link', ...LISTS, 'checklist'], more: ['underline', 'strike', 'highlight', 'quote', 'table'] },
      ink: { bar: ['write', 'eraser', 'lasso', 'figures', 'ruler', 'textToHandwriting'], more: ['draw', 'fill', 'graph', 'setSquare', 'compass', 'midpoint'] },
      pdf: { bar: ['search', 'markSelection', 'thumbs'], more: ['sidePages'] },
    },
  },
  {
    id: 'builtin:arts', name: 'Gestalten und Musik', subjects: 'Bildnerisches Gestalten, Kunst, Musik',
    aliases: ['bildnerisches gestalten', 'bg', 'gestalten', 'kunst', 'art', 'arts', 'zeichnen', 'bildnerisches gestalten und musik', 'kunst und musik', 'musik', 'mu', 'music', 'werken', 'textiles gestalten', 'tg'],
    surfaces: {
      format: { bar: ['heading', 'bold', 'italic', 'highlight', ...LISTS, 'link'], more: ['underline', 'strike', 'quote', 'checklist', 'table'] },
      ink: { bar: ['write', 'draw', 'fill', 'eraser', 'lasso', 'figures', 'ruler'], more: ['textToHandwriting', 'setSquare', 'compass', 'graph', 'midpoint'] },
      pdf: { bar: ['search', 'thumbs', 'markSelection'], more: ['sidePages'] },
    },
  },
]

const BY_ID = new Map(BUILTIN_PROFILES.map((profile) => [profile.id, profile]))
const CACHE = new Map<string, ToolbarProfile>()

export const builtinProfileInfo = (id: string): BuiltinProfile | undefined => BY_ID.get(id)

/** The shipped layout of a built-in profile as a normal profile (no `updatedAt`: it is code, not data). */
export const builtinProfile = (id: string): ToolbarProfile | undefined => {
  const info = BY_ID.get(id)
  if (!info) return undefined
  let profile = CACHE.get(id)
  if (!profile) {
    const surfaces: Record<string, SurfaceDiff> = {}
    for (const [surface, spec] of Object.entries(info.surfaces) as Array<[ToolbarSurfaceId, Spec]>) surfaces[surface] = diffOf(surface, spec)
    profile = { name: info.name, surfaces }
    CACHE.set(id, profile)
  }
  return profile
}

/**
 * A folder name reduced for matching: lower case, accents and umlauts folded (Französisch = franzosisch, ß = ss),
 * every run of punctuation or space one space, a leading or trailing class or year number dropped ("Mathe 3a",
 * "05 Deutsch"). Whole names only: nothing else around the subject word is allowed.
 */
export const normalizeFolderName = (name: string): string => {
  let text = name.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ß/gu, 'ss').replace(/&/gu, ' und ')
  text = text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  // A school year ("Mathe 2026", "Mathe 2025/26" becomes "mathe 2025 26") goes the same way, one number after the other.
  for (let pass = 0; pass < 3; pass += 1) {
    const stripped = text.replace(/^(?:\d{1,2}[a-z]?|(?:19|20)\d{2}) /u, '').replace(/ (?:\d{1,2}[a-z]?|(?:19|20)\d{2})$/u, '')
    if (stripped === text) break
    text = stripped
  }
  return text.trim()
}

const ALIAS_TO_ID = (() => {
  const map = new Map<string, string>()
  for (const profile of BUILTIN_PROFILES) for (const alias of profile.aliases) if (!map.has(alias)) map.set(alias, profile.id)
  return map
})()

/** The built-in profile a top-level folder name stands for, or null. */
export const subjectProfileIdForFolder = (folderName: string): string | null => {
  const key = normalizeFolderName(folderName)
  return key ? ALIAS_TO_ID.get(key) ?? null : null
}
