// The calendar in any week and at any hour: the real app (Electron under Xvfb, a temp profile, made-up events) with a set
// clock, among them the week from 28 December to 3 January, which crosses the month and the year and has the longest title.
//   bar    in German, French, Italian and English, from 390 px up: at most three rows, no button alone in the last one,
//          nothing sticks out of the bar; week number, today's mark and "Heute" are right
//   drag   an event moved by an hour is moved by an hour, whatever part of the day is in sight; let go beyond the edge of
//          the hours, or beside them, it lands on the last place that was in sight, where it was drawn
// One part alone: node scripts/check-calendar-any-week-electron.mjs drag      CALENDAR_WEEK_SHOTS=<directory> keeps pictures
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`calendar weeks: skipped (${skip})`); process.exit(77) }
const only = process.argv.slice(2)
const shots = process.env.CALENDAR_WEEK_SHOTS
if (shots) fs.mkdirSync(shots, { recursive: true })
const { ok, failed, count } = createReporter()
let broken = false

/** Day, week number: the new year's week from every side, an ordinary week, one across two months, the last and first week of other years. */
const DAYS = [['2026-12-28', 53], ['2026-12-29', 53], ['2026-12-31', 53], ['2027-01-01', 53], ['2027-01-03', 53], ['2026-11-11', 46], ['2026-09-30', 40], ['2027-12-29', 52], ['2024-12-30', 1]]
const at = (day, clock) => new Date(`${day}T${clock}:00`)
const event = (id, title, day, from, to) => ({ id, calendarId: 'personal', title, start: `${day}T${from}`, end: `${day}T${to}`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [] })

const withApp = async (language, run) => {
  const profile = createProfile('calendar-week-', { uiLanguage: language })
  fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
  const write = () => fs.writeFileSync(path.join(profile.vault, 'Kalender.md'), `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify({ version: 1,
    calendars: [{ id: 'personal', name: 'Persönlich', color: '#7f6df2', visible: true }], events: DAYS.map(([day]) => event(`e-${day}`, 'Orchester', day, '14:00', '15:00')) }, null, 2)}\n-->\n`)
  write()
  const app = launch(profile)
  let browser = null
  const end = async () => { await stop(app, browser).catch(() => undefined); profile.dispose() }
  const limit = setTimeout(async () => { console.error(`calendar weeks: timed out (${language})`); await end(); process.exit(1) }, 120_000)
  try {
    const opened = await connect(app)
    browser = opened.browser
    const { page } = opened
    page.setDefaultTimeout(6000)
    await dismissNotices(page)
    await page.clock.install({ time: at(DAYS[0][0], '10:00') })
    const calendar = page.locator('.ribbon > button').filter({ has: page.locator('svg.lucide-calendar-days, svg.lucide-calendar') }).first()
    /** The calendar opened anew at this moment. */
    const openAt = async (day, clock) => {
      if (await page.locator('.cal-toolbar').count()) await page.locator('.cal-side-head .cal-icon').evaluate((node) => node.click())
      await page.locator('.cal-toolbar').waitFor({ state: 'detached' })
      await page.clock.setSystemTime(at(day, clock))
      await calendar.evaluate((node) => node.click())
      await page.locator('.cal-toolbar').waitFor()
      await sleep(150)
    }
    const saved = (id) => { const text = fs.readFileSync(path.join(profile.vault, 'Kalender.md'), 'utf8'); return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).events.find((entry) => entry.id === id) }
    const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
    await run({ page, openAt, saved, shot })
  } catch (error) {
    broken = true
    console.error(`calendar weeks (${language}): ${error?.stack ?? error}`)
  } finally { clearTimeout(limit); await end() }
}

const bar = (page) => page.evaluate(() => {
  const toolbar = document.querySelector('.cal-toolbar')
  const lines = []
  for (const node of toolbar.children) {
    const box = node.getBoundingClientRect()
    if (!box.width) continue
    const middle = box.top + box.height / 2
    const line = lines.find((entry) => Math.abs(entry.middle - middle) < 12)
    if (line) line.count += 1
    else lines.push({ middle, count: 1 })
  }
  const outside = [...toolbar.querySelectorAll('button, h2, label')].filter((node) => { const box = node.getBoundingClientRect(); const around = toolbar.getBoundingClientRect(); return box.width && (box.left < around.left - 0.5 || box.right > around.right + 0.5) }).length
  return { rows: lines.map((line) => line.count), outside, title: toolbar.querySelector('h2').textContent }
})

const languages = ['de', 'fr', 'it', 'en']
if (!only.length || only.includes('bar')) for (const language of languages) await withApp(language, async ({ page, openAt, shot }) => {
  const wrong = []
  const weeks = []
  const marks = []
  for (const [day, week] of DAYS) {
    await page.setViewportSize({ width: 1400, height: 900 })
    await openAt(day, '10:00')
    const tab = (index) => page.locator('.cal-views button').nth(index)
    await tab(2).click()
    const state = await page.evaluate(() => ({ number: document.querySelector('.cal-toolbar h2 small')?.textContent.match(/\d+/u)?.[0], today: [...document.querySelectorAll('.cal-dayheads .is-today b, .cal-mini-grid .is-today')].map((node) => node.textContent.trim()), now: document.querySelector('.cal-now')?.closest('.cal-day-col')?.dataset.day }))
    if (state.number !== String(week)) weeks.push(`${day}: ${state.number}`)
    if (state.now !== day || state.today.length !== 2 || state.today.some((text) => Number(text) !== Number(day.slice(8)))) marks.push(`${day}: ${JSON.stringify(state)}`)
    for (const width of [390, 430, 480, 560, 700, 820, 960, 1100, 1240]) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)) }))
      for (const [index, view] of [[0, 'day'], [1, 'three'], [2, 'week'], [3, 'month'], [4, 'agenda']]) {
        await tab(index).evaluate((node) => node.click())
        const { rows, outside, title } = await bar(page)
        if (rows.length > 3 || rows.at(-1) < 2 && rows.length > 1 || outside) wrong.push(`${day} ${width} ${view} ${rows.join('-')}${outside ? ` ${outside} outside` : ''} "${title}"`)
        if (view === 'week' && width === 390 && (day === '2026-12-28' || day === '2026-11-11')) await shot(`bar-${language}-${day}`)
      }
    }
  }
  ok(`bar, ${language}: at most three rows, no button alone in the last, nothing outside`, !wrong.length, wrong.length ? `${wrong.length}: ${wrong.slice(0, 14).join(' | ')}` : '')
  ok(`bar, ${language}: the week number`, !weeks.length, weeks.join())
  ok(`bar, ${language}: today is marked in the week and in the small month`, !marks.length, marks.join())
})

if (!only.length || only.includes('drag')) await withApp('de', async ({ page, openAt, saved, shot }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  const hours = page.locator('.cal-scroll')
  let block = null
  const settled = async (name, id, wanted) => { let last; await until(async () => { last = saved(id).start; return last === wanted }, name, 4000).catch(() => undefined); ok(name, last === wanted, last) }
  const open = async (day, clock, view) => {
    await openAt(day, clock)
    block = page.locator(`.cal-day-col[data-day="${day}"] .cal-event`)
    await page.locator('.cal-views button', { hasText: new RegExp(`^${view}$`, 'u') }).click()
    await block.scrollIntoViewIfNeeded()
    await sleep(200)
  }
  const press = async (box, y = 8) => { await page.mouse.move(box.x + 30, box.y + y); await page.mouse.down() }
  for (const [index, [day, clock]] of [['2026-12-28', '00:35'], ['2026-12-29', '10:00'], ['2026-12-31', '23:50'], ['2027-01-01', '00:05'], ['2027-01-03', '07:00'], ['2026-11-11', '13:00'], ['2026-09-30', '01:02']].entries()) {
    await open(day, clock, index % 2 ? 'Woche' : 'Tag')
    // In the middle of the hours in sight, so the pointer stays in them.
    await block.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    const box = await block.boundingBox()
    await press(box)
    await page.mouse.move(box.x + 30, box.y + 32, { steps: 4 })
    await page.mouse.move(box.x + 30, box.y + 56, { steps: 4 })
    await page.mouse.up()
    await settled(`drag: ${day}, ${clock}: one hour down is one hour`, `e-${day}`, `${day}T15:00`)
  }
  /** The hours scrolled so that the event ends `below` px above their lower edge. */
  const nearEdge = (below) => block.evaluate((node, px) => { const around = node.closest('.cal-scroll'); around.scrollTop += node.getBoundingClientRect().bottom - around.getBoundingClientRect().bottom + px }, below)
  const drawn = () => page.evaluate(() => { const draft = document.querySelector('.cal-draft'); const box = draft.getBoundingClientRect(); const around = draft.closest('.cal-scroll').getBoundingClientRect(); const minutes = Math.round(parseFloat(draft.style.top) / 48 * 60); return { time: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`, shown: box.top < around.bottom && box.bottom > around.top } })
  // A quick hand: one move from the event to far below the hours.
  await open('2027-12-29', '00:35', 'Woche')
  await nearEdge(60)
  const box = await block.boundingBox()
  const edge = await hours.boundingBox()
  await press(box)
  await page.mouse.move(box.x + 30, edge.y + edge.height + 25)
  const draft = await page.evaluate(() => Boolean(document.querySelector('.cal-draft')))
  ok('drag: a quick move out of the hours takes the event along', draft)
  const place = draft ? await drawn() : { time: '', shown: false }
  ok('drag: it is drawn at the edge, in sight', place.shown && place.time > '15:00', JSON.stringify(place))
  await shot('drag-edge')
  await page.mouse.up()
  await settled('drag: let go there it lands where it was drawn', 'e-2027-12-29', `2027-12-29T${place.time}`)
  // Beside the hours: over the list of calendars at the left, one hour further down.
  await open('2024-12-30', '10:00', 'Tag')
  await block.evaluate((node) => node.scrollIntoView({ block: 'center' }))
  const start = await block.boundingBox()
  const left = await hours.boundingBox()
  await press(start)
  await page.mouse.move(left.x - 40, start.y + 56)
  await page.mouse.up()
  await settled('drag: beside the hours the height counts', 'e-2024-12-30', '2024-12-30T15:00')
})

console.log(broken || failed() ? `calendar weeks: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `calendar weeks: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
