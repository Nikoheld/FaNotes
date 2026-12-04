export const NOTE_BACKUP_LIMIT = 40
/** Copies made automatically before a restore are capped on their own, so they never push manual backups out. */
export const NOTE_BACKUP_RESTORE_LIMIT = 20
export const NOTE_BACKUP_MAX_CHARS = 2 * 1024 * 1024
const BACKUP_ID = /^[a-zA-Z0-9._-]{1,96}$/u
const MAX_PATH = 500

export type NoteBackupSnapshot = {
  id: string
  notePath: string
  createdAt: string
  content: string
  /** Optional short caption, e.g. the automatic copy taken before a restore. */
  label?: string
}

/** One backup without its text, for lists that scan the whole vault. */
export type NoteBackupSummaryEntry = {
  id: string
  createdAt: string
  label?: string
  chars: number
}

export type NoteBackupSummary = {
  notePath: string
  entries: NoteBackupSummaryEntry[]
}

export const NOTE_BACKUP_TOO_LARGE_MESSAGE = 'Die Notiz ist zu groß für ein Backup (mehr als 2 Millionen Zeichen). Es wurde kein Backup gespeichert.'
export const NOTE_BACKUP_LABEL_MAX = 80
export const NOTE_BACKUP_BEFORE_RESTORE_LABEL = 'Vor Wiederherstellung'

export type NoteBackupPolicy = {
  visible: boolean
  snapshot: boolean
  restore: boolean
}

export type NoteBackupAction =
  | { kind: 'snapshot' }
  | { kind: 'restore'; id: string }

const sanitizePath = (value: unknown) => {
  if (typeof value !== 'string') return ''
  const path = value.replace(/\\/gu, '/').replace(/^\/+/u, '').trim()
  if (!path || path.length > MAX_PATH || path.includes('..') || path.includes('\0')) return ''
  return path
}

const sanitizeContent = (value: unknown) => {
  if (typeof value !== 'string') return ''
  return value.length > NOTE_BACKUP_MAX_CHARS ? value.slice(0, NOTE_BACKUP_MAX_CHARS) : value
}

const sanitizeLabel = (value: unknown) => (
  typeof value === 'string' ? value.replace(/[\u0000-\u001f]/gu, ' ').trim().slice(0, NOTE_BACKUP_LABEL_MAX) : ''
)

const sanitizeCreatedAt = (value: unknown) => {
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value).toISOString()
  return new Date().toISOString()
}

export const newNoteBackupId = () => (
  `nb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
)

export const emptyNoteBackups = (): NoteBackupSnapshot[] => []

export const sanitizeNoteBackup = (value: unknown): NoteBackupSnapshot | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const notePath = sanitizePath(raw.notePath)
  if (!notePath) return null
  const id = typeof raw.id === 'string' && BACKUP_ID.test(raw.id) ? raw.id : newNoteBackupId()
  const label = sanitizeLabel(raw.label)
  return {
    id,
    notePath,
    createdAt: sanitizeCreatedAt(raw.createdAt),
    content: sanitizeContent(raw.content),
    ...(label ? { label } : {}),
  }
}

/** Oldest first. Manual backups keep NOTE_BACKUP_LIMIT; "Vor Wiederherstellung" copies have a separate cap. */
export const capNoteBackups = (snapshots: NoteBackupSnapshot[]): NoteBackupSnapshot[] => {
  const isRestore = (snapshot: NoteBackupSnapshot) => snapshot.label === NOTE_BACKUP_BEFORE_RESTORE_LABEL
  const drop = new Set<string>([
    ...snapshots.filter(isRestore).slice(0, -NOTE_BACKUP_RESTORE_LIMIT).map((snapshot) => snapshot.id),
    ...snapshots.filter((snapshot) => !isRestore(snapshot)).slice(0, -NOTE_BACKUP_LIMIT).map((snapshot) => snapshot.id),
  ])
  return drop.size ? snapshots.filter((snapshot) => !drop.has(snapshot.id)) : snapshots
}

export const parseNoteBackups = (value: unknown): NoteBackupSnapshot[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const snapshots: NoteBackupSnapshot[] = []
  for (const entry of value) {
    const snapshot = sanitizeNoteBackup(entry)
    if (!snapshot || seen.has(snapshot.id)) continue
    seen.add(snapshot.id)
    snapshots.push(snapshot)
  }
  return capNoteBackups(snapshots)
}

export const serializeNoteBackups = (list: NoteBackupSnapshot[] | null | undefined) => (
  parseNoteBackups(list).map((snapshot) => ({
    id: snapshot.id,
    notePath: snapshot.notePath,
    createdAt: snapshot.createdAt,
    content: snapshot.content,
    ...(snapshot.label ? { label: snapshot.label } : {}),
  }))
)

export const listNoteBackups = (list: unknown, notePath?: string) => {
  const snapshots = parseNoteBackups(list)
  const path = sanitizePath(notePath)
  if (!path) return snapshots
  return snapshots.filter((snapshot) => snapshot.notePath === path)
}

export const createNoteBackup = (
  list: unknown,
  input: { notePath: string; content: string; id?: string; createdAt?: string; label?: string },
): { list: NoteBackupSnapshot[]; snapshot: NoteBackupSnapshot } => {
  // A truncated copy would later overwrite the longer note on restore: refuse instead.
  if (typeof input.content === 'string' && input.content.length > NOTE_BACKUP_MAX_CHARS) {
    throw new Error(NOTE_BACKUP_TOO_LARGE_MESSAGE)
  }
  const snapshot = sanitizeNoteBackup({
    id: input.id,
    notePath: input.notePath,
    content: input.content,
    createdAt: input.createdAt,
    label: input.label,
  })
  if (!snapshot) throw new Error('Das Backup konnte nicht erstellt werden.')
  const others = parseNoteBackups(list).filter((item) => item.id !== snapshot.id)
  return { list: capNoteBackups([...others, snapshot]), snapshot }
}

/** The list without one backup. Unknown ids leave it unchanged. */
export const deleteNoteBackup = (list: unknown, id: unknown, notePath?: string): NoteBackupSnapshot[] => {
  const snapshots = parseNoteBackups(list)
  if (typeof id !== 'string' || !BACKUP_ID.test(id)) return snapshots
  const path = sanitizePath(notePath)
  return snapshots.filter((snapshot) => !(snapshot.id === id && (!path || snapshot.notePath === path)))
}

export const restoreNoteBackup = (list: unknown, id: unknown, notePath?: string) => {
  if (typeof id !== 'string' || !BACKUP_ID.test(id)) return null
  const snapshot = listNoteBackups(list, notePath).find((item) => item.id === id)
  return snapshot ? snapshot.content : null
}

/**
 * Restore check against the note as it is now. A backup that sits exactly at the size cap may have been
 * cut off by an older version; it never replaces a longer note.
 */
export const checkNoteBackupRestore = (
  list: unknown,
  id: unknown,
  notePath: string | undefined,
  currentContent: string,
): { ok: true; content: string } | { ok: false; reason: 'missing' | 'truncated' } => {
  const content = restoreNoteBackup(list, id, notePath)
  if (content === null) return { ok: false, reason: 'missing' }
  if (content.length >= NOTE_BACKUP_MAX_CHARS && currentContent.length > content.length) return { ok: false, reason: 'truncated' }
  return { ok: true, content }
}

export const noteBackupControlPolicy = (experimentalOn: unknown, snapshotCount: unknown): NoteBackupPolicy => {
  const on = experimentalOn === true
  const count = typeof snapshotCount === 'number' && Number.isFinite(snapshotCount)
    ? Math.max(0, Math.floor(snapshotCount))
    : Array.isArray(snapshotCount) ? snapshotCount.length : 0
  if (!on) return { visible: false, snapshot: false, restore: false }
  return { visible: true, snapshot: true, restore: count >= 1 }
}

export const noteBackupActions = (experimentalOn: unknown, list: unknown, notePath?: string): NoteBackupAction[] => {
  const snapshots = listNoteBackups(list, notePath)
  const policy = noteBackupControlPolicy(experimentalOn, snapshots.length)
  if (!policy.visible || !policy.snapshot) return []
  const actions: NoteBackupAction[] = [{ kind: 'snapshot' }]
  if (policy.restore) {
    for (const snapshot of snapshots) actions.push({ kind: 'restore', id: snapshot.id })
  }
  return actions
}
