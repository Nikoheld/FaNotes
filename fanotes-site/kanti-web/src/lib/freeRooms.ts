// Free-room finder: which rooms of the Alte Kanti have no lesson in a time window.
// Input is the server's occupancy of all rooms (GET /timetables/rooms); nothing here talks to a network.
// Ported 1:1 from android/core/.../schulnetz/FreeRooms.kt and checked by the shared cases in
// android/core/src/test/resources/schulnetz/free-rooms-cases.json; keep both in step.
import { eventDate } from '@shared/schulnetz-logic'
import type { SchoolVacation, TeacherAbsenceDay } from '../types'

export interface OccupancyLesson { day: number; start: string; end: string; class: string; subject: string; teacher: string }
export interface OccupancyRoom { room: string; lessons: OccupancyLesson[] }
export interface RoomOccupancy { uploadedAt: string; semester: string; rooms: OccupancyRoom[] }

const CLOCK = /^\d{2}:\d{2}$/u
const ROOM_NAME = /^[A-Za-z0-9_.\- ]{1,24}$/u

/** The server's answer, kept only where it is well formed; null when it is not an object with rooms. */
export const readOccupancy = (value: unknown): RoomOccupancy | null => {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { rooms?: unknown }).rooms)) return null
  const raw = value as { uploadedAt?: unknown; semester?: unknown; rooms: unknown[] }
  const rooms: OccupancyRoom[] = []
  for (const item of raw.rooms) {
    const entry = item as { room?: unknown; lessons?: unknown } | null
    const room = typeof entry?.room === 'string' && ROOM_NAME.test(entry.room) ? entry.room : ''
    if (!room) continue
    const lessons = (Array.isArray(entry?.lessons) ? entry.lessons : []).flatMap((lesson: Record<string, unknown>) => {
      const day = Number(lesson?.day)
      const start = String(lesson?.start ?? '')
      if (!Number.isInteger(day) || day < 1 || day > 5 || !CLOCK.test(start)) return []
      return [{ day, start, end: String(lesson.end ?? ''), class: String(lesson.class ?? ''), subject: String(lesson.subject ?? ''), teacher: String(lesson.teacher ?? '') }]
    })
    rooms.push({ room, lessons })
  }
  return { uploadedAt: String(raw.uploadedAt ?? ''), semester: String(raw.semester ?? '').slice(0, 40), rooms }
}

// ---- Times ----

export const LESSON_MINUTES = 45
const DEFAULT_DAY_START = 7 * 60 + 45
const DEFAULT_DAY_END = 17 * 60 + 30

/** "HH:MM" -> minutes since midnight; null for anything else. */
export const clockMinutes = (text: string): number | null => {
  if (!CLOCK.test(text)) return null
  const hours = Number(text.slice(0, 2))
  const minutes = Number(text.slice(3))
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null
}
export const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

export interface LessonSlot { start: string; end: string }
const DEFAULT_SLOT_STARTS = ['07:45', '08:35', '09:30', '10:30', '11:25', '12:15', '13:05', '14:00', '14:55', '15:50', '16:45', '17:35']

/** A blank, unreadable or not-after-start end means one lesson. */
const lessonEnd = (start: number, end: string): number => {
  const parsed = clockMinutes(end)
  return parsed !== null && parsed > start ? parsed : start + LESSON_MINUTES
}

/** Every distinct start time of the week, each ending when its shortest lesson ends; the school's default slots without lessons. */
export const lessonSlots = (occupancy: RoomOccupancy): LessonSlot[] => {
  const shortest = new Map<number, number>()
  for (const room of occupancy.rooms) {
    for (const lesson of room.lessons) {
      const start = clockMinutes(lesson.start)
      if (start === null) continue
      const end = lessonEnd(start, lesson.end)
      shortest.set(start, Math.min(shortest.get(start) ?? end, end))
    }
  }
  if (!shortest.size) return DEFAULT_SLOT_STARTS.map((start) => ({ start, end: clockText((clockMinutes(start) as number) + LESSON_MINUTES) }))
  return [...shortest].sort((a, b) => a[0] - b[0]).map(([start, end]) => ({ start: clockText(start), end: clockText(end) }))
}

// ---- Room names: area, floor, type ----

export const AREA_NUMBERED = '#'
export const AREA_OTHER = '*'
export const ROOM_TYPES = ['classroom', 'sport', 'lab', 'music', 'art', 'computer'] as const
export type RoomType = typeof ROOM_TYPES[number]

/**
 * How a room name maps to an area (building) and a floor. The first matching rule wins. Real names look like
 * "N301" (area N, floor 3), "036" (numbered room, floor 0), "Wed_A" (area WED) and "Telli" (no area).
 */
const AREA_RULES: { pattern: RegExp; area: (m: RegExpExecArray) => string; floor: (m: RegExpExecArray) => number | null }[] = [
  { pattern: /^([A-Za-z]{1,6})[ _.-]?(\d)\d{0,3}$/u, area: (m) => m[1].toUpperCase(), floor: (m) => Number(m[2]) },
  { pattern: /^(\d)\d{1,3}$/u, area: () => AREA_NUMBERED, floor: (m) => Number(m[1]) },
  { pattern: /^([A-Za-z]{1,6})[_.-].+$/u, area: (m) => m[1].toUpperCase(), floor: () => null },
]

const TYPE_BY_NAME: [RoomType, RegExp][] = [
  ['sport', /halle|turn|telli|sport|gym|kraft|fitness/iu],
  ['lab', /labor|^lab|chem|phys|bio|prakt/iu],
  ['music', /musik|^mus|chor|orchester/iu],
  ['art', /bild|zeichn|kunst|atelier|werk/iu],
  ['computer', /info|^inf|computer|^pc/iu],
]

const TYPE_BY_SUBJECT: [RoomType, Set<string>][] = [
  ['sport', new Set(['sp', 'spf', 'sps', 'sport', 'sportunterricht'])],
  ['lab', new Set(['bio', 'biologie', 'ch', 'chem', 'chemie', 'phy', 'phys', 'physik', 'nw', 'pra', 'praktikum'])],
  ['music', new Set(['mu', 'musik', 'chor', 'orchester'])],
  ['art', new Set(['bg', 'bild', 'kunst', 'bildnerisches gestalten'])],
  ['computer', new Set(['inf', 'info', 'informatik'])],
]
const TYPE_MIN_LESSONS = 3
const TYPE_MIN_SHARE = 0.6

export interface RoomMeta { room: string; area: string; floor: number | null; type: RoomType }

const roomType = (week: OccupancyRoom): RoomType => {
  const byName = TYPE_BY_NAME.find(([, pattern]) => pattern.test(week.room))
  if (byName) return byName[0]
  const subjects = week.lessons.map((lesson) => lesson.subject.trim().toLowerCase()).filter(Boolean)
  if (subjects.length < TYPE_MIN_LESSONS) return 'classroom'
  for (const [type, names] of TYPE_BY_SUBJECT) {
    if (subjects.filter((subject) => names.has(subject)).length / subjects.length >= TYPE_MIN_SHARE) return type
  }
  return 'classroom'
}

export const roomMeta = (week: OccupancyRoom): RoomMeta => {
  for (const rule of AREA_RULES) {
    const match = rule.pattern.exec(week.room)
    if (match) return { room: week.room, area: rule.area(match), floor: rule.floor(match), type: roomType(week) }
  }
  return { room: week.room, area: AREA_OTHER, floor: null, type: roomType(week) }
}

export interface RoomFacets { areas: string[]; floors: number[]; types: RoomType[] }

/** What the filter offers: the areas, floors and types that exist in this occupancy. */
export const roomFacets = (occupancy: RoomOccupancy): RoomFacets => {
  const metas = occupancy.rooms.map(roomMeta)
  const rank = (area: string) => (area === AREA_OTHER ? 2 : area === AREA_NUMBERED ? 1 : 0)
  return {
    areas: [...new Set(metas.map((meta) => meta.area))].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0)),
    floors: [...new Set(metas.flatMap((meta) => (meta.floor === null ? [] : [meta.floor])))].sort((a, b) => a - b),
    types: ROOM_TYPES.filter((type) => metas.some((meta) => meta.type === type)),
  }
}

/** Digit runs compare as numbers, everything else case-insensitively ("A2" before "A10"). */
export const naturalCompare = (a: string, b: string): number => {
  const left = a.toLowerCase().match(/\d+|\D+/gu) || []
  const right = b.toLowerCase().match(/\d+|\D+/gu) || []
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const x = left[i]
    const y = right[i]
    let result: number
    if (/^\d/u.test(x) && /^\d/u.test(y)) {
      const l = x.replace(/^0+/u, '') || '0'
      const r = y.replace(/^0+/u, '') || '0'
      result = l.length !== r.length ? l.length - r.length : l < r ? -1 : l > r ? 1 : 0
    } else result = x < y ? -1 : x > y ? 1 : 0
    if (result !== 0) return result
  }
  return left.length - right.length
}

// ---- Query and result ----

export interface FreeLessonRef { start: string; end: string; subject: string; teacher: string; classes: string[] }

/**
 * A room in the answer. For a free room `from`/`until` are when it is free from and until (previous lesson end or start of
 * the school day, next lesson start or end of the school day) and `minutes` how long it stays free from the window start.
 * For a partial room they are the longest free gap inside the window.
 */
export interface FreeRoom {
  meta: RoomMeta
  from: string
  until: string
  minutes: number
  before: FreeLessonRef | null
  after: FreeLessonRef | null
  wholeDay: boolean
  /** The lesson that makes the room only probably free (its teacher is listed as absent); null for sure results. */
  guess: FreeLessonRef | null
}

export interface FreeRoomsResult { holiday: string | null; free: FreeRoom[]; partial: FreeRoom[]; likely: FreeRoom[] }

export interface FreeRoomsQuery {
  /** 1 = Monday ... 5 = Friday. */
  day: number
  /** Half-open window "HH:MM": a lesson ending at `from` or starting at `to` does not block it. */
  from: string
  to: string
  /** Shortest gap in minutes for the partial group; 0 turns it off. */
  minPartial?: number
  /** ISO date; enables the holiday and teacher-absence hints. */
  date?: string
  vacations?: SchoolVacation[]
  absences?: TeacherAbsenceDay | null
}

/** An empty set or text means "no restriction". Hidden rooms are never listed. */
export interface FreeRoomsFilter {
  areas?: string[]
  floors?: number[]
  types?: string[]
  minMinutes?: number
  search?: string
  favourites?: string[]
  onlyFavourites?: boolean
  hidden?: string[]
}

interface Block { start: number; end: number; subject: string; teacher: string; classes: string[]; absent: boolean }
const refOf = (block: Block): FreeLessonRef => ({ start: clockText(block.start), end: clockText(block.end), subject: block.subject, teacher: block.teacher, classes: block.classes })

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()
const SHORT_PART = /[A-ZÄÖÜ][a-zäöüéè]{1,3}/gu

/**
 * A guess, nothing more: the teacher short "MusAn" is taken as two name starts ("Mus", "An"); the short belongs to a
 * listed name when two of the name's words start with them. Several teachers ("A/B", "A,B") all have to be listed.
 */
export const teacherIsAbsent = (teacher: string, absentNames: string[]): boolean => {
  if (!teacher.trim() || !absentNames.length) return false
  const words = absentNames.map((name) => plain(name).split(/[^a-z]+/u).filter(Boolean))
  const shorts = teacher.split(/[/,]/u).map((part) => part.trim()).filter(Boolean)
  return shorts.length > 0 && shorts.every((short) => {
    const parts = (short.match(SHORT_PART) || []).map(plain)
    return parts.length === 2 && words.some((list) => list.some((a, i) => a.startsWith(parts[0]) && list.some((b, j) => j !== i && b.startsWith(parts[1]))))
  })
}

const blocksOf = (week: OccupancyRoom, day: number, absentNames: string[]): Block[] => {
  const groups = new Map<string, { start: number; end: number; subject: string; teacher: string; classes: Set<string> }>()
  for (const lesson of week.lessons) {
    if (lesson.day !== day) continue
    const start = clockMinutes(lesson.start)
    if (start === null) continue
    const end = lessonEnd(start, lesson.end)
    const key = [start, end, lesson.subject, lesson.teacher].join('\u0000')
    const group = groups.get(key) || { start, end, subject: lesson.subject, teacher: lesson.teacher, classes: new Set<string>() }
    if (lesson.class.trim()) group.classes.add(lesson.class)
    groups.set(key, group)
  }
  return [...groups.values()]
    .map((group) => ({ start: group.start, end: group.end, subject: group.subject, teacher: group.teacher, classes: [...group.classes].sort(), absent: teacherIsAbsent(group.teacher, absentNames) }))
    .sort((a, b) => a.start - b.start || a.end - b.end || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0))
}

const holidayOn = (date: string, vacations: SchoolVacation[]): string | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) return null
  const hit = vacations.find((vacation) => {
    const start = eventDate(vacation.start)
    const end = eventDate(vacation.end) || start
    return !!start && start <= date && date <= end
  })
  return hit ? hit.name || '-' : null
}

const matches = (meta: RoomMeta, filter: FreeRoomsFilter): boolean => {
  if (filter.hidden?.includes(meta.room)) return false
  if (filter.onlyFavourites && !filter.favourites?.includes(meta.room)) return false
  if (filter.areas?.length && !filter.areas.includes(meta.area)) return false
  if (filter.floors?.length && (meta.floor === null || !filter.floors.includes(meta.floor))) return false
  if (filter.types?.length && !filter.types.includes(meta.type)) return false
  const text = (filter.search || '').trim().toLowerCase()
  return !text || meta.room.toLowerCase().includes(text)
}

const freeRoom = (meta: RoomMeta, blocks: Block[], from: number, to: number, dayStart: number, dayEnd: number, guess: FreeLessonRef | null): FreeRoom => {
  const before = blocks.filter((block) => block.end <= from).reduce<Block | null>((best, block) => (!best || block.end > best.end ? block : best), null)
  const after = blocks.filter((block) => block.start >= to).reduce<Block | null>((best, block) => (!best || block.start < best.start ? block : best), null)
  const freeFrom = before ? before.end : Math.min(dayStart, from)
  const freeUntil = after ? after.start : Math.max(dayEnd, to)
  return { meta, from: clockText(freeFrom), until: clockText(freeUntil), minutes: freeUntil - from, before: before && refOf(before), after: after && refOf(after), wholeDay: blocks.length === 0, guess }
}

/** Rooms free for the whole window, rooms free for a while inside it, and rooms only probably free (see FreeRoom.guess). */
export const findFreeRooms = (occupancy: RoomOccupancy, query: FreeRoomsQuery, filter: FreeRoomsFilter = {}): FreeRoomsResult => {
  const empty: FreeRoomsResult = { holiday: null, free: [], partial: [], likely: [] }
  const from = clockMinutes(query.from)
  const to = clockMinutes(query.to)
  if (!(query.day >= 1 && query.day <= 5) || from === null || to === null || to < from) return empty
  const holiday = holidayOn(query.date || '', query.vacations || [])
  if (holiday !== null) return { ...empty, holiday }
  const minPartial = query.minPartial ?? 20
  // The start page lists today's absences only; a stamp of another day says nothing about this date.
  const absent = query.absences && query.absences.day === query.date ? [...query.absences.absent, ...query.absences.excursion] : []
  const perRoom = occupancy.rooms.map((week) => ({ meta: roomMeta(week), blocks: blocksOf(week, query.day, absent) }))
  const all = perRoom.flatMap((entry) => entry.blocks)
  const dayStart = all.length ? Math.min(...all.map((block) => block.start)) : DEFAULT_DAY_START
  const dayEnd = all.length ? Math.max(...all.map((block) => block.end)) : DEFAULT_DAY_END
  const free: FreeRoom[] = []
  const partial: FreeRoom[] = []
  const likely: FreeRoom[] = []
  for (const { meta, blocks } of perRoom) {
    if (!matches(meta, filter)) continue
    const overlapping = blocks.filter((block) => block.start < to && block.end > from)
    if (!overlapping.length) { free.push(freeRoom(meta, blocks, from, to, dayStart, dayEnd, null)); continue }
    const sure = overlapping.filter((block) => !block.absent)
    if (!sure.length) {
      // Every lesson in the window has an absent teacher: free if those lessons are cancelled.
      likely.push(freeRoom(meta, blocks.filter((block) => !block.absent), from, to, dayStart, dayEnd, refOf(overlapping[0])))
      continue
    }
    if (minPartial <= 0) continue
    let cursor = from
    let best: [number, number] | null = null
    for (const block of sure) {
      if (block.start - cursor >= minPartial && (!best || block.start - cursor > best[1] - best[0])) best = [cursor, block.start]
      cursor = Math.max(cursor, block.end)
    }
    if (to - cursor >= minPartial && (!best || to - cursor > best[1] - best[0])) best = [cursor, to]
    if (!best) continue
    const [gapFrom, gapUntil] = best
    const before = blocks.filter((block) => block.end <= gapFrom).reduce<Block | null>((top, block) => (!top || block.end > top.end ? block : top), null)
    const after = blocks.filter((block) => block.start >= gapUntil).reduce<Block | null>((top, block) => (!top || block.start < top.start ? block : top), null)
    partial.push({ meta, from: clockText(gapFrom), until: clockText(gapUntil), minutes: gapUntil - gapFrom, before: before && refOf(before), after: after && refOf(after), wholeDay: false, guess: null })
  }
  const minMinutes = filter.minMinutes || 0
  const order = (a: FreeRoom, b: FreeRoom) => b.minutes - a.minutes || naturalCompare(a.meta.room, b.meta.room)
  const keep = (rooms: FreeRoom[]) => rooms.filter((room) => room.minutes >= minMinutes).sort(order)
  return { holiday: null, free: keep(free), partial: keep(partial), likely: keep(likely) }
}

// ---- Windows: presets and slots ----

/** The window between two slot indices (inclusive, any order). */
export const slotWindow = (slots: LessonSlot[], first: number, last: number): [string, string] | null => {
  if (!slots.length) return null
  const clamp = (value: number) => Math.min(Math.max(value, 0), slots.length - 1)
  const a = clamp(first)
  const b = clamp(last)
  return [slots[Math.min(a, b)].start, slots[Math.max(a, b)].end]
}

/** Window of "Jetzt frei": one minute from now, so a room counts when no lesson is running now. */
export const nowWindow = (nowMinutes: number): [string, string] => [clockText(nowMinutes), clockText(Math.min(nowMinutes + 1, 24 * 60 - 1))]

/** The first slot that starts after `nowMinutes`, or null when school is over for the day. */
export const nextSlot = (slots: LessonSlot[], nowMinutes: number): LessonSlot | null => slots.find((slot) => (clockMinutes(slot.start) ?? 0) > nowMinutes) || null

/** "Heute Nachmittag": from 13:00 to the end of the last slot (at least 17:00). */
export const afternoonWindow = (slots: LessonSlot[]): [string, string] =>
  ['13:00', clockText(Math.max(...slots.map((slot) => clockMinutes(slot.end) ?? 0), 17 * 60))]

/** Weekday (1-5) shown first: today on a school day, otherwise Monday. `weekday` is JS-style ISO 1 = Monday ... 7 = Sunday. */
export const defaultFreeRoomsDay = (weekday: number): number => (weekday >= 1 && weekday <= 5 ? weekday : 1)
