import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFS, loadPrefs, savePrefs } from '../src/lib/prefs'
import { calendarForNewEvent } from '../src/vault/calendar'

const calendars = (...hidden: string[]) => ['personal', 'school', 'work'].map((id) => ({ id, visible: !hidden.includes(id) }))

describe('the calendar of a new event', () => {
  it('is the one used last while it is there and shown', () => {
    expect(calendarForNewEvent(calendars(), 'work')).toBe('work')
  })

  it('is else the first one shown', () => {
    expect(calendarForNewEvent(calendars('personal'), '')).toBe('school')
    expect(calendarForNewEvent(calendars('personal', 'work'), 'work')).toBe('school')
    expect(calendarForNewEvent(calendars(), 'deleted')).toBe('personal')
  })

  it('is the first one when all are hidden, and nothing when there is none', () => {
    expect(calendarForNewEvent(calendars('personal', 'school', 'work'), 'work')).toBe('personal')
    expect(calendarForNewEvent([], 'work')).toBeUndefined()
  })

  it('the one used last is kept with the browser settings', () => {
    let kept = ''
    const storage = { getItem: () => kept, setItem: (_: string, value: string) => { kept = value } }
    savePrefs({ ...DEFAULT_PREFS, lastCalendar: 'work' }, storage)
    expect(loadPrefs(storage).lastCalendar).toBe('work')
  })
})
