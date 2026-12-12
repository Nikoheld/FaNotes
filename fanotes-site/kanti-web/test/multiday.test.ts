import { describe, expect, it } from 'vitest'
import { allEntries, byDay, onEveryDay } from '../src/lib/agenda'
import type { AgendaEvent, Snapshot } from '../src/types'

const event = (id: string, start: string, end: string, text: string, eventType = 'event') =>
  ({ id, start, end, text, comment: '', room: '', teachers: [], courseId: '', courseName: text, status: '', eventType, color: '', timetableText: text }) as unknown as AgendaEvent
const entriesOf = (...events: AgendaEvent[]) => allEntries({ events, exams: [] } as unknown as Snapshot)

describe('appointments over several days', () => {
  it('are drawn on each day up to the last one, with one entry in the list', () => {
    const entries = entriesOf(event('trm1', '2026-12-07', '2026-12-09', 'Projektwoche'))
    expect(entries).toHaveLength(1)
    expect(entries[0].lastDay).toBe('2026-12-09')
    const days = onEveryDay(entries)
    expect(days.map((entry) => entry.day)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09'])
    expect(new Set(days.map((entry) => entry.key)).size).toBe(3)
    expect(days[2].firstDay).toBe('2026-12-07')
    expect(byDay(days).get('2026-12-10')).toBeUndefined()
  })

  it('leaves one-day, timed and open-ended appointments and lessons alone', () => {
    const entries = entriesOf(
      event('trm2', '2026-12-07', '2026-12-07', 'Sporttag'),
      event('trm3', '2026-12-07T18:00:00', '2026-12-07', 'Chorprobe'),
      event('trm4', '2026-12-07T18:00:00', '2026-12-08T01:00:00', 'Schulfest'),
      event('1_rv_-1', '2026-12-07T08:15:00', '2026-12-07T09:00:00', 'Sternkunde', 'lesson'),
    )
    expect(entries.some((entry) => entry.lastDay)).toBe(false)
    expect(onEveryDay(entries)).toBe(entries)
  })

  it('a wrong end date cannot fill the year', () => {
    expect(onEveryDay(entriesOf(event('trm5', '2026-08-01', '2027-07-31', 'Fehler')))).toHaveLength(61)
  })
})
