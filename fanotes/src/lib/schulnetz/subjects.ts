// School subject ↔ note folder, shared with Kanti+ through `.fanotes/schulnetz/subjects.json` (electron/school-subjects.cjs
// is the main-process side). Lookup order, the same in both apps: the entry of the subject key, the entry that lists the
// course code, the folder-name guess (calendar.ts subjectFolder), else a new top-level folder named after the subject.
import { subjectFolder } from './calendar'
import { isLessonEvent, subjectOf } from './diff'
import type { SchoolSnapshot } from './types'

export type SchoolSubjectEntry = {
  name: string
  codes: string[]
  /** Vault-relative folder, or null: no fixed folder (the guess decides). */
  folder: string | null
  source: 'user' | 'auto'
  updatedAt: string
  [extra: string]: unknown
}

export type SchoolSubjectsDoc = { version: 1, subjects: Record<string, SchoolSubjectEntry> }

/**
 * The shared key of a subject name (fanotes/docs/KANTI_SUBJECTS.md; same as school-subjects.cjs): trim, Unicode NFKD, strip combining
 * marks, lower case, collapse whitespace. "Französisch" and "franzosisch" give the same key.
 */
export const subjectKey = (name: string) => String(name ?? '').trim().normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ')

/** A stored folder as a vault-relative path: "/" separators, no leading or trailing slash, no empty parts; '' if none. */
export const normalizeFolderPath = (value: unknown) => (typeof value === 'string'
  ? value.replace(/\\/gu, '/').split('/').map((part) => part.trim()).filter(Boolean).join('/')
  : '')

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export const emptySubjects = (): SchoolSubjectsDoc => ({ version: 1, subjects: {} })

/** Whatever the main process returned (or nothing on the web) to a usable document. */
export const parseSubjectsDoc = (raw: unknown): SchoolSubjectsDoc => {
  const doc = emptySubjects()
  if (!isObject(raw) || !isObject(raw.subjects)) return doc
  for (const [rawKey, value] of Object.entries(raw.subjects)) {
    const key = subjectKey(rawKey)
    if (!isObject(value) || !key || key === '__proto__') continue
    doc.subjects[key] = {
      ...value,
      name: typeof value.name === 'string' ? value.name : key,
      codes: Array.isArray(value.codes) ? value.codes.filter((code): code is string => typeof code === 'string').map((code) => code.trim()).filter(Boolean) : [],
      // Tolerant on read: "Mathe/", "/Mathe" and "Schule\\Mathe" all name a folder.
      folder: normalizeFolderPath(value.folder) || null,
      source: value.source === 'user' ? 'user' : 'auto',
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    }
  }
  return doc
}

export type SubjectFolderChoice = {
  folder: string
  /** The folder is already in the vault. */
  existing: boolean
  /** 'mapped': from subjects.json; 'guess': a folder with a similar name; 'new': a folder to create. */
  via: 'mapped' | 'guess' | 'new'
}

const safeFolderName = (subject: string) => subject.replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60) || 'Unterricht'

/**
 * The folder of a subject. `folders` are all vault folder paths; `topLevel` the names the guess may pick.
 * A mapped folder that no longer exists is skipped, so a stale entry never sends notes into a dead path.
 */
export const resolveSubjectFolder = (subject: string, courseId: string, doc: SchoolSubjectsDoc, folders: readonly string[], topLevel: readonly string[]): SubjectFolderChoice => {
  const existing = new Set(folders)
  const key = subjectKey(subject)
  const direct = key ? doc.subjects[key] : undefined
  if (direct?.folder && existing.has(direct.folder)) return { folder: direct.folder, existing: true, via: 'mapped' }
  const code = courseId.trim()
  if (code) {
    const byCode = Object.values(doc.subjects).find((entry) => entry.folder && existing.has(entry.folder) && entry.codes.includes(code))
    if (byCode?.folder) return { folder: byCode.folder, existing: true, via: 'mapped' }
  }
  const guess = subjectFolder(subject, [...topLevel])
  if (guess) return { folder: guess, existing: true, via: 'guess' }
  const name = safeFolderName(subject)
  return { folder: name, existing: existing.has(name), via: 'new' }
}

/**
 * The entry to store after FaNotes picked (guess) or created (new) a folder for a subject, so the choice stays stable
 * on every device; null when nothing needs storing (already mapped, or a user entry exists).
 */
export const autoEntryFor = (subject: string, courseId: string, choice: SubjectFolderChoice, doc: SchoolSubjectsDoc, now = new Date()): [string, SchoolSubjectEntry] | null => {
  const key = subjectKey(subject)
  if (!key || choice.via === 'mapped') return null
  const before = doc.subjects[key]
  if (before?.source === 'user') return null
  const codes = [...new Set([...(before?.codes ?? []), ...(courseId.trim() ? [courseId.trim()] : [])])].slice(0, 8)
  return [key, { ...(before ?? {}), name: before?.name || subject, codes, folder: choice.folder, source: 'auto', updatedAt: now.toISOString() }]
}

/** The user's choice in the Fächer list: a folder, or null for automatic. */
export const userEntryFor = (subject: { key: string, name: string, codes: string[] }, folder: string | null, doc: SchoolSubjectsDoc, now = new Date()): [string, SchoolSubjectEntry] => {
  const before = doc.subjects[subject.key]
  const codes = [...new Set([...(before?.codes ?? []), ...subject.codes])].slice(0, 8)
  return [subject.key, { ...(before ?? {}), name: before?.name || subject.name, codes, folder, source: 'user', updatedAt: now.toISOString() }]
}

export type SnapshotSubject = { key: string, name: string, codes: string[] }

/** The subjects of a snapshot (lessons, exams, grades), one per key, by name. */
export const snapshotSubjects = (snapshot: SchoolSnapshot | null): SnapshotSubject[] => {
  const byKey = new Map<string, SnapshotSubject>()
  const add = (name: string, code: string) => {
    const key = subjectKey(name)
    if (!key) return
    const known = byKey.get(key) ?? { key, name: name.trim(), codes: [] }
    if (code.trim() && !known.codes.includes(code.trim())) known.codes.push(code.trim())
    byKey.set(key, known)
  }
  for (const event of snapshot?.events ?? []) if (isLessonEvent(event)) add(subjectOf(event), event.courseId)
  for (const exam of snapshot?.exams ?? []) add(subjectOf(exam), exam.courseId)
  return [...byKey.values()].sort((left, right) => left.name.localeCompare(right.name, 'de', { sensitivity: 'base' }))
}
