// The vault files the Android app (android/core schulnetz/*, desk/*) and the desktop write, read and
// written here with the same JSON shapes and the same paths. Parsers are as forgiving as the Kotlin ones
// (a broken row is dropped, a broken file reads as empty); serializers keep the Kotlin field order.

import { splitPayload } from '../lib/famd'

export const SCHOOL_VAULT_DIR = '.fanotes/schulnetz/'
export const GRADE_BOOK_PATH = '.fanotes/schulnetz/grade-book.json'
export const HYPOTHETICAL_PATH = '.fanotes/schulnetz/hypothetical.json'
export const COLORS_PATH = '.fanotes/schulnetz/colors.json'
export const HIDDEN_PATH = '.fanotes/schulnetz/hidden-lessons.json'
export const PLANNED_PATH = '.fanotes/schulnetz/planned-absences.json'
/** Not per connection: the app keeps one desk file. */
export const DESK_PATH = '.fanotes/schulnetz/desk.json'
export const HOMEWORK_NOTE_PATH = 'Hausaufgaben.md'
export const CALENDAR_NOTE_PATH = 'Kalender.md'

/** Vault path of a school file in a connection's slot: '' (the first connection) keeps the original path. */
export const slotVaultPath = (slot: string, path: string): string =>
  !slot || !path.startsWith(SCHOOL_VAULT_DIR) ? path : `${SCHOOL_VAULT_DIR}connections/${slot}/${path.slice(SCHOOL_VAULT_DIR.length)}`

const SLOT_PATTERN = /^c[a-z0-9]{6,24}$/u
export const isSlot = (value: string) => value === '' || SLOT_PATTERN.test(value)
/** The connection slots that have files in the vault (from its file list). The first connection's slot is ''. */
export const slotsInVault = (paths: string[]): string[] => {
  const found = new Set<string>()
  for (const path of paths) {
    const match = /^\.fanotes\/schulnetz\/connections\/(c[a-z0-9]{6,24})\//u.exec(path)
    if (match) found.add(match[1])
  }
  return [...found].sort()
}

const decoder = new TextDecoder()
const encoder = new TextEncoder()
export const textOf = (bytes: Uint8Array | null): string | null => (bytes === null ? null : decoder.decode(bytes))
export const bytesOf = (text: string): Uint8Array => encoder.encode(text)

type Json = unknown
const parse = (text: string | null): Json => {
  if (text === null) return undefined
  try { return JSON.parse(text) } catch { return undefined }
}
const isObject = (value: Json): value is Record<string, Json> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** A stored JSON file whose text is there (not blank) but is no JSON object: it must not be rewritten from an empty default. */
export const isUnreadableJsonObject = (text: string | null): boolean => text !== null && text.trim() !== '' && !isObject(parse(text))
const str = (value: Json): string | undefined => (typeof value === 'string' ? value : undefined)
const num = (value: Json): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const list = (value: Json): Json[] => (Array.isArray(value) ? value : [])

/** The fields of an object this app does not know (another client wrote them), to be written back on the next save. */
const unknownFields = (item: Record<string, Json>, known: ReadonlySet<string>): { extra?: Record<string, unknown> } => {
  const entries = Object.entries(item).filter(([key]) => !known.has(key) && key !== '__proto__')
  return entries.length ? { extra: Object.fromEntries(entries) } : {}
}

/** A Kotlin Double as text: 1 is written 1.0. */
const dbl = (value: number): string => (Number.isInteger(value) ? value.toFixed(1) : String(value))
const q = (value: string): string => JSON.stringify(value)

// ── Grade book ───────────────────────────────────────────────────────────────

export interface OwnGrade { id: string; courseId: string; title: string; mark: number; weight: number; date: string }
export interface CollectivePart { id: string; title: string; mark: number; weight: number }
export interface CollectiveGrade { id: string; courseId: string; title: string; date: string; weight: number; parts: CollectivePart[] }
export interface GradeAdjustment { targetId: string; mark?: number | null; weight?: number | null; excluded: boolean }
export interface GradeBook { own: OwnGrade[]; collective: CollectiveGrade[]; adjustments: GradeAdjustment[]; archivedCourseIds: string[] }

export const emptyGradeBook = (): GradeBook => ({ own: [], collective: [], adjustments: [], archivedCourseIds: [] })

const validMark = (value: number) => Number.isFinite(value) && value >= 1 && value <= 6
const validWeight = (value: number) => Number.isFinite(value) && value > 0

export const cleanAdjustment = (adjustment: GradeAdjustment): GradeAdjustment | null => {
  if (!adjustment.targetId.trim()) return null
  const mark = adjustment.mark != null && validMark(adjustment.mark) ? adjustment.mark : null
  const weight = adjustment.weight != null && validWeight(adjustment.weight) ? adjustment.weight : null
  if (mark === null && weight === null && !adjustment.excluded) return null
  return { targetId: adjustment.targetId, mark, weight, excluded: adjustment.excluded }
}

/** GradeBook.normalized() of the Kotlin core. */
export const normalizeGradeBook = (book: GradeBook): GradeBook => ({
  own: book.own.filter((grade) => grade.id.trim() && grade.courseId.trim() && grade.date.trim() && validMark(grade.mark) && validWeight(grade.weight)),
  collective: book.collective.flatMap((grade) => {
    const parts = grade.parts.filter((part) => part.id.trim() && validMark(part.mark) && validWeight(part.weight))
    if (!grade.id.trim() || !grade.courseId.trim() || !grade.date.trim() || !validWeight(grade.weight) || !parts.length) return []
    return [{ ...grade, title: grade.title.trim() ? grade.title : 'Collective grade', parts }]
  }),
  adjustments: book.adjustments.map(cleanAdjustment).filter((item): item is GradeAdjustment => item !== null),
  archivedCourseIds: [...new Set(book.archivedCourseIds.map((id) => id.trim()).filter(Boolean))],
})

export const parseGradeBook = (text: string | null): GradeBook => {
  const root = parse(text)
  if (!isObject(root)) return emptyGradeBook()
  const own = list(root.own).flatMap((item): OwnGrade[] => {
    if (!isObject(item)) return []
    const mark = num(item.mark)
    const id = str(item.id)
    if (mark === undefined || id === undefined) return []
    return [{ id, courseId: str(item.courseId) ?? '', title: str(item.title) ?? '', mark, weight: num(item.weight) ?? 1, date: str(item.date) ?? '' }]
  })
  const collective = list(root.collective).flatMap((item): CollectiveGrade[] => {
    if (!isObject(item)) return []
    const id = str(item.id)
    if (id === undefined) return []
    const parts = list(item.parts).flatMap((partItem): CollectivePart[] => {
      if (!isObject(partItem)) return []
      const mark = num(partItem.mark)
      const partId = str(partItem.id)
      if (mark === undefined || partId === undefined) return []
      return [{ id: partId, title: str(partItem.title) ?? '', mark, weight: num(partItem.weight) ?? 1 }]
    })
    return [{ id, courseId: str(item.courseId) ?? '', title: str(item.title) ?? '', date: str(item.date) ?? '', weight: num(item.weight) ?? 1, parts }]
  })
  const adjustments = list(root.adjustments).flatMap((item): GradeAdjustment[] => {
    if (!isObject(item)) return []
    const targetId = str(item.targetId)
    if (targetId === undefined) return []
    return [{ targetId, mark: num(item.mark) ?? null, weight: num(item.weight) ?? null, excluded: item.excluded === true }]
  })
  const archivedCourseIds = list(root.archived).flatMap((item) => (typeof item === 'string' && item.trim() ? [item] : []))
  return normalizeGradeBook({ own, collective, adjustments, archivedCourseIds })
}

export const serializeGradeBook = (book: GradeBook): string => {
  const clean = normalizeGradeBook(book)
  const own = clean.own.map((g) => `{"id":${q(g.id)},"courseId":${q(g.courseId)},"title":${q(g.title)},"mark":${dbl(g.mark)},"weight":${dbl(g.weight)},"date":${q(g.date)}}`)
  const collective = clean.collective.map((g) => `{"id":${q(g.id)},"courseId":${q(g.courseId)},"title":${q(g.title)},"date":${q(g.date)},"weight":${dbl(g.weight)},"parts":[${g.parts.map((p) => `{"id":${q(p.id)},"title":${q(p.title)},"mark":${dbl(p.mark)},"weight":${dbl(p.weight)}}`).join(',')}]}`)
  const adjustments = clean.adjustments.map((a) => `{"targetId":${q(a.targetId)}${a.mark != null ? `,"mark":${dbl(a.mark)}` : ''}${a.weight != null ? `,"weight":${dbl(a.weight)}` : ''},"excluded":${a.excluded}}`)
  return `{"version":1,"own":[${own.join(',')}],"collective":[${collective.join(',')}],"adjustments":[${adjustments.join(',')}],"archived":[${clean.archivedCourseIds.map(q).join(',')}]}`
}

/** "2026-11-04" or "4.11.2026" to ISO, or null (Kotlin parseGradeDate). */
export const parseGradeDate = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const iso = /^(\d{4})-(\d{2})-(\d{2})/u.exec(trimmed)
  const swiss = /(\d{1,2})\.(\d{1,2})\.(\d{4})/u.exec(trimmed)
  const [y, m, d] = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : swiss ? [Number(swiss[3]), Number(swiss[2]), Number(swiss[1])] : [0, 0, 0]
  if (!y) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

// ── What-if marks ────────────────────────────────────────────────────────────

export interface HypotheticalGrade { id: string; courseId: string; title: string; mark: number; weight: number }

export const parseHypothetical = (text: string | null): HypotheticalGrade[] => {
  const root = parse(text)
  if (!isObject(root)) return []
  return list(root.grades).flatMap((item): HypotheticalGrade[] => {
    if (!isObject(item)) return []
    const mark = num(item.mark)
    const id = str(item.id)
    if (mark === undefined || id === undefined) return []
    return [{ id, courseId: str(item.courseId) ?? '', title: str(item.title) ?? '', mark, weight: num(item.weight) ?? 1 }]
  })
}

export const serializeHypothetical = (grades: HypotheticalGrade[]): string =>
  `{"version":1,"grades":[${grades.map((g) => `{"id":${q(g.id)},"courseId":${q(g.courseId)},"title":${q(g.title)},"mark":${dbl(g.mark)},"weight":${dbl(g.weight)}}`).join(',')}]}`

// ── Hidden lessons ───────────────────────────────────────────────────────────

export interface HiddenLesson { id: string; mode: 'once' | 'series'; eventId: string; date: string; subject: string; weekday: number; start: string }

export const parseHiddenLessons = (text: string | null): HiddenLesson[] => {
  const root = parse(text)
  if (!isObject(root)) return []
  return list(root.items).flatMap((item): HiddenLesson[] => {
    if (!isObject(item)) return []
    const id = str(item.id) ?? ''
    if (!id.trim()) return []
    return [{ id, mode: item.mode === 'once' ? 'once' : 'series', eventId: str(item.eventId) ?? '', date: str(item.date) ?? '', subject: str(item.subject) ?? '', weekday: Math.trunc(num(item.weekday) ?? 0), start: str(item.start) ?? '' }]
  })
}

export const serializeHiddenLessons = (rules: HiddenLesson[]): string =>
  `{"items":[${rules.map((r) => `{"id":${q(r.id)},"mode":${q(r.mode)},"eventId":${q(r.eventId)},"date":${q(r.date)},"subject":${q(r.subject)},"weekday":${r.weekday},"start":${q(r.start)}}`).join(',')}]}`

// ── Planned absences ─────────────────────────────────────────────────────────

export interface PlannedAbsence { id: string; date: string; start: string; end: string; subject: string; lessonId: string; createdAt: number }

const validDay = (raw: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(raw.trim())
  if (!match) return false
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3])
}

export const parsePlannedAbsences = (text: string | null): PlannedAbsence[] => {
  const root = parse(text)
  if (!isObject(root)) return []
  return list(root.items).flatMap((item): PlannedAbsence[] => {
    if (!isObject(item)) return []
    const id = str(item.id) ?? ''
    const date = str(item.date) ?? ''
    if (!id.trim() || !validDay(date)) return []
    return [{ id, date, start: str(item.start) ?? '', end: str(item.end) ?? '', subject: str(item.subject) ?? '', lessonId: str(item.lessonId) ?? '', createdAt: Math.trunc(num(item.createdAt) ?? 0) }]
  })
}

export const serializePlannedAbsences = (items: PlannedAbsence[]): string =>
  `{"items":[${items.map((i) => `{"id":${q(i.id)},"date":${q(i.date)},"start":${q(i.start)},"end":${q(i.end)},"subject":${q(i.subject)},"lessonId":${q(i.lessonId)},"createdAt":${Math.trunc(i.createdAt)}}`).join(',')}]}`

// ── Colours and the desk file ────────────────────────────────────────────────

export const parseColors = (text: string | null): Record<string, string> => {
  const root = parse(text)
  if (!isObject(root)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(root)) if (typeof value === 'string') out[key] = value
  return out
}

export interface DeskSettings { courseAliases: Record<string, string>; gradeDecimals: number; showPluspunkte: boolean; gradeSort: string }

/** The part of the app's desk.json the browser uses: subject aliases and the grade display settings. */
export const parseDeskSettings = (text: string | null): DeskSettings => {
  const root = parse(text)
  const out: DeskSettings = { courseAliases: {}, gradeDecimals: 2, showPluspunkte: true, gradeSort: 'name' }
  if (!isObject(root)) return out
  if (isObject(root.courseAliases)) {
    for (const [key, value] of Object.entries(root.courseAliases)) if (key.trim() && typeof value === 'string' && value.trim()) out.courseAliases[key.toLowerCase()] = value
  }
  const decimals = num(root.gradeDecimals)
  if (decimals !== undefined) out.gradeDecimals = Math.min(3, Math.max(0, Math.trunc(decimals)))
  out.showPluspunkte = root.showPluspunkte !== false
  out.gradeSort = str(root.gradeSort)?.trim() || 'name'
  return out
}

// ── Own tasks (Hausaufgaben.md) ──────────────────────────────────────────────

const HOMEWORK_START = '<!-- fanotes-homework-v1'
const MARKER_END = '-->'

/** `lesson` of a task (desktop contract): start is `YYYY-MM-DDTHH:mm` in Europe/Zurich wall time, key is opaque. */
export interface HomeworkLesson { subject: string; start: string; key?: string }
export interface HomeworkTask {
  id: string; title: string; notes: string; subject: string; dueDate: string | null; dueTime: string | null
  done: boolean; kind: 'homework' | 'appointment'; priority: 'normal' | 'high'; createdAt: string; updatedAt: string
  /** Null or absent when the task has no (usable) lesson. */
  lesson?: HomeworkLesson | null
  /** Fields this app does not know (written by a newer client), kept and written back after the known ones. */
  extra?: Record<string, unknown>
}

const HOMEWORK_KNOWN_FIELDS = new Set(['id', 'title', 'notes', 'subject', 'dueDate', 'dueTime', 'done', 'kind', 'priority', 'createdAt', 'updatedAt'])

/** The lesson of a task object, or null when it is not an object with a string subject, a valid start and an optional string key. */
export const parseLesson = (value: unknown): HomeworkLesson | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.subject !== 'string' || !raw.subject.trim() || raw.subject.length > 80) return null
  if (typeof raw.start !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(raw.start)) return null
  if (raw.key === undefined || raw.key === null) return { subject: raw.subject, start: raw.start }
  if (typeof raw.key !== 'string' || raw.key.length > 200) return null
  return { subject: raw.subject, start: raw.start, key: raw.key }
}

/** Everything of a task object the app does not model; a malformed `lesson` stays in it untouched. */
const extraFields = (item: Record<string, Json>, lesson: HomeworkLesson | null): Record<string, unknown> => {
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(item)) {
    if (HOMEWORK_KNOWN_FIELDS.has(key) || (key === 'lesson' && lesson) || key === '__proto__') continue
    extra[key] = value
  }
  return extra
}

/** JSON for the comment block: ">" can only occur inside a string, so \u003e keeps "-->" out of the file. */
const kjson = (value: unknown): string => (JSON.stringify(value) ?? 'null').replace(/>/gu, '\\u003e')

/** `,"key":value` for every unknown field; empty when there is none. */
const extraTail = (extra: Record<string, unknown> | undefined, known: ReadonlySet<string>): string =>
  Object.entries(extra ?? {}).filter(([key]) => !known.has(key)).map(([key, value]) => `,${kq(key)}:${kjson(value)}`).join('')

/** The fields after `updatedAt` of a task object: lesson (contract order) and the unknown fields. */
const taskTail = (task: HomeworkTask): string => {
  let out = ''
  if (task.lesson) out += `,"lesson":{"subject":${kq(task.lesson.subject)},"start":${kq(task.lesson.start)}${task.lesson.key === undefined ? '' : `,"key":${kq(task.lesson.key)}`}}`
  for (const [key, value] of Object.entries(task.extra ?? {})) {
    if (HOMEWORK_KNOWN_FIELDS.has(key) || (key === 'lesson' && task.lesson)) continue
    out += `,${kq(key)}:${kjson(value)}`
  }
  return out
}
/** A deleted task: kept in the file so that a merge with another device does not bring it back. */
export interface HomeworkTombstone { id: string; deletedAt: string }
export interface HomeworkDocument {
  tasks: HomeworkTask[]
  publishedIds: string[]
  deletedTasks?: HomeworkTombstone[]
  extra?: Record<string, unknown>
}

const HOMEWORK_ROOT_FIELDS = new Set(['version', 'tasks', 'publishedIds', 'deletedTasks'])

/**
 * The desktop's sanitizeTombstones (lib/homeworkStore.ts): entries with an id and a readable time, the id cut to 80
 * characters, the later delete per id in first-seen order, at most the last 500.
 */
export const sanitizeTombstones = (value: unknown): HomeworkTombstone[] => {
  const byId = new Map<string, HomeworkTombstone>()
  for (const entry of list(value)) {
    if (!isObject(entry)) continue
    const { id, deletedAt } = entry
    if (typeof id !== 'string' || !id.trim() || typeof deletedAt !== 'string' || !Number.isFinite(Date.parse(deletedAt))) continue
    const key = id.trim().slice(0, 80)
    const known = byId.get(key)
    if (!known || Date.parse(deletedAt) > Date.parse(known.deletedAt)) byId.set(key, { id: key, deletedAt })
  }
  return [...byId.values()].slice(-500)
}

/**
 * The JSON object of a marker block and where the block ends. Older files may hold a bare "-->" inside a string, so
 * every "-->" after the start is tried until the text up to it parses as an object. `null`: no end marker, or nothing
 * parses.
 */
const blockRoot = (markdown: string, from: number): { root: Record<string, Json>; end: number } | null => {
  for (let end = markdown.indexOf(MARKER_END, from); end >= 0; end = markdown.indexOf(MARKER_END, end + 1)) {
    const root = parse(markdown.slice(from, end).trim())
    if (isObject(root)) return { root, end: end + MARKER_END.length }
  }
  return null
}

/**
 * A managed note with its marker block replaced; everything around it stays. `fresh`, the app's own heading and the
 * block, is used for a new or blank file. A file with text but no block keeps the text and gets the block at the end.
 */
const withBlock = (previous: string | null, marker: string, block: string, fresh: string): string => {
  if (previous === null || !previous.trim()) return fresh
  const start = previous.indexOf(marker)
  if (start < 0) {
    // A drawing inside the file is its end: the block goes before it.
    const { text, drawing } = splitPayload(previous)
    return `${text}${text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'}${block}${drawing || '\n'}`
  }
  const found = blockRoot(previous, start + marker.length)
  // The readers refuse such a file before anything is written; never replace it with a guess.
  if (!found) throw new Error('The marker block does not parse.')
  return `${previous.slice(0, start)}${block}${previous.slice(found.end)}`
}

/**
 * What a power cut leaves of a file: nothing but zero bytes, or zeros from some place to its end (as fanotes/src/lib/zeroedFile.ts
 * and Kotlin famd/ZeroedFile.kt). No empty list: a task written into it would go over the whole one.
 */
const isZeroedText = (text: string): boolean => /^\0+$|\0{16}$/u.test(text)

/** `null`: the marker is there but does not parse, or the file is zeros. It must then stay as it is. */
export const loadHomework = (markdown: string | null): HomeworkDocument | null => {
  if (markdown === null) return { tasks: [], publishedIds: [] }
  if (isZeroedText(markdown)) return null
  const start = markdown.indexOf(HOMEWORK_START)
  if (start < 0) return { tasks: [], publishedIds: [] }
  const root = blockRoot(markdown, start + HOMEWORK_START.length)?.root
  if (!root) return null
  const tasks = list(root.tasks).flatMap((item): HomeworkTask[] => {
    if (!isObject(item)) return []
    const title = (str(item.title) ?? '').trim()
    if (!title) return []
    const dueDate = str(item.dueDate)
    const dueTime = str(item.dueTime)
    const lesson = parseLesson(item.lesson)
    const extra = extraFields(item, lesson)
    return [{
      id: (str(item.id) ?? '').trim().slice(0, 80) || newId(),
      title: title.slice(0, 240),
      notes: (str(item.notes) ?? '').slice(0, 4000),
      subject: (str(item.subject) ?? '').trim().slice(0, 80),
      dueDate: dueDate && /^\d{4}-\d{2}-\d{2}$/u.test(dueDate) ? dueDate : null,
      dueTime: dueTime && /^\d{2}:\d{2}$/u.test(dueTime) ? dueTime : null,
      done: item.done === true,
      kind: item.kind === 'appointment' ? 'appointment' : 'homework',
      priority: item.priority === 'high' ? 'high' : 'normal',
      createdAt: str(item.createdAt) ?? '',
      updatedAt: str(item.updatedAt) ?? '',
      ...(lesson ? { lesson } : {}),
      ...(Object.keys(extra).length ? { extra } : {}),
    }]
  })
  const deletedTasks = sanitizeTombstones(root.deletedTasks)
  return {
    tasks,
    publishedIds: list(root.publishedIds).filter((item): item is string => typeof item === 'string'),
    ...(deletedTasks.length ? { deletedTasks } : {}),
    ...unknownFields(root, HOMEWORK_ROOT_FIELDS),
  }
}

/**
 * JSON string literal that is safe inside an HTML comment block: ">" is written as \u003e so "-->" can never appear
 * in a string, and every control character is escaped (a raw tab makes JSON.parse throw). Valid JSON for every reader.
 */
export const kq = (value: string) => `"${value.replace(/[\\">\u0000-\u001f\u2028\u2029]/gu, (char) => {
  if (char === '\\') return '\\\\'
  if (char === '"') return '\\"'
  if (char === '\n') return '\\n'
  if (char === '\r') return '\\r'
  if (char === '\t') return '\\t'
  return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
})}"`

/** `previous` is the file's current text: what it holds around the marker block is kept. */
export const serializeHomework = (document: HomeworkDocument, previous: string | null = null): string => {
  const tasks = document.tasks.map((task) => `{"id":${kq(task.id)},"title":${kq(task.title)},"notes":${kq(task.notes)},"subject":${kq(task.subject)},"dueDate":${task.dueDate ? kq(task.dueDate) : 'null'},"dueTime":${task.dueTime ? kq(task.dueTime) : 'null'},"done":${task.done},"kind":${kq(task.kind)},"priority":${kq(task.priority)},"createdAt":${kq(task.createdAt)},"updatedAt":${kq(task.updatedAt)}${taskTail(task)}}`).join(',\n')
  const published = document.publishedIds.length ? `,"publishedIds":[${document.publishedIds.map(kq).join(',')}]` : ''
  const marks = sanitizeTombstones(document.deletedTasks)
  const deleted = marks.length ? `,"deletedTasks":[${marks.map((mark) => `{"id":${kq(mark.id)},"deletedAt":${kq(mark.deletedAt)}}`).join(',')}]` : ''
  const block = `${HOMEWORK_START}
{
  "version": 1,
  "tasks": [
${tasks}
  ]${published}${deleted}${extraTail(document.extra, HOMEWORK_ROOT_FIELDS)}
}
${MARKER_END}`
  return withBlock(previous, HOMEWORK_START, block, `# Hausaufgaben

Diese Notiz wird von der **Hausaufgaben-Ansicht** in FaNotes verwaltet.
Trage Aufgaben und Termine dort ein – sie bleiben in deinem lokalen Vault.

${block}
`)
}

// ── Own calendar (Kalender.md) ───────────────────────────────────────────────

const CALENDAR_START = '<!-- fanotes-calendar-v1'

export interface CalendarDef { id: string; name: string; color: string; visible: boolean; extra?: Record<string, unknown> }
export type Recurrence = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly'
export interface CalendarEvent {
  id: string; calendarId: string; title: string; start: string; end: string; allDay: boolean
  location: string; notes: string; notePath: string; recurrence: Recurrence; recurrenceUntil: string | null; exceptionDates: string[]
  extra?: Record<string, unknown>
}
export interface CalendarDocument { calendars: CalendarDef[]; events: CalendarEvent[]; extra?: Record<string, unknown> }

const CALENDAR_ROOT_FIELDS = new Set(['version', 'calendars', 'events'])
const CALENDAR_FIELDS = new Set(['id', 'name', 'color', 'visible'])
const EVENT_FIELDS = new Set(['id', 'calendarId', 'title', 'start', 'end', 'allDay', 'location', 'notes', 'notePath', 'recurrence', 'recurrenceUntil', 'exceptionDates'])

export const emptyCalendar = (): CalendarDocument => ({
  calendars: [
    { id: 'personal', name: 'Persönlich', color: '#7f6df2', visible: true },
    { id: 'school', name: 'Schule', color: '#3d8bfd', visible: true },
    { id: 'work', name: 'Arbeit', color: '#2f9e6b', visible: true },
  ],
  events: [],
})

export const newId = (): string => globalThis.crypto.randomUUID()

export const loadCalendar = (markdown: string | null): CalendarDocument | null => {
  if (markdown === null) return emptyCalendar()
  if (isZeroedText(markdown)) return null
  const start = markdown.indexOf(CALENDAR_START)
  if (start < 0) return emptyCalendar()
  const root = blockRoot(markdown, start + CALENDAR_START.length)?.root
  if (!root) return null
  const parsedCalendars = list(root.calendars).flatMap((item): CalendarDef[] => {
    if (!isObject(item)) return []
    const name = (str(item.name) ?? '').trim()
    if (!name) return []
    return [{ id: str(item.id) ?? name, name, color: str(item.color) ?? '#2a6f97', visible: item.visible !== false, ...unknownFields(item, CALENDAR_FIELDS) }]
  })
  const calendars = parsedCalendars.length ? parsedCalendars : emptyCalendar().calendars
  const ids = new Set(calendars.map((calendar) => calendar.id))
  const events = list(root.events).flatMap((item): CalendarEvent[] => {
    if (!isObject(item)) return []
    const title = (str(item.title) ?? '').trim()
    const calendarId = str(item.calendarId) ?? ''
    const eventStart = str(item.start) ?? ''
    const eventEnd = str(item.end) ?? ''
    if (!title || !ids.has(calendarId) || !eventStart) return []
    const recurrence = str(item.recurrence)
    return [{
      id: str(item.id) ?? newId(), calendarId, title, start: eventStart, end: eventEnd.trim() ? eventEnd : eventStart,
      allDay: item.allDay !== false, location: str(item.location) ?? '', notes: str(item.notes) ?? '', notePath: str(item.notePath) ?? '',
      recurrence: recurrence === 'daily' || recurrence === 'weekly' || recurrence === 'monthly' || recurrence === 'yearly' ? recurrence : 'none',
      recurrenceUntil: str(item.recurrenceUntil) ?? null,
      exceptionDates: list(item.exceptionDates).filter((value): value is string => typeof value === 'string'),
      ...unknownFields(item, EVENT_FIELDS),
    }]
  })
  return { calendars, events, ...unknownFields(root, CALENDAR_ROOT_FIELDS) }
}

/** `previous` is the file's current text: what it holds around the marker block is kept. */
export const serializeCalendar = (document: CalendarDocument, previous: string | null = null): string => {
  const calendars = document.calendars.map((c) => `{"id":${kq(c.id)},"name":${kq(c.name)},"color":${kq(c.color)},"visible":${c.visible}${extraTail(c.extra, CALENDAR_FIELDS)}}`).join(',\n')
  const events = document.events.map((e) => `{"id":${kq(e.id)},"calendarId":${kq(e.calendarId)},"title":${kq(e.title)},"start":${kq(e.start)},"end":${kq(e.end)},"allDay":${e.allDay},"location":${kq(e.location)},"notes":${kq(e.notes)},"notePath":${kq(e.notePath)},"recurrence":${kq(e.recurrence)},"recurrenceUntil":${e.recurrenceUntil ? kq(e.recurrenceUntil) : 'null'},"exceptionDates":[${e.exceptionDates.map(kq).join(',')}]${extraTail(e.extra, EVENT_FIELDS)}}`).join(',\n')
  const block = `${CALENDAR_START}
{
  "version": 1,
  "calendars": [
${calendars}
  ],
  "events": [
${events}
  ]${extraTail(document.extra, CALENDAR_ROOT_FIELDS)}
}
${MARKER_END}`
  return withBlock(previous, CALENDAR_START, block, `# Kalender

Diese Notiz wird von der **Kalender-Ansicht** in FaNotes verwaltet.
Termine bleiben lokal in deinem Vault. Ziehe sie im Kalender — nicht in dieser Datei.

${block}
`)
}
