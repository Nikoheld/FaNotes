/**
 * Account statistics: what a device recorded about the user's own work (time on a note, words typed, pen strokes,
 * pen time, notes opened per day), stored as one synced file per device in the vault's hidden metadata folder:
 * `.fanotes/stats/<device>.json`. Each device writes only its own file, so the files never conflict; every client
 * shows the sum over all files. The files travel end-to-end encrypted like every other vault file; the server never
 * sees them in plain text. Format and rules: docs/STATISTICS.md ("Account statistics"). The Kotlin port
 * (`android/core/.../desk/AccountStats.kt`) must stay byte-compatible with this module.
 *
 * Pure functions only: the desktop store (`accountStatsStore.ts`) and the cross-client driver do the I/O.
 */

export const ACCOUNT_STATS_FORMAT = 'fanotes-account-stats'
export const ACCOUNT_STATS_VERSION = 1
export const ACCOUNT_STATS_DIR = '.fanotes/stats'
/** Days kept one by one; older days are folded into months. */
export const ACCOUNT_STATS_DAILY_DAYS = 731
export const ACCOUNT_STATS_MAX_NOTES = 1500
export const ACCOUNT_STATS_MAX_BASE_NOTES = 2000
export const ACCOUNT_STATS_MAX_MOVES = 400
export const ACCOUNT_STATS_MAX_MONTHS = 600
/** A reader skips larger files; writers stay far below (see the caps above). */
export const ACCOUNT_STATS_MAX_BYTES = 2_000_000
const NO_SUBJECT = 'Eingang'

/** t: ms on the page, k: typing ms, w: words typed, s: pen strokes, p: pen-down ms, o: notes opened (once per note and day). */
export const COUNTER_KEYS = ['t', 'k', 'w', 's', 'p', 'o'] as const
export type CounterKey = typeof COUNTER_KEYS[number]
export type Counters = Record<CounterKey, number>
type Json = Record<string, unknown>

const DEVICE = /^[0-9a-z]{6,40}$/u
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u
const MONTH = /^\d{4}-\d{2}$/u
const STATS_FILE = /^\.fanotes\/stats\/([0-9a-z]{6,40})\.json$/u
const NOTE_EXTENSION = /\.(?:md|markdown|famd|pdf|fanote)$/iu

export const isAccountStatsDevice = (value: unknown): value is string => typeof value === 'string' && DEVICE.test(value)
export const accountStatsPath = (device: string) => `${ACCOUNT_STATS_DIR}/${device}.json`
/** The device id of a stats file path, or null (conflict copies and other names are not stats files). */
export const deviceOfAccountStatsPath = (path: string) => STATS_FILE.exec(path)?.[1] ?? null

const pad = (value: number) => String(value).padStart(2, '0')
/** The local calendar day of a moment: a study day is the user's day, not UTC's. */
export const localDayKey = (at: Date | number) => {
  const date = typeof at === 'number' ? new Date(at) : at
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const validDay = (key: string) => {
  const match = DAY.exec(key)
  if (!match) return false
  const month = Number(match[2])
  const day = Number(match[3])
  return month >= 1 && month <= 12 && day >= 1 && day <= 31
}
/** 0 = Sunday, as `PageStats.dwellByWeekday`. */
export const weekdayOfDay = (key: string) => {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day).getDay()
}

const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const count = (value: unknown) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.min(Math.floor(number), Number.MAX_SAFE_INTEGER) : 0
}
export const emptyCounters = (): Counters => ({ t: 0, k: 0, w: 0, s: 0, p: 0, o: 0 })
const countersOf = (value: unknown): Counters => {
  const source = isObject(value) ? value : {}
  return { t: count(source.t), k: count(source.k), w: count(source.w), s: count(source.s), p: count(source.p), o: count(source.o) }
}
const hasCounts = (value: Counters) => COUNTER_KEYS.some((key) => value[key] > 0)
const weekOf = (value: unknown) => {
  const source = Array.isArray(value) ? value : []
  return Array.from({ length: 7 }, (_, index) => count(source[index]))
}
/** Keeps unknown fields of `existing`, adds `delta` to the known counters. */
const addInto = (existing: unknown, delta: Partial<Counters>): Json => {
  const target: Json = isObject(existing) ? { ...existing } : {}
  for (const key of COUNTER_KEYS) {
    const add = count(delta[key])
    const next = count(target[key]) + add
    if (next > 0) target[key] = next
    else delete target[key]
  }
  return target
}

export type AccountStatsMove = [from: string, to: string, day: string]

export type AccountStatsBaseNote = Counters & { l: string; wd: number[] }
export type AccountStatsBase = {
  at: string
  from: string
  notes: Record<string, AccountStatsBaseNote>
  days: Record<string, number>
  other: Record<string, Counters & { wd: number[] }>
}

/**
 * A parsed stats file. Known fields are sanitised; every other field of the file (and of each bucket) is kept in
 * `extra` / the bucket objects, so a newer version's additions survive a write by this version.
 */
export type AccountStatsDoc = {
  device: string
  kind: string
  updatedAt: string
  days: Record<string, Json>
  months: Record<string, Json>
  notes: Record<string, Json>
  other: Record<string, Json>
  moves: AccountStatsMove[]
  base: (AccountStatsBase & { extra: Json }) | null
  extra: Json
}

const KNOWN_KEYS = new Set(['format', 'v', 'device', 'kind', 'updatedAt', 'days', 'months', 'notes', 'other', 'moves', 'base'])

export const emptyAccountStats = (device: string, kind: string, now = new Date()): AccountStatsDoc => ({
  device,
  kind,
  updatedAt: now.toISOString(),
  days: {},
  months: {},
  notes: {},
  other: {},
  moves: [],
  base: null,
  extra: {},
})

const cleanPath = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0') ? value : null)

const parseBase = (value: unknown): AccountStatsDoc['base'] => {
  if (!isObject(value)) return null
  const notes: Record<string, AccountStatsBaseNote> = {}
  if (isObject(value.notes)) {
    for (const [path, raw] of Object.entries(value.notes)) {
      if (!cleanPath(path) || !isObject(raw)) continue
      notes[path] = { ...countersOf(raw), l: typeof raw.l === 'string' ? raw.l.slice(0, 120) : '', wd: weekOf(raw.wd) }
    }
  }
  const days: Record<string, number> = {}
  if (isObject(value.days)) for (const [day, raw] of Object.entries(value.days)) if (validDay(day) && count(raw) > 0) days[day] = count(raw)
  const other: Record<string, Counters & { wd: number[] }> = {}
  if (isObject(value.other)) for (const [name, raw] of Object.entries(value.other)) if (cleanPath(name)) other[name] = { ...countersOf(raw), wd: weekOf(isObject(raw) ? raw.wd : null) }
  const extra: Json = {}
  for (const [key, raw] of Object.entries(value)) if (!['at', 'from', 'notes', 'days', 'other'].includes(key)) extra[key] = raw
  return {
    at: typeof value.at === 'string' ? value.at.slice(0, 40) : new Date(0).toISOString(),
    from: typeof value.from === 'string' ? value.from.slice(0, 40) : '',
    notes,
    days,
    other,
    extra,
  }
}

/**
 * Reads a stats file. Returns null for anything that is not a usable stats file (damaged JSON, wrong format, a
 * device id that does not match its file name): such a file is skipped, never fatal.
 */
export const parseAccountStats = (input: string | unknown, expectedDevice?: string | null): AccountStatsDoc | null => {
  let value: unknown = input
  if (typeof input === 'string') {
    if (input.length > ACCOUNT_STATS_MAX_BYTES) return null
    try { value = JSON.parse(input) } catch { return null }
  }
  if (!isObject(value) || value.format !== ACCOUNT_STATS_FORMAT) return null
  const version = Number(value.v)
  if (!Number.isFinite(version) || version < 1) return null
  if (!isAccountStatsDevice(value.device)) return null
  if (expectedDevice && value.device !== expectedDevice) return null
  const days: Record<string, Json> = {}
  if (isObject(value.days)) for (const [day, raw] of Object.entries(value.days)) if (validDay(day) && isObject(raw)) days[day] = addInto(raw, {})
  const months: Record<string, Json> = {}
  if (isObject(value.months)) {
    for (const [month, raw] of Object.entries(value.months)) {
      if (!MONTH.test(month) || !isObject(raw)) continue
      months[month] = { ...addInto(raw, {}), wd: weekOf(raw.wd), a: count(raw.a) % 2 ** 31 }
    }
  }
  const notes: Record<string, Json> = {}
  if (isObject(value.notes)) {
    for (const [path, raw] of Object.entries(value.notes)) {
      if (!cleanPath(path) || !isObject(raw)) continue
      notes[path] = { ...addInto(raw, {}), d: typeof raw.d === 'string' && validDay(raw.d) ? raw.d : '' }
    }
  }
  const other: Record<string, Json> = {}
  if (isObject(value.other)) for (const [name, raw] of Object.entries(value.other)) if (cleanPath(name) && isObject(raw)) other[name] = addInto(raw, {})
  const moves: AccountStatsMove[] = []
  if (Array.isArray(value.moves)) {
    for (const raw of value.moves) {
      if (!Array.isArray(raw)) continue
      const from = cleanPath(raw[0])
      const to = cleanPath(raw[1])
      if (from && to && from !== to && typeof raw[2] === 'string' && validDay(raw[2])) moves.push([from, to, raw[2]])
    }
  }
  const extra: Json = {}
  for (const [key, raw] of Object.entries(value)) if (!KNOWN_KEYS.has(key)) extra[key] = raw
  return {
    device: value.device,
    kind: typeof value.kind === 'string' ? value.kind.slice(0, 20) : '',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt.slice(0, 40) : new Date(0).toISOString(),
    days,
    months,
    notes,
    other,
    moves: moves.slice(-ACCOUNT_STATS_MAX_MOVES),
    base: parseBase(value.base),
    extra,
  }
}

const sortedObject = <T>(source: Record<string, T>) => Object.fromEntries(Object.entries(source).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

/** The file text. Keys are sorted, so two writes of the same numbers give the same bytes (no needless upload). */
export const serializeAccountStats = (doc: AccountStatsDoc): string => {
  const out: Json = {
    ...doc.extra,
    format: ACCOUNT_STATS_FORMAT,
    v: ACCOUNT_STATS_VERSION,
    device: doc.device,
    kind: doc.kind,
    updatedAt: doc.updatedAt,
    days: sortedObject(doc.days),
    months: sortedObject(doc.months),
    notes: sortedObject(doc.notes),
    other: sortedObject(doc.other),
    moves: doc.moves,
  }
  if (doc.base) {
    const { extra, ...base } = doc.base
    const nonZero = (counters: Counters) => Object.fromEntries(COUNTER_KEYS.filter((key) => counters[key] > 0).map((key) => [key, counters[key]]))
    const notes = Object.fromEntries(Object.entries(base.notes).map(([path, note]) => [path, { ...nonZero(note), l: note.l, wd: note.wd }]))
    const other = Object.fromEntries(Object.entries(base.other).map(([name, row]) => [name, { ...nonZero(row), wd: row.wd }]))
    out.base = { ...extra, at: base.at, from: base.from, notes: sortedObject(notes), days: sortedObject(base.days), other: sortedObject(other) }
  }
  return `${JSON.stringify(out)}\n`
}

export type ActivityInput = {
  path: string
  dwellMs?: number
  typingMs?: number
  wordsTyped?: number
  strokes?: number
  penMs?: number
  /** The note was opened: counts once per note and day. */
  opened?: boolean
}

/** Books activity on a note into the device's own file (mutates and returns `doc`). */
export const recordAccountActivity = (doc: AccountStatsDoc, input: ActivityInput, at: Date | number = new Date()): AccountStatsDoc => {
  const path = cleanPath(input.path)
  if (!path) return doc
  const delta: Counters = { t: count(input.dwellMs), k: count(input.typingMs), w: count(input.wordsTyped), s: count(input.strokes), p: count(input.penMs), o: 0 }
  const day = localDayKey(at)
  const note = doc.notes[path]
  const firstToday = !note || note.d !== day
  if (firstToday && (input.opened || hasCounts(delta))) delta.o = 1
  if (!hasCounts(delta)) return doc
  doc.days[day] = addInto(doc.days[day], delta)
  doc.notes[path] = { ...addInto(note, delta), d: day }
  doc.updatedAt = new Date(typeof at === 'number' ? at : at.getTime()).toISOString()
  return doc
}

/**
 * A note or folder was renamed or moved on this device. This device's own entries follow at once; the move is
 * kept in the file so the other devices' entries under the old name are counted for the new one as well.
 */
export const recordAccountMove = (doc: AccountStatsDoc, from: string, to: string, at: Date | number = new Date()): AccountStatsDoc => {
  const source = cleanPath(from)
  const target = cleanPath(to)
  if (!source || !target || source === target) return doc
  const rekey = <T>(map: Record<string, T>, merge: (a: T, b: T) => T) => {
    for (const key of Object.keys(map)) {
      const next = key === source ? target : key.startsWith(`${source}/`) ? `${target}${key.slice(source.length)}` : null
      if (!next) continue
      const value = map[key]
      delete map[key]
      map[next] = map[next] ? merge(map[next], value) : value
    }
  }
  rekey(doc.notes, (a, b) => ({ ...addInto(a, countersOf(b)), d: String(a.d ?? '') > String(b.d ?? '') ? a.d : b.d }))
  if (doc.base) rekey(doc.base.notes, (a, b) => (a.t >= b.t ? a : b))
  doc.moves = [...doc.moves, [source, target, localDayKey(at)] as AccountStatsMove].slice(-ACCOUNT_STATS_MAX_MOVES)
  return doc
}

export const subjectOfPath = (path: string) => {
  const slash = path.indexOf('/')
  return slash > 0 ? path.slice(0, slash) : NO_SUBJECT
}

/** Folds old days into months and caps the note list, so the file stays small. `now` is this device's clock. */
export const compactAccountStats = (doc: AccountStatsDoc, now: Date = new Date()): AccountStatsDoc => {
  const cutoff = localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ACCOUNT_STATS_DAILY_DAYS))
  for (const day of Object.keys(doc.days)) {
    if (day >= cutoff) continue
    const bucket = doc.days[day]
    const counters = countersOf(bucket)
    const month = day.slice(0, 7)
    const existing = doc.months[month] ?? {}
    const merged = addInto(existing, counters)
    const wd = weekOf(existing.wd)
    wd[weekdayOfDay(day)] += counters.t
    merged.wd = wd
    merged.a = (count(existing.a) | (1 << (Number(day.slice(8)) - 1))) >>> 0
    doc.months[month] = merged
    delete doc.days[day]
  }
  const months = Object.keys(doc.months).sort()
  if (months.length > ACCOUNT_STATS_MAX_MONTHS) {
    // Fifty years of months: the oldest are folded into the subject-less rest so the totals stay.
    for (const month of months.slice(0, months.length - ACCOUNT_STATS_MAX_MONTHS)) {
      doc.other[NO_SUBJECT] = addInto(doc.other[NO_SUBJECT], { ...countersOf(doc.months[month]), o: 0 })
      delete doc.months[month]
    }
  }
  const paths = Object.keys(doc.notes)
  if (paths.length > ACCOUNT_STATS_MAX_NOTES) {
    // The notes not used for the longest time give up their own entry; their numbers stay under their subject.
    const byAge = paths.sort((a, b) => String(doc.notes[a].d ?? '').localeCompare(String(doc.notes[b].d ?? '')) || a.localeCompare(b))
    for (const path of byAge.slice(0, paths.length - ACCOUNT_STATS_MAX_NOTES)) {
      const subject = subjectOfPath(path)
      doc.other[subject] = addInto(doc.other[subject], { ...countersOf(doc.notes[path]), o: 0 })
      delete doc.notes[path]
    }
  }
  return doc
}

/* ---------- migration of the per-note page statistics ---------- */

/** What a page-stats record (desktop `PageStats`, Android `pageStats`) says, as far as the migration needs it. */
export type LegacyPageStats = {
  createdAt?: unknown
  firstOpenedAt?: unknown
  dwellMs?: unknown
  dwellByWeekday?: unknown
  activeDays?: unknown
  typing?: unknown
  ink?: unknown
  document?: unknown
  accounted?: unknown
}

/**
 * The part of a page-stats record that no device file holds yet. Since this version, a record carries `accounted`:
 * its counters at the moment a device started booking that note into its own stats file (set once, travels with the
 * note). Only the part up to that stamp is history; everything after it is already in some device's day buckets.
 */
export const legacyCounters = (stats: LegacyPageStats, wordsFromDocument = false): Counters => {
  const typing = isObject(stats.typing) ? stats.typing : {}
  const ink = isObject(stats.ink) ? stats.ink : {}
  const document = isObject(stats.document) ? stats.document : {}
  const counters: Counters = {
    t: count(stats.dwellMs),
    k: count(typing.ms),
    // The tablet never counted typed words; its page showed the words added between saves instead.
    w: wordsFromDocument ? Math.max(count(typing.wordsTyped), count(document.wordsAdded)) : count(typing.wordsTyped),
    s: count(ink.strokes),
    p: count(ink.penDownMs),
    o: 0,
  }
  if (isObject(stats.accounted)) {
    const stamp = countersOf(stats.accounted)
    for (const key of COUNTER_KEYS) counters[key] = Math.min(counters[key], stamp[key])
  }
  return counters
}

/** The stamp a device puts on a page-stats record when it starts booking that note into its stats file. */
export const accountedStamp = (stats: LegacyPageStats, wordsFromDocument = false) => {
  const { t, k, w, s, p } = legacyCounters({ ...stats, accounted: undefined }, wordsFromDocument)
  return { t, k, w, s, p }
}

/** Two devices holding copies of one record (one inherited it with the note) share this key. */
export const lineageOf = (stats: LegacyPageStats) => `${typeof stats.createdAt === 'string' ? stats.createdAt : ''}|${typeof stats.firstOpenedAt === 'string' ? stats.firstOpenedAt : ''}`.slice(0, 120)

/**
 * The history this device had before account statistics: one entry per note with its counters, weekday split and
 * lineage, plus how many notes were opened per day. Notes beyond the cap are folded into their subject.
 */
export const buildAccountBaseline = (
  entries: ReadonlyArray<{ path: string; stats: LegacyPageStats }>,
  at: Date = new Date(),
  options: { from?: string; wordsFromDocument?: boolean } = {},
): AccountStatsBase & { extra: Json } => {
  const rows: Array<{ path: string; note: AccountStatsBaseNote }> = []
  const days: Record<string, number> = {}
  for (const { path, stats } of entries) {
    if (!cleanPath(path) || !stats || typeof stats !== 'object') continue
    const counters = legacyCounters(stats, options.wordsFromDocument)
    const total = count(stats.dwellMs)
    const week = weekOf(stats.dwellByWeekday)
    // A record clamped by its stamp keeps the weekday shape of what is left.
    const scale = total > 0 ? counters.t / total : 0
    const wd = week.map((value) => Math.floor(value * Math.min(1, scale)))
    if (Array.isArray(stats.activeDays)) {
      for (const day of new Set(stats.activeDays)) if (typeof day === 'string' && validDay(day)) days[day] = (days[day] ?? 0) + 1
    }
    if (!hasCounts(counters)) continue
    rows.push({ path, note: { ...counters, o: 0, l: lineageOf(stats), wd } })
  }
  rows.sort((a, b) => b.note.t - a.note.t || a.path.localeCompare(b.path))
  const notes: Record<string, AccountStatsBaseNote> = {}
  const other: Record<string, Counters & { wd: number[] }> = {}
  rows.forEach(({ path, note }, index) => {
    if (index < ACCOUNT_STATS_MAX_BASE_NOTES) { notes[path] = note; return }
    const subject = subjectOfPath(path)
    const row = other[subject] ?? { ...emptyCounters(), wd: [0, 0, 0, 0, 0, 0, 0] }
    for (const key of COUNTER_KEYS) row[key] += note[key]
    note.wd.forEach((value, day) => { row.wd[day] += value })
    other[subject] = row
  })
  const dayKeys = Object.keys(days).sort().slice(-ACCOUNT_STATS_DAILY_DAYS)
  return { at: at.toISOString(), from: options.from ?? 'page-stats', notes, days: Object.fromEntries(dayKeys.map((day) => [day, days[day]])), other, extra: {} }
}

/* ---------- the sum over devices ---------- */

export type AccountTotals = {
  devices: number
  /** Device ids that contributed. */
  deviceIds: string[]
  dwellMs: number
  typingMs: number
  wordsTyped: number
  strokes: number
  penMs: number
  /** Sunday first. */
  byWeekday: number[]
  /** Notes opened per local day (heatmap). */
  opensByDay: Record<string, number>
  /** Days with any recorded activity, sorted. */
  activeDays: string[]
  /** Per note path (after renames), what all devices recorded. */
  notes: Record<string, Counters>
  /** Per subject: numbers no longer kept per note (old, capped). */
  other: Record<string, Counters>
}

type ResolveOptions = { exists?: (path: string) => boolean }

/** The newest name of a note, following the moves every device recorded (and folder moves). */
const resolver = (moves: AccountStatsMove[], options: ResolveOptions) => {
  const ordered = [...moves].sort((a, b) => a[2].localeCompare(b[2]))
  return (path: string, lastDay: string) => {
    let current = path
    let day = lastDay
    for (let hop = 0; hop < 16; hop += 1) {
      if (options.exists?.(current)) return current
      // The latest move of this path (or a folder above it) made on or after the day the entry was last written.
      let next: string | null = null
      let nextDay = day
      for (const [from, to, at] of ordered) {
        if (at < day) continue
        if (current === from) { next = to; nextDay = at }
        else if (current.startsWith(`${from}/`)) { next = `${to}${current.slice(from.length)}`; nextDay = at }
      }
      if (!next || next === current) break
      current = next
      day = nextDay
    }
    if (options.exists && !options.exists(current) && NOTE_EXTENSION.test(current)) {
      // The same note under another note extension (`.md` -> `.fanote` and the like).
      const stem = current.replace(NOTE_EXTENSION, '')
      for (const extension of ['.md', '.markdown', '.famd', '.pdf', '.fanote']) if (options.exists(`${stem}${extension}`)) return `${stem}${extension}`
    }
    return current
  }
}

const addCounters = (target: Counters, source: Counters) => { for (const key of COUNTER_KEYS) target[key] += source[key] }

/**
 * The sum over every device file. Day buckets and per-note counters add up (each device only counts itself). The
 * history imported from page statistics is deduplicated: copies of one note's record (same note, same lineage) on
 * several devices count once, with the largest copy; the opened-notes-per-day of imports count with the largest
 * device's figure. `exists` tells which note paths are in the vault, for renames done on another device.
 */
export const mergeAccountStats = (docs: ReadonlyArray<AccountStatsDoc>, options: ResolveOptions = {}): AccountTotals => {
  const byDevice = new Map<string, AccountStatsDoc>()
  for (const doc of docs) {
    const known = byDevice.get(doc.device)
    // Two files for one device cannot happen through sync (one path); keep the newer one if a caller passes both.
    if (!known || known.updatedAt < doc.updatedAt) byDevice.set(doc.device, doc)
  }
  const list = [...byDevice.values()]
  const resolve = resolver(list.flatMap((doc) => doc.moves), options)
  const totals: AccountTotals = {
    devices: list.length,
    deviceIds: list.map((doc) => doc.device).sort(),
    dwellMs: 0,
    typingMs: 0,
    wordsTyped: 0,
    strokes: 0,
    penMs: 0,
    byWeekday: [0, 0, 0, 0, 0, 0, 0],
    opensByDay: {},
    activeDays: [],
    notes: {},
    other: {},
  }
  const active = new Set<string>()
  const all = emptyCounters()
  const addNote = (path: string, counters: Counters) => {
    const row = totals.notes[path] ?? emptyCounters()
    addCounters(row, counters)
    totals.notes[path] = row
  }
  const addOther = (subject: string, counters: Counters) => {
    const row = totals.other[subject] ?? emptyCounters()
    addCounters(row, counters)
    totals.other[subject] = row
  }
  const baseNotes = new Map<string, { path: string; note: AccountStatsBaseNote }>()
  const baseDays = new Map<string, number>()
  const baseOther = new Map<string, Counters & { wd: number[] }>()
  for (const doc of list) {
    for (const [day, bucket] of Object.entries(doc.days)) {
      const counters = countersOf(bucket)
      addCounters(all, counters)
      totals.byWeekday[weekdayOfDay(day)] += counters.t
      if (counters.o > 0) totals.opensByDay[day] = (totals.opensByDay[day] ?? 0) + counters.o
      if (hasCounts(counters)) active.add(day)
    }
    for (const [month, bucket] of Object.entries(doc.months)) {
      addCounters(all, countersOf(bucket))
      weekOf(bucket.wd).forEach((value, day) => { totals.byWeekday[day] += value })
      const mask = count(bucket.a)
      for (let day = 1; day <= 31; day += 1) if (mask & (1 << (day - 1))) active.add(`${month}-${pad(day)}`)
    }
    for (const [path, entry] of Object.entries(doc.notes)) addNote(resolve(path, String(entry.d ?? '')), { ...countersOf(entry), o: 0 })
    for (const [subject, entry] of Object.entries(doc.other)) addOther(subject, { ...countersOf(entry), o: 0 })
    if (doc.base) {
      const baseDay = doc.base.at.slice(0, 10)
      for (const [path, note] of Object.entries(doc.base.notes)) {
        const resolved = resolve(path, validDay(baseDay) ? baseDay : '')
        const key = `${resolved}\u0000${note.l}`
        const known = baseNotes.get(key)
        if (!known || note.t > known.note.t || (note.t === known.note.t && note.w + note.s + note.p > known.note.w + known.note.s + known.note.p)) baseNotes.set(key, { path: resolved, note })
      }
      for (const [day, notes] of Object.entries(doc.base.days)) baseDays.set(day, Math.max(baseDays.get(day) ?? 0, notes))
      for (const [subject, row] of Object.entries(doc.base.other)) {
        const known = baseOther.get(subject)
        if (!known || row.t > known.t) baseOther.set(subject, row)
      }
    }
  }
  for (const { path, note } of baseNotes.values()) {
    const counters = { ...countersOf(note), o: 0 }
    addCounters(all, counters)
    addNote(path, counters)
    note.wd.forEach((value, day) => { totals.byWeekday[day] += value })
  }
  for (const [subject, row] of baseOther) {
    const counters = { ...countersOf(row), o: 0 }
    addCounters(all, counters)
    addOther(subject, counters)
    row.wd.forEach((value, day) => { totals.byWeekday[day] += value })
  }
  for (const [day, notes] of baseDays) {
    totals.opensByDay[day] = (totals.opensByDay[day] ?? 0) + notes
    active.add(day)
  }
  totals.dwellMs = all.t
  totals.typingMs = all.k
  totals.wordsTyped = all.w
  totals.strokes = all.s
  totals.penMs = all.p
  totals.activeDays = [...active].sort()
  return totals
}

/* ---------- what the page-stats session reports ---------- */

type SessionCounters = { dwellMs: number; typing: { ms: number; wordsTyped: number }; ink: { strokes: number; penDownMs: number } }

/** The activity between two states of one note's page-stats session (never negative). */
export const pageStatsActivity = (before: SessionCounters, after: SessionCounters) => ({
  dwellMs: Math.max(0, after.dwellMs - before.dwellMs),
  typingMs: Math.max(0, after.typing.ms - before.typing.ms),
  wordsTyped: Math.max(0, after.typing.wordsTyped - before.typing.wordsTyped),
  strokes: Math.max(0, after.ink.strokes - before.ink.strokes),
  penMs: Math.max(0, after.ink.penDownMs - before.ink.penDownMs),
})

/** Adds a pending delta file (`pending`, same device) into the stored file. Used before every write. */
export const applyPendingAccountStats = (stored: AccountStatsDoc, pending: AccountStatsDoc): AccountStatsDoc => {
  // Moves first: the pending entries were re-keyed when the move happened, the stored ones follow now.
  for (const move of pending.moves) recordAccountMove(stored, move[0], move[1], new Date(`${move[2]}T12:00:00`))
  const days: Record<string, Counters> = {}
  for (const [day, bucket] of Object.entries(pending.days)) days[day] = countersOf(bucket)
  for (const [path, entry] of Object.entries(pending.notes)) {
    // A note an earlier run of the app already counted as opened that day is not counted again.
    const day = String(entry.d ?? '')
    if (count(entry.o) > 0 && stored.notes[path]?.d === day && days[day]?.o > 0) days[day].o -= 1
  }
  for (const [day, counters] of Object.entries(days)) if (hasCounts(counters)) stored.days[day] = addInto(stored.days[day], counters)
  for (const [path, entry] of Object.entries(pending.notes)) {
    const known = stored.notes[path]
    const counters = { ...countersOf(entry), o: 0 }
    if (!known && !hasCounts(counters)) continue
    const day = String(entry.d ?? '')
    stored.notes[path] = { ...addInto(known, counters), d: String(known?.d ?? '') > day ? known!.d : day }
  }
  if (!stored.base && pending.base) stored.base = pending.base
  if (pending.updatedAt > stored.updatedAt) stored.updatedAt = pending.updatedAt
  if (pending.kind) stored.kind = pending.kind
  return stored
}

/**
 * The pending file after a write: empty, but it still knows which notes were already counted as opened today, so
 * the next write does not count them again.
 */
export const settledPendingAccountStats = (pending: AccountStatsDoc, now: Date = new Date()): AccountStatsDoc => {
  const next = emptyAccountStats(pending.device, pending.kind, now)
  const today = localDayKey(now)
  for (const [path, entry] of Object.entries(pending.notes)) if (entry.d === today) next.notes[path] = { d: today }
  return next
}
