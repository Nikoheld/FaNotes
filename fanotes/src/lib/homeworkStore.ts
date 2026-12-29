import { keepTextAroundBlock, locateEmbeddedJsonComment, stringifyForComment, unknownFields } from './embeddedJsonComment'
import { isZeroedText } from './zeroedFile'

export type HomeworkKind = 'homework' | 'appointment'
export type HomeworkPriority = 'normal' | 'high'

export type HomeworkTask = {
  id: string
  title: string
  notes: string
  subject: string
  dueDate: string | null
  dueTime: string | null
  done: boolean
  kind: HomeworkKind
  priority: HomeworkPriority
  createdAt: string
  updatedAt: string
  /**
   * The school lesson the task belongs to (Kanti+ contract P2): `start` is the lesson's wall time `YYYY-MM-DDTHH:mm`
   * (Zurich), `key` the Schulnetz event's `id|start`. Optional; kept through every read, merge and write.
   */
  lesson?: HomeworkLessonLink
}

export type HomeworkLessonLink = { subject: string; start: string; key?: string }

export const sanitizeLessonLink = (value: unknown): HomeworkLessonLink | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const subject = typeof raw.subject === 'string' ? raw.subject.trim().slice(0, 80) : ''
  const start = typeof raw.start === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(raw.start) ? raw.start : ''
  if (!start) return undefined
  const key = typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim().slice(0, 160) : undefined
  return { subject, start, ...(key ? { key } : {}) }
}

export type HomeworkDocument = {
  version: 1
  tasks: HomeworkTask[]
  /** Ids last seen on the published API replica. Local-only; never sent as a task list. */
  publishedIds?: string[]
  /**
   * Deleted tasks. The merge with the published list and with another device's file honours them (the task stays
   * gone) unless the task was changed after `deletedAt`. Every save keeps them (the newest 500).
   */
  deletedTasks?: HomeworkTombstone[]
}

export type HomeworkTombstone = { id: string; deletedAt: string }

export type HomeworkTaskPatch = Partial<Pick<HomeworkTask, 'title' | 'notes' | 'subject' | 'dueDate' | 'dueTime' | 'done' | 'kind' | 'priority'>>

export const HOMEWORK_NOTE_PATH = 'Hausaufgaben.md'
export const HOMEWORK_NOTE_TITLE = 'Hausaufgaben'

export const HOMEWORK_MARKER_START = '<!-- fanotes-homework-v1'
const MARKER_START = HOMEWORK_MARKER_START
const MARKER_END = '-->'

const emptyDocument = (): HomeworkDocument => ({ version: 1, tasks: [] })

const calendarDay = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A real civil day. `2026-02-31` matches the shape but is not a day. */
const isIsoDate = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(0, 0, 0, 0)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

/** `HH:mm` from 00:00 through 23:59. `24:00` is the next day, so it is not a time. */
const isIsoTime = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  const match = /^(\d{2}):(\d{2})$/u.exec(value)
  if (!match) return false
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return hours <= 23 && minutes <= 59
}

export const TASK_FIELDS: ReadonlySet<string> = new Set(['id', 'title', 'notes', 'subject', 'dueDate', 'dueTime', 'done', 'kind', 'priority', 'lesson', 'createdAt', 'updatedAt'])

const sanitizeTask = (raw: unknown): HomeworkTask | null => {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<HomeworkTask>
  const title = typeof candidate.title === 'string' ? candidate.title.trim() : ''
  // An over-long title is cut, not rejected: dropping the task here would erase it from the file on the next save.
  if (!title) return null
  const id = typeof candidate.id === 'string' && candidate.id.trim()
    ? candidate.id.trim().slice(0, 80)
    : crypto.randomUUID()
  const now = new Date().toISOString()
  return {
    ...unknownFields(raw, TASK_FIELDS),
    id,
    title: title.slice(0, 240),
    notes: typeof candidate.notes === 'string' ? candidate.notes.slice(0, 4_000) : '',
    subject: typeof candidate.subject === 'string' ? candidate.subject.trim().slice(0, 80) : '',
    dueDate: isIsoDate(candidate.dueDate) ? candidate.dueDate : null,
    dueTime: isIsoTime(candidate.dueTime) ? candidate.dueTime : null,
    done: Boolean(candidate.done),
    kind: candidate.kind === 'appointment' ? 'appointment' : 'homework',
    priority: candidate.priority === 'high' ? 'high' : 'normal',
    ...(sanitizeLessonLink(candidate.lesson) ? { lesson: sanitizeLessonLink(candidate.lesson) } : {}),
    createdAt: typeof candidate.createdAt === 'string' && Date.parse(candidate.createdAt)
      ? candidate.createdAt
      : now,
    updatedAt: typeof candidate.updatedAt === 'string' && Date.parse(candidate.updatedAt)
      ? candidate.updatedAt
      : now,
  }
}

const sanitizePublishedIds = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const ids = value
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim().slice(0, 80))
    .slice(0, 2_000)
  return ids.length ? ids : undefined
}

const sanitizeTombstones = (value: unknown): HomeworkTombstone[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const byId = new Map<string, HomeworkTombstone>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const { id, deletedAt } = entry as Partial<HomeworkTombstone>
    if (typeof id !== 'string' || !id.trim() || typeof deletedAt !== 'string' || !Number.isFinite(Date.parse(deletedAt))) continue
    const key = id.trim().slice(0, 80)
    const known = byId.get(key)
    if (!known || Date.parse(deletedAt) > Date.parse(known.deletedAt)) byId.set(key, { id: key, deletedAt })
  }
  const list = [...byId.values()].slice(-500)
  return list.length ? list : undefined
}

export type HomeworkMarkdownLoad =
  | { ok: true, document: HomeworkDocument }
  | { ok: false }

/** No marker is a fresh list. A broken marker, or what a power cut leaves (zeros), stays on disk instead of becoming an empty list. */
export const loadHomeworkMarkdown = (markdown: string): HomeworkMarkdownLoad => {
  if (typeof markdown === 'string' && isZeroedText(markdown)) return { ok: false }
  if (typeof markdown !== 'string' || !markdown.includes(MARKER_START)) return { ok: true, document: emptyDocument() }
  const block = locateEmbeddedJsonComment(markdown, MARKER_START)
  if (!block) return { ok: false }
  const jsonText = markdown.slice(block.jsonStart, block.jsonEnd).trim()
  try {
    const parsed = JSON.parse(jsonText) as Partial<HomeworkDocument>
    const tasks = Array.isArray(parsed.tasks)
      ? parsed.tasks.map(sanitizeTask).filter((task): task is HomeworkTask => Boolean(task))
      : []
    const publishedIds = sanitizePublishedIds(parsed.publishedIds)
    const deletedTasks = sanitizeTombstones(parsed.deletedTasks)
    return { ok: true, document: { version: 1, tasks, ...(publishedIds ? { publishedIds } : {}), ...(deletedTasks ? { deletedTasks } : {}) } }
  } catch {
    return { ok: false }
  }
}

export const parseHomeworkMarkdown = (markdown: string): HomeworkDocument => {
  const loaded = loadHomeworkMarkdown(markdown)
  return loaded.ok ? loaded.document : emptyDocument()
}

/** `previous`: the file as it stands; what the user wrote around the list in it stays. */
export const serializeHomeworkMarkdown = (document: HomeworkDocument, previous?: string | null): string => {
  const publishedIds = sanitizePublishedIds(document.publishedIds)
  const deletedTasks = sanitizeTombstones(document.deletedTasks)
  const payload: HomeworkDocument = {
    version: 1,
    tasks: document.tasks.map((task) => sanitizeTask(task)).filter((task): task is HomeworkTask => Boolean(task)),
    ...(publishedIds ? { publishedIds } : {}),
    ...(deletedTasks ? { deletedTasks } : {}),
  }
  const json = stringifyForComment(payload)
  const text = [
    `# ${HOMEWORK_NOTE_TITLE}`,
    '',
    'Diese Notiz wird von der **Hausaufgaben-Ansicht** in FaNotes verwaltet.',
    'Trage Aufgaben und Termine dort ein – sie bleiben in deinem lokalen Vault.',
    '',
    `${MARKER_START}`,
    json,
    MARKER_END,
    '',
  ].join('\n')
  return keepTextAroundBlock(previous, text, MARKER_START)
}

export const createHomeworkTask = (input: {
  title: string
  notes?: string
  subject?: string
  dueDate?: string | null
  dueTime?: string | null
  kind?: HomeworkKind
  priority?: HomeworkPriority
  done?: boolean
  id?: string
}): HomeworkTask => {
  const now = new Date().toISOString()
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 80) : crypto.randomUUID(),
    title: input.title.trim().slice(0, 240),
    notes: (input.notes ?? '').slice(0, 4_000),
    subject: (input.subject ?? '').trim().slice(0, 80),
    dueDate: isIsoDate(input.dueDate) ? input.dueDate : null,
    dueTime: isIsoTime(input.dueTime) ? input.dueTime : null,
    done: Boolean(input.done),
    kind: input.kind === 'appointment' ? 'appointment' : 'homework',
    priority: input.priority === 'high' ? 'high' : 'normal',
    createdAt: now,
    updatedAt: now,
  }
}

const withPublishedIds = (document: HomeworkDocument, tasks: HomeworkTask[]): HomeworkDocument => ({
  version: 1,
  tasks,
  ...(document.publishedIds ? { publishedIds: document.publishedIds } : {}),
  ...(document.deletedTasks ? { deletedTasks: document.deletedTasks } : {}),
})

export const rememberPublishedHomeworkIds = (document: HomeworkDocument, ids: readonly string[]): HomeworkDocument => {
  const publishedIds = sanitizePublishedIds([...ids])
  return {
    version: 1,
    tasks: document.tasks,
    ...(publishedIds ? { publishedIds } : {}),
    // The published list knows the deletes now, but the file on another device may not: the marks stay.
    ...(document.deletedTasks?.length ? { deletedTasks: document.deletedTasks } : {}),
  }
}

export const addHomeworkTask = (document: HomeworkDocument, input: Parameters<typeof createHomeworkTask>[0]) => {
  const task = createHomeworkTask(input)
  return { document: withPublishedIds(document, [task, ...document.tasks]), task }
}

export const patchHomeworkTask = (
  document: HomeworkDocument,
  id: string,
  patch: HomeworkTaskPatch,
): HomeworkDocument | null => {
  const index = document.tasks.findIndex((task) => task.id === id)
  if (index < 0) return null
  const current = document.tasks[index]
  const next = sanitizeTask({
    ...current,
    ...patch,
    id: current.id,
    createdAt: current.createdAt,
    updatedAt: nowAfter(current.updatedAt),
  })
  if (!next) return null
  const tasks = document.tasks.slice()
  tasks[index] = next
  return withPublishedIds(document, tasks)
}

/** Appointments and homework share `done` — the API must be able to complete both. */
export const setHomeworkTaskDone = (document: HomeworkDocument, id: string, done: boolean) => (
  patchHomeworkTask(document, id, { done })
)

/** Now, or just after the latest of `times`: a change made last also wins when another device's clock is ahead. */
const nowAfter = (...times: Array<string | undefined>) => {
  const latest = Math.max(...times.map((time) => Date.parse(time ?? '')).filter(Number.isFinite), 0)
  return new Date(Math.max(Date.now(), latest + 1)).toISOString()
}

export const removeHomeworkTask = (document: HomeworkDocument, id: string): HomeworkDocument | null => {
  const removed = document.tasks.find((task) => task.id === id)
  if (!removed) return null
  const deletedTasks = sanitizeTombstones([...(document.deletedTasks ?? []), { id, deletedAt: nowAfter(removed.updatedAt) }])
  return {
    ...withPublishedIds(document, document.tasks.filter((task) => task.id !== id)),
    ...(deletedTasks ? { deletedTasks } : {}),
  }
}

const newerTimestamp = (left: string, right: string) => {
  const leftAt = Date.parse(left)
  const rightAt = Date.parse(right)
  if (!Number.isFinite(leftAt)) return false
  if (!Number.isFinite(rightAt)) return true
  return leftAt >= rightAt
}

export const mergeHomeworkFromRemote = (
  local: HomeworkDocument,
  remoteTasks: Array<Omit<HomeworkTask, 'lesson'> & { lesson?: HomeworkLessonLink | null }>,
): HomeworkDocument => {
  const published = new Set(sanitizePublishedIds(local.publishedIds) ?? [])
  const localById = new Map(local.tasks.map((task) => [task.id, task]))
  const remoteById = new Map(remoteTasks.map((task) => [task.id, task]))
  const tombstones = new Map((sanitizeTombstones(local.deletedTasks) ?? []).map((entry) => [entry.id, Date.parse(entry.deletedAt)]))
  const merged: HomeworkTask[] = []
  const seen = new Set<string>()
  const kept = new Set<string>()
  for (const remote of remoteTasks) {
    seen.add(remote.id)
    const deletedAt = tombstones.get(remote.id)
    if (deletedAt !== undefined) {
      const changedAt = Date.parse(remote.updatedAt)
      // Changed on the server after the local delete: keep it. Otherwise the delete wins until a publish confirms it.
      if (!(Number.isFinite(changedAt) && changedAt > deletedAt)) {
        continue
      }
      kept.add(remote.id)
    }
    const current = localById.get(remote.id)
    if (current && newerTimestamp(current.updatedAt, remote.updatedAt)) {
      merged.push(current)
      continue
    }
    // The newer server copy wins, its lesson link too (Kanti+ contract P2): a link it carries replaces the local one
    // and `lesson: null` clears it. Only a copy without the field (today's API list has none) keeps the local link.
    const { lesson: remoteLesson, ...remoteRest } = remote
    const lesson = remoteLesson !== undefined ? sanitizeLessonLink(remoteLesson) : current?.lesson
    merged.push(lesson ? { ...remoteRest, lesson } : remoteRest)
  }
  for (const localTask of local.tasks) {
    if (seen.has(localTask.id)) continue
    if (published.has(localTask.id) && !remoteById.has(localTask.id)) continue
    merged.push(localTask)
  }
  // The tombstones stay, also for tasks the server no longer lists: the file on another device may still hold them.
  const deletedTasks = sanitizeTombstones((local.deletedTasks ?? []).filter((entry) => !kept.has(entry.id)))
  const { deletedTasks: _handled, ...rest } = withPublishedIds(local, merged)
  return { ...rest, ...(deletedTasks ? { deletedTasks } : {}) }
}

export const taskInstant = (task: HomeworkTask) => {
  const at = Date.parse(task.updatedAt)
  return Number.isFinite(at) ? at : null
}

/**
 * File-sync merge of two versions of the task list (both sides changed).
 * Union of tasks by id; for a task on both sides the newer `updatedAt` wins,
 * a tie prefers `done`, then the remote one. A task missing on one side is
 * kept unless a tombstone (`deletedTasks`) newer than its last change says it
 * was deleted. `publishedIds` and the tombstones are united.
 *
 * `base`: the last common version, when it is known. It only gives back fields this version does not know: an older
 * app drops them when it saves, so they are taken from the other side, then from `base`. A value the winner has stays.
 */
export const mergeHomeworkDocuments = (local: HomeworkDocument, remote: HomeworkDocument, base: HomeworkDocument | null = null): HomeworkDocument => {
  const localById = new Map(local.tasks.map((task) => [task.id, task]))
  const baseById = new Map((base?.tasks ?? []).map((task) => [task.id, task]))
  const whole = (winner: HomeworkTask, other?: HomeworkTask): HomeworkTask => ({
    ...unknownFields(baseById.get(winner.id) ?? {}, TASK_FIELDS), ...unknownFields(other ?? {}, TASK_FIELDS), ...winner,
  })
  const seen = new Set<string>()
  const tasks: HomeworkTask[] = []
  for (const theirs of remote.tasks) {
    if (seen.has(theirs.id)) continue
    seen.add(theirs.id)
    const ours = localById.get(theirs.id)
    if (!ours) {
      tasks.push(whole(theirs))
      continue
    }
    const ourAt = taskInstant(ours)
    const theirAt = taskInstant(theirs)
    let pickLocal: boolean
    if (ourAt !== null && theirAt === null) pickLocal = true
    else if (ourAt === null && theirAt !== null) pickLocal = false
    else if (ourAt !== null && theirAt !== null && ourAt !== theirAt) pickLocal = ourAt > theirAt
    else pickLocal = ours.done && !theirs.done
    tasks.push(pickLocal ? whole(ours, theirs) : whole(theirs, ours))
  }
  for (const ours of local.tasks) {
    if (seen.has(ours.id)) continue
    seen.add(ours.id)
    tasks.push(whole(ours))
  }
  const publishedIds = sanitizePublishedIds([...(remote.publishedIds ?? []), ...(local.publishedIds ?? [])])
  const deletedTasks = sanitizeTombstones([...(remote.deletedTasks ?? []), ...(local.deletedTasks ?? [])])
  return {
    version: 1,
    tasks: deletedTasks ? tasks.filter((task) => {
      const stone = deletedTasks.find((entry) => entry.id === task.id)
      const changedAt = taskInstant(task)
      return !stone || (changedAt !== null && changedAt > Date.parse(stone.deletedAt))
    }) : tasks,
    ...(publishedIds ? { publishedIds: [...new Set(publishedIds)] } : {}),
    ...(deletedTasks ? { deletedTasks } : {}),
  }
}

const TASK_CONTENT = ['title', 'notes', 'subject', 'dueDate', 'dueTime', 'done', 'kind', 'priority', 'lesson'] as const
const sameField = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
const sameTask = (left: HomeworkTask, right: HomeworkTask) => TASK_CONTENT.every((field) => sameField(left[field], right[field]))

/** One task changed in the page and in the file: every field from the side that changed it, the newer side where both did. */
const mergeTaskEdit = (base: HomeworkTask, edited: HomeworkTask, disk: HomeworkTask): HomeworkTask => {
  const [first, second] = (taskInstant(edited) ?? 0) >= (taskInstant(disk) ?? 0) ? [edited, disk] : [disk, edited]
  const merged: Record<string, unknown> = { ...second, ...first }
  for (const field of TASK_CONTENT) {
    if (!sameField(first[field], base[field])) continue
    if (second[field] === undefined) delete merged[field]
    else merged[field] = second[field]
  }
  return merged as unknown as HomeworkTask
}

/**
 * The page's list `edited`, made from `base`, on top of what the file holds now (`disk`). Unlike the file sync, the
 * page knows its starting point: a task is only taken out when one side removed it and the other left it alone.
 */
export const mergeHomeworkEdit = (base: HomeworkDocument, edited: HomeworkDocument, disk: HomeworkDocument): HomeworkDocument => {
  const [before, theirs] = [new Map(base.tasks.map((task) => [task.id, task])), new Map(disk.tasks.map((task) => [task.id, task]))]
  const mine = new Set(edited.tasks.map((task) => task.id))
  const tasks: HomeworkTask[] = []
  for (const task of edited.tasks) {
    const [old, other] = [before.get(task.id), theirs.get(task.id)]
    if (other) tasks.push(old ? mergeTaskEdit(old, task, other) : task)
    else if (!old || !sameTask(old, task)) tasks.push(task)
  }
  for (const task of disk.tasks) {
    const old = before.get(task.id)
    if (!mine.has(task.id) && (!old || !sameTask(old, task))) tasks.push(task)
  }
  const kept = new Set(tasks.map((task) => task.id))
  const deletedTasks = sanitizeTombstones([...(disk.deletedTasks ?? []), ...(edited.deletedTasks ?? [])].filter((entry) => !kept.has(entry.id)))
  const publishedIds = disk.publishedIds ?? edited.publishedIds
  return { version: 1, tasks, ...(publishedIds ? { publishedIds } : {}), ...(deletedTasks ? { deletedTasks } : {}) }
}

/**
 * Back to `snapshot`, as an edit of its own: what comes back counts as changed now and what goes away as deleted now.
 * With the old times another device's version would win over the undo.
 */
export const undoHomeworkTo = (current: HomeworkDocument, snapshot: HomeworkDocument): HomeworkDocument => {
  const present = new Map(current.tasks.map((task) => [task.id, task]))
  const gone = new Map((current.deletedTasks ?? []).map((entry) => [entry.id, entry.deletedAt]))
  const back = new Set(snapshot.tasks.map((task) => task.id))
  const deletedTasks = sanitizeTombstones([
    ...(current.deletedTasks ?? []).filter((entry) => !back.has(entry.id)),
    ...current.tasks.filter((task) => !back.has(task.id)).map((task) => ({ id: task.id, deletedAt: nowAfter(task.updatedAt) })),
  ])
  return {
    version: 1,
    tasks: snapshot.tasks.map((task) => {
      const shown = present.get(task.id)
      return shown && sameTask(shown, task) ? shown : { ...task, updatedAt: nowAfter(task.updatedAt, shown?.updatedAt, gone.get(task.id)) }
    }),
    ...(current.publishedIds ? { publishedIds: current.publishedIds } : {}),
    ...(deletedTasks ? { deletedTasks } : {}),
  }
}

export const taskDueTimestamp = (task: HomeworkTask): number | null => {
  if (!isIsoDate(task.dueDate)) return null
  const [year, month, day] = task.dueDate.split('-').map(Number)
  const time = isIsoTime(task.dueTime) ? task.dueTime : '23:59'
  const [hours, minutes] = time.split(':').map(Number)
  const stamp = new Date(0)
  stamp.setFullYear(year, month - 1, day)
  stamp.setHours(hours, minutes, 0, 0)
  return stamp.getTime()
}

export type HomeworkBucket = 'overdue' | 'today' | 'upcoming' | 'undated' | 'done'

/**
 * Buckets follow the calendar day, including a 23-hour or 25-hour
 * daylight-saving day. A time of 23:30 stays on the day written on the task.
 */
export const classifyHomeworkTask = (task: HomeworkTask, now = new Date()): HomeworkBucket => {
  if (task.done) return 'done'
  if (!isIsoDate(task.dueDate)) return 'undated'
  const today = calendarDay(now)
  if (task.dueDate < today) return 'overdue'
  if (task.dueDate > today) return 'upcoming'
  return 'today'
}

export const sortHomeworkTasks = (tasks: HomeworkTask[]): HomeworkTask[] => (
  [...tasks].sort((left, right) => {
    if (left.done !== right.done) return left.done ? 1 : -1
    if (left.priority !== right.priority) return left.priority === 'high' ? -1 : 1
    const leftDue = taskDueTimestamp(left)
    const rightDue = taskDueTimestamp(right)
    if (leftDue === null && rightDue === null) return left.title.localeCompare(right.title, 'de')
    if (leftDue === null) return 1
    if (rightDue === null) return -1
    if (leftDue !== rightDue) return leftDue - rightDue
    return left.title.localeCompare(right.title, 'de')
  })
)
