// Calendar, Tasks and study time do what is clicked: the real app (Electron under Xvfb, a temp profile, a made-up
// timetable, made-up events and tasks), with real clicks and keys.
//   1 calendar: the first click after a drag opens the entry; a right click on the grid opens nothing; an end can be
//     dragged to midnight; the dots of the small month cover the whole month; an entry that runs since last week is in
//     the agenda
//   2 the timetable has its own colour next to the calendar "Schule", and each can be hidden alone
//   3 tasks: a filter without a match does not say there are no entries; "Heute" fits its button; notes can be changed
//   4 study time: the boxes lie beside each other, none floats over the page
//   5 overview: loose notes are no folder, the first note of an empty folder is made in that folder
//   6 cards: importing a file whose cards are all there says so
//   SCHOOL_PAGES_SHOTS=<directory>   keeps a picture of every page
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`school pages: skipped (${skip})`); process.exit(77) }
const { ok, failed, count } = createReporter()
const shots = process.env.SCHOOL_PAGES_SHOTS

const pad = (value) => String(value).padStart(2, '0')
const day = (offset) => { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
const event = (id, title, start, end, extra = {}) => ({ id, calendarId: 'personal', title, start, end, allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [], ...extra })
// A day of this month that is not in this week's view.
const today = new Date()
const far = today.getDate() > 15 ? 3 : 25
const farDay = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(far)}`

const profile = createProfile('school-pages-')
fs.mkdirSync(path.join(profile.vault, 'Mathematik'))
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
fs.writeFileSync(path.join(profile.vault, 'Mathematik', 'Funktionen.md'), '# Funktionen\n')
fs.mkdirSync(path.join(profile.vault, 'Chemie'))
fs.mkdirSync(path.join(profile.vault, 'Physik'))
fs.writeFileSync(path.join(profile.vault, 'Kalender.md'), `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify({ version: 1,
  calendars: [{ id: 'personal', name: 'Persönlich', color: '#7f6df2', visible: true }, { id: 'school', name: 'Schule', color: '#3f8cff', visible: true }],
  events: [
    event('e-drag', 'Probe Orchester', `${day(0)}T14:00`, `${day(0)}T15:00`),
    event('e-late', 'Filmabend', `${day(0)}T20:00`, `${day(0)}T21:00`),
    event('e-own', 'Eigener Schultermin', `${day(0)}T16:00`, `${day(0)}T17:00`, { calendarId: 'school' }),
    event('e-camp', 'Lagerwoche', day(-6), day(3), { allDay: true }),
    event('e-far', 'Zahnarzt', `${farDay}T10:00`, `${farDay}T11:00`),
  ] }, null, 2)}\n-->\n`)
fs.writeFileSync(path.join(profile.vault, 'Hausaufgaben.md'), `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks: [
  { id: 't-1', title: 'Aufsatz lesen', notes: 'Seite 12', subject: 'Deutsch', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z' },
] }, null, 2)}\n-->\n`)
const lesson = { id: 'l1', start: `${day(0)}T10:00:00`, end: `${day(0)}T10:45:00`, text: 'Physik', comment: '', room: 'B101', teachers: ['MUE'], courseId: 'Physik', courseName: 'Physik', status: '', eventType: '0_stp', timetableText: '', substitute: '', marker: '' }
const school = path.join(profile.temporary, 'school.json')
fs.writeFileSync(school, JSON.stringify({ revision: 1, linked: true, fetchedAt: new Date().toISOString(), grades: [], exams: [], events: [lesson] }))
process.env.FANOTES_SCHOOL_FAKE = school
const saved = (file, key, id) => { const text = fs.readFileSync(path.join(profile.vault, file), 'utf8'); return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))[key].find((entry) => entry.id === id) }

const app = launch(profile)
let browser = null
const end = async () => { await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('school pages: timed out'); await end(); process.exit(1) }, 150_000).unref()
let broken = false
try {
  const opened = await connect(app)
  browser = opened.browser
  const { page } = opened
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  const settled = async (name, check) => { let last; const done = await until(async () => { try { last = await check() } catch (error) { last = String(error) } return last === true }, name, 5000).then(() => true, () => false); ok(name, done, done ? '' : JSON.stringify(last)) }
  const part = async (name, run) => { try { await run() } catch (error) { ok(name, false, String(error).split('\n')[0]); await page.keyboard.press('Escape') } }
  const dialog = page.locator('.cal-editor')
  const cancel = async () => { if (await dialog.count()) await dialog.getByRole('button', { name: 'Abbrechen' }).click() }
  const block = (name) => page.locator('.cal-event', { hasText: name })
  const view = (name) => page.locator('.cal-views button', { hasText: new RegExp(`^${name}$`, 'u') }).click()
  const drag = async (from, to) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, (from.y + to.y) / 2, { steps: 4 }); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up() }

  await page.getByRole('button', { name: 'Kalender öffnen' }).click()
  await page.waitForSelector('.cal-views')

  await part('1 the calendar', async () => {
    await view('Woche')
    await sleep(700)
    ok('1 the small month has a dot on a day outside the week shown', await page.locator('.cal-mini-grid button:not(.is-out)', { hasText: new RegExp(`^${far}$`, 'u') }).locator('i').count() === 1)
    await shot('calendar-week')
    await view('Tag')
    // In the middle: shortly after midnight 14:00 is at the lower edge, and beyond the edge an event goes no further.
    await block('Probe Orchester').evaluate((node) => node.scrollIntoView({ block: 'center' }))
    await sleep(500)
    const box = await block('Probe Orchester').boundingBox()
    await drag({ x: box.x + 30, y: box.y + 8 }, { x: box.x + 30, y: box.y + 8 + 48 })
    await settled('1 dragged one hour down', () => saved('Kalender.md', 'events', 'e-drag').start.endsWith('T15:00') || saved('Kalender.md', 'events', 'e-drag').start)
    ok('1 the drag itself opens nothing', await dialog.count() === 0)
    await block('Probe Orchester').click({ position: { x: 15, y: 8 } })
    ok('1 the first click after a drag opens the entry', await dialog.waitFor({ timeout: 2000 }).then(() => true, () => false))
    await shot('calendar-dialog')
    const sizes = await page.evaluate(() => [...document.querySelectorAll('.cal-editor input[type=date], .cal-editor input[type=time]')].map((input) => Math.round(input.getBoundingClientRect().height)))
    ok('1 day and time fields have one height', sizes.length > 0 && new Set(sizes).size === 1, sizes.join(','))
    const actions = await page.evaluate(() => [...document.querySelectorAll('.cal-editor-actions button')].map((button) => [button.textContent, Math.round(button.getBoundingClientRect().top)]))
    ok('1 its buttons stand in one row, and one that does not repeat is just deleted', new Set(actions.map(([, top]) => top)).size === 1 && actions.some(([label]) => label === 'Löschen'), JSON.stringify(actions))
    const full = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    await page.setViewportSize({ width: 900, height: 420 })
    await sleep(300)
    const low = await page.evaluate(() => {
      const form = document.querySelector('.cal-editor')
      form.scrollTop = form.scrollHeight
      const inside = (node) => { const { top, bottom } = node.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight }
      return [inside(form), inside(form.querySelector('button[type=submit]'))]
    })
    ok('1 in a low window it scrolls, so its buttons can be reached', low.every(Boolean), low.join())
    await page.setViewportSize(full)
    await sleep(300)
    await cancel()
    const column = page.locator('.cal-day-col').first()
    await column.click({ button: 'right', position: { x: 200, y: 12 * 48 + 10 } })
    await sleep(400)
    ok('1 a right click on the grid opens no new entry', await dialog.count() === 0)
    await cancel()
    await block('Filmabend').scrollIntoViewIfNeeded()
    await page.locator('.cal-scroll').evaluate((node) => { node.scrollTop = node.scrollHeight })
    await sleep(400)
    const late = await block('Filmabend').boundingBox()
    const grid = await column.boundingBox()
    await drag({ x: late.x + 60, y: late.y + late.height - 2 }, { x: late.x + 60, y: grid.y + grid.height - 1 })
    await settled('1 an end can be dragged to midnight', () => saved('Kalender.md', 'events', 'e-late').end === `${day(1)}T00:00` || saved('Kalender.md', 'events', 'e-late').end)
    await view('Agenda')
    ok('1 an entry that runs since last week is in the agenda, once', await page.locator('.cal-agenda-item', { hasText: 'Lagerwoche' }).count() === 1)
    await shot('calendar-agenda')
  })

  await part('2 the timetable', async () => {
    await view('Tag')
    await block('Physik').waitFor()
    const colours = await page.evaluate(() => { const of = (name) => getComputedStyle([...document.querySelectorAll('.cal-event')].find((node) => node.textContent.includes(name))).borderLeftColor; return [of('Physik'), of('Eigener Schultermin')] })
    ok('2 the timetable has its own colour, not the one of the calendar Schule', colours[0] === 'rgb(59, 130, 160)' && colours[1] === 'rgb(63, 140, 255)', colours.join(' / '))
    const box = (row) => page.locator('.cal-row', { has: page.locator(row) }).locator('input[type=checkbox]')
    const own = page.locator('.cal-list .cal-row:not(.cal-row-school)').nth(1).locator('input[type=checkbox]')
    await box('span:text("Stundenplan")').click()
    await settled('2 hiding the timetable hides its lessons only', async () => (await block('Physik').count() === 0 && await block('Eigener Schultermin').count() === 1) || [await block('Physik').count(), await block('Eigener Schultermin').count()])
    await box('span:text("Stundenplan")').click()
    await own.click()
    await settled('2 hiding Schule hides its own entries only', async () => (await block('Physik').count() === 1 && await block('Eigener Schultermin').count() === 0) || [await block('Physik').count(), await block('Eigener Schultermin').count()])
    // A choice made in an older version is stored in the same two places: 'visible' in Kalender.md and this key.
    const afterStart = async (timetable) => {
      await page.evaluate((value) => localStorage.setItem('fanotes.calendar.school', value), timetable)
      await page.reload()
      await page.waitForSelector('.note-tab', { timeout: 60_000 })
      if (!await page.locator('.cal-views').count()) await page.getByRole('button', { name: /^Kalender/u }).first().click()
      await view('Tag')
      await sleep(1000)
      return [await block('Physik').count(), await block('Eigener Schultermin').count()].join()
    }
    ok('2 after a restart Schule is still hidden and the timetable shown', await afterStart('on') === '1,0')
    ok('2 a timetable hidden before the update stays hidden, Schule too', await afterStart('off') === '0,0')
    await own.click()
    await settled('2 and Schule comes back alone', async () => (await block('Physik').count() === 0 && await block('Eigener Schultermin').count() === 1))
  })

  await part('3 the tasks', async () => {
    await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
    await page.waitForSelector('.homework-card')
    await page.locator('.homework-filters button', { hasText: 'Erledigt' }).click()
    const empty = await page.locator('.homework-empty').innerText()
    ok('3 a filter without a match does not say there are no entries', /Keine passenden Einträge/u.test(empty) && !/erste Hausaufgabe/u.test(empty), empty.replace(/\s+/gu, ' '))
    await shot('tasks-filter')
    await page.locator('.homework-filters button', { hasText: 'Offen' }).click()
    await page.locator('.homework-views button', { hasText: 'Woche' }).click()
    ok('3 "Heute" fits its button', await page.locator('.homework-calendar-nav button', { hasText: 'Heute' }).evaluate((node) => node.scrollWidth <= node.clientWidth))
    await shot('tasks-week')
    await page.locator('.homework-views button', { hasText: 'Liste' }).click()
    const card = page.locator('.homework-card', { hasText: 'Aufsatz lesen' })
    ok('3 the button that deletes says so', Boolean(await card.locator('.homework-delete').last().getAttribute('title')))
    await card.hover()
    await card.getByRole('button', { name: 'Bearbeiten' }).click()
    await page.locator('.homework-edit textarea').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' bis 14')
    await shot('tasks-edit')
    await page.locator('.homework-edit button', { hasText: 'Speichern' }).click()
    await settled('3 the notes of a task can be changed', () => saved('Hausaufgaben.md', 'tasks', 't-1').notes === 'Seite 12 bis 14' || saved('Hausaufgaben.md', 'tasks', 't-1').notes)
  })

  await part('4 study time', async () => {
    await page.keyboard.press('Control+Shift+P')
    await sleep(400)
    await page.keyboard.type('Lernzeit')
    await sleep(300)
    await page.keyboard.press('Enter')
    await page.waitForSelector('.study-overview h2')
    await sleep(300)
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.study-overview h2')].map((head) => { const node = head.parentElement; const box = node.getBoundingClientRect(); return { position: getComputedStyle(node).position, left: box.left, right: box.right, top: box.top } }))
    ok('4 the boxes lie beside each other, none floats over the page', boxes.length === 2 && boxes.every((box) => box.position === 'static') && boxes[0].right <= boxes[1].left && Math.abs(boxes[0].top - boxes[1].top) < 2, JSON.stringify(boxes))
    await shot('study-time')
  })

  const command = async (name) => { await page.keyboard.press('Control+Shift+P'); await sleep(400); await page.keyboard.type(name); await sleep(300); await page.keyboard.press('Enter') }
  await part('5 the overview', async () => {
    await command('Übersicht')
    await page.locator('.vault-overview').waitFor()
    const row = (name) => page.locator(`.vault-overview__folder-row[data-path="${name}"]`)
    ok('5 loose notes are not counted as a folder', await page.locator('.vault-overview__stats strong').first().innerText() === '3', await page.locator('.vault-overview__stats').innerText())
    await shot('overview')
    await row('Chemie').click()
    await settled('5 the first note of an empty folder is made in that folder', () => fs.readdirSync(path.join(profile.vault, 'Chemie')).length > 0)
  })

  await part('6 the cards', async () => {
    await page.locator('.file-tree__row', { hasText: 'Start' }).first().click()
    await sleep(600)
    await command('Karteikarten')
    await page.locator('.flashcard-dialog').waitFor()
    const file = path.join(profile.temporary, 'karten.tsv')
    fs.writeFileSync(file, 'borrow\tleihen\nlend\tausleihen\n')
    const load = () => page.locator('.flashcard-dialog input[type=file]').setInputFiles(file)
    await load()
    await settled('6 a file with two cards is taken in', async () => /2 Karten importiert/u.test(await page.locator('.flashcard-dialog__tools').innerText()))
    await load()
    await settled('6 the same file again says that its cards are there already', async () => /schon in dieser Notiz/u.test(await page.locator('.flashcard-dialog__tools').innerText()) || await page.locator('.flashcard-dialog__tools').innerText())
    await shot('cards')
  })
} catch (error) {
  broken = true
  console.error(`school pages: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `school pages: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `school pages: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
