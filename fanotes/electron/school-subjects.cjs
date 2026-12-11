'use strict'

// `.fanotes/schulnetz/subjects.json`: which note folder belongs to which school subject, shared with Kanti+ through
// the vault sync (metaSyncPolicy 'merge': per-entry newest `updatedAt` wins). Format (docs in the Kanti+ audit, P1):
//   { "version": 1, "subjects": { "<subjectKey>": { "name", "codes": [courseId…], "folder": "Mathe" | null,
//     "source": "user" | "auto", "updatedAt": ISO } } }
// An entry is never deleted (a union merge would bring it back): clearing sets `folder: null`. Unknown fields stay.
// Pure functions; main.cjs does the I/O.

const MAX_SUBJECTS = 200
const MAX_CODES = 8
const MAX_TEXT = 120
const MAX_FOLDER = 400

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The shared key of a subject name: lower case, accents dropped, runs of anything else one space. */
const subjectKey = (name) => String(name ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/gu, '').replace(/[^a-z0-9]+/gu, ' ').trim()

const cleanText = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/gu, ' ').trim().slice(0, max) : '')

/** A vault-relative folder path that stays inside the vault and out of internal folders, or null. */
const cleanFolder = (value) => {
  if (typeof value !== 'string') return null
  const parts = value.replace(/\\/gu, '/').split('/').map((part) => part.trim()).filter(Boolean)
  if (!parts.length || parts.some((part) => part === '.' || part === '..' || /[\u0000-\u001f]/u.test(part))) return null
  if (/^\.(fanotes|lernwerk)$/iu.test(parts[0])) return null
  const joined = parts.join('/')
  return joined.length <= MAX_FOLDER ? joined : null
}

const cleanEntry = (raw, key) => {
  if (!isPlainObject(raw)) return null
  const codes = Array.isArray(raw.codes) ? [...new Set(raw.codes.map((code) => cleanText(code, 40)).filter(Boolean))].slice(0, MAX_CODES) : []
  const updatedAt = typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : new Date(0).toISOString()
  return {
    ...raw,
    name: cleanText(raw.name) || key,
    codes,
    folder: cleanFolder(raw.folder),
    source: raw.source === 'user' ? 'user' : 'auto',
    updatedAt,
  }
}

/** Any input (parsed JSON, a renderer's document) to a valid document; broken entries are dropped, unknown fields kept. */
const normalizeSubjects = (raw) => {
  const out = { ...(isPlainObject(raw) ? raw : {}), version: 1, subjects: {} }
  const subjects = isPlainObject(raw) && isPlainObject(raw.subjects) ? raw.subjects : {}
  for (const [rawKey, rawEntry] of Object.entries(subjects).slice(0, MAX_SUBJECTS)) {
    const key = subjectKey(rawKey)
    if (!key || key === '__proto__') continue
    const entry = cleanEntry(rawEntry, key)
    if (entry) Object.defineProperty(out.subjects, key, { value: entry, enumerable: true, writable: true, configurable: true })
  }
  return out
}

const parseSubjects = (text) => {
  try { return normalizeSubjects(JSON.parse(text)) } catch { return normalizeSubjects(null) }
}

const serializeSubjects = (doc) => `${JSON.stringify(normalizeSubjects(doc), null, 2)}\n`

/**
 * A folder was renamed or moved (`to` a path) or trashed (`to` null): entries pointing at it or below follow.
 * Returns a new document, or null when nothing changed.
 */
const retargetSubjectFolders = (doc, from, to, now = new Date()) => {
  const current = normalizeSubjects(doc)
  let changed = false
  for (const entry of Object.values(current.subjects)) {
    const folder = entry.folder
    if (!folder || (folder !== from && !folder.startsWith(`${from}/`))) continue
    entry.folder = to === null ? null : `${to}${folder.slice(from.length)}`
    entry.updatedAt = now.toISOString()
    changed = true
  }
  return changed ? current : null
}

module.exports = { subjectKey, normalizeSubjects, parseSubjects, serializeSubjects, retargetSubjectFolders, SUBJECTS_FILE: 'subjects.json' }
