import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { demoOccupancy } from '../src/lib/demo'
import { STRINGS } from '../src/lib/i18n'
import {
  afternoonWindow, defaultFreeRoomsDay, findFreeRooms, lessonSlots, naturalCompare, nextSlot, nowWindow, readOccupancy,
  roomFacets, roomMeta, slotWindow, teacherIsAbsent, type FreeLessonRef, type FreeRoom, type RoomOccupancy,
} from '../src/lib/freeRooms'

// The same cases run in android/core/.../FreeRoomsTest.kt, so app and web list the same rooms.
const shared = JSON.parse(readFileSync(resolve(__dirname, '../../../android/core/src/test/resources/schulnetz/free-rooms-cases.json'), 'utf8'))
const occupancy = readOccupancy(shared.occupancy) as RoomOccupancy

const ref = (l: FreeLessonRef | null) => (l ? `${l.subject}@${l.start}-${l.end}` : '-')
const line = (r: FreeRoom) => [r.meta.room, r.from, r.until, r.minutes, ref(r.before), ref(r.after), r.wholeDay ? 'day' : '', r.guess ? ref(r.guess) : ''].join('|')

describe('free rooms: shared cases', () => {
  it('has enough cases', () => expect(shared.cases.length).toBeGreaterThanOrEqual(20))
  for (const item of shared.cases) {
    it(item.name, () => {
      const result = findFreeRooms(occupancy, item.query, item.filter || {})
      expect(result.holiday).toEqual(item.expect.holiday)
      expect(result.free.map(line)).toEqual(item.expect.free)
      expect(result.partial.map(line)).toEqual(item.expect.partial)
      expect(result.likely.map(line)).toEqual(item.expect.likely)
    })
  }
  it('derives area, floor and type like the app', () => {
    expect(occupancy.rooms.map((room) => roomMeta(room)).map((m) => `${m.room}|${m.area}|${m.floor ?? ''}|${m.type}`)).toEqual(shared.meta)
    expect(lessonSlots(occupancy).map((s) => `${s.start}-${s.end}`)).toEqual(shared.slots)
    const facets = roomFacets(occupancy)
    expect(facets.areas).toEqual(['A', 'N', 'WED', '#', '*'])
    expect(facets.floors).toEqual([0, 1, 2, 3])
    expect(facets.types).toEqual(['classroom', 'sport', 'lab', 'music', 'art'])
  })
})

describe('free rooms: windows and parsing', () => {
  const slots = lessonSlots(occupancy)
  it('builds windows from slots, now and the afternoon', () => {
    expect(slotWindow(slots, 2, 2)).toEqual(['09:30', '10:15'])
    expect(slotWindow(slots, 2, 1)).toEqual(['08:35', '10:15'])
    expect(slotWindow([], 0, 0)).toBeNull()
    expect(nowWindow(600)).toEqual(['10:00', '10:01'])
    expect(nextSlot(slots, 9 * 60 + 10)?.start).toBe('09:30')
    expect(nextSlot(slots, 15 * 60)).toBeNull()
    expect(afternoonWindow(slots)).toEqual(['13:00', '17:00'])
    expect(lessonSlots({ uploadedAt: '', semester: '', rooms: [] })).toHaveLength(12)
  })
  it('picks Monday on weekends', () => {
    expect([1, 3, 5, 6, 7].map(defaultFreeRoomsDay)).toEqual([1, 3, 5, 1, 1])
  })
  it('lists rooms without a running lesson now', () => {
    const rooms = findFreeRooms(occupancy, { day: 1, from: '09:00', to: '09:01' }).free.map((r) => r.meta.room)
    expect(rooms).not.toContain('N302')
    expect(rooms).toContain('N301')
  })
  it('drops bad parts of the server answer', () => {
    expect(readOccupancy('nope')).toBeNull()
    expect(readOccupancy({})).toBeNull()
    const parsed = readOccupancy({ semester: 'S', rooms: [{ room: '../x', lessons: [] }, { room: 'B1', lessons: [{ day: 9, start: '07:45' }, { day: 1, start: '7:45' }, { day: 2, start: '07:45', end: '', class: 'G26A', subject: 'deu', teacher: 'X' }] }] })
    expect(parsed?.rooms.map((r) => r.room)).toEqual(['B1'])
    expect(parsed?.rooms[0].lessons).toHaveLength(1)
  })
  it('sorts names naturally and guesses absent teachers carefully', () => {
    expect(['A10', 'a2', '036', 'Telli'].sort(naturalCompare)).toEqual(['036', 'a2', 'A10', 'Telli'])
    expect(teacherIsAbsent('MusAn', ['Muster Anna'])).toBe(true)
    expect(teacherIsAbsent('MusAn', ['Anna Muster'])).toBe(true)
    expect(teacherIsAbsent('MüsAn/MusAn', ['Muster Anna', 'Müster Anne'])).toBe(true)
    expect(teacherIsAbsent('MusAn', ['Muster Peter'])).toBe(false)
    expect(teacherIsAbsent('MusAn/TstBb', ['Muster Anna'])).toBe(false)
    expect(teacherIsAbsent('', ['Muster Anna'])).toBe(false)
    expect(teacherIsAbsent('MusAn', [])).toBe(false)
  })
})

describe('free rooms: demo and strings', () => {
  it('has demo occupancy with meaningful, mixed results', () => {
    const demo = readOccupancy(demoOccupancy()) as RoomOccupancy
    expect(demo.rooms.length).toBeGreaterThanOrEqual(8)
    const result = findFreeRooms(demo, { day: 2, from: '09:30', to: '10:15' })
    expect(result.free.length).toBeGreaterThan(0)
    expect(result.free.length).toBeLessThan(demo.rooms.length)
    const afternoon = findFreeRooms(demo, { day: 3, from: '13:00', to: '17:00' })
    expect(afternoon.free.length + afternoon.partial.length).toBeGreaterThan(0)
    expect(roomFacets(demo).types).toContain('sport')
  })
  it('has every free-room string in German and English', () => {
    const keys = (language: 'de' | 'en') => Object.keys(STRINGS[language]).filter((key) => key.startsWith('free')).sort()
    expect(keys('de')).toEqual(keys('en'))
    expect(keys('de').length).toBeGreaterThan(30)
    expect(STRINGS.de.freeDayNames).toHaveLength(5)
    expect(Object.keys(STRINGS.de.freeTypes)).toEqual(Object.keys(STRINGS.en.freeTypes))
  })
})
