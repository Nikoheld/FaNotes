// Pendelstrecken: delay classes, relevant route, polling rules, editor validation, stop autocomplete and rendering.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { shortcutFor, VIEWS } from '../src/lib/shortcuts'
import { createApi } from '../src/lib/api'
import {
  assignPin, boardFocus, browseRequest, cleanPins, chipColors, connectionsQuery, defaultPickTime, isoWeekday, nextDateForWeekday, pickerPage, pinFromTrip, pinModeOf, readRoute, removePinDay, routeVias, zurichAt,
  clockOf, createStopSearcher, delayClass, durationLabel, emptyRoute, focusDue, isoZurich, lessonChange, mergeTrips, moveRoute,
  newRouteId, nextTrip, nextTrips, knownMode, normalizeRoute, pollDue, relevantRoute, upsertRoute, validateRoute, createSaveGate, MAX_ROUTES, emptySchedule, transferRequired, transferShown,
} from '../src/lib/commute'
import { demoCommute, demoConnections, demoFindTrip } from '../src/lib/demo-commute'
import { STRINGS } from '../src/lib/i18n'
import { NextSections, BoardBody, PinnedFocus, DelayBadge, LessonChangeBanner, LineChip, TripCard } from '../src/components/commute'
import { KantiProvider } from '../src/state'
import { Today } from '../src/views/Today'
import { Commute } from '../src/views/Commute'
import type { CommuteRoute, Pin, RouteBoard, Stop, Trip } from '../src/types'

const NOW = Date.parse('2026-11-12T06:00:00+01:00')
const demo = demoCommute(NOW)
const [school, home] = demo.routes
const schoolBoard = demo.boards[school.id]
const homeBoard = demo.boards[home.id]
const de = STRINGS.de
const en = STRINGS.en

const validRoute = (): CommuteRoute => ({
  ...emptyRoute('0123456789ab'),
  from: { id: 'a', name: 'Testdorf', type: 'train' },
  to: { id: 'b', name: 'Schulstadt', type: 'train' },
})

afterEach(() => { vi.useRealTimers() })

describe('delay classes and formatting', () => {
  it('splits on time, +1-2, +3-5, over 5 and cancelled', () => {
    expect(delayClass(0)).toBe('ok')
    expect(delayClass(null)).toBe('ok')
    expect(delayClass(-1)).toBe('ok')
    expect(delayClass(1)).toBe('minor')
    expect(delayClass(2)).toBe('moderate')
    expect(delayClass(4)).toBe('moderate')
    expect(delayClass(5)).toBe('major')
    expect(delayClass(6)).toBe('major')
    expect(delayClass(0, true)).toBe('cancelled')
  })
  it('formats clocks, durations and zurich ISO times', () => {
    expect(clockOf('2026-11-13T07:05:00+01:00')).toBe('07:05')
    expect(clockOf('')).toBe('')
    // Server stamps are UTC: "Stand" shows Swiss time (winter +1 h, summer +2 h).
    expect(clockOf('2026-11-12T05:44:10.123Z')).toBe('06:44')
    expect(clockOf('2026-07-01T05:44:00Z')).toBe('07:44')
    expect(clockOf('2026-07-01T07:44:00+02:00')).toBe('07:44')
    expect(durationLabel(65)).toBe('1 h 05 min')
    expect(durationLabel(42)).toBe('42 min')
    expect(isoZurich(Date.parse('2026-11-12T05:00:00Z'))).toBe('2026-11-12T06:00:00+01:00')
    expect(isoZurich(Date.parse('2026-07-12T05:00:00Z'))).toBe('2026-07-12T07:00:00+02:00')
    expect(chipColors({ bgColor: 'd81e1e', fgColor: 'fff' })).toEqual({ background: '#d81e1e', color: '#fff' })
    expect(chipColors({ bgColor: '', fgColor: 'zz' })).toEqual({})
  })
  it('makes 12 hex characters of route id', () => {
    expect(newRouteId()).toMatch(/^[0-9a-f]{12}$/u)
    expect(newRouteId()).not.toBe(newRouteId())
  })
})

describe('relevant route, polling and browsing', () => {
  const input = { routes: demo.routes, boards: demo.boards, now: NOW }
  it('picks the first-lesson route in the morning and the last-lesson route in the afternoon', () => {
    expect(relevantRoute({ ...input, clockMinutes: 6 * 60 })?.id).toBe(school.id)
    expect(relevantRoute({ ...input, clockMinutes: 14 * 60 })?.id).toBe(home.id)
  })
  it('falls back to the soonest target and to the first route without boards', () => {
    const times = (route: CommuteRoute): CommuteRoute => ({ ...route, schedule: { ...route.schedule, mode: 'times' } })
    const boards = { [school.id]: { ...schoolBoard, target: { ...schoolBoard.target, kind: 'time' as const, at: isoZurich(NOW + 3_600_000) } }, [home.id]: { ...homeBoard, target: { ...homeBoard.target, kind: 'time' as const, at: isoZurich(NOW + 600_000) } } }
    expect(relevantRoute({ routes: demo.routes.map(times), boards, now: NOW, clockMinutes: 6 * 60 })?.id).toBe(home.id)
    expect(relevantRoute({ routes: demo.routes, boards: {}, now: NOW, clockMinutes: 6 * 60 })?.id).toBe(school.id)
    expect(relevantRoute({ routes: [], boards: {}, now: NOW, clockMinutes: 0 })).toBeNull()
  })
  it('shows the next usable trip, skipping a cancelled one', () => {
    expect(nextTrip(homeBoard, NOW)?.id).toBe(homeBoard.trips[1].id)
    expect(nextTrip(undefined, NOW)).toBeNull()
  })
  it('polls only while visible and a trip leaves within 30 minutes, never faster than 30 s', () => {
    const base = { boards: demo.boards, now: NOW, loading: false }
    const soon = Date.parse(schoolBoard.trips[0].departure)
    const near = { ...base, boards: { x: { ...schoolBoard, trips: [{ ...schoolBoard.trips[0], departure: isoZurich(NOW + 10 * 60_000) }] } } }
    expect(soon - NOW).toBeGreaterThan(0)
    expect(pollDue({ ...near, visible: true, lastAt: NOW - 61_000 })).toBe(true)
    expect(pollDue({ ...near, visible: false, lastAt: NOW - 61_000 })).toBe(false)
    expect(pollDue({ ...near, visible: true, lastAt: NOW - 10_000 })).toBe(false)
    expect(pollDue({ ...near, visible: true, lastAt: NOW - 61_000, loading: true })).toBe(false)
    const far = { ...base, boards: { x: { ...schoolBoard, trips: [{ ...schoolBoard.trips[0], departure: isoZurich(NOW + 90 * 60_000) }] } } }
    expect(pollDue({ ...far, visible: true, lastAt: NOW - 61_000 })).toBe(false)
    expect(focusDue(NOW - 29_000, NOW, false)).toBe(false)
    expect(focusDue(NOW - 31_000, NOW, false)).toBe(true)
    expect(focusDue(0, NOW, false)).toBe(true)
  })
  it('browses later by departure and earlier by arrival, merging without duplicates', () => {
    const later = browseRequest(schoolBoard.trips, 'later')
    expect(later?.timeType).toBe('depart')
    expect(Date.parse(later!.at)).toBe(Math.max(...schoolBoard.trips.map((trip) => Date.parse(trip.departure))) + 60_000)
    const earlier = browseRequest(schoolBoard.trips, 'earlier')
    expect(earlier?.timeType).toBe('arrive')
    expect(browseRequest([], 'later')).toBeNull()
    const merged = mergeTrips(schoolBoard.trips.slice(2), schoolBoard.trips.slice(0, 3))
    expect(merged.map((trip) => trip.id)).toEqual(schoolBoard.trips.slice(0, 4).map((trip) => trip.id))
  })
  it('names the train to take when a lesson change moves the day', () => {
    const last = lessonChange(homeBoard)
    expect(last).toMatchObject({ kind: 'lastCancelled', line: 'IR16' })
    expect(last?.time).toMatch(/^\d\d:\d\d$/u)
    expect(lessonChange(schoolBoard)).toBeNull()
  })
})

describe('route editor validation', () => {
  it('accepts a minimal route and rejects missing or equal stops', () => {
    expect(validateRoute(validRoute())).toEqual([])
    expect(validateRoute(emptyRoute())).toEqual(['from', 'to'])
    expect(validateRoute({ ...validRoute(), to: validRoute().from })).toEqual(['same'])
    expect(validateRoute({ ...validRoute(), name: 'x'.repeat(41) })).toEqual(['name'])
  })
  it('checks times, days and the buffer per schedule mode', () => {
    const withSchedule = (schedule: Partial<CommuteRoute['schedule']>) => ({ ...validRoute(), schedule: { ...validRoute().schedule, ...schedule } })
    expect(validateRoute(withSchedule({ mode: 'times', times: [] }))).toEqual(['times'])
    expect(validateRoute(withSchedule({ mode: 'times', times: ['25:00'] }))).toEqual(['times'])
    expect(validateRoute(withSchedule({ mode: 'times', times: ['07:05', '07:40'] }))).toEqual([])
    expect(validateRoute(withSchedule({ mode: 'times', times: Array(7).fill('07:05') }))).toEqual(['times'])
    expect(validateRoute(withSchedule({ mode: 'firstLesson', days: [] }))).toEqual(['days'])
    expect(validateRoute(withSchedule({ mode: 'firstLesson', bufferMinutes: 61 }))).toEqual(['buffer'])
    expect(validateRoute(withSchedule({ mode: 'lastLesson', bufferMinutes: Number.NaN }))).toEqual(['walk'])
    expect(validateRoute(withSchedule({ mode: 'none', days: [], times: ['zz'] }))).toEqual([])
  })
  it('normalizes before saving and keeps the list within the limit', () => {
    const route = normalizeRoute({ ...validRoute(), name: '  Schule ', via: { id: '', name: '', type: 'other' }, schedule: { mode: 'times', times: ['07:40', '07:05', '07:05'], days: [5, 1, 1], bufferMinutes: 10 } })
    expect(route).toMatchObject({ name: 'Schule', via: null, schedule: { times: ['07:05', '07:40'], days: [1, 5] } })
    expect(normalizeRoute({ ...validRoute(), schedule: { mode: 'none', times: ['07:00'], days: [1], bufferMinutes: 10 } }).schedule.times).toEqual([])
    let list: CommuteRoute[] = []
    for (let i = 0; i < MAX_ROUTES + 2; i++) list = upsertRoute(list, { ...validRoute(), id: `route${i}`.padEnd(12, '0') })
    expect(list).toHaveLength(MAX_ROUTES)
    expect(upsertRoute(list, { ...list[0], name: 'Neu' })[0].name).toBe('Neu')
    expect(moveRoute([1, 2, 3], 0, 1)).toEqual([2, 1, 3])
    expect(moveRoute([1, 2, 3], 0, -1)).toEqual([1, 2, 3])
  })
})

describe('route saves', () => {
  it('refuses a second save while one is running, so a stale list never undoes the first edit', async () => {
    const gate = createSaveGate()
    const sent: string[][] = []
    let release: () => void = () => undefined
    const first = gate.run(() => new Promise<void>((resolve) => { sent.push(['B', 'A', 'C']); release = resolve }))
    expect(gate.busy()).toBe(true)
    await expect(gate.run(async () => { sent.push(['A', 'C', 'B']) })).rejects.toThrow()
    expect(sent).toEqual([['B', 'A', 'C']])
    release()
    await first
    expect(gate.busy()).toBe(false)
    await gate.run(async () => { sent.push(['B', 'C', 'A']) })
    expect(sent).toHaveLength(2)
  })
  it('opens again after a failed save', async () => {
    const gate = createSaveGate()
    await expect(gate.run(async () => { throw new Error('offline') })).rejects.toThrow('offline')
    expect(gate.busy()).toBe(false)
  })
})

describe('stop autocomplete', () => {
  const stops: Stop[] = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, name: `Stop ${i}`, type: 'bus' as const }))
  const make = (search: (query: string) => Promise<Stop[]>) => {
    const events = { busy: [] as boolean[], results: [] as Stop[][], errors: 0 }
    const searcher = createStopSearcher(search, { onBusy: (b) => events.busy.push(b), onResult: (r) => events.results.push(r), onError: () => { events.errors += 1 } })
    return { searcher, events }
  }
  it('waits 250 ms, needs 2 characters and searches once for a burst of keystrokes', async () => {
    vi.useFakeTimers()
    const search = vi.fn(async (query: string) => stops.filter((stop) => stop.name.includes(query.slice(0, 1))).slice(0, 12))
    const { searcher, events } = make(search)
    searcher.input('S')
    vi.advanceTimersByTime(1000)
    expect(search).not.toHaveBeenCalled()
    expect(events.results.at(-1)).toEqual([])
    searcher.input('St')
    searcher.input('Sto')
    vi.advanceTimersByTime(249)
    expect(search).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('Sto')
    await vi.runAllTimersAsync()
    expect(events.results.at(-1)).toHaveLength(10)
    expect(events.busy.at(-1)).toBe(false)
  })
  it('switches the spinner off when a pick or clear cancels a search that is still pending', async () => {
    vi.useFakeTimers()
    let release: (stops: Stop[]) => void = () => undefined
    const { searcher, events } = make(() => new Promise<Stop[]>((resolve) => { release = resolve }))
    searcher.input('Zu')
    expect(events.busy.at(-1)).toBe(true)
    searcher.cancel()
    expect(events.busy.at(-1)).toBe(false)
    vi.advanceTimersByTime(250)
    release([stops[0]])
    await vi.runAllTimersAsync()
    expect(events.busy.at(-1)).toBe(false)
    expect(events.results.every((result) => result.length === 0)).toBe(true)
    // Cancelling with nothing pending reports nothing.
    const calm = make(async () => [])
    calm.searcher.cancel()
    expect(calm.events.busy).toEqual([])
  })
  it('ignores a slow answer that a newer query replaced and reports failures', async () => {
    vi.useFakeTimers()
    let release: (stops: Stop[]) => void = () => undefined
    const search = vi.fn(() => new Promise<Stop[]>((resolve) => { release = resolve }))
    const { searcher, events } = make(search)
    searcher.input('Aa')
    vi.advanceTimersByTime(250)
    const stale = release
    searcher.input('Ab')
    stale([stops[0]])
    await vi.runAllTimersAsync()
    expect(events.results.every((result) => result.length === 0)).toBe(true)
    const failing = make(async () => { throw new Error('offline') })
    failing.searcher.input('Zu')
    await vi.runAllTimersAsync()
    expect(failing.events.errors).toBe(1)
  })
})

describe('demo connection links', () => {
  // Demo boards are rebuilt from the clock: a link opened a minute later must still find its trip.
  const fixedId = demo.routes[2].id
  const board = (now: number) => demoCommute(now).boards[fixedId]
  const known = (now: number) => [...board(now).trips, ...board(now).alternatives, board(now).pinned?.trip]

  const pinnedOf = (now: number): Trip => {
    const trip = board(now).pinned?.trip
    if (!trip) throw new Error('the demo fixed route has no pinned trip')
    return trip
  }

  it('finds the same trip after the board moved by a minute, and nothing that is too far off', () => {
    const linked = pinnedOf(NOW)
    const later = pinnedOf(NOW + 60_000)
    expect(later.id).not.toBe(linked.id)
    expect(demoFindTrip(known(NOW), linked.id, linked.plannedDeparture)?.id).toBe(linked.id)
    expect(demoFindTrip(known(NOW + 60_000), linked.id, linked.plannedDeparture)?.id).toBe(later.id)
    expect(demoFindTrip(known(NOW + 10 * 60_000), linked.id, linked.plannedDeparture)).toBeNull()
    expect(demoFindTrip(known(NOW + 60_000), linked.id.replace(/^IR16-/u, 'S29-'), linked.plannedDeparture)).toBeNull()
    expect(demoFindTrip(known(NOW + 60_000), linked.id, '')).toBeNull()
  })
})

describe('navigation', () => {
  it('puts Pendeln before Settings with its own shortcuts', () => {
    expect(VIEWS.slice(-3)).toEqual(['commute', 'notes', 'settings'])
    // Notizen comes after Pendeln, so 7 stays Pendeln; 8 is Notizen and 9 Einstellungen (the comma key still opens them).
    expect(shortcutFor({ key: '7' })).toEqual({ type: 'view', view: 'commute' })
    expect(shortcutFor({ key: '8' })).toEqual({ type: 'view', view: 'notes' })
    expect(shortcutFor({ key: '9' })).toEqual({ type: 'view', view: 'settings' })
    expect(shortcutFor({ key: 'w' }, true)).toEqual({ type: 'view', view: 'commute' })
  })
})

describe('api client', () => {
  it('sends the commute calls with CSRF on the write only', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const api = createApi(async (url, init) => {
      seen.push({ url, init })
      if (url.endsWith('/session')) return new Response(JSON.stringify({ signedIn: true, csrf: 'tok', connections: [] }), { status: 200 })
      return new Response('{"routes":[],"stops":[],"boards":[],"trips":[]}', { status: 200 })
    })
    await api.session()
    await api.commute('abcdefabcdef')
    await api.saveCommute('abcdefabcdef', [], { delayThreshold: 3, hiddenLabels: [] })
    await api.commuteStops('abcdefabcdef', 'Schul stadt')
    await api.commuteBoard('abcdefabcdef', 'r1')
    await api.commuteTrips('abcdefabcdef', 'r1', '2026-11-13T07:05:00+01:00', 'arrive')
    const [, read, write, stopsCall, board, trips] = seen
    const header = (call: { init: RequestInit }) => (call.init.headers as Record<string, string>)['X-Kanti-CSRF']
    expect(header(read)).toBeUndefined()
    expect(write.init.method).toBe('PUT')
    expect(header(write)).toBe('tok')
    expect(JSON.parse(write.init.body as string)).toEqual({ routes: [], settings: { delayThreshold: 3, hiddenLabels: [] }, modes: ['none', 'times', 'firstLesson', 'lastLesson', 'next'] })
    expect(stopsCall.url).toBe('/api/v1/kanti-web/connections/abcdefabcdef/commute/stops?q=Schul%20stadt')
    expect(board.url).toContain('/commute/board?route=r1')
    expect(trips.url).toContain('/commute/trips?route=r1&at=2026-11-13T07%3A05%3A00%2B01%3A00&timeType=arrive')
  })
})

describe('rendering', () => {
  const delayedTrip = schoolBoard.trips[0]
  it('renders a delayed trip with the planned time struck, a badge and a changed platform', () => {
    for (const t of [de, en]) {
      const html = renderToString(<TripCard trip={delayedTrip} t={t} />)
      expect(html).toContain('trip-moderate')
      expect(html).toContain('<s class="trip-planned">')
      expect(html).toContain(t.delayMinutes(4))
      expect(html).toContain('platform-changed')
      expect(html).toContain(t.platformChanged)
      expect(html).toContain('line-chip-colored')
      expect(html).toContain('background:#1f6fb5')
    }
  })
  it('renders the quietest badge, occupancy and transfers', () => {
    const quiet = schoolBoard.trips[1]
    const html = renderToString(<TripCard trip={quiet} t={de} open />)
    expect(html).toContain(de.quietest)
    expect(html).toContain('occupancy-class level-1')
    expect(html).toContain(de.transferAt('Schulstadt', 3, null))
    expect(html).toContain('xfer')
  })
  it('marks tight and broken transfers', () => {
    const tight: Trip = { ...schoolBoard.trips[1], changes: [{ at: 'Schulstadt', minutes: 2, plannedMinutes: 3, broken: false, tight: true }] }
    expect(renderToString(<TripCard trip={tight} t={de} open />)).toContain('transfer-tight')
    const broken: Trip = { ...schoolBoard.trips[1], status: 'broken', changes: [{ at: 'Schulstadt', minutes: -2, plannedMinutes: 3, broken: true, tight: false }] }
    const html = renderToString(<TripCard trip={broken} t={de} open />)
    expect(html).toContain('transfer-broken')
    expect(html).toContain(de.tripBroken)
    expect(html).toContain('trip-cancelled')
  })
  it('renders the delay badge colours', () => {
    expect(renderToString(<DelayBadge delay={0} t={de} />)).toContain('delay-ok')
    expect(renderToString(<DelayBadge delay={1} t={de} />)).toContain('delay-minor')
    expect(renderToString(<DelayBadge delay={2} t={de} />)).toContain('delay-moderate')
    expect(renderToString(<DelayBadge delay={7} t={de} />)).toContain('delay-major')
    const cancelled = renderToString(<DelayBadge delay={null} cancelled t={en} />)
    expect(cancelled).toContain('delay-cancelled')
    expect(cancelled).toContain('Cancelled')
  })
  it('renders a chip without colours using the theme', () => {
    const html = renderToString(<LineChip leg={{ line: '366', category: 'B', type: 'bus', bgColor: '', fgColor: '', kind: 'ride' }} />)
    expect(html).not.toContain('line-chip-colored')
    expect(html).toContain('366')
  })
  it('shows the cancellation banner with alternatives, the via note and the lesson change', () => {
    const html = renderToString(<BoardBody route={home} board={homeBoard} trips={homeBoard.trips} t={de} />)
    expect(html).toContain(de.bannerCancelled)
    expect(html).toContain(de.alternatives)
    expect(html).toContain(de.viaDropped)
    expect(html).toContain('Letzte Stunde fällt aus – nimm den IR16 um')
    expect(html).toContain(de.occupancyNote)
    expect(de.occupancyNote).toBe('Auslastungsprognose pro Zug und Klasse (SBB/search.ch). Wagen-genaue Angaben sind noch nicht verfügbar.')
    expect(html).not.toContain(de.boardStale(''))
  })
  it('shows the later-to-school banner, the stale note and the empty state', () => {
    const later = { ...schoolBoard, target: { ...schoolBoard.target, lessonChange: 'firstCancelled' as const, plannedAt: schoolBoard.target.at }, stale: true }
    expect(renderToString(<LessonChangeBanner board={later} t={de} />)).toContain('Später zur Schule')
    const body = renderToString(<BoardBody board={later} trips={[]} t={de} />)
    expect(body).toContain(de.boardStale(clockOf(later.updatedAt)))
    expect(body).toContain(de.boardNoTrips)
    expect(renderToString(<BoardBody board={schoolBoard} trips={schoolBoard.trips} t={de} onEarlier={() => undefined} onLater={() => undefined} />)).toContain(de.boardLater)
  })
  it('renders the demo in the Pendeln view and on Today, in both languages', () => {
    const view = renderToString(<KantiProvider api={createApi(async () => new Response('{}'))} demo><Commute /></KantiProvider>)
    expect(view).toContain('Testdorf')
    expect(view).toContain('trip-head')
    const card = renderToString(<KantiProvider api={createApi(async () => new Response('{}'))} demo><Today /></KantiProvider>)
    expect(card).toContain('commute-card')
    expect(card).toMatch(/Pendeln|Commute/u)
  })
  it('has every commute string in both languages', () => {
    const keys = (strings: object) => Object.keys(strings).filter((key) => /commute|trip|board|occupancy|transfer|delay|platform|target|schedule|stop|alternatives|quietest|lastCancelled|firstCancelled/u.test(key)).sort()
    expect(keys(de)).toEqual(keys(en))
    expect(de.commute).toBe('Pendeln')
    expect(de.alertNames.commuteLessonEnd).toBeTruthy()
    expect(en.alertNames.commuteLessonEnd).toBeTruthy()
  })
})

describe('two vias and pins', () => {
  const stop = (id: string): Stop => ({ id, name: `Halt ${id}`, type: 'train' })
  const pin = (extra: Partial<Pin> = {}): Pin => ({ days: [1, 2, 3, 4, 5], line: 'IR 16', trainNo: '1234', stop: 'Aarau', stopId: 'aarau', departure: '07:12', arrival: '07:41', transfers: 1, ...extra })

  it('reads a route without vias as [via] and with vias as they are', () => {
    const old = { ...validRoute(), via: stop('v1') } as Partial<CommuteRoute>
    delete old.vias
    delete old.pins
    expect(routeVias(old)).toEqual([stop('v1')])
    const read = readRoute(old as CommuteRoute)
    expect(read).toMatchObject({ vias: [stop('v1')], via: stop('v1'), pins: [] })
    expect(readRoute({ ...validRoute(), vias: [stop('x'), stop('y'), stop('z')], via: null }).vias.map((v) => v.id)).toEqual(['x', 'y'])
    expect(routeVias({ via: null })).toEqual([])
  })
  it('saves vias (max 2, ordered, exactly as entered), via = first and cleaned pins', () => {
    const route = normalizeRoute({ ...validRoute(), schedule: emptySchedule('none'), vias: [stop('x'), stop('x'), { id: '', name: '', type: 'other' }, stop('y'), stop('z')], via: null, pins: [pin({ days: [5, 1, 1] }), pin({ days: [1, 2], departure: '08:00' }), pin({ days: [3], departure: '99:00' })] })
    expect(route.vias.map((v) => v.id)).toEqual(['x', 'x'])
    expect(route.via?.id).toBe('x')
    expect(route.pins).toHaveLength(2)
    expect(route.pins[0].days).toEqual([1, 5])
    expect(route.pins[1].days).toEqual([2])
    // A via equal to the start or the destination stays (loop routes such as Brugg - Aarau - Lenzburg - Aarau).
    expect(normalizeRoute({ ...validRoute(), vias: [{ id: 'a', name: 'Testdorf', type: 'train' }, stop('y')], via: null }).vias.map((v) => v.id)).toEqual(['a', 'y'])
    const loop = normalizeRoute({ ...validRoute(), vias: [{ id: 'b', name: 'Schulstadt', type: 'train' }, stop('y')], via: null })
    expect(loop.vias.map((v) => v.id)).toEqual(['b', 'y'])
    expect(validateRoute(loop)).toEqual([])
    expect(connectionsQuery(loop, 'AT').vias).toEqual(['b', 'y'])
    expect(normalizeRoute(validRoute())).toMatchObject({ vias: [], via: null, pins: [] })
    expect(cleanPins(undefined)).toEqual([])
  })
  it('keeps a weekday in one pin only and merges the same connection', () => {
    const base = [pin({ days: [1, 2, 3, 4, 5] })]
    const wed = assignPin(base, pin({ days: [3], departure: '07:40', line: 'S 29' }))
    expect(wed.map((p) => [p.departure, p.days])).toEqual([['07:12', [1, 2, 4, 5]], ['07:40', [3]]])
    const back = assignPin(wed, pin({ days: [3] }))
    expect(back).toHaveLength(1)
    expect(back[0].days).toEqual([1, 2, 3, 4, 5])
    expect(removePinDay(back, 3)[0].days).toEqual([1, 2, 4, 5])
    expect(removePinDay([pin({ days: [2] })], 2)).toEqual([])
  })
  it('derives the editor mode from the pins', () => {
    const schedule = validRoute().schedule
    expect(pinModeOf({ pins: [], schedule })).toBe('none')
    expect(pinModeOf({ pins: [pin()], schedule })).toBe('daily')
    expect(pinModeOf({ pins: [pin({ days: [1] })], schedule })).toBe('weekday')
    expect(pinModeOf({ pins: [pin({ days: [1, 2] }), pin({ days: [3, 4, 5], departure: '08:00' })], schedule })).toBe('weekday')
  })
  it('turns a trip into a pin and picks the default time from the schedule', () => {
    const trip = demoConnections(demo.routes[0].from, demo.routes[0].to, [], '2026-11-13T06:30:00+01:00')[0]
    expect(pinFromTrip(trip, [5, 1])).toMatchObject({ days: [1, 5], line: 'IR16', departure: clockOf(trip.plannedDeparture) })
    expect(pinFromTrip({ ...trip, pin: null }, [1])).toBeNull()
    const schedule = validRoute().schedule
    expect(defaultPickTime({ ...schedule, mode: 'times', times: ['07:40', '07:05'] })).toBe('07:05')
    expect(defaultPickTime({ ...schedule, mode: 'firstLesson' })).toBe('06:30')
    expect(defaultPickTime({ ...schedule, mode: 'lastLesson' })).toBe('12:00')
    expect(defaultPickTime(schedule)).toBe('06:30')
  })
  it('finds the next date with a weekday and builds Zurich times', () => {
    const wednesday = Date.parse('2026-11-11T10:00:00+01:00')
    expect(isoWeekday('2026-11-11')).toBe(3)
    expect(nextDateForWeekday(3, wednesday)).toBe('2026-11-11')
    expect(nextDateForWeekday(1, wednesday)).toBe('2026-11-16')
    expect(nextDateForWeekday(2, Date.parse('2026-12-31T23:30:00+01:00'))).toBe('2027-01-05')
    expect(zurichAt('2026-11-16', '07:05')).toBe('2026-11-16T07:05:00+01:00')
    expect(zurichAt('2026-07-14', '07:05')).toBe('2026-07-14T07:05:00+02:00')
  })
  it('builds the connections query with stop ids (names as fallback) and pages by planned departure', () => {
    const route = { from: stop('a'), to: { id: '', name: 'Ziel', type: 'bus' as const }, vias: [stop('v1'), stop('v2')] }
    expect(connectionsQuery(route, 'AT')).toEqual({ from: 'a', to: 'Ziel', vias: ['v1', 'v2'], at: 'AT', timeType: 'depart' })
    const trips = demoConnections(stop('a'), stop('b'), [], '2026-11-13T06:30:00+01:00')
    expect(trips).toHaveLength(8)
    const last = trips[trips.length - 1]
    expect(pickerPage(trips, 'later')).toBe(isoZurich(Date.parse(last.plannedDeparture) + 60_000))
    expect(pickerPage(trips, 'earlier')).toBe(isoZurich(Date.parse(trips[0].plannedDeparture) - 60 * 60_000))
    expect(pickerPage([], 'later')).toBeNull()
  })
  it('api: the connections request repeats via and carries at and timeType', async () => {
    const seen: string[] = []
    const api = createApi(async (url) => { seen.push(String(url)); return new Response(JSON.stringify({ trips: [] }), { status: 200, headers: { 'content-type': 'application/json' } }) })
    await api.commuteConnections('abcdefabcdef', { from: 'a', to: 'b', vias: ['v1', 'v 2'], at: '2026-11-13T07:05:00+01:00', timeType: 'depart' })
    expect(seen[0]).toBe('/api/v1/kanti-web/connections/abcdefabcdef/commute/connections?from=a&to=b&via=v1&via=v%202&at=2026-11-13T07%3A05%3A00%2B01%3A00&timeType=depart')
  })
})

describe('pinned board focus', () => {
  const pinnedBoard = demo.boards[demo.routes.find((route) => route.pins.length)!.id]
  const withState = (patch: Partial<NonNullable<RouteBoard['pinned']>>, extra: Partial<RouteBoard> = {}): RouteBoard => ({ ...pinnedBoard, pinned: { ...pinnedBoard.pinned!, ...patch }, ...extra })

  it('has no focus on a plain route', () => {
    const focus = boardFocus(schoolBoard)
    expect(focus.mode).toBe('plain')
    expect(focus.others).toEqual(schoolBoard.trips)
    expect(boardFocus(undefined).mode).toBe('plain')
  })
  it('focuses the pinned trip and moves the others behind the expander', () => {
    const focus = boardFocus(pinnedBoard)
    expect(focus).toMatchObject({ mode: 'pinned', status: 'ok', broken: false, movedTo: '' })
    expect(focus.trip?.id).toBe(pinnedBoard.pinned!.trip!.id)
    expect(focus.others.map((trip) => trip.id)).not.toContain(focus.trip!.id)
    expect(focus.others).toHaveLength(pinnedBoard.trips.length - 1)
  })
  it('reports moved, broken (cancelled and gone) and missing', () => {
    const trip = pinnedBoard.pinned!.trip!
    expect(boardFocus(withState({ status: 'moved' })).movedTo).toBe(clockOf(trip.plannedDeparture))
    const cancelled = { ...trip, status: 'cancelled' as const }
    expect(boardFocus(withState({ trip: cancelled })).broken).toBe(true)
    expect(boardFocus(withState({ status: 'gone', trip })).broken).toBe(true)
    const nearest = pinnedBoard.trips[0]
    const missing = boardFocus(withState({ status: 'missing', trip: null, nearest }))
    expect(missing).toMatchObject({ status: 'missing', trip: null, nearest })
    expect(missing.others.map((other) => other.id)).not.toContain(nearest.id)
  })
  it('suggests the server change trip for a pinned route', () => {
    const change = pinnedBoard.trips[0]
    const board = withState({}, { target: { ...pinnedBoard.target, lessonChange: 'lastCancelled', plannedAt: null }, change })
    expect(lessonChange(board)).toMatchObject({ kind: 'lastCancelled', pinned: true, time: clockOf(change.departure), arrival: clockOf(change.arrival) })
    expect(lessonChange({ ...board, change: null })).toBeNull()
  })

  it('renders the pinned trip with its label, delay, and the notices', () => {
    for (const t of [de, en]) {
      const html = renderToString(<PinnedFocus board={pinnedBoard} t={t} />)
      expect(html).toContain('trip-pinned')
      expect(html).toContain(t.pinnedBadge)
      expect(html).toContain(t.delayMinutes(2))
      expect(html).not.toContain('class="alternatives"')
    }
    expect(renderToString(<PinnedFocus board={withState({ status: 'moved' })} t={de} />)).toContain(de.pinMoved(clockOf(pinnedBoard.pinned!.trip!.plannedDeparture)))
    const missing = renderToString(<PinnedFocus board={withState({ status: 'missing', trip: null, nearest: pinnedBoard.trips[0] })} t={de} onRepick={() => undefined} />)
    expect(missing).toContain(de.pinMissing(pinnedBoard.pinned!.pin.departure, 'IR16', pinnedBoard.pinned!.pin.stop, `${pinnedBoard.pinned!.day.slice(8, 10)}.${pinnedBoard.pinned!.day.slice(5, 7)}.`))
    expect(missing).toContain(de.pinRepick)
    expect(missing).toContain(de.pinNearest)
  })
  it('puts alternatives first when the pinned connection is cancelled and hides the others by default', () => {
    const cancelled = { ...pinnedBoard.pinned!.trip!, status: 'cancelled' as const, issues: [{ kind: 'cancelled' as const, text: 'Zug fällt aus' }] }
    const alt = pinnedBoard.trips[0]
    const board = withState({ trip: cancelled }, { alternatives: [alt] })
    const html = renderToString(<BoardBody board={board} trips={board.trips} t={de} onEarlier={() => undefined} onLater={() => undefined} />)
    expect(html).toContain(de.bannerCancelled)
    expect(html).toContain('class="alternatives"')
    expect(html).toContain(de.othersShow)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain(de.boardEarlier)
  })
  it('a plain board still lists the trips directly', () => {
    const html = renderToString(<BoardBody board={schoolBoard} trips={schoolBoard.trips} t={de} onEarlier={() => undefined} />)
    expect(html).toContain(de.boardEarlier)
    expect(html).not.toContain(de.othersShow)
  })
  it('the demo has a pinned route and a route with two vias', () => {
    expect(demo.routes.some((route) => route.pins.length === 1)).toBe(true)
    expect(demo.routes.some((route) => route.vias.length === 2 && route.via?.id === route.vias[0].id)).toBe(true)
  })
})

describe('official transfer times and the walking time', () => {
  const change = { at: 'Aarau', minutes: 0, plannedMinutes: 0, broken: false, tight: true, gapMinutes: 4, plannedGapMinutes: 4, walkMinutes: 0, requiredMinutes: 4, requiredSource: 'timetable' as const }
  it('shows the official minimum only where the server named one', () => {
    expect(transferShown(change)).toBe(4)
    expect(transferRequired(change)).toBe(4)
    expect(transferRequired({ ...change, requiredMinutes: null, requiredSource: 'unknown' })).toBeNull()
    expect(transferRequired({ at: 'Old', minutes: 3, plannedMinutes: 3, broken: false, tight: false })).toBeNull()
    expect(transferShown({ at: 'Old', minutes: 3, plannedMinutes: 3, broken: false, tight: false })).toBe(3)
    expect(de.transferAt('Aarau', 4, 4)).toBe('Umsteigen in Aarau: 4 Min. (mind. 4 Min.)')
    expect(en.transferAt('Aarau', 4, 4)).toBe('Change at Aarau: 4 min (min. 4 min)')
    expect(de.transferAt('Aarau', 4, null)).toBe('Umsteigen in Aarau: 4 Min.')
  })
  it('lastLesson is a walking time: default 5, at most 30; firstLesson keeps 10', () => {
    expect(emptySchedule('lastLesson').bufferMinutes).toBe(5)
    expect(emptySchedule('firstLesson').bufferMinutes).toBe(10)
    const home = { ...validRoute(), schedule: emptySchedule('lastLesson') }
    expect(validateRoute(home)).toEqual([])
    expect(validateRoute({ ...home, schedule: { ...home.schedule, bufferMinutes: 31 } })).toEqual(['walk'])
    expect(validateRoute({ ...validRoute(), schedule: { ...emptySchedule('firstLesson'), bufferMinutes: 45 } })).toEqual([])
    expect(en.commuteBufferLast).toBe('Walk to the stop')
    expect(de.commuteBufferLast).toBe('Fussweg zur Haltestelle')
  })
  it('puts the commute card under "Von der Schule" on Today', () => {
    const html = renderToString(<KantiProvider api={createApi(async () => new Response('{}'))} demo><Today /></KantiProvider>)
    const words = html.includes(de.latestGrades) ? de : en
    const school = html.indexOf(words.fromSchool)
    const card = html.indexOf('commute-card')
    expect(card).toBeGreaterThan(-1)
    // With the school block shown the card follows it; either way it no longer opens the third column before the grades.
    if (school > -1) expect(card).toBeGreaterThan(school)
    expect(card).toBeLessThan(html.indexOf(words.latestGrades))
  })
})

describe("mode 'next' (both ways)", () => {
  const at = (minutes: number) => isoZurich(NOW + minutes * 60_000)
  const mk = (id: string, dep: number, extra: Partial<Trip> = {}): Trip => ({ ...schoolBoard.trips[1], id, plannedDeparture: at(dep), departure: at(dep), ...extra })
  const ids = (trips: Trip[]) => trips.map((trip) => trip.id)

  it('drops departed trips with a 60 s tolerance and orders by departure', () => {
    const trips = [mk('c', 30), mk('old', -2), mk('edge', -1), mk('a', 5), mk('b', 12)]
    expect(ids(nextTrips(trips, NOW))).toEqual(['edge', 'a'])
    expect(ids(nextTrips([mk('x', -1.01)], NOW))).toEqual([])
    expect(ids(nextTrips([mk('late', 5, { departure: at(-5) }), mk('b', 3)], NOW))).toEqual(['b'])
    expect(ids(nextTrips(trips, NOW, 3))).toEqual(['edge', 'a', 'b'])
  })
  it('uses the planned departure when the real one is missing and breaks ties by it', () => {
    const noReal = mk('p', 4, { departure: '' })
    const tie1 = mk('t1', 9, { departure: at(10), plannedDeparture: at(9) })
    const tie2 = mk('t2', 10, { departure: at(10), plannedDeparture: at(10) })
    expect(ids(nextTrips([tie2, tie1, noReal], NOW, 3))).toEqual(['p', 't1', 't2'])
  })
  it('keeps a cancelled trip in between but counts two usable ones', () => {
    const trips = [mk('a', 2), mk('x', 4, { status: 'cancelled' }), mk('b', 6), mk('c', 8)]
    expect(ids(nextTrips(trips, NOW))).toEqual(['a', 'x', 'b'])
  })
  it('caps at count + 2 entries and handles empty input', () => {
    const trips = [1, 2, 3, 4, 5, 6].map((n) => mk(`c${n}`, n, { status: 'broken' }))
    expect(nextTrips(trips, NOW)).toHaveLength(4)
    expect(nextTrips([], NOW)).toEqual([])
  })

  it('defaults new routes to next and validates from/to only', () => {
    expect(emptyRoute().schedule.mode).toBe('next')
    expect(validateRoute({ ...validRoute(), schedule: { ...emptySchedule('next'), days: [] } })).toEqual([])
    expect(validateRoute(emptyRoute())).toEqual(['from', 'to'])
    expect(validateRoute({ ...validRoute(), schedule: { ...emptySchedule('firstLesson'), days: [] } })).toEqual(['days'])
  })
  it('sends a next route without pins and falls back to none for unknown modes', () => {
    const normalized = normalizeRoute({ ...validRoute(), pins: [{ days: [1], line: 'IR16', trainNo: '', stop: 'Testdorf', stopId: 'a', departure: '07:12', arrival: '', transfers: 0 }] })
    expect(normalized.schedule.mode).toBe('next')
    expect(normalized.pins).toEqual([])
    expect(normalized.schedule.times).toEqual([])
    expect(knownMode('weekly')).toBe('none')
    expect(readRoute({ ...validRoute(), schedule: { ...emptySchedule(), mode: 'later' as never } }).schedule.mode).toBe('none')
    expect(readRoute({ ...validRoute(), schedule: emptySchedule('next') }).schedule.mode).toBe('next')
  })
  it('sends dir=back on the trip detail call', async () => {
    const seen: string[] = []
    const api = createApi(async (url) => { seen.push(url); return new Response('{"trip":null}', { status: 200 }) })
    await api.commuteTrip('abcdefabcdef', 'r1', 't1', at(5))
    await api.commuteTrip('abcdefabcdef', 'r1', 't1', at(5), true)
    expect(seen[0]).not.toContain('dir=')
    expect(seen[1]).toMatch(/&dir=back$/u)
  })
  it('renders both sections, or only the outbound one without board.back', () => {
    const route: CommuteRoute = { ...validRoute(), name: '' }
    const back: RouteBoard = { ...schoolBoard, trips: [mk('r1', 7)] }
    const board: RouteBoard = { ...schoolBoard, trips: [mk('o1', 3), mk('o2', 9), mk('o3', 20)], back }
    const html = renderToString(<NextSections route={route} board={board} now={NOW} t={en} />)
    expect(html).toContain('To Schulstadt')
    expect(html).toContain('Back to Testdorf')
    expect(html).toContain('data-trip="o1"')
    expect(html).toContain('data-trip="o2"')
    expect(html).not.toContain('data-trip="o3"')
    expect(html).toContain('data-trip="r1"')
    const old = renderToString(<NextSections route={route} board={{ ...board, back: undefined }} now={NOW} t={de} />)
    expect(old).toContain('Nach Schulstadt')
    expect(old).not.toContain('Zurück nach')
    const empty = renderToString(<NextSections route={route} board={{ ...board, trips: [], back: { ...back, trips: [] } }} now={NOW} t={en} />)
    expect(empty).toContain(en.boardNoTrips)
    const body = renderToString(<BoardBody route={{ ...route, schedule: emptySchedule('next') }} board={board} trips={board.trips} t={en} />)
    expect(body).toContain('Back to Testdorf')
  })
})
