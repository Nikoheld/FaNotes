// Night QoL round "calendar & tasks": undo history, start-keeps-duration, scroll target, remembered view,
// quick due dates, and (FANOTES_QOL_CAL_DESKTOP=1) the real Electron app.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'vite'
import { connectApp } from './lib/connect-app.mjs'
import { tempFolder } from './lib/temp-folder.cjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(root, file), 'utf8')

// Undo ownership: the calendar keeps Ctrl+Z to itself; the App trash-undo must not fire alongside it.
assert.ok(/const onKey = \(event: KeyboardEvent\) => \{\s*if \(event\.defaultPrevented\) return/u.test(read('src/components/CalendarView.tsx')), 'CalendarView key handler must respect defaultPrevented')
assert.ok(read('src/App.tsx').includes("!isModalOpen() && !window.document.querySelector('section.cal')"), 'App trash undo must skip while the calendar is open')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const q = await server.ssrLoadModule('/src/lib/calendarQol.ts')
  const model = await server.ssrLoadModule('/src/lib/calendarModel.ts')

  // undo history: newest last, capped, no duplicate of the same snapshot
  const a = { n: 1 }, b = { n: 2 }
  let history = q.pushHistory([], a)
  history = q.pushHistory(history, b)
  assert.deepEqual(history, [a, b])
  assert.deepEqual(q.pushHistory(history, b), [a, b], 'the same snapshot twice is one step')
  assert.equal(q.pushHistory(Array.from({ length: 30 }, (_, i) => ({ i })), { i: 99 }).length, 30, 'history is capped')
  const popped = q.popHistory(history)
  assert.equal(popped.snapshot, b)
  assert.deepEqual(popped.rest, [a])
  assert.equal(q.popHistory([]).snapshot, null)

  // start moves, length stays
  const timed = { allDay: false, start: '2026-09-14T09:00', end: '2026-09-14T10:30' }
  let moved = q.withStartChange(timed, '2026-09-15T13:15')
  assert.deepEqual([moved.start, moved.end], ['2026-09-15T13:15', '2026-09-15T14:45'], 'a 90 minute lesson stays 90 minutes')
  moved = q.withStartChange({ allDay: false, start: '2026-09-14T23:00', end: '2026-09-14T23:30' }, '2026-09-14T23:45')
  assert.deepEqual([moved.start, moved.end], ['2026-09-14T23:45', '2026-09-15T00:15'], 'crossing midnight is fine')
  const allDay = { allDay: true, start: '2026-09-14', end: '2026-09-16' }
  moved = q.withStartChange(allDay, '2026-09-20')
  assert.deepEqual([moved.start, moved.end], ['2026-09-20', '2026-09-22'], 'a three day event stays three days')
  assert.equal(q.withStartChange(timed, 'garbage'), timed, 'bad input changes nothing')

  // the next match of a search, outside the shown days
  const entry = (id, title, date, extra = {}) => ({ id, calendarId: 'c', title, start: `${date}T10:00`, end: `${date}T11:00`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [], ...extra })
  const book = { version: 1, calendars: [{ id: 'c', name: 'C', color: '#112233', visible: true }], events: [entry('1', 'Zahnarzt', '2026-11-02'), entry('2', 'Zahnarzt', '2026-10-05'), entry('3', 'Zahnarzt', '2026-06-01'), entry('4', 'Probe', '2026-01-07', { recurrence: 'weekly' })] }
  const shown = { start: new Date(2026, 8, 14), end: new Date(2026, 8, 21) }
  const matchOn = (query, forward, from = shown, document = book) => { const hit = model.nextSearchMatch(document, query, from, forward); return hit && model.dateKey(hit.start) }
  assert.equal(matchOn('zahnarzt', true), '2026-10-05', 'the nearest one, not the first in the list')
  assert.equal(matchOn('zahnarzt', false), '2026-06-01')
  assert.equal(matchOn('probe', true), '2026-09-23', 'a series: its next day')
  assert.equal(matchOn('probe', false), '2026-09-09')
  assert.equal(matchOn('zahnarzt', true, { start: new Date(2026, 11, 7), end: new Date(2026, 11, 14) }), '2026-11-02', 'none ahead: the nearest one before')
  assert.equal(matchOn('gibtesnicht', true), null)
  assert.equal(matchOn('  ', true), null)
  const only = (extra, date) => ({ ...book, events: [entry('x', 'Weit', date, extra)] })
  assert.equal(matchOn('weit', true, shown, only({}, '2031-05-04')), '2031-05-04', 'years away')
  assert.equal(matchOn('weit', true, shown, only({ recurrence: 'yearly', recurrenceUntil: '2020-12-31' }, '2012-02-29')), '2020-02-29', 'a series that ended long ago: its last day')
  assert.equal(matchOn('weit', true, shown, only({ recurrence: 'weekly', recurrenceDays: [1, 4], exceptionDates: ['2026-09-21', '2026-09-24'] }, '2026-01-05')), '2026-09-28', 'skipped days are no match')
  assert.equal(matchOn('weit', false, shown, only({ allDay: true, start: '2026-09-10', end: '2026-09-13' }, '2026-09-10')), '2026-09-10')
  // Asked with every letter: 2000 ended series took seconds when every day in between was built.
  const full = { ...book, events: Array.from({ length: 2000 }, (_, i) => entry(`m${i}`, 'Weit', `2023-0${1 + i % 9}-1${i % 10}`, { recurrence: ['daily', 'weekly', 'monthly', 'yearly'][i % 4], recurrenceUntil: '2026-06-01' })) }
  const took = Math.min(...[1, 2, 3].map(() => { const from = performance.now(); matchOn('weit', true, shown, full); return performance.now() - from }))
  assert.ok(took < 250, `a letter in the search with 2000 events: ${Math.round(took)} ms`)
  assert.equal(matchOn('zahnarzt', true, shown, { ...book, calendars: [{ ...book.calendars[0], visible: false }] }), null, 'hidden calendars stay hidden')

  // scroll target
  const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 8, 14 + i))
  assert.equal(q.initialScrollTop(week, new Date(2026, 8, 16, 10, 30)), 9.5 * 48, 'today in view: an hour above now')
  assert.equal(q.initialScrollTop(week, new Date(2026, 8, 16, 0, 20)), 0, 'never above midnight')
  assert.equal(q.initialScrollTop(week, new Date(2026, 9, 1, 15, 0)), 7 * 48, 'another week: 07:00')

  // remembered view
  const store = new Map()
  const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v) } }
  assert.equal(q.readStoredView(fake), 'week')
  q.storeView(fake, 'agenda')
  assert.equal(q.readStoredView(fake), 'agenda')
  store.set('fanotes.calendar.view', 'bogus')
  assert.equal(q.readStoredView(fake), 'week', 'an unknown value falls back')
  assert.equal(q.readStoredView({ getItem: () => { throw new Error('blocked') }, setItem: () => undefined }), 'week')
  assert.doesNotThrow(() => q.storeView({ getItem: () => null, setItem: () => { throw new Error('blocked') } }, 'day'))

  // the calendar used last, for each notes folder
  const calendars = [{ id: 'a', visible: false }, { id: 'b', visible: true }, { id: 'c', visible: true }]
  assert.equal(q.readLastCalendar(fake, '/one'), null)
  q.storeLastCalendar(fake, '/one', 'c')
  assert.equal(q.readLastCalendar(fake, '/one'), 'c')
  assert.equal(q.readLastCalendar(fake, '/two'), null, 'another folder has its own')
  assert.equal(q.readLastCalendar({ getItem: () => { throw new Error('blocked') }, setItem: () => undefined }, '/one'), null)
  assert.doesNotThrow(() => q.storeLastCalendar({ getItem: () => null, setItem: () => { throw new Error('blocked') } }, '/one', 'c'))
  assert.equal(q.calendarForNewEvent(calendars, 'c'), 'c')
  assert.equal(q.calendarForNewEvent(calendars, null), 'b', 'nothing remembered: the first one shown')
  assert.equal(q.calendarForNewEvent(calendars, 'a'), 'b', 'hidden')
  assert.equal(q.calendarForNewEvent(calendars, 'gone'), 'b', 'gone')
  assert.equal(q.calendarForNewEvent([{ id: 'a', visible: false }, { id: 'b', visible: false }], 'b'), 'a', 'all hidden: as before')
  assert.equal(q.calendarForNewEvent([], 'b'), undefined)

  // quick due dates (Wed 2026-09-16)
  const wed = new Date(2026, 8, 16, 18, 0)
  const starts = (shown, now) => model.wallKey(q.newEventStart(shown, now))
  assert.equal(starts(new Date(2026, 8, 16), new Date(2026, 8, 16, 10, 8)), '2026-09-16T10:15', 'today: now')
  assert.equal(starts(new Date(2026, 8, 24), new Date(2026, 8, 16, 10, 8)), '2026-09-24T10:15', 'another day: that day')
  assert.equal(starts(new Date(2026, 8, 24), new Date(2026, 8, 16, 23, 56)), '2026-09-24T23:45', 'never slips to the day after the shown one')
  assert.equal(q.quickDueDate('today', wed), '2026-09-16')
  assert.equal(q.quickDueDate('tomorrow', wed), '2026-09-17')
  assert.equal(q.quickDueDate('nextWeek', wed), '2026-09-21', 'next Monday')
  assert.equal(q.quickDueDate('nextWeek', new Date(2026, 8, 14)), '2026-09-21', 'on a Monday: a week ahead')
  assert.equal(q.quickDueDate('nextWeek', new Date(2026, 8, 20)), '2026-09-21', 'on a Sunday: the next day')
  assert.equal(q.nextDayFor('2026-09-10', wed), '2026-09-17', 'overdue moves to tomorrow')
  assert.equal(q.nextDayFor(null, wed), '2026-09-17')
  assert.equal(q.nextDayFor('2026-09-18', wed), '2026-09-19', 'future: one day later')

  // the model round-trip still holds for an undone delete
  const doc = model.emptyCalendarDocument()
  const event = model.createEvent({ calendarId: doc.calendars[0].id, title: 'Test', start: new Date(2026, 8, 14, 9), end: new Date(2026, 8, 14, 10) })
  const withEvent = model.upsertEvent(doc, event)
  const after = model.deleteEvent(withEvent, event.id)
  assert.equal(after.events.length, 0)
  assert.equal(model.parseCalendarMarkdown(model.serializeCalendarMarkdown(withEvent)).events.length, 1, 'the snapshot restores the event')

  // N1-CA6: keep-length is wall-clock length across a DST switch (Europe/Zurich: 2026-03-29 02:00 -> 03:00)
  if (process.env.TZ === 'Europe/Zurich') {
    // an evening event spanning the spring switch: 23:00 -> 03:30 is 4.5 clock hours (3.5 real hours)
    const dst = q.withStartChange({ allDay: false, start: '2026-03-28T23:00', end: '2026-03-29T03:30' }, '2026-04-05T10:00')
    assert.deepEqual([dst.start, dst.end], ['2026-04-05T10:00', '2026-04-05T14:30'], 'clock length survives the spring switch')
    const fall = q.withStartChange({ allDay: false, start: '2026-10-24T23:00', end: '2026-10-25T03:00' }, '2026-11-01T10:00')
    assert.deepEqual([fall.start, fall.end], ['2026-11-01T10:00', '2026-11-01T14:00'], 'clock length survives the autumn switch')
    const dragged = model.moveOccurrence(
      model.upsertEvent(doc, { ...event, start: '2026-03-28T23:00', end: '2026-03-29T03:30' }),
      `${event.id}@2026-03-28`, new Date(2026, 3, 5, 10, 0))
    const draggedEvent = dragged.events.find((item) => item.id === event.id)
    assert.deepEqual([draggedEvent.start, draggedEvent.end], ['2026-04-05T10:00', '2026-04-05T14:30'], 'a drag keeps the clock length too')
  } else console.log('qol night calendar: DST part needs TZ=Europe/Zurich')

  // wiring
  const cal = read('src/components/CalendarView.tsx')
  assert.match(cal, /void store\.undo\(\)/u)
  assert.match(cal, /key === 'z'/u, 'Ctrl+Z undoes')
  assert.match(cal, /key === '\/'/u, '/ focuses the search')
  assert.match(cal, /event\.key === 'Escape'\) \{ event\.preventDefault\(\); event\.stopPropagation\(\); onClose\(\)/u, 'Escape closes the editor from any field')
  assert.match(cal, /ctrlKey \|\| event\.metaKey/u, 'Ctrl+Enter saves the editor')
  assert.match(cal, /onDoubleClick=/u, 'double click on a month day creates an event')
  assert.match(cal, /readStoredView/u)
  // N1-CA2/3/4: reload on outside change, keys blocked behind dialogs, mutations from the pending document
  // That a save starts from the file as it is on disk is run in check-managed-notes.mjs.
  assert.match(cal, /createManagedNoteStore\(CALENDAR_FORMAT/u, 'the calendar saves through the shared store')
  assert.match(cal, /aria-modal="true"/u, 'global keys ignore open dialogs')
  assert.match(cal, /if \(editor \|\| window\.document\.querySelector/u)
  assert.doesNotMatch(cal, /persist\((moveOccurrence|resizeOccurrence|saveOccurrenceEdit|skipOccurrence|deleteEvent|duplicateEvent|createCalendar)\(document,/u, 'mutations never start from stale state')
  assert.match(read('src/App.tsx'), /reloadToken=\{calendarReloadToken\}/u)
  const hw = read('src/components/HomeworkBoard.tsx')
  // What a reload does to the undo steps is run in check-managed-notes.mjs (they keep what arrived).
  assert.match(hw, /persist\(store\.undo\(\)\)/u)
  assert.match(hw, /nextDayFor\(task\.dueDate\)/u)
  assert.match(hw, /readChoice\('filter'/u)
  console.log('qol night calendar: checks passed')
} finally {
  await server.close()
}

// ---- Part 2: the real desktop app (FANOTES_QOL_CAL_DESKTOP=1, needs `vite build`, xvfb-run, PLAYWRIGHT_CORE) ----------
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_QOL_CAL_DESKTOP === '1' && fs.existsSync(join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) {
  console.log('qol night calendar: desktop part skipped')
  process.exit(process.env.FANOTES_QOL_CAL_DESKTOP === '1' ? 77 : 0)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = tempFolder('fanotes-qol-cal-')
const home = join(temporary, 'home'), configHome = join(temporary, 'config'), runtime = join(temporary, 'runtime')
const vault = join(home, 'Notizen'), userData = join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(join(vault, 'Alpha.md'), '# Alpha\n')
fs.writeFileSync(join(userData, 'config.json'), `${JSON.stringify({
  version: 3, vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })
const shots = process.env.FANOTES_QOL_CAL_SHOTS || ''
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_900 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let browser = null
let failed = false
const ok = (name, pass, detail = '') => { if (!pass) failed = true; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 200)}` : ''}`) }
try {
  const deadline = Date.now() + 60_000
  while (!browser && Date.now() < deadline) {
    try { browser = await connectApp(chromium, port) } catch { await pause(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited: ${output.slice(-400)}`)
  }
  assert.ok(browser, 'no debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await pause(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const diagnostics = page.getByRole('button', { name: 'OK', exact: true })
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click()
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }
  const calendarFile = () => (fs.existsSync(join(vault, 'Kalender.md')) ? fs.readFileSync(join(vault, 'Kalender.md'), 'utf8') : '')
  const homeworkFile = () => (fs.existsSync(join(vault, 'Hausaufgaben.md')) ? fs.readFileSync(join(vault, 'Hausaufgaben.md'), 'utf8') : '')

  // Pin the renderer clock (default: 10:00 local today; FANOTES_QOL_CAL_NOW overrides) so the checks below do not depend on
  // the time of day: scroll target, snapMinutes(now) for new events and the "Tomorrow" chip all read the page clock.
  const pinned = process.env.FANOTES_QOL_CAL_NOW ? new Date(process.env.FANOTES_QOL_CAL_NOW) : new Date(new Date().setHours(10, 0, 0, 0))
  assert.ok(!Number.isNaN(pinned.getTime()), 'FANOTES_QOL_CAL_NOW must be a date')
  await page.clock.install({ time: pinned })

  // ---- calendar ----
  await page.getByRole('button', { name: 'Kalender öffnen' }).click()
  await page.waitForSelector('.cal-grid', { timeout: 20_000 })
  await pause(400)
  const scrollTop = await page.locator('.cal-scroll').evaluate((node) => node.scrollTop)
  ok('the time grid scrolls to the day on open', scrollTop > 0, scrollTop)

  await page.keyboard.press('n')
  await page.waitForSelector('.cal-editor', { timeout: 10_000 })
  const selected = await page.locator('.cal-editor-title').evaluate((input) => input.selectionStart === 0 && input.selectionEnd === input.value.length)
  ok('a new event opens with its title selected', selected)
  await page.keyboard.type('Mathe Klausur')
  const startTime = page.locator('.cal-when input[type=time]').first()
  const endTime = page.locator('.cal-when input[type=time]').nth(1)
  await startTime.fill('08:00')
  await endTime.fill('09:30')
  await startTime.fill('10:15')
  ok('changing the start keeps the length', (await endTime.inputValue()) === '11:45', await endTime.inputValue())
  await shot('calendar-editor')
  await page.locator('.cal-editor-title').focus()
  await page.keyboard.press('Control+Enter')
  await page.waitForSelector('.cal-editor', { state: 'detached', timeout: 10_000 })
  await pause(1200)
  ok('Ctrl+Enter saves the event', /Mathe Klausur/u.test(calendarFile()))

  await page.locator('.cal-event', { hasText: 'Mathe Klausur' }).first().click()
  await page.waitForSelector('.cal-editor')
  await page.locator('.cal-editor textarea').focus()
  await page.keyboard.press('Escape')
  ok('Escape closes the editor from a text field', (await page.locator('.cal-editor').count()) === 0)
  ok('...and keeps the calendar open', (await page.locator('.cal-grid').count()) === 1)

  await page.locator('.cal-event', { hasText: 'Mathe Klausur' }).first().click()
  await page.getByRole('button', { name: /^Löschen$/u }).click()
  await pause(1200)
  ok('deleting removes the event', !/Mathe Klausur/u.test(calendarFile()) || /exceptionDates":\["/u.test(calendarFile()))
  await page.waitForSelector('.cal-undo', { timeout: 5000 })
  await shot('calendar-undo-button')
  await page.locator('.cal-scroll').focus()
  await page.keyboard.press('Control+z')
  await pause(1500)
  ok('Ctrl+Z brings the deleted event back', (await page.locator('.cal-event', { hasText: 'Mathe Klausur' }).count()) >= 1 && !/"exceptionDates":\["\d/u.test(calendarFile()), calendarFile().slice(-200))

  // series choice: "Nur dieser Termin" detaches, "Ganze Serie" edits the master
  await page.locator('.cal-views button', { hasText: '3 Tage' }).click()
  await page.locator('.cal-scroll').focus()
  await page.keyboard.press('n')
  await page.waitForSelector('.cal-editor', { timeout: 10_000 })
  await page.keyboard.type('Serie Alt')
  await page.locator('.cal-editor select', { has: page.locator('option[value=daily]') }).selectOption('daily')
  ok('a new event has no scope choice', (await page.locator('.cal-scope').count()) === 0)
  await page.locator('.cal-editor-title').focus()
  await page.keyboard.press('Control+Enter')
  await page.waitForSelector('.cal-editor', { state: 'detached', timeout: 10_000 })
  await pause(1200)
  await page.locator('.cal-event', { hasText: 'Serie Alt' }).nth(1).click()
  await page.waitForSelector('.cal-scope')
  ok('a repeating event offers the scope, default "Nur dieser Termin"', await page.getByLabel('Nur dieser Termin').isChecked())
  await page.locator('.cal-editor-title').fill('Nur morgen')
  await page.locator('.cal-editor-title').focus()
  await page.keyboard.press('Control+Enter')
  await page.waitForSelector('.cal-editor', { state: 'detached', timeout: 10_000 })
  await pause(1200)
  ok('"Nur dieser Termin" detaches that day', /Nur morgen/u.test(calendarFile()) && /Serie Alt/u.test(calendarFile()))
  await page.locator('.cal-event', { hasText: 'Serie Alt' }).nth(1).click()
  await page.waitForSelector('.cal-scope')
  await page.getByLabel('Ganze Serie').check()
  await page.locator('.cal-editor-title').fill('Serie Neu')
  await page.locator('.cal-editor-title').focus()
  await page.keyboard.press('Control+Enter')
  await page.waitForSelector('.cal-editor', { state: 'detached', timeout: 10_000 })
  await pause(1200)
  ok('"Ganze Serie" renames the series and keeps the detached day', /Serie Neu/u.test(calendarFile()) && !/Serie Alt/u.test(calendarFile()) && /Nur morgen/u.test(calendarFile()), calendarFile().slice(-300))
  // tidy up so later steps see an empty calendar
  await page.locator('.cal-event', { hasText: 'Nur morgen' }).first().click()
  await page.getByRole('button', { name: /^Löschen$/u }).click()
  await pause(600)
  await page.locator('.cal-event', { hasText: 'Serie Neu' }).first().click()
  await page.getByRole('button', { name: 'Serie löschen', exact: true }).click()
  await pause(1000)
  ok('the series is removed again', !/Serie Neu|Nur morgen/u.test(calendarFile()), calendarFile().slice(-200))

  await page.keyboard.press('/')
  ok('/ focuses the search', await page.locator('.cal-search input').evaluate((input) => input === document.activeElement))
  await page.keyboard.type('xyz')
  await page.keyboard.press('Escape')
  ok('Escape clears the search', (await page.locator('.cal-search input').inputValue()) === '')

  await page.keyboard.press('4')
  await page.waitForSelector('.cal-month-cell')
  const chipWidth = await page.locator('.cal-month-cell .cal-chip').first().evaluate((node) => node.getBoundingClientRect().width)
  ok('month chips are full width, not 24px dots', chipWidth > 60, chipWidth)
  await shot('calendar-month')
  await page.locator('.cal-month-cell.is-today').dblclick({ position: { x: 60, y: 70 } })
  await page.waitForSelector('.cal-editor', { timeout: 5000 })
  ok('double click on a month day opens a new all-day event', await page.locator('.cal-editor .cal-check input').isChecked())
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Heute' }).click()
  await page.locator('.cal-views button', { hasText: 'Agenda' }).click()
  await page.getByRole('button', { name: 'Schließen', exact: true }).first().click().catch(() => undefined)
  // reopen: the view is remembered
  await page.getByRole('button', { name: 'Notizen', exact: true }).click()
  await page.getByRole('button', { name: 'Kalender öffnen' }).click()
  await page.waitForSelector('.cal-views')
  ok('the last view is remembered', (await page.locator('.cal-views .is-active').innerText()) === 'Agenda', await page.locator('.cal-views .is-active').innerText())
  await page.locator('.cal-views button', { hasText: 'Woche' }).click()

  // ---- tasks ----
  await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
  await page.waitForSelector('.homework-composer', { timeout: 20_000 })
  await page.locator('.homework-composer input[required]').fill('Vokabeln Unit 4')
  await page.locator('.homework-chips button', { hasText: 'Morgen' }).click()
  await page.locator('.homework-composer textarea').focus()
  await page.keyboard.press('Control+Enter')
  await pause(1500)
  ok('Ctrl+Enter in the notes adds the entry', /Vokabeln Unit 4/u.test(homeworkFile()))
  ok('the title field is focused again', await page.locator('.homework-composer input[required]').evaluate((input) => input === document.activeElement))
  const tomorrow = new Date(await page.evaluate(() => Date.now()) + 86_400_000)
  const tomorrowKey = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
  ok('the Tomorrow chip set the due date', homeworkFile().includes(tomorrowKey), homeworkFile().slice(-300))
  await shot('tasks-composer')

  const card = page.locator('.homework-card', { hasText: 'Vokabeln Unit 4' })
  await card.hover()
  await card.getByRole('button', { name: 'Einen Tag später' }).click()
  await pause(1200)
  ok('"one day later" moves the due date', !homeworkFile().includes(tomorrowKey) || (homeworkFile().match(new RegExp(tomorrowKey, 'gu')) ?? []).length === 0, homeworkFile().slice(-200))

  await card.getByRole('button', { name: 'Bearbeiten' }).click()
  await page.locator('.homework-edit-title').fill('Vokabeln Unit 5')
  await shot('tasks-edit')
  await page.keyboard.press('Enter')
  await pause(1200)
  ok('editing renames the entry', /Vokabeln Unit 5/u.test(homeworkFile()) && !/Unit 4/u.test(homeworkFile()))

  await page.locator('.homework-card', { hasText: 'Unit 5' }).getByRole('button', { name: 'Eintrag löschen' }).click()
  await pause(1200)
  ok('deleting removes the entry', !/Unit 5/u.test(homeworkFile()))
  await page.getByRole('button', { name: /Rückgängig/u }).first().click()
  await pause(1500)
  ok('Undo restores the deleted entry', /Unit 5/u.test(homeworkFile()))
  await shot('tasks-undo')
  await page.locator('.homework-filters button', { hasText: 'Alle' }).click()
  await page.getByRole('button', { name: 'Notizen', exact: true }).click()
  await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
  await page.waitForSelector('.homework-filters')
  ok('the last filter is remembered', (await page.locator('.homework-filters .is-active').innerText()) === 'Alle')
} finally {
  try { await browser?.close() } catch { /* ignore */ }
  try { process.kill(-child.pid) } catch { /* gone */ }
}
if (failed) { console.log(output.slice(-600)); process.exit(1) }
console.log('qol night calendar: desktop checks passed')
