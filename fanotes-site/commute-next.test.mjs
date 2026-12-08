// Pendelstrecken mode 'next': the next connections in both directions from now. Synthetic stops, lines
// and a fake timetable; no network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nextDepartures, parseLocal, reverseRoute, routeTarget, sanitizeRoutes, sanitizeSchedule } from './commute-logic.mjs'
import { createCommute } from './commute.mjs'

const day = '2026-11-13'
const at = (clock) => `${day}T${clock}:00+01:00`
const dorf = { id: '9100001', name: 'Testdorf', type: 'bus' }
const stadt = { id: '9100002', name: 'Schulstadt', type: 'train' }
const knoten = { id: '9100003', name: 'Knoten', type: 'train' }
const weiler = { id: '9100004', name: 'Weiler', type: 'bus' }

const trip = (from, to, dep, arr, { status = 'ok', line = 'S9' } = {}) => ({
  id: `${line}|${from.name}|${dep}|${arr}`,
  departure: at(dep), arrival: at(arr), plannedDeparture: at(dep), plannedArrival: at(arr),
  depDelay: 0, arrDelay: 0, minutes: 20, transfers: 0, status,
  legs: [{ kind: 'ride', line, from: { name: from.name, stopId: from.id, time: at(dep), planned: at(dep) }, to: { name: to.name, stopId: to.id, time: at(arr), planned: at(arr) }, stops: [{ name: 'Zwischenhalt' }] }],
  changes: [], occupancy: { first: null, second: null }, issues: status === 'cancelled' ? [{ kind: 'cancelled', text: 'fällt aus' }] : [], pin: null, quietest: false,
})

/** Answers by direction; records every question. */
const fakeProvider = (calls, answers) => ({
  stops: async () => ({ stops: [] }),
  trips: async (query) => {
    calls.push({ from: query.from.name, to: query.to.name, vias: (query.vias || []).map((via) => via.name), at: query.at, timeType: query.timeType })
    const key = `${query.from.name}>${query.to.name}`
    if (!(key in answers)) throw new Error('no timetable')
    return { trips: answers[key], at: new Date(query.at).toISOString() }
  },
})

const route = (extra = {}) => ({ id: 'abcdef012345', name: '', from: dorf, to: stadt, vias: [], schedule: { mode: 'next' }, ...extra })

const setup = async (answers, clock = '07:00') => {
  const root = await mkdtemp(join(tmpdir(), 'commute-next-'))
  const calls = []
  let now = parseLocal(`${day} ${clock}:00`)
  const published = []
  const commute = createCommute({ root, provider: fakeProvider(calls, answers), now: () => new Date(now), publish: async (_, alerts) => { published.push(...alerts) } })
  return { root, calls, commute, published, setClock: (next) => { now = parseLocal(`${day} ${next}:00`) }, done: () => rm(root, { recursive: true, force: true }) }
}

const accountId = 'e'.repeat(32)

test("mode 'next' is a schedule mode of its own and keeps no pins", () => {
  assert.equal(sanitizeSchedule({ mode: 'next' }).mode, 'next')
  assert.equal(sanitizeSchedule({ mode: 'later' }).mode, 'none', 'an unknown mode still falls back to none')
  const pin = { days: [1, 2, 3, 4, 5], line: 'S9', stop: 'Testdorf', departure: '07:05' }
  const [kept] = sanitizeRoutes([route({ pins: [pin] })])
  assert.equal(kept.schedule.mode, 'next')
  assert.deepEqual(kept.pins, [])
  assert.equal(sanitizeRoutes([route({ schedule: { mode: 'none' }, pins: [pin] })])[0].pins.length, 1, 'other modes keep theirs')
})

test("the target of a 'next' route is now, even with a pin in the input", () => {
  const now = parseLocal(`${day} 07:00:00`)
  const target = routeTarget({ ...route(), pins: [{ days: [5], line: 'S9', stop: 'Testdorf', departure: '09:00' }] }, { now })
  assert.equal(target.kind, 'now')
  assert.equal(parseLocal(target.at), now)
})

test('the way back swaps the ends and reverses the vias', () => {
  const back = reverseRoute(route({ vias: [knoten, weiler], via: knoten, pins: [{}] }))
  assert.deepEqual([back.from.name, back.to.name], ['Schulstadt', 'Testdorf'])
  assert.deepEqual(back.vias.map((via) => via.name), ['Weiler', 'Knoten'])
  assert.equal(back.via.name, 'Weiler')
  assert.deepEqual(back.pins, [])
})

test('next departures: from now on, by departure, cancelled ones in place, capped', () => {
  const now = parseLocal(`${day} 07:00:00`)
  const list = [
    trip(dorf, stadt, '07:30', '07:50'),
    trip(dorf, stadt, '06:58', '07:20'), // left two minutes ago
    trip(dorf, stadt, '06:59', '07:25'), // inside the minute of grace
    trip(dorf, stadt, '07:10', '07:45', { status: 'cancelled' }),
    trip(dorf, stadt, '07:20', '07:40'),
    trip(dorf, stadt, '07:20', '07:40'), // duplicate id
    trip(dorf, stadt, '07:40', '08:00'),
    trip(dorf, stadt, '07:50', '08:10'),
  ]
  const shown = nextDepartures(list, now)
  assert.deepEqual(shown.map((item) => item.departure.slice(11, 16)), ['06:59', '07:10', '07:20', '07:30'])
  assert.equal(shown[1].status, 'cancelled')
  assert.deepEqual(nextDepartures(list, now, 2).map((item) => item.departure.slice(11, 16)), ['06:59', '07:10'])
  assert.deepEqual(nextDepartures([], now), [])
})

test("a 'next' board has both directions: outbound trips and the way back, in departure order", async () => {
  const answers = {
    'Testdorf>Schulstadt': [trip(dorf, stadt, '07:35', '07:55'), trip(dorf, stadt, '07:05', '07:30'), trip(dorf, stadt, '06:50', '07:10'), trip(dorf, stadt, '07:12', '07:50', { line: 'B371' })],
    'Schulstadt>Testdorf': [trip(stadt, dorf, '07:15', '07:40'), trip(stadt, dorf, '07:45', '08:10')],
  }
  const { calls, commute, done } = await setup(answers)
  try {
    const saved = await commute.save(accountId, { routes: [route({ vias: [knoten, weiler] })], settings: {}, modes: ['none', 'times', 'firstLesson', 'lastLesson', 'next'] })
    assert.equal(saved.routes[0].schedule.mode, 'next')
    const { boards: [board] } = await commute.board(accountId)
    assert.equal(board.target.kind, 'now')
    // Departure order, not arrival rank: the slow 07:12 bus comes before the 07:35 train.
    assert.deepEqual(board.trips.map((item) => item.departure.slice(11, 16)), ['07:05', '07:12', '07:35'])
    assert.ok(board.trips.every((item) => item.legs.every((leg) => !('stops' in leg))), 'boards stay slim')
    assert.deepEqual(board.alternatives, [])
    assert.equal(board.pinned, null)
    assert.ok(board.back, 'the way back')
    assert.equal(board.back.routeId, board.routeId)
    assert.deepEqual(board.back.trips.map((item) => item.departure.slice(11, 16)), ['07:15', '07:45'])
    assert.equal('back' in board.back, false, 'no third direction')
    assert.deepEqual(calls.map((call) => [call.from, call.to, call.vias.join('+'), call.timeType]), [
      ['Testdorf', 'Schulstadt', 'Knoten+Weiler', 'depart'],
      ['Schulstadt', 'Testdorf', 'Weiler+Knoten', 'depart'],
    ])
    assert.ok(calls.every((call) => call.at === parseLocal(`${day} 07:00:00`)), 'both from now')
  } finally { await done() }
})

test("other modes stay as they were: no way back on their boards", async () => {
  const answers = { 'Testdorf>Schulstadt': [trip(dorf, stadt, '07:05', '07:30')] }
  const { calls, commute, done } = await setup(answers)
  try {
    await commute.save(accountId, { routes: [route({ schedule: { mode: 'none' } })], settings: {} })
    const { boards: [board] } = await commute.board(accountId)
    assert.equal('back' in board, false)
    assert.equal(calls.length, 1)
  } finally { await done() }
})

test("a cancelled next trip: the later ones of the same answer are its alternatives (older apps), no extra query", async () => {
  const answers = {
    'Testdorf>Schulstadt': [trip(dorf, stadt, '07:05', '07:30', { status: 'cancelled' }), trip(dorf, stadt, '07:35', '07:55')],
    'Schulstadt>Testdorf': [],
  }
  const { calls, commute, done } = await setup(answers)
  try {
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['next'] })
    const { boards: [board] } = await commute.board(accountId)
    assert.deepEqual(board.trips.map((item) => item.status), ['cancelled', 'ok'])
    assert.deepEqual(board.alternatives.map((item) => item.departure.slice(11, 16)), ['07:35'])
    assert.deepEqual(board.back.trips, [])
    assert.equal(calls.length, 2)
  } finally { await done() }
})

test('one direction failing marks only that one stale', async () => {
  const answers = { 'Testdorf>Schulstadt': [trip(dorf, stadt, '07:05', '07:30')] }
  const { commute, done } = await setup(answers)
  try {
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['next'] })
    const { boards: [board] } = await commute.board(accountId)
    assert.equal(board.stale, false)
    assert.equal(board.trips.length, 1)
    assert.equal(board.back.stale, true)
    assert.deepEqual(board.back.trips, [])
  } finally { await done() }
})

test("an older client that sends 'next' as 'none' does not overwrite it; a new client can change it", async () => {
  const { commute, done } = await setup({})
  try {
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['none', 'times', 'firstLesson', 'lastLesson', 'next'] })
    // An app older than 'next': no `modes`, the route comes back as 'none' with a new name.
    const old = await commute.save(accountId, { routes: [{ ...route(), name: 'Schule', schedule: { mode: 'none', times: [], days: [1, 2, 3, 4, 5], bufferMinutes: 10 }, pins: [] }], settings: {} })
    assert.equal(old.routes[0].schedule.mode, 'next')
    assert.equal(old.routes[0].name, 'Schule', 'the rest of the edit is kept')
    // The old app chose another mode on purpose: that wins.
    const times = await commute.save(accountId, { routes: [{ ...route(), schedule: { mode: 'times', times: ['07:05'] } }], settings: {} })
    assert.equal(times.routes[0].schedule.mode, 'times')
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['none', 'times', 'firstLesson', 'lastLesson', 'next'] })
    const fresh = await commute.save(accountId, { routes: [{ ...route(), schedule: { mode: 'none' } }], settings: {}, modes: ['none', 'times', 'firstLesson', 'lastLesson', 'next'] })
    assert.equal(fresh.routes[0].schedule.mode, 'none', 'a client that knows next may switch to none')
    // A new route from an old client is taken as sent.
    const added = await commute.save(accountId, { routes: [{ ...route(), id: '0123456789ab', schedule: { mode: 'none' } }], settings: {} })
    assert.equal(added.routes[0].schedule.mode, 'none')
  } finally { await done() }
})

test("a stored 'next' route reads back; a stored 'next' route with pins is refused rather than silently changed", async () => {
  const { root, commute, done } = await setup({})
  try {
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['next'] })
    const file = join(root, 'accounts', accountId, 'commute.json')
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(stored.routes[0].schedule.mode, 'next')
    assert.equal((await commute.view(accountId)).routes[0].schedule.mode, 'next')
    stored.routes[0].pins = [{ days: [1], line: 'S9', stop: 'Testdorf', departure: '07:05' }]
    await mkdir(join(root, 'accounts', accountId), { recursive: true })
    await writeFile(file, JSON.stringify(stored))
    await assert.rejects(commute.view(accountId), (error) => error.code === 'EBADMSG')
  } finally { await done() }
})

test("'next' routes raise no alerts and are not tracked in the background", async () => {
  const answers = {
    'Testdorf>Schulstadt': [trip(dorf, stadt, '07:05', '07:30', { status: 'cancelled' })],
    'Schulstadt>Testdorf': [trip(stadt, dorf, '07:15', '07:40', { status: 'cancelled' })],
  }
  const { calls, commute, published, done } = await setup(answers)
  try {
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['next'] })
    const result = await commute.checkAccount(accountId)
    assert.equal(result.checked, 0)
    assert.deepEqual(published, [])
    assert.equal(calls.length, 0, 'no timetable question in the background')
  } finally { await done() }
})

test('the connection detail finds a trip of the way back, with or without the hint', async () => {
  const back = trip(stadt, dorf, '07:15', '07:40')
  const answers = {
    'Testdorf>Schulstadt': [trip(dorf, stadt, '07:05', '07:30')],
    'Schulstadt>Testdorf': [back],
  }
  const { calls, commute, done } = await setup(answers)
  try {
    await commute.save(accountId, { routes: [route()], settings: {}, modes: ['next'] })
    const hinted = await commute.tripDetail(accountId, 'abcdef012345', back.id, back.plannedDeparture, 'back')
    assert.equal(hinted.gone, false)
    assert.equal(hinted.trip.id, back.id)
    assert.deepEqual(calls.map((call) => call.from), ['Schulstadt'], 'the hint asks the way back first')
    calls.length = 0
    const unhinted = await commute.tripDetail(accountId, 'abcdef012345', back.id, back.plannedDeparture)
    assert.equal(unhinted.trip.id, back.id)
    assert.deepEqual(calls.map((call) => call.from), ['Testdorf', 'Schulstadt'], 'outbound first, then the way back')
    const gone = await commute.tripDetail(accountId, 'abcdef012345', 'nothing', back.plannedDeparture, 'back')
    assert.deepEqual([gone.trip, gone.gone], [null, true])
  } finally { await done() }
})

test("the hint is ignored for a route that is not 'next'", async () => {
  const out = trip(dorf, stadt, '07:05', '07:30')
  const answers = { 'Testdorf>Schulstadt': [out], 'Schulstadt>Testdorf': [trip(stadt, dorf, '07:15', '07:40')] }
  const { calls, commute, done } = await setup(answers)
  try {
    await commute.save(accountId, { routes: [route({ schedule: { mode: 'none' } })], settings: {} })
    const detail = await commute.tripDetail(accountId, 'abcdef012345', out.id, out.plannedDeparture, 'back')
    assert.equal(detail.trip.id, out.id)
    assert.deepEqual(calls.map((call) => call.from), ['Testdorf'])
  } finally { await done() }
})
