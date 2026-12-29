// What is typed on the Tasks page and in the calendar is never dropped, and a due task changed in the calendar is changed
// for good: the real app (Electron under Xvfb, a temp profile, made-up tasks), with real clicks and keys.
//   1 a new task typed halfway is still there after a look at the calendar and after Escape; a subject and a day alone
//     are not, the page then opens with an empty form
//   2 the pencil of another task saves the first one, like its button; with an empty title it shows where one is missing
//   3 a click beside the calendar's dialog, or Escape, closes it only while nothing was typed; a save that fails says so,
//     also when the next dialog is open by then, and saving again makes one entry, not two
//   4 title, day, time and notes of a due task changed in the calendar are changed in the task, and stay after the next save
//     on the Tasks page; dragging, deleting and undo too; a task deleted elsewhere meanwhile leaves the change as an event
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`typed text kept: skipped (${skip})`); process.exit(77) }
const { ok, failed, count } = createReporter()

const pad = (value) => String(value).padStart(2, '0')
const day = (offset) => { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
const task = (id, title, extra = {}) => ({ id, title, notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', ...extra })
const listText = (tasks, more = {}) => `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks, ...more }, null, 2)}\n-->\n`

const profile = createProfile('typed-text-')
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
const TASKS = path.join(profile.vault, 'Hausaufgaben.md')
fs.writeFileSync(TASKS, listText([
  task('t-math', 'Mathe Blatt 3', { subject: 'Mathematik', dueDate: day(0), notes: 'Heft mitnehmen' }),
  task('t-german', 'Aufsatz lesen'),
  task('t-lab', 'Protokoll Labor', { dueDate: day(0), dueTime: '10:00' }),
  task('t-done', 'Vokabeln', { dueDate: day(0), done: true }),
]))
const read = (file, key) => { const text = fs.readFileSync(path.join(profile.vault, file), 'utf8'); return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))[key] ?? [] }
const tasks = () => read('Hausaufgaben.md', 'tasks')
const taskOf = (id) => tasks().find((entry) => entry.id === id)
const eventOf = (id) => read('Kalender.md', 'events').find((entry) => entry.id === `hw:${id}`)

const inspectPort = 20_800 + Math.floor(Math.random() * 90)
const app = launch(profile, [`--inspect=${inspectPort}`])
let browser = null
let inspector = null
/** From now on a write of the calendar arrives, but its answer comes late and says that it failed (a lost connection). */
const answersGetLost = async (lost) => {
  if (!inspector) {
    const targets = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
    inspector = new WebSocket(targets[0].webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { inspector.onopen = resolve; inspector.onerror = reject })
  }
  const expression = `(() => {
    globalThis.answersGetLost = ${lost}
    const handlers = process.mainModule.require('electron').ipcMain._invokeHandlers
    if (!globalThis.plainWrite) {
      const plain = globalThis.plainWrite = handlers.get('fanotes:write-file')
      handlers.set('fanotes:write-file', async (event, ...args) => {
        const lost = globalThis.answersGetLost && args[0] === 'Kalender.md'
        const result = await plain(event, ...args)
        if (!lost) return result
        await new Promise((resolve) => setTimeout(resolve, 2000))
        throw new Error('EIO: i/o error')
      })
    }
    return true
  })()`
  const answer = await new Promise((resolve) => { inspector.onmessage = (message) => resolve(JSON.parse(message.data)); inspector.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })) })
  if (answer.result?.result?.value !== true) throw new Error(`the write could not be held: ${JSON.stringify(answer).slice(0, 300)}`)
}
const end = async () => { inspector?.close(); await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('typed text kept: timed out'); await end(); process.exit(1) }, 150_000).unref()
let broken = false
try {
  const opened = await connect(app)
  browser = opened.browser
  const { page } = opened
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  const settled = async (name, check) => { let last; const done = await until(() => { try { last = check() } catch (error) { last = String(error) } return last === true }, name, 6000).then(() => true, () => false); ok(name, done, done ? '' : JSON.stringify(last)) }
  const part = async (name, run) => { try { await run() } catch (error) { ok(name, false, String(error).split('\n')[0]); await page.keyboard.press('Escape'); await cancel().catch(() => undefined) } }
  const openTasks = async () => { if (!await page.locator('.homework-composer').count()) await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click(); await page.waitForSelector('.homework-card') }
  const openCalendar = async (view) => { if (!await page.locator('.cal-main').count()) await page.getByRole('button', { name: 'Kalender öffnen' }).click(); await page.waitForSelector('.cal-views'); await page.locator('.cal-views button', { hasText: new RegExp(`^${view}$`, 'u') }).click() }
  const title = page.locator('.homework-composer input[required]')
  const notes = page.locator('.homework-composer textarea')
  const dialog = page.locator('.cal-editor')
  const cancel = async () => { if (await dialog.count()) await dialog.getByRole('button', { name: 'Abbrechen' }).click() }
  const openTaskEvent = async (name) => { await openCalendar('Agenda'); await page.locator('.cal-agenda-item', { hasText: name }).first().click(); await dialog.waitFor() }

  await part('1 a task typed halfway', async () => {
    await openTasks()
    await title.click()
    await page.keyboard.type('Halb getippt')
    await notes.click()
    await page.keyboard.type('mit Notiz')
    await openCalendar('Woche')
    await openTasks()
    ok('1 a task typed halfway is still there after a look at the calendar', await title.inputValue() === 'Halb getippt' && await notes.inputValue() === 'mit Notiz', await title.inputValue())
    await title.click()
    await page.keyboard.press('Escape')
    await sleep(300)
    await openTasks()
    ok('1 and after Escape', await title.inputValue() === 'Halb getippt')
    await title.click()
    await page.keyboard.press('Enter')
    await settled('1 it can be added then', () => tasks().some((entry) => entry.title === 'Halb getippt' && entry.notes === 'mit Notiz'))
    ok('1 and the form is empty afterwards', await until(async () => await title.inputValue() === '', 'empty', 3000).catch(() => false))
    const subject = page.locator('.homework-composer input[list]')
    const date = page.locator('.homework-composer input[type=date]')
    await subject.fill('Physik')
    await date.fill(day(1))
    await openCalendar('Woche')
    await openTasks()
    ok('1 a subject and a day alone do not wait in the form', await subject.inputValue() === '' && await date.inputValue() === '', `${await subject.inputValue()} ${await date.inputValue()}`)
  })

  await part('2 the pencil of another task', async () => {
    await openTasks()
    const card = (name) => page.locator('.homework-card', { hasText: name })
    await card('Mathe Blatt 3').hover()
    await card('Mathe Blatt 3').getByRole('button', { name: 'Bearbeiten' }).click()
    await page.keyboard.type('Mathe Blatt 4')
    await card('Aufsatz lesen').hover()
    await card('Aufsatz lesen').getByRole('button', { name: 'Bearbeiten' }).click()
    await settled('2 the pencil of another task saves the first one', () => taskOf('t-math').title === 'Mathe Blatt 4' || taskOf('t-math').title)
    ok('2 and its form opens', await until(async () => await page.locator('.homework-edit-title').inputValue() === 'Aufsatz lesen', 'form', 3000).catch(() => false))
    await page.keyboard.type('Aufsatz schreiben')
    await page.keyboard.press('Escape')
    ok('2 Escape leaves a changed form open', await page.locator('.homework-edit-title').inputValue().catch(() => '') === 'Aufsatz schreiben')
    await page.locator('.homework-filters button', { hasText: 'Termine' }).click()
    ok('2 so does another filter', await page.locator('.homework-edit-title').inputValue({ timeout: 2000 }).catch(() => '') === 'Aufsatz schreiben')
    await page.locator('.homework-filters button', { hasText: 'Offen' }).click()
    await page.locator('.homework-edit button', { hasText: 'Speichern' }).click()
    await settled('2 its button saves it', () => taskOf('t-german').title === 'Aufsatz schreiben')
    await card('Aufsatz schreiben').hover()
    await card('Aufsatz schreiben').getByRole('button', { name: 'Bearbeiten' }).click()
    await page.keyboard.press('Delete')
    await card('Mathe Blatt 4').hover()
    await card('Mathe Blatt 4').getByRole('button', { name: 'Bearbeiten' }).click()
    await sleep(300)
    ok('2 an empty title: the pencil of another task goes to it', await page.locator('.homework-edit-title').count() === 1 && await page.locator('.homework-edit-title').evaluate((input) => input.value === '' && input === document.activeElement))
    await page.locator('.homework-edit button', { hasText: 'Abbrechen' }).click()
  })

  await part('3 a click beside the dialog', async () => {
    await openCalendar('Woche')
    await page.locator('.cal-toolbar .cal-primary').click()
    await dialog.waitFor()
    await page.mouse.click(8, 400)
    ok('3 a click beside the untouched dialog closes it', await dialog.count() === 0)
    await page.locator('.cal-toolbar .cal-primary').click()
    await page.keyboard.type('Orchesterprobe')
    await page.mouse.click(8, 400)
    await sleep(300)
    ok('3 a click beside it keeps what was typed', await page.locator('.cal-editor-title').inputValue({ timeout: 1500 }).catch(() => 'closed') === 'Orchesterprobe')
    if (!await dialog.count()) { await page.locator('.cal-toolbar .cal-primary').click(); await page.keyboard.type('Orchesterprobe') }
    // A click on plain ground in the dialog leaves the focus outside the form.
    await dialog.click({ position: { x: 4, y: 4 } })
    await page.keyboard.press('Escape')
    await sleep(300)
    ok('3 Escape keeps it as well', await page.locator('.cal-editor-title').inputValue({ timeout: 1500 }).catch(() => 'closed') === 'Orchesterprobe')
    if (!await dialog.count()) { await openCalendar('Woche'); await page.locator('.cal-toolbar .cal-primary').click(); await page.keyboard.type('Orchesterprobe') }
    // The calendar cannot be written: the folder is read-only for a moment.
    const root0 = process.getuid?.() === 0
    if (!root0) {
      fs.chmodSync(profile.vault, 0o500)
      await dialog.getByRole('button', { name: 'Speichern' }).click()
      const back = await until(async () => await dialog.count() && await dialog.locator('[role=alert]').count(), 'dialog back', 12_000).then(() => true, () => false)
      fs.chmodSync(profile.vault, 0o700)
      ok('3 a save that fails brings the dialog back and says so', back && await page.locator('.cal-editor-title').inputValue() === 'Orchesterprobe')
    }
    if (!await dialog.count()) { await page.locator('.cal-toolbar .cal-primary').click(); await page.keyboard.type('Orchesterprobe') }
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await settled('3 the event is saved', () => read('Kalender.md', 'events').filter((event) => event.title === 'Orchesterprobe').length === 1)

    await openTaskEvent('Orchesterprobe')
    const copyIt = dialog.getByRole('button', { name: 'Duplizieren' })
    ok('3 an unchanged entry can be copied', await copyIt.isEnabled())
    await page.locator('.cal-editor-title').press('End')
    await page.keyboard.type(' mit Chor')
    ok('3 a changed one cannot: the copy is made of the saved one and would drop what was typed', await copyIt.isDisabled())
    await cancel()
    await openCalendar('Woche')

    // The answer of a save is late and says it failed: the person has opened the next dialog by then. The entry did arrive.
    await answersGetLost(true)
    await page.locator('.cal-toolbar .cal-primary').click()
    await page.keyboard.type('Generalprobe')
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await page.locator('.cal-toolbar .cal-primary').click()
    await page.keyboard.type('Konzertkarten')
    await sleep(2600)
    const field = page.locator('.cal-editor-title')
    ok('3 the next dialog stays as it is when the save before it fails', await field.inputValue() === 'Konzertkarten', await field.inputValue())
    await answersGetLost(false)
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    ok('3 what was not saved is shown after it, with the reason', await until(async () => await field.inputValue({ timeout: 500 }).catch(() => '') === 'Generalprobe' && await dialog.locator('[role=alert]').count() === 1, 'first dialog back', 4000).catch(() => false))
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await sleep(1200)
    ok('3 saved again it is there once', read('Kalender.md', 'events').filter((event) => event.title === 'Generalprobe').length === 1, read('Kalender.md', 'events').filter((event) => event.title === 'Generalprobe').length)
  })

  await part('4 a due task changed in the calendar', async () => {
    // The calendar shows the due tasks after a save of the list.
    await openTasks()
    await title.fill('Turnzeug')
    await title.press('Enter')
    await until(() => Boolean(eventOf('t-math')), 'the due tasks are in the calendar', 6000)
    await openTaskEvent('Mathe Blatt')
    await page.locator('.cal-editor-title').click({ clickCount: 3 })
    await page.keyboard.type('Mathe Blatt 5')
    await dialog.locator('textarea').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(', Zirkel auch')
    await dialog.locator('input[type=date]').first().fill(day(2))
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await settled('4 title, notes and day are in the task', () => { const { title: name, notes: text, dueDate, subject } = taskOf('t-math'); return (name === 'Mathe Blatt 5' && text === 'Heft mitnehmen, Zirkel auch' && dueDate === day(2) && subject === 'Mathematik') || [name, text, dueDate] })
    await openTasks()
    await title.click()
    await page.keyboard.type('Noch eine Aufgabe')
    await page.keyboard.press('Enter')
    await settled('4 the next task is saved', () => tasks().some((entry) => entry.title === 'Noch eine Aufgabe'))
    await sleep(600)
    ok('4 and the calendar still has the change', eventOf('t-math').title === 'Mathe Blatt 5' && eventOf('t-math').start === day(2), JSON.stringify(eventOf('t-math')))
  })

  await part('4 a due task dragged in the calendar', async () => {
    await openCalendar('Tag')
    await page.locator('.cal-today').first().click()
    const block = page.locator('.cal-event', { hasText: 'Protokoll Labor' })
    // The day opens scrolled to an hour before now, and beyond the hours in sight an event goes no further: put the block
    // near the top, so the drop place is in sight at any time of day. Two frames let the smooth scroll of "Heute" begin;
    // this instant one ends it.
    await block.evaluate(async (node) => {
      for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame)
      const grid = node.closest('.cal-scroll')
      grid.scrollTo({ top: grid.scrollTop + node.getBoundingClientRect().top - grid.getBoundingClientRect().top - 48, behavior: 'instant' })
    })
    const box = await block.boundingBox()
    await page.mouse.move(box.x + 30, box.y + 8)
    await page.mouse.down()
    await page.mouse.move(box.x + 30, box.y + 60, { steps: 4 })
    await page.mouse.move(box.x + 30, box.y + 8 + 96, { steps: 4 })
    await page.mouse.up()
    await settled('4 dragged two hours down: the task is due at 12:00', () => taskOf('t-lab').dueTime === '12:00' || taskOf('t-lab').dueTime)
    await page.locator('.cal-undo').click()
    await settled('4 undo puts it back', () => (taskOf('t-lab').dueTime === '10:00' && eventOf('t-lab').start.endsWith('T10:00')) || [taskOf('t-lab').dueTime, eventOf('t-lab').start])
  })

  await part('4 a done task', async () => {
    await openTaskEvent('Vokabeln')
    ok('4 the dialog shows a done task without the check', await page.locator('.cal-editor-title').inputValue() === 'Vokabeln', await page.locator('.cal-editor-title').inputValue())
    await dialog.getByRole('button', { name: /löschen/iu }).first().click()
    await settled('4 deleted in the calendar: the task is deleted, with its mark', () => !taskOf('t-done') && read('Hausaufgaben.md', 'deletedTasks').some((mark) => mark.id === 't-done'))
    await page.locator('.cal-undo').click()
    await settled('4 undo brings it back, still done', () => taskOf('t-done')?.done === true && Boolean(eventOf('t-done')))
  })

  await part('4 a task deleted elsewhere', async () => {
    await openTaskEvent('Protokoll Labor')
    await page.locator('.cal-editor-title').click({ clickCount: 3 })
    await page.keyboard.type('Protokoll mit Skizze')
    // Another device's version of the list arrives, without the task.
    const rest = tasks().filter((entry) => entry.id !== 't-lab')
    fs.writeFileSync(TASKS, listText(rest, { deletedTasks: [{ id: 't-lab', deletedAt: new Date().toISOString() }] }))
    await sleep(1200)
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await settled('4 the change stays as an event of its own', () => read('Kalender.md', 'events').filter((event) => event.title === 'Protokoll mit Skizze' && !event.id.startsWith('hw:')).length === 1)
    ok('4 and the page says so', /inzwischen gelöscht/u.test(await page.locator('.cal-main').innerText()))
    ok('4 the deletion elsewhere holds', !taskOf('t-lab') && tasks().length === rest.length, tasks().map((entry) => entry.title).join(', '))
  })
  await cancel()
} catch (error) {
  broken = true
  console.error(`typed text kept: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `typed text kept: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `typed text kept: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
