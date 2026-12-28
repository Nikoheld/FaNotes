// Small daily steps in the school pages: the real app (Electron under Xvfb, a temp profile, made-up events, tasks and a
// story), with real clicks and keys.
//   newevent  a new event is on the day that is shown
//   search    Enter in the calendar's search goes to a match outside the days shown
//   planner   in the week of the tasks a task opens with a click, and a click on a day leads to the title field
//   hidden    a done task, and one with another task's form still open that cannot be saved: what opens is always in sight
//   edit      type and priority of a task can be changed later, Ctrl+Enter in its notes saves
//   story     Ctrl+F takes the marked word, works again while the search is open, the match at the caret is
//             the current one from the start, and "Ersetzen" changes that one
// One part alone: node scripts/check-school-qol-electron.mjs newevent      SCHOOL_QOL_SHOTS=<directory> keeps pictures
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`school steps: skipped (${skip})`); process.exit(77) }
const only = process.argv.slice(2)
const { ok, failed, count } = createReporter()
const shots = process.env.SCHOOL_QOL_SHOTS

const pad = (value) => String(value).padStart(2, '0')
const day = (offset) => { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
const event = (id, title, date, from, to) => ({ id, calendarId: 'personal', title, start: `${date}T${from}`, end: `${date}T${to}`, allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [] })
const profile = createProfile('school-qol-')
fs.mkdirSync(path.join(profile.vault, 'Deutsch'))
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
fs.writeFileSync(path.join(profile.vault, 'Kalender.md'), `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify({ version: 1,
  calendars: [{ id: 'personal', name: 'Persönlich', color: '#7f6df2', visible: true }],
  events: [event('e-1', 'Zahnarzt', day(70), '06:00', '07:00'), event('e-2', 'Zahnarzt', day(-70), '10:00', '11:00'), event('e-3', 'Orchester', day(0), '14:00', '15:00')],
}, null, 2)}\n-->\n`)
const task = (id, title, extra) => ({ id, title, notes: '', subject: 'Deutsch', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', ...extra })
fs.writeFileSync(path.join(profile.vault, 'Hausaufgaben.md'), `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks: [
  task('t-1', 'Aufsatz lesen', { dueDate: day(0) }), task('t-2', 'Gedicht lernen', {}),
  task('t-3', 'Vokabeln', { dueDate: day(0), done: true }), task('t-4', 'Plakat malen', { dueDate: day(0) }),
] }, null, 2)}\n-->\n`)
const list = (file, key) => { const text = fs.readFileSync(path.join(profile.vault, file), 'utf8'); return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))[key] }

const app = launch(profile)
let browser = null
const end = async () => { await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('school steps: timed out'); await end(); process.exit(1) }, 240_000).unref()
let broken = false
try {
  const opened = await connect(app)
  browser = opened.browser
  const { page } = opened
  page.setDefaultTimeout(6000)
  await dismissNotices(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  const settled = async (name, check) => { let last; const done = await until(async () => { try { last = await check() } catch (error) { last = String(error) } return last === true }, name, 5000).then(() => true, () => false); ok(name, done, done ? '' : JSON.stringify(last)) }
  const part = async (name, run) => { if (only.length && !only.includes(name)) return; try { await run() } catch (error) { ok(name, false, String(error).split('\n')[0]); await shot(`${name}-stopped`); await page.keyboard.press('Escape') } }
  const focused = (selector) => page.evaluate((wanted) => document.activeElement?.matches(wanted) ?? false, selector)

  const today = page.locator('.cal-toolbar .cal-today')
  const openCalendar = async () => { if (await page.locator('.cal-views').count()) return; await page.getByRole('button', { name: 'Kalender öffnen' }).click(); await page.waitForSelector('.cal-views') }
  await part('newevent', async () => {
    await openCalendar()
    const dialog = page.locator('.cal-editor')
    const startDay = () => dialog.locator('input[type=date]').first().inputValue()
    const cancel = () => dialog.getByRole('button', { name: 'Abbrechen' }).click()
    const next = page.locator('.cal-toolbar').getByRole('button', { name: 'Nächster Zeitraum' })
    await page.locator('.cal-views button', { hasText: /^Tag$/u }).click()
    for (let step = 0; step < 3; step += 1) await next.click()
    await page.locator('.cal-primary').click()
    await dialog.waitFor()
    ok('new event: "Neuer Termin" is on the day that is shown', await startDay() === day(3), await startDay())
    await shot('calendar-new')
    await cancel()
    await page.keyboard.press('n')
    ok('new event: the key N, too', await startDay() === day(3), await startDay())
    await cancel()
    await page.locator('.cal-empty-action').click()
    ok('new event: and the button of an empty day', await startDay() === day(3), await startDay())
    await cancel()
    await today.click()
    await page.locator('.cal-primary').click()
    const [hours, minutes] = (await dialog.locator('input[type=time]').first().inputValue()).split(':').map(Number)
    const clock = new Date()
    const off = Math.abs(hours * 60 + minutes - clock.getHours() * 60 - clock.getMinutes())
    ok('new event: today it is still now', off <= 9 || off >= 1431, `${await startDay()} ${hours}:${minutes}`)
    await cancel()
  })

  await part('search', async () => {
    await openCalendar()
    const search = page.locator('.cal-search input')
    const found = page.locator('.cal-event', { hasText: 'Zahnarzt' })
    await page.locator('.cal-views button', { hasText: /^Woche$/u }).click()
    await search.fill('zahnarzt')
    await sleep(300)
    await shot('calendar-search')
    await search.press('Enter')
    await settled('search: Enter goes to the next match weeks away, in sight', async () => await found.count() === 1 && await found.evaluate((node) => { const box = node.getBoundingClientRect(); const around = node.closest('.cal-scroll').getBoundingClientRect(); return box.top >= around.top - 1 && box.bottom <= around.bottom + 1 }))
    const columns = () => page.locator('.cal-day-col').evaluateAll((nodes) => nodes.map((node) => node.dataset.day))
    ok('search: it is the week of the later one', (await columns()).includes(day(70)), (await columns()).join())
    await shot('calendar-found')
    ok('search: the search keeps the keyboard', await focused('.cal-search input'))
    await search.press('Shift+Enter')
    await settled('search: Shift+Enter goes to the one before', async () => (await columns()).includes(day(-70)) || (await columns()).join())
    await search.fill('')
    await today.click()
    await search.fill('zahnarzt')
    await page.locator('.cal-empty-action').click()
    await settled('search: a click does it without a keyboard', async () => (await columns()).includes(day(70)) || (await columns()).join())
    await search.fill('gibtesnicht')
    ok('search: no match anywhere is said, and no event offered', /Keine Treffer/u.test(await page.locator('.cal-empty').innerText()) && await page.locator('.cal-empty-action').count() === 0, await page.locator('.cal-empty').innerText())
    await search.fill('orchester')
    await today.click()
    await search.press('Enter')
    await sleep(300)
    ok('search: with no other match the page stays where it is', (await columns()).includes(day(0)))
    await search.fill('')
  })

  const openTasks = async () => { if (await page.locator('.homework-board').count()) return; await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click(); await page.waitForSelector('.homework-card') }
  const edit = page.locator('.homework-edit')
  await part('planner', async () => {
    await openTasks()
    await page.locator('.homework-views button', { hasText: 'Woche' }).click()
    await page.locator('.homework-day li', { hasText: 'Aufsatz lesen' }).click()
    ok('planner: a click on a task opens it', await edit.waitFor({ timeout: 2000 }).then(() => true, () => false))
    await settled('planner: its title has the keyboard and is in sight', () => page.evaluate(() => { const node = document.activeElement; const box = node.getBoundingClientRect(); return node.matches('.homework-edit-title') && node.value === 'Aufsatz lesen' && box.top >= 0 && box.bottom <= innerHeight }))
    await shot('planner-task')
    ok('planner: the day for a new task is not touched', await page.locator('.homework-composer input[type=date]').inputValue() === '')
    await page.keyboard.press('Escape')
    await page.locator('.homework-day.is-today').click({ position: { x: 8, y: 8 } })
    ok('planner: a click on a day fills in the day', await page.locator('.homework-composer input[type=date]').inputValue() === day(0))
    ok('planner: and one can type at once', await focused('.homework-composer .is-grow input'))
    await page.keyboard.type('Heft mitnehmen')
    await page.keyboard.press('Enter')
    await settled('planner: Enter adds it on that day', () => list('Hausaufgaben.md', 'tasks').some((entry) => entry.title === 'Heft mitnehmen' && entry.dueDate === day(0)))
    await page.locator('.homework-views button', { hasText: 'Liste' }).click()
  })

  await part('hidden', async () => {
    await openTasks()
    const filter = (name) => page.locator('.homework-filters button', { hasText: name }).click()
    const inWeek = (name) => page.locator('.homework-day li', { hasText: name })
    const formOf = (name) => page.evaluate((wanted) => { const node = document.activeElement; const box = node.getBoundingClientRect(); return node.matches('.homework-edit-title') && node.value === wanted && box.top >= 0 && box.bottom <= innerHeight ? true : `${node.className} ${node.value} ${Math.round(box.top)}` }, name)
    await page.locator('.homework-views button', { hasText: 'Woche' }).click()
    await filter('Alle')
    const fold = page.locator('.homework-bucket.is-done .homework-linkish')
    await fold.click()
    await inWeek('Vokabeln').click()
    await settled('hidden: a done task opens in sight, after a click on "einklappen" too', () => formOf('Vokabeln'))
    await page.keyboard.press('Escape')
    await filter('Erledigt')
    await inWeek('Vokabeln').click()
    await settled('hidden: and under "Erledigt"', () => formOf('Vokabeln'))
    await page.keyboard.press('Escape')
    await filter('Offen')
    await inWeek('Plakat malen').click()
    await settled('hidden: a form is open', () => formOf('Plakat malen'))
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await filter('Erledigt')
    await page.locator('.homework-board').evaluate((node) => { node.scrollTop = 0 })
    await inWeek('Vokabeln').click()
    await settled('hidden: without a title it cannot be saved: it stays, in sight, though its task is not in this list', () => formOf(''))
    ok('hidden: and only this one is open', await edit.count() === 1, String(await edit.count()))
    await page.keyboard.type('Plakat fertig')
    await inWeek('Vokabeln').click()
    await settled('hidden: with a title it is saved and the clicked task opens', () => formOf('Vokabeln'))
    await settled('hidden: what was typed is kept', () => list('Hausaufgaben.md', 'tasks').some((entry) => entry.id === 't-4' && entry.title === 'Plakat fertig'))
    await page.keyboard.press('Escape')
    await filter('Offen')
    await page.locator('.homework-views button', { hasText: 'Liste' }).click()
  })

  await part('edit', async () => {
    await openTasks()
    await page.locator('.homework-views button', { hasText: 'Liste' }).click()
    const card = page.locator('.homework-card', { hasText: 'Gedicht lernen' })
    await card.hover()
    await card.getByRole('button', { name: 'Bearbeiten' }).click()
    await shot('task-edit')
    await edit.getByLabel('Priorität').selectOption('high')
    await edit.getByLabel('Typ').selectOption('appointment')
    await edit.locator('textarea').click()
    await page.keyboard.type('Strophe 1')
    await page.keyboard.press('Control+Enter')
    await settled('edit: type, priority and notes are saved with Ctrl+Enter', () => { const { kind, priority, notes, subject, dueDate } = list('Hausaufgaben.md', 'tasks').find((entry) => entry.id === 't-2'); const now = [kind, priority, notes, subject, dueDate].join('|'); return now === 'appointment|high|Strophe 1|Deutsch|' || now })
    await settled('edit: the form is closed', async () => await edit.count() === 0)
    await shot('task-edited')
  })

  await part('story', async () => {
    const folder = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first()
    await folder.hover()
    await folder.locator('button[aria-haspopup="menu"]').click({ force: true })
    await page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click()
    await page.locator('.wm-page').first().waitFor({ timeout: 60_000 })
    await sleep(800)
    await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
    await page.keyboard.type('Der Hund schläft. Der Hund bellt. Ein Hund und der')
    const query = page.locator('.wm-find input').first()
    const counter = page.locator('.wm-find-count')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+f')
    // Typed at once, as a quick hand does: no letter may get lost.
    await page.keyboard.type('Hund')
    await query.waitFor()
    ok('story: what is typed right after Ctrl+F is all in the field', await query.inputValue() === 'Hund', await query.inputValue())
    await page.keyboard.press('Enter')
    await sleep(200)
    ok('story: the first Enter goes to the first match', await counter.innerText() === '1 von 3', await counter.innerText())
    await page.keyboard.press('Enter')
    await sleep(200)
    ok('story: the next Enter to the second', await counter.innerText() === '2 von 3', await counter.innerText())
    await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
    await page.keyboard.press('Control+f')
    await settled('story: Ctrl+F leads back into the open search', () => focused('.wm-find input'))
    await page.keyboard.press('Escape')
    await sleep(200)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Control+Shift+ArrowLeft')
    await page.keyboard.press('Control+f')
    await sleep(200)
    ok('story: Ctrl+F takes the marked word', await query.inputValue() === 'der', await query.inputValue())
    ok('story: and it is the current match at once', await counter.innerText() === '3 von 3', await counter.innerText())
    await shot('story-find')
    await page.keyboard.press('Enter')
    await sleep(200)
    ok('story: Enter goes on from there, round to the first', await counter.innerText() === '1 von 3', await counter.innerText())
    await page.keyboard.press('Control+h')
    await page.locator('.wm-find input:not([type=checkbox])').nth(1).click()
    await page.keyboard.press('Escape')
    await sleep(200)
    ok('story: Escape closes it from the field "Ersetzen durch", too', await page.locator('.wm-find').count() === 0 && await page.locator('.wm-root').count() === 1)

    // "Ersetzen" changes the highlighted match, which is the one at the caret.
    const has = (name, wanted) => settled(name, async () => { const text = (await page.locator('.wm-page').allInnerTexts()).join(' ').replace(/\s+/gu, ' '); return text.includes(wanted) || text.slice(0, 300) })
    const replacement = page.getByPlaceholder('Ersetzen durch')
    const replace = page.locator('.wm-find').getByRole('button', { name: 'Ersetzen', exact: true }).last()
    const left = async (times) => { for (let step = 0; step < times; step += 1) await page.keyboard.press('ArrowLeft') }
    const count = (name, wanted) => settled(name, async () => await counter.innerText() === wanted || await counter.innerText())
    await page.keyboard.press('Control+End')
    await left(24)
    await page.keyboard.down('Shift'); await left(4); await page.keyboard.up('Shift')
    await page.keyboard.press('Control+h')
    ok('replace: the marked word is taken', await query.inputValue() === 'Hund', await query.inputValue())
    await count('replace: it is the current one, not the first of the story', '2 von 3')
    await replacement.fill('Kater')
    await replace.click()
    await has('replace: "Ersetzen" changes the marked word', 'Der Hund schläft. Der Kater bellt. Ein Hund und der')
    await count('replace: the next one is the current one then', '2 von 2')
    await page.keyboard.press('Escape')
    await sleep(200)
    await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
    await page.keyboard.press('Control+End')
    await left(20)
    await page.keyboard.press('Control+h')
    await query.fill('')
    await query.pressSequentially('der')
    await count('replace: with a plain caret the typed word is looked for from there', '3 von 3')
    await query.fill('')
    await query.pressSequentially('Hund')
    await count('replace: other words typed: again from the caret', '2 von 2')
    await replacement.fill('Hundchen')
    await replace.click()
    await has('replace: the one behind the caret is changed', 'Der Hund schläft. Der Kater bellt. Ein Hundchen und der')
    await count('replace: behind the last one it goes on at the first', '1 von 2')
    await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
    await page.keyboard.press('Control+End')
    for (let line = 0; line < 70; line += 1) await page.keyboard.press('Enter')
    await sleep(300)
    await page.keyboard.press('Control+h')
    await replacement.fill('Wolf')
    await replace.click()
    await settled('replace: a match on another page is shown first', () => page.evaluate(() => { const box = document.querySelector('.wm-highlight.is-current')?.getBoundingClientRect(); return Boolean(box) && box.bottom > 0 && box.top < innerHeight }))
    await has('replace: and not yet changed', 'Der Hund schläft.')
    await replace.click()
    await has('replace: the next click changes it', 'Der Wolf schläft.')
  })
} catch (error) {
  broken = true
  console.error(`school steps: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `school steps: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `school steps: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
