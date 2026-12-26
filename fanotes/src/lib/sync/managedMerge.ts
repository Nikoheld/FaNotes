// The task list (Hausaufgaben) and the calendar (Kalender) are JSON inside a note. A line-by-line merge can break
// that JSON or melt two entries into one, so these notes are merged entry by entry, by id, and never by lines.
// Everything here either returns a text that reads back with exactly the expected entries, or null, and null means
// "keep both files" (the conflict copy). The rule is written down in docs/MANAGED_NOTES_MERGE.md; its cases are in
// scripts/fixtures/calendar-merge-cases.json, which the Kotlin tests read as well.
import {
  CALENDAR_FIELDS,
  CALENDAR_MARKER_START,
  CALENDAR_NOTE_TITLE,
  defaultCalendars,
  EVENT_FIELDS,
  loadCalendarMarkdown,
  serializeCalendarMarkdown,
  type CalendarDef,
  type CalendarDocument,
  type CalendarEvent,
} from '../calendarModel'
import { locateEmbeddedJsonComment, unknownFields } from '../embeddedJsonComment'
import {
  HOMEWORK_MARKER_START,
  HOMEWORK_NOTE_TITLE,
  loadHomeworkMarkdown,
  mergeHomeworkDocuments,
  taskInstant,
  TASK_FIELDS,
  serializeHomeworkMarkdown,
  type HomeworkDocument,
  type HomeworkTask,
} from '../homeworkStore'

export type ManagedKind = 'homework' | 'calendar'

const MARKERS: Record<ManagedKind, string> = { homework: HOMEWORK_MARKER_START, calendar: CALENDAR_MARKER_START }
const TITLES: Record<ManagedKind, string> = { homework: HOMEWORK_NOTE_TITLE, calendar: CALENDAR_NOTE_TITLE }
const MAX_EVENTS = 2_000
const MAX_CALENDARS = 24
const MAX_EXCEPTIONS = 400

/** Which managed list one of the texts holds, by its marker; null for an ordinary note. */
export const managedKindOf = (...texts: Array<string | null | undefined>): ManagedKind | null => {
  for (const kind of ['homework', 'calendar'] as const) if (texts.some((text) => text?.includes(MARKERS[kind]))) return kind
  return null
}

/** The managed list a file at this path is (either name of it, in the vault's main folder). */
export const managedKindOfPath = (path: string): ManagedKind | null => (
  /^Hausaufgaben\.(?:md|fanote)$/u.test(path) ? 'homework' : /^Kalender\.(?:md|fanote)$/u.test(path) ? 'calendar' : null
)

type Documents = { homework: HomeworkDocument; calendar: CalendarDocument }
/** The text before and after the block. */
type Around = { before: string; after: string }
type Side<K extends ManagedKind> = { document: Documents[K]; around: Around; empty: boolean }

const plainText = (text: string) => text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
const emptyOf = (kind: ManagedKind) => (kind === 'homework' ? { version: 1, tasks: [] } : { version: 1, calendars: [], events: [] }) as unknown

/** Every entry has its own id, and the reader keeps every one of them. */
const wholeList = (raw: unknown, read: readonly { id: string }[]) => {
  if (raw === undefined && !read.length) return true
  if (!Array.isArray(raw) || raw.length !== read.length) return false
  if (raw.some((entry) => typeof entry?.id !== 'string' || !entry.id.trim())) return false
  return new Set(read.map((entry) => entry.id)).size === read.length
}

/** One side as a document; null when it is damaged, holds an entry the reader would drop, or is another kind of note. */
const readSide = <K extends ManagedKind>(kind: K, source: string): Side<K> | null => {
  const text = plainText(source)
  if (!text.includes(MARKERS[kind])) {
    // Emptied, cut off or just created: no entries, and never a sign that they were deleted.
    if (text.trim() && text.trim() !== `# ${TITLES[kind]}`) return null
    return { document: emptyOf(kind) as Documents[K], around: { before: '', after: '' }, empty: true }
  }
  const block = locateEmbeddedJsonComment(text, MARKERS[kind])
  if (!block || text.indexOf(MARKERS[kind], block.end) >= 0) return null
  let raw: Record<string, unknown>
  try { raw = JSON.parse(text.slice(block.jsonStart, block.jsonEnd)) as Record<string, unknown> } catch { return null }
  const around = { before: text.slice(0, block.start), after: text.slice(block.end) }
  if (kind === 'homework') {
    const loaded = loadHomeworkMarkdown(text)
    if (!loaded.ok || !wholeList(raw.tasks, loaded.document.tasks)) return null
    return { document: loaded.document as Documents[K], around, empty: false }
  }
  const loaded = loadCalendarMarkdown(text)
  if (!loaded.ok || !wholeList(raw.events, loaded.document.events)) return null
  // A file without calendars reads as the standard ones: nothing is dropped then.
  if (Array.isArray(raw.calendars) && raw.calendars.length && !wholeList(raw.calendars, loaded.document.calendars)) return null
  return { document: loaded.document as Documents[K], around, empty: false }
}

const same = (left: unknown, right: unknown) => stable(left) === stable(right)
const stable = (value: unknown): string => {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).filter((key) => record[key] !== undefined && record[key] !== null).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`
}

const byId = <T extends { id: string }>(list: readonly T[]) => new Map(list.map((entry) => [entry.id, entry]))

const EVENT_GROUPS: ReadonlyArray<ReadonlyArray<keyof CalendarEvent>> = [
  ['title'], ['calendarId'], ['location'], ['notes'], ['notePath'],
  ['start', 'end', 'allDay', 'recurrence', 'recurrenceInterval', 'recurrenceDays', 'recurrenceMonthDays', 'recurrenceNthWeekdays', 'recurrenceUntil'],
]

type Entry = CalendarEvent | CalendarDef
const known = <T extends Entry>(entry: T | undefined, fields: ReadonlySet<string>) => (
  entry === undefined ? undefined : Object.fromEntries(Object.entries(entry).filter(([key]) => fields.has(key)))
)

/**
 * Fields only a newer app knows, one by one. An older app drops them when it saves, so a side without one has not
 * changed it. Changed differently on both sides: the remote value.
 */
const mergeUnknown = (base: Entry | undefined, local: Entry | undefined, remote: Entry | undefined, fields: ReadonlySet<string>): Record<string, unknown> => {
  const [b, l, r] = [base, local, remote].map((entry) => (entry ? unknownFields(entry, fields) : {}))
  const merged: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(r), ...Object.keys(l), ...Object.keys(b)])) {
    // `null` is a value too.
    const [mine, theirs] = [key in l ? l[key] : b[key], key in r ? r[key] : b[key]]
    merged[key] = theirs === undefined || (key in b && same(theirs, b[key])) ? mine : theirs
  }
  return merged
}

/** `entry`, one of two versions that are both kept, with the unknown fields it lacks: from the other one, then from `base`. */
const whole = <T extends Entry>(entry: T, other: T, base: T | undefined, fields: ReadonlySet<string>): T => ({
  ...unknownFields(base ?? {}, fields), ...unknownFields(other, fields), ...entry,
})

/** The three-way rule for one id: the entry to keep, null (deleted), or undefined (its known fields changed on both sides). */
const settle = <T extends Entry>(base: T | undefined, local: T | undefined, remote: T | undefined, fields: ReadonlySet<string>): T | null | undefined => {
  const [b, l, r] = [known(base, fields), known(local, fields), known(remote, fields)]
  const kept = local ?? remote
  if (kept === undefined) return null
  if (local === undefined || remote === undefined) {
    const untouched = base !== undefined && same(b, l ?? r) && same(mergeUnknown(base, kept, undefined, fields), unknownFields(base, fields))
    return untouched ? null : { ...(known(kept, fields) as T), ...mergeUnknown(base, local, remote, fields) }
  }
  const winner = same(l, r) || same(l, b) ? remote : same(r, b) ? local : undefined
  return winner && { ...(known(winner, fields) as T), ...mergeUnknown(base, local, remote, fields) }
}

/** An event both sides changed. `clash`: one group was changed differently, and `event` holds the remote value there. */
const mergeEvent = (base: CalendarEvent | undefined, local: CalendarEvent, remote: CalendarEvent): { event: CalendarEvent; clash: boolean } => {
  const event: Record<string, unknown> = { ...known(remote, EVENT_FIELDS), ...mergeUnknown(base, local, remote, EVENT_FIELDS) }
  let clash = false
  for (const group of EVENT_GROUPS) {
    const part = (entry: CalendarEvent | undefined) => group.map((field) => entry?.[field] ?? null)
    if (same(part(local), part(remote)) || (base && same(part(local), part(base)))) continue
    if (!base || !same(part(remote), part(base))) { clash = true; continue }
    for (const field of group) {
      if (local[field] === undefined) delete event[field]
      else event[field] = local[field]
    }
  }
  const before = new Set(base?.exceptionDates ?? [])
  const [mine, theirs] = [new Set(local.exceptionDates), new Set(remote.exceptionDates)]
  event.exceptionDates = [...new Set([...mine, ...theirs])].filter((day) => !before.has(day) || (mine.has(day) && theirs.has(day))).sort()
  return { event: event as unknown as CalendarEvent, clash }
}

/** An exam both devices imported on their own (the same id everywhere): one entry with both notes. */
const oneExam = (event: CalendarEvent, local: string, remote: string): CalendarEvent => ({
  ...event,
  notes: remote.includes(local) ? remote : local.includes(remote) ? local : `${remote}\n${local}`,
})

/** Both calendars as one, or null when that cannot be decided. Without `base` nothing counts as deleted. */
export const mergeCalendarDocuments = (base: CalendarDocument | null, local: CalendarDocument, remote: CalendarDocument): CalendarDocument | null => {
  const [eventsB, eventsL, eventsR] = [byId(base?.events ?? []), byId(local.events), byId(remote.events)]
  const taken = new Set([...eventsB.keys(), ...eventsL.keys(), ...eventsR.keys()])
  const events: CalendarEvent[] = []
  for (const id of new Set([...eventsR.keys(), ...eventsL.keys()])) {
    const [b, l, r] = [eventsB.get(id), eventsL.get(id), eventsR.get(id)]
    const settled = settle(b, l, r, EVENT_FIELDS)
    if (settled === null) continue
    if (settled) { events.push(settled); continue }
    const { event, clash } = mergeEvent(b, l!, r!)
    // Events made from tasks follow the task list, which is merged on its own: no second one.
    if (!clash || id.startsWith('hw:')) { events.push(event); continue }
    if (!b && id.startsWith('schulnetz-')) { events.push(oneExam(event, l!.notes, r!.notes)); continue }
    let number = 2
    while (taken.has(`${id.slice(0, 70)}-${number}`)) number += 1
    const copyId = `${id.slice(0, 70)}-${number}`
    taken.add(copyId)
    events.push(whole(r!, l!, b, EVENT_FIELDS), { ...whole(l!, r!, b, EVENT_FIELDS), id: copyId })
  }
  const [calendarsB, calendarsL, calendarsR] = [byId(base?.calendars ?? []), byId(local.calendars), byId(remote.calendars)]
  const used = new Set(events.map((event) => event.calendarId))
  const calendars: CalendarDef[] = []
  for (const id of new Set([...calendarsR.keys(), ...calendarsL.keys(), ...calendarsB.keys()])) {
    const [b, l, r] = [calendarsB.get(id), calendarsL.get(id), calendarsR.get(id)]
    const settled = settle(b, l, r, CALENDAR_FIELDS)
    if (settled === null) {
      if (used.has(id)) calendars.push((r ?? l ?? b)!)
      continue
    }
    if (settled) { calendars.push(settled); continue }
    const pick = <F extends keyof CalendarDef>(field: F) => (b && r![field] === b[field] ? l![field] : r![field])
    if (l!.name !== r!.name && (!b || (l!.name !== b.name && r!.name !== b.name))) return null
    calendars.push({ ...mergeUnknown(b, l, r, CALENDAR_FIELDS), id, name: pick('name'), color: pick('color'), visible: pick('visible') })
  }
  if (events.length > MAX_EVENTS || calendars.length > MAX_CALENDARS || events.some((event) => event.exceptionDates.length > MAX_EXCEPTIONS)) return null
  return { version: 1, calendars, events }
}

/**
 * The text around the block, three-way; null when both sides changed it differently. An older app writes its fixed
 * heading over whatever stood there. That is no edit, so it is looked at before `base`: the other side's text stays,
 * also when it is the same as in `base`.
 */
const mergeAround = (standard: Around, base: Around | undefined, local: Around, remote: Around): Around | null => {
  if (same(local, remote) || same(local, standard)) return remote
  if (same(remote, standard)) return local
  if (same(local, base)) return remote
  return same(remote, base) ? local : null
}

/**
 * The list when one side is still the common version `before`: the side that changed says alone which entries there are, in
 * which order and with which marks. An entry it no longer has was deleted, also without a mark (2026.12.2-beta.5 and older
 * set none). Only what an older app cannot keep comes back from `before`: fields it does not know and the text around.
 */
const restoreDropped = <D extends Documents[ManagedKind]>(changed: D, before: D): D => {
  const fill = <T extends { id: string }>(entries: readonly T[], old: readonly T[], fields: ReadonlySet<string>): T[] => {
    const known = byId(old)
    return entries.map((entry) => ({ ...unknownFields(known.get(entry.id) ?? {}, fields), ...entry }))
  }
  if ('tasks' in changed) return { ...changed, tasks: fill(changed.tasks, (before as HomeworkDocument).tasks, TASK_FIELDS) }
  const old = before as CalendarDocument
  return { ...changed, calendars: fill(changed.calendars, old.calendars, CALENDAR_FIELDS), events: fill(changed.events, old.events, EVENT_FIELDS) }
}

/**
 * Two versions of a managed note as one text. `base`: the last common version (null: not known, then nothing counts
 * as deleted). One side is `base` itself: the other one with what an older app dropped (restoreDropped). Returns `remote`
 * itself when it holds everything, and null when the merge is not certain.
 */
export const mergeManagedText = (kind: ManagedKind, base: string | null, local: string, remote: string): string | null => {
  if (local === remote) return remote
  const [l, r] = [readSide(kind, local), readSide(kind, remote)]
  if (!l || !r) return null
  if (l.empty) return remote
  if (r.empty) return local
  const stored = base === null ? null : readSide(kind, base)
  const b = stored?.empty ? null : stored
  const write = (document: Documents[ManagedKind]) => (kind === 'homework' ? serializeHomeworkMarkdown(document as HomeworkDocument) : serializeCalendarMarkdown(document as CalendarDocument))
  const oneSided = b !== null && (local === base || remote === base)
  const merged = oneSided
    ? restoreDropped((local === base ? r : l).document as Documents[ManagedKind], b.document as Documents[ManagedKind])
    : kind === 'homework'
    ? mergeHomeworkDocuments(l.document as HomeworkDocument, r.document as HomeworkDocument, b?.document as HomeworkDocument ?? null)
    : mergeCalendarDocuments(b?.document as CalendarDocument ?? null, l.document as CalendarDocument, r.document as CalendarDocument)
  if (!merged) return null
  const standardText = write(merged)
  const block = locateEmbeddedJsonComment(standardText, MARKERS[kind])
  if (!block) return null
  const around = mergeAround({ before: standardText.slice(0, block.start), after: standardText.slice(block.end) }, b?.around, l.around, r.around)
  if (!around) return null
  const text = around.before + standardText.slice(block.start, block.end) + around.after
  // Nothing is written that does not read back as exactly this merge.
  const check = readSide(kind, text)
  if (!check || !same(check.document, merged)) return null
  if (kind === 'homework' && !oneSided) {
    const gone = byId((merged as HomeworkDocument).deletedTasks ?? [])
    const kept = byId((merged as HomeworkDocument).tasks)
    for (const side of [l, r]) for (const task of (side.document as HomeworkDocument).tasks) if (!kept.has(task.id) && !gone.has(task.id)) return null
  }
  return same(check.document, r.document) && same(check.around, r.around) ? remote : text
}

/**
 * Events the app makes by itself with a fixed id: due homework (homeworkCalendar.ts) and exams taken over from the school. They
 * come back in a really new calendar. In the task list every id is an entry of the user's.
 */
const GENERATED_EVENT = /^(?:hw:|schulnetz-)/u

/**
 * Whether the user's trash or rename left `local` as a list written anew, or as the old one put back: it is new when it holds
 * none of the entries of `base`, the common version (docs/MANAGED_NOTES_MERGE.md, "A new list in place of a long one"). Calendars
 * are no entries. Without a common version it is taken for new, which deletes nothing. Null: `local` cannot be read.
 */
export const isWrittenAnew = (kind: ManagedKind, base: string | null, local: string): boolean | null => {
  const ids = (source: string) => {
    const document = readSide(kind, source)?.document
    if (!document) return null
    return 'tasks' in document ? document.tasks.map((task) => task.id) : document.events.map((event) => event.id).filter((id) => !GENERATED_EVENT.test(id))
  }
  const mine = ids(local)
  if (!mine) return null
  const common = new Set(base === null ? [] : ids(base))
  return !mine.some((id) => common.has(id))
}

/**
 * `fresh`, a list written anew, without the calendars every new list starts with. They are no edit: one `current` has under
 * the same id, perhaps renamed by the user, stays as it is there, and one the user deleted comes back only for an event in it.
 */
export const withoutStandardCalendars = (kind: ManagedKind, fresh: string, current: string): string => {
  if (kind !== 'calendar') return fresh
  const [mine, theirs] = [readSide(kind, fresh), readSide(kind, current)]
  if (!mine || !theirs || mine.empty || theirs.empty) return fresh
  const [standard, held] = [byId(defaultCalendars()), byId(theirs.document.calendars)]
  const used = new Set(mine.document.events.map((event) => event.calendarId))
  const left = mine.document.calendars.flatMap((calendar) => {
    if (!same(calendar, standard.get(calendar.id))) return [calendar]
    return held.get(calendar.id) ?? (used.has(calendar.id) ? [calendar] : [])
  })
  // A list without calendars would read as the standard ones.
  const calendars = left.length ? left : theirs.document.calendars
  if (same(calendars, mine.document.calendars)) return fresh
  const text = serializeCalendarMarkdown({ ...mine.document, calendars })
  const block = locateEmbeddedJsonComment(text, MARKERS[kind])
  return block ? mine.around.before + text.slice(block.start, block.end) + mine.around.after : fresh
}

/** Whether the task has a time of its own in the file: the reader puts the present one where it is missing. */
const timed = (source: string, id: string): boolean => {
  const text = plainText(source)
  const block = locateEmbeddedJsonComment(text, MARKERS.homework)
  const raw = block && JSON.parse(text.slice(block.jsonStart, block.jsonEnd)) as HomeworkDocument
  return Boolean(Date.parse(raw?.tasks.find((task) => task.id.trim() === id)?.updatedAt ?? ''))
}

/** A task both lists have with different content, and no time says which one is later: a merge would drop one of them. */
export const hasUndecidedTask = (kind: ManagedKind, local: string, remote: string): boolean => {
  if (kind !== 'homework') return false
  const [mine, theirs] = [readSide(kind, local), readSide(kind, remote)]
  const others = byId(theirs?.document.tasks ?? [])
  const content = (task: HomeworkTask) => ({ ...Object.fromEntries(Object.entries(task).filter(([key]) => TASK_FIELDS.has(key))), createdAt: '', updatedAt: '' })
  return (mine?.document.tasks ?? []).some((task) => {
    const other = others.get(task.id)
    if (!other || same(content(task), content(other))) return false
    return !timed(local, task.id) || !timed(remote, task.id) || taskInstant(task) === taskInstant(other)
  })
}
