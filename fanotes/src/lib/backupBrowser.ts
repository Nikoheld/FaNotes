import type { NoteBackupSummary } from './noteBackup'

/** Pure helpers of the backup browser: merging, grouping, filtering and naming. No DOM, no IPC. */

/**
 * Notes whose file is text (or whose handwriting companion is): the only ones backups and restores may read or write.
 * An allow-list on purpose: a `.fanote` archive is a ZIP, and reading it as text would corrupt it on restore.
 */
export const isBackupNotePath = (path: unknown): path is string => typeof path === 'string' && /\.(?:md|markdown|famd|pdf)$/iu.test(path)

export type TimelineKind = 'backup' | 'version'
export type TimelineFilter = 'all' | 'backup' | 'version'

export type TimelineEntry = {
  /** `backup:<id>` or `version:<id>`: unique across both kinds. */
  key: string
  kind: TimelineKind
  id: string
  createdAt: string
  label?: string
  /** Backups know their text length, automatic versions their file size. */
  chars?: number
  bytes?: number
  /** Automatic versions: the name the note had then. */
  former?: string
}

export type VersionListing = { id: string; createdAt: string; bytes: number; former?: string }

export type DayGroup = {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string
  relative: 'today' | 'yesterday' | 'date'
  /** Noon of that day: safe to hand to Intl without time-zone edge cases. */
  date: Date
  entries: TimelineEntry[]
}

export type NoteRow = {
  path: string
  title: string
  folder: string
  count: number
  latest: string
  /** The note that is open right now: always listed, even without backups. */
  active: boolean
}

const time = (value: string) => {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const pad = (value: number) => String(value).padStart(2, '0')

export const localDayKey = (value: Date | string | number) => {
  const date = value instanceof Date ? value : new Date(value)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Manual backups and automatic versions as one list, newest first. */
export const mergeTimeline = (
  backups: ReadonlyArray<{ id: string; createdAt: string; label?: string; chars: number }> | null | undefined,
  versions: ReadonlyArray<VersionListing> | null | undefined,
): TimelineEntry[] => {
  const entries: TimelineEntry[] = []
  for (const backup of backups ?? []) {
    entries.push({
      key: `backup:${backup.id}`,
      kind: 'backup',
      id: backup.id,
      createdAt: backup.createdAt,
      ...(backup.label ? { label: backup.label } : {}),
      chars: backup.chars,
    })
  }
  for (const version of versions ?? []) {
    entries.push({ key: `version:${version.id}`, kind: 'version', id: version.id, createdAt: version.createdAt, bytes: version.bytes, ...(version.former ? { former: version.former } : {}) })
  }
  // Equal timestamps keep a backup above the version taken in the same moment.
  return entries.sort((left, right) => time(right.createdAt) - time(left.createdAt) || (left.kind === right.kind ? 0 : left.kind === 'backup' ? -1 : 1))
}

export const filterTimeline = (entries: readonly TimelineEntry[], filter: TimelineFilter) => (
  filter === 'all' ? [...entries] : entries.filter((entry) => entry.kind === filter)
)

/** Entries (already newest first) grouped by local calendar day. */
export const groupByDay = (entries: readonly TimelineEntry[], now: Date = new Date()): DayGroup[] => {
  const today = localDayKey(now)
  const yesterday = localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12))
  const groups: DayGroup[] = []
  for (const entry of entries) {
    const when = new Date(entry.createdAt)
    const day = localDayKey(when)
    let group = groups[groups.length - 1]
    if (!group || group.day !== day) {
      group = {
        day,
        relative: day === today ? 'today' : day === yesterday ? 'yesterday' : 'date',
        date: new Date(when.getFullYear(), when.getMonth(), when.getDate(), 12),
        entries: [],
      }
      groups.push(group)
    }
    group.entries.push(entry)
  }
  return groups
}

export const noteTitleOf = (path: string) => {
  const name = path.split('/').pop() ?? path
  return name.replace(/\.(?:md|markdown|famd|pdf|fanote|story)$/iu, '')
}

export const noteFolderOf = (path: string) => {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

/** One row per note that has manual backups; the open note is added (and pinned) even without any. */
export const summarizeNotes = (
  summaries: ReadonlyArray<NoteBackupSummary | null | undefined>,
  activePath?: string | null,
): NoteRow[] => {
  const rows = new Map<string, NoteRow>()
  for (const summary of summaries) {
    if (!summary || !summary.entries.length) continue
    const latest = summary.entries.reduce((best, entry) => (time(entry.createdAt) > time(best) ? entry.createdAt : best), summary.entries[0].createdAt)
    rows.set(summary.notePath, {
      path: summary.notePath,
      title: noteTitleOf(summary.notePath),
      folder: noteFolderOf(summary.notePath),
      count: summary.entries.length,
      latest,
      active: summary.notePath === activePath,
    })
  }
  if (activePath && !rows.has(activePath)) {
    rows.set(activePath, { path: activePath, title: noteTitleOf(activePath), folder: noteFolderOf(activePath), count: 0, latest: '', active: true })
  }
  const list = [...rows.values()].sort((left, right) => time(right.latest) - time(left.latest) || left.title.localeCompare(right.title, 'de'))
  const pinned = list.filter((row) => row.active)
  return [...pinned, ...list.filter((row) => !row.active)]
}

/** Case-insensitive match on title and folder. The pinned open note stays unless it fails the query too. */
export const filterNotes = (rows: readonly NoteRow[], query: string) => {
  const needle = query.trim().toLocaleLowerCase('de')
  if (!needle) return [...rows]
  return rows.filter((row) => `${row.title} ${row.folder}`.toLocaleLowerCase('de').includes(needle))
}

/** "1,2k Zeichen" for text length, "12 KB" for file size. */
export const formatEntrySize = (entry: Pick<TimelineEntry, 'chars' | 'bytes'>, locale: string, unitChars = 'Zeichen'): string => {
  if (typeof entry.chars === 'number') {
    if (entry.chars < 1000) return `${entry.chars} ${unitChars}`
    return `${(entry.chars / 1000).toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 0 })}k ${unitChars}`
  }
  if (typeof entry.bytes === 'number') return `${Math.max(1, Math.round(entry.bytes / 1024))} KB`
  return ''
}

/** Name of the copy made by "Als neue Notiz": `<title> (Backup 2026-12-03 14-05)`. Local time, no characters a file name rejects. */
export const backupCopyName = (title: string, createdAt: string | Date) => {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt)
  const stamp = Number.isFinite(date.getTime())
    ? `${localDayKey(date)} ${pad(date.getHours())}-${pad(date.getMinutes())}`
    : 'unbekannt'
  const clean = title.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim() || 'Notiz'
  return `${clean} (Backup ${stamp})`
}

export type DiffRowLike = { kind: 'same' | 'added' | 'removed'; text: string }

export const summarizeDiff = (rows: readonly DiffRowLike[]) => ({
  added: rows.filter((row) => row.kind === 'added').length,
  removed: rows.filter((row) => row.kind === 'removed').length,
})

const normalizeText = (value: string) => value.replace(/\r\n/gu, '\n')

export const sameNoteText = (left: string, right: string) => normalizeText(left) === normalizeText(right)
