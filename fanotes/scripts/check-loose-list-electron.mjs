// `Hausaufgaben.md` beside `Hausaufgaben.fanote` (the same for Kalender) in the real app (Electron under Xvfb, temp profile,
// made-up vault): the entries of the old file end up in the list the app shows, the old file moves into the backup folder
// unchanged, and no separate copy is made. A damaged old file changes nothing, and its bytes stay.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, root, stop, until } from './lib/desktop-flow.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`loose list: skipped (${skip})`); process.exit(0) }
const { ok, failed, count } = createReporter()

process.env.FANOTES_FANOTE_MIGRATION = '1'
const profile = createProfile('loose-list-', { experimentalFanoteFormat: true })
const task = (id, title) => ({ id, title, subject: '', dueDate: '2026-11-20', dueTime: null, priority: 'normal', done: false, createdAt: '2026-11-10T08:00:00.000Z', updatedAt: '2026-11-10T08:00:00.000Z', notes: '' })
const tasksNote = (tasks) => `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks }, null, 2)}\n-->\n`
const event = (id, title) => ({ id, calendarId: 'school', title, start: '2026-11-20T08:00:00.000Z', end: '2026-11-20T09:00:00.000Z', allDay: false, location: '', notes: '', recurrence: 'none', exceptionDates: [] })
const calendarNote = (events) => `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify({ version: 1, calendars: [{ id: 'school', name: 'Schule', color: '#4263eb', visible: true }], events }, null, 2)}\n-->\n`
const inVault = (name) => path.join(profile.vault, name)
const names = () => fs.readdirSync(profile.vault).filter((name) => !name.startsWith('.')).sort()
/** Every file below the backup folder, and beside the notes, that has exactly these bytes. */
const holders = (text) => fs.readdirSync(profile.vault, { recursive: true }).map(String).filter((name) => { try { return fs.readFileSync(inVault(name), 'utf8') === text } catch { return false } })

let step = 'start'
let app = null
let browser = null
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); app = null }
setTimeout(async () => { console.error(`loose list: timed out at: ${step}`); await end(); process.exit(1) }, 240_000).unref()
const open = async () => {
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  await connected.page.locator('.file-tree').first().waitFor({ timeout: 30_000 })
  return connected.page
}
const shown = (page) => page.evaluate(async () => {
  const titles = async (name, key) => {
    const text = await window.fanotes.readFile(name).catch(() => '')
    try { return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))[key].map((entry) => entry.title).filter((title) => !/^\W/u.test(title)).sort() } catch { return ['unreadable'] }
  }
  return { tasks: await titles('Hausaufgaben.md', 'tasks'), events: await titles('Kalender.md', 'events') }
})
const holds = async (name, check, timeout = 60_000) => {
  step = name
  let last = ''
  const done = await until(async () => { const value = await check(); last = value === true ? '' : JSON.stringify(value ?? ''); return value === true }, name, timeout).then(() => true, () => false)
  ok(name, done, last)
}

let broken = false
try {
  fs.writeFileSync(inVault('Hausaufgaben.md'), tasksNote([task('t1', 'Mathe'), task('t2', 'Physik')]))
  fs.writeFileSync(inVault('Kalender.md'), calendarNote([event('e1', 'Ausflug')]))
  let page = await open()
  await holds('the lists are on the new note format', () => (fs.existsSync(inVault('Hausaufgaben.fanote')) && fs.existsSync(inVault('Kalender.fanote')) && !fs.existsSync(inVault('Hausaufgaben.md')) && !fs.existsSync(inVault('Kalender.md'))) || names(), 90_000)
  await end()

  const oldTasks = tasksNote([task('t1', 'Mathe'), task('t9', 'Chemie')])
  const oldEvents = calendarNote([event('e9', 'Konzert')])
  fs.writeFileSync(inVault('Hausaufgaben.md'), oldTasks)
  fs.writeFileSync(inVault('Kalender.md'), oldEvents)
  page = await open()
  await holds('both old files leave the vault folder', () => (!fs.existsSync(inVault('Hausaufgaben.md')) && !fs.existsSync(inVault('Kalender.md'))) || names(), 90_000)
  await holds('the lists hold the entries of both files', async () => {
    const lists = await shown(page)
    return (JSON.stringify(lists.tasks) === '["Chemie","Mathe","Physik"]' && JSON.stringify(lists.events.filter((title) => ['Ausflug', 'Konzert'].includes(title))) === '["Ausflug","Konzert"]') || lists
  })
  ok('no separate copy was made', JSON.stringify(names()) === '["Hausaufgaben.fanote","Kalender.fanote"]', names().join(', '))
  for (const text of [oldTasks, oldEvents]) ok('the old file is in the backup, byte for byte', holders(text).some((name) => name.startsWith('.fanotes/legacy-backup/')), holders(text).join(', '))
  await end()

  const damaged = oldTasks.slice(0, 180)
  fs.writeFileSync(inVault('Hausaufgaben.md'), damaged)
  const before = fs.readFileSync(inVault('Hausaufgaben.fanote'))
  page = await open()
  step = 'a damaged old file'
  await new Promise((resolve) => setTimeout(resolve, 15_000))
  ok('a damaged old file changes nothing in the list', before.equals(fs.readFileSync(inVault('Hausaufgaben.fanote'))))
  ok('and stays somewhere, byte for byte', holders(damaged).length > 0)
} catch (error) {
  broken = true
  console.error(`loose list: ${step}: ${error?.stack ?? error}`)
} finally {
  await end()
  profile.dispose()
}
console.log(broken || failed() ? `loose list: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `loose list: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
