// The Tasks page and the calendar are open and empty when their list note (a .fanote no window has read yet) arrives by the
// sync: the entries are shown at once, also those of the next version, and a list deleted on another device leaves the page.
// What is being typed on the page, a new task and a change of an old one, stays and is saved with what arrived.
// The window fetches the tree after every pull, so the vault watcher has nothing left to report; the page must hear it from the pull.
// The other device is injected below the sync layer: the file is put into the vault and reported as the sync does.
// Real Electron under Xvfb, temp profile, made-up entries. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`list arrival: skipped (${skip})`); process.exit(77) }

const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { serializeHomeworkMarkdown } = await vite.ssrLoadModule('/src/lib/homeworkStore.ts')
const { emptyCalendarDocument, serializeCalendarMarkdown } = await vite.ssrLoadModule('/src/lib/calendarModel.ts')

const AT = '2026-12-01T08:00:00.000Z'
const day = new Date()
const today = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
const tasks = (titles) => serializeHomeworkMarkdown({ version: 1, tasks: titles.map((title) => ({ id: `t-${title}`, title, notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: AT, updatedAt: AT })) })
const events = (titles) => {
  const empty = emptyCalendarDocument()
  return serializeCalendarMarkdown({ ...empty, events: titles.map((title) => ({ id: `e-${title}`, calendarId: empty.calendars[0].id, title, start: today, end: today, allDay: true, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [], createdAt: AT, updatedAt: AT })) })
}

const { ok, failed, count } = createReporter()
process.env.FANOTES_FANOTE_MIGRATION = '1'
const profile = createProfile('list-arrival-', { experimentalFanoteFormat: true })
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
let app = null
let browser = null
let broken = false
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); await vite.close().catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('list arrival: timed out'); await end(); process.exit(1) }, 150_000).unref()

try {
  app = launch(profile)
  let page
  ({ browser, page } = await connect(app))
  await dismissNotices(page)
  await page.evaluate(() => { window.__beautifyTest = true })
  await until(() => fs.existsSync(path.join(profile.vault, 'Start.fanote')), 'the vault is on the new note format', 60_000)

  /** As the sync does it: the whole file is renamed into place and the window is told right away. */
  const arrive = async (title, text) => {
    const { bytes } = await store.core.writeFanote({ kind: 'markdown', title, created: AT, modified: new Date().toISOString(), generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.md': new TextEncoder().encode(text), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
    fs.writeFileSync(path.join(profile.temporary, 'arriving'), bytes)
    fs.renameSync(path.join(profile.temporary, 'arriving'), path.join(profile.vault, `${title}.fanote`))
    await page.evaluate((written) => window.__injectRemoteChange({ written: [written], removed: [] }), `${title}.fanote`)
  }
  const leave = async (title) => {
    fs.rmSync(path.join(profile.vault, `${title}.fanote`))
    await page.evaluate((removed) => window.__injectRemoteChange({ written: [], removed: [removed] }), `${title}.fanote`)
  }
  const shows = async (name, entry, wanted, gone = []) => {
    const now = async () => (await Promise.all(wanted.map((title) => page.locator(entry, { hasText: title }).count()))).every((number) => number > 0)
      && (await Promise.all(gone.map((title) => page.locator(entry, { hasText: title }).count()))).every((number) => number === 0)
    ok(name, await until(now, name, 12_000).then(() => true, () => false))
  }
  const run = async (title, text, entry, page_) => {
    await sleep(2500)
    ok(`${page_} is open and there is no list yet`, await page.locator(entry).count() === 0 && !fs.existsSync(path.join(profile.vault, `${title}.fanote`)))
    await arrive(title, text(['Erster Eintrag']))
    await shows(`${page_}: a list that arrives by the sync is shown`, entry, ['Erster Eintrag'])
    await sleep(1500)
    await arrive(title, text(['Erster Eintrag', 'Zweiter Eintrag']))
    await shows(`${page_}: its next version too`, entry, ['Erster Eintrag', 'Zweiter Eintrag'])
    await sleep(1500)
    await leave(title)
    await shows(`${page_}: a list deleted on another device leaves the page`, entry, [], ['Erster Eintrag', 'Zweiter Eintrag'])
  }

  // The calendar first: saving a task writes it as well.
  await page.getByRole('button', { name: 'Kalender öffnen' }).click()
  await page.waitForSelector('.cal-file', { timeout: 20_000 })
  await run('Kalender', events, '.cal-chip, .cal-event, .cal-agenda-item', 'Calendar')
  await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
  await page.waitForSelector('.homework-composer', { timeout: 20_000 })
  await run('Hausaufgaben', tasks, '.homework-card', 'Tasks page')

  await sleep(1500)
  await arrive('Hausaufgaben', tasks(['Alte Aufgabe']))
  await shows('Tasks page: the list is back', '.homework-card', ['Alte Aufgabe'])
  const fresh = page.locator('.homework-composer input[required]')
  const notes = page.locator('.homework-composer textarea')
  const change = page.locator('.homework-edit-title')
  await fresh.fill('Halb getippte Aufgabe')
  await notes.fill('mit Notiz')
  await page.locator('.homework-card', { hasText: 'Alte Aufgabe' }).getByRole('button', { name: 'Bearbeiten' }).click()
  await change.fill('Alte Aufgabe, neu benannt')
  await sleep(1500)
  await arrive('Hausaufgaben', tasks(['Alte Aufgabe', 'Vom anderen Gerät']))
  await shows('Tasks page: the next version arrives while a task is typed and another one is changed', '.homework-card', ['Vom anderen Gerät'])
  ok('and what is typed stays', await fresh.inputValue() === 'Halb getippte Aufgabe' && await notes.inputValue() === 'mit Notiz' && await change.inputValue() === 'Alte Aufgabe, neu benannt')
  await change.press('Enter')
  await notes.press('Control+Enter')
  const all = ['Alte Aufgabe, neu benannt', 'Halb getippte Aufgabe', 'Vom anderen Gerät']
  await shows('both are saved with what arrived', '.homework-card', all)
  const saved = await page.evaluate(() => window.fanotes.readFile('Hausaufgaben.md'))
  ok('and are in the file', all.every((title) => saved.includes(title)) && saved.includes('mit Notiz'))
} catch (error) {
  broken = true
  console.error(`list arrival: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `list arrival: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `list arrival: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
