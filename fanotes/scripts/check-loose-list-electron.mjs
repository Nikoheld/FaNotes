// `Hausaufgaben.md` beside `Hausaufgaben.fanote` (the same for Kalender) in the real app (Electron under Xvfb, temp profile,
// made-up vault): the entries of the old file end up in the list the app shows, the old file moves into the backup folder
// unchanged, and no separate copy is made. A damaged old file changes nothing, and its bytes stay.
// Then a PDF that has the name of the task list: a saved task gets the list its place back, and the PDF stays beside it.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, root, stop, until } from './lib/desktop-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`loose list: skipped (${skip})`); process.exit(77) }
const { ok, failed, count } = createReporter()
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')

process.env.FANOTES_FANOTE_MIGRATION = '1'
const profile = createProfile('loose-list-', { experimentalFanoteFormat: true })
const task = (id, title) => ({ id, title, subject: '', dueDate: '2026-11-20', dueTime: null, priority: 'normal', done: false, createdAt: '2026-11-10T08:00:00.000Z', updatedAt: '2026-11-10T08:00:00.000Z', notes: '' })
const tasksNote = (tasks) => `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks }, null, 2)}\n-->\n`
const event = (id, title) => ({ id, calendarId: 'school', title, start: '2026-11-20T08:00', end: '2026-11-20T09:00', allDay: false, location: '', notes: '', recurrence: 'none', exceptionDates: [] })
const calendarNote = (events) => `# Kalender\n\n<!-- fanotes-calendar-v1\n${JSON.stringify({ version: 1, calendars: [{ id: 'school', name: 'Schule', color: '#4263eb', visible: true }], events }, null, 2)}\n-->\n`
const inVault = (name) => path.join(profile.vault, name)
const names = () => fs.readdirSync(profile.vault).filter((name) => !name.startsWith('.')).sort()
/** Every file below the backup folder, and beside the notes, that has exactly these bytes. */
const holders = (text) => vaultFiles(profile.vault, { hidden: true }).filter((name) => { try { return fs.readFileSync(inVault(name), 'utf8') === text } catch { return false } })

/** An archive without its preview: every other entry byte for byte, and the manifest with all its dates. */
const contentOf = async (bytes) => {
  const archive = store.core.openFanote(new Uint8Array(bytes))
  const entries = await archive.readAll()
  const { preview, entries: records, ...manifest } = archive.manifest
  const { 'preview.pdf': previewRecord, ...others } = records
  const texts = Object.fromEntries([...entries].filter(([name]) => name !== 'preview.pdf').map(([name, data]) => [name, Buffer.from(data).toString('base64')]))
  return { content: { manifest, records: others, texts }, preview: { ...preview, bytes: previewRecord?.size ?? 0 }, note: Buffer.from(entries.get('note.md') ?? []).toString('utf8') }
}
const titlesIn = ({ note }) => { try { return JSON.parse(note.slice(note.indexOf('{'), note.lastIndexOf('}') + 1)).tasks.map((entry) => entry.title).sort() } catch { return ['unreadable'] } }
const whatDiffers = (was, is) => {
  const parts = [...new Set([...Object.keys(was.content.texts), ...Object.keys(is.content.texts)])].filter((name) => was.content.texts[name] !== is.content.texts[name])
  for (const key of new Set([...Object.keys(was.content.manifest), ...Object.keys(is.content.manifest)])) {
    const [one, two] = [was, is].map((side) => JSON.stringify(side.content.manifest[key]))
    if (one !== two) parts.push(`manifest ${key}: ${one} -> ${two}`)
  }
  if (was.note !== is.note) parts.push(`note.md before: ${was.note}\nafter: ${is.note}`)
  const [one, two] = [was, is].map((side) => `${side.preview.bytes} bytes, ${side.preview.stale ? 'out of date' : 'up to date'}`)
  if (JSON.stringify(was.preview) !== JSON.stringify(is.preview)) parts.push(`preview.pdf: ${one} -> ${two}`)
  return parts.join('; ') || 'the same content in other bytes'
}

let step = 'start'
let app = null
let browser = null
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); app = null }
setTimeout(async () => { console.error(`loose list: timed out at: ${step}`); await end(); process.exit(1) }, 300_000).unref()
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
  const after = fs.readFileSync(inVault('Hausaufgaben.fanote'))
  const [was, is] = [await contentOf(before), await contentOf(after)]
  // The bytes may differ: a page preview that is out of date is made again soon after the note is opened.
  console.log(`  the list after the start: ${before.equals(after) ? 'the same, byte for byte' : whatDiffers(was, is)}`)
  ok('a damaged old file changes nothing in the list', JSON.stringify(is.content) === JSON.stringify(was.content), whatDiffers(was, is))
  ok('every task is still there, and none was added', JSON.stringify(titlesIn(is)) === '["Chemie","Mathe","Physik"]', JSON.stringify(titlesIn(is)))
  ok('and stays somewhere, byte for byte', holders(damaged).length > 0)
  await end()

  // A PDF called Hausaufgaben that took the name of the task list (as version 2026.12.1-beta.5 converted it): saving a task
  // gives the list its place back, and the PDF stays under a name of its own.
  const pdf = (text) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% ${text}\ntrailer<</Root 1 0 R>>\n%%EOF\n`)
  const inTheWay = await store.core.writeFanote({ kind: 'pdf', title: 'Hausaufgaben', created: '2026-11-01T08:00:00.000Z', modified: '2026-11-01T08:00:00.000Z', generator: store.generatorFor('2026.12.1'), entries: new Map([['document.pdf', new Uint8Array(pdf('made up'))]]) })
  for (const name of names().filter((item) => item.startsWith('Hausaufgaben'))) fs.renameSync(inVault(name), path.join(profile.temporary, `aside-${name}`))
  fs.writeFileSync(inVault('Hausaufgaben.fanote'), inTheWay.bytes)
  const kindOf = (name) => (fs.existsSync(inVault(name)) ? store.core.openFanote(new Uint8Array(fs.readFileSync(inVault(name)))).kind : null)
  page = await open()
  step = 'a task while a PDF has the name of the list'
  await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
  await page.waitForSelector('.homework-composer', { timeout: 20_000 })
  await page.locator('.homework-composer input[required]').fill('Biologie')
  await page.locator('.homework-chips button', { hasText: 'Morgen' }).click()
  await page.locator('.homework-composer textarea').focus()
  await page.keyboard.press('Control+Enter')
  await holds('the task is in the list, the PDF stands beside it', async () => (JSON.stringify((await shown(page)).tasks) === '["Biologie"]' && kindOf('Hausaufgaben.fanote') === 'markdown' && kindOf('Hausaufgaben (PDF).fanote') === 'pdf') || names())
  // The app may have rendered its preview since: the document is what counts.
  const kept = fs.existsSync(inVault('Hausaufgaben (PDF).fanote')) ? await store.core.openFanote(new Uint8Array(fs.readFileSync(inVault('Hausaufgaben (PDF).fanote')))).readAll() : new Map()
  ok('the document of the PDF is the same, byte for byte', Buffer.from(kept.get('document.pdf') ?? []).equals(pdf('made up')))
  ok('no second list was made', names().filter((name) => name.startsWith('Hausaufgaben')).length === 2, names().join(', '))
  // The names stay free for every way a PDF gets there.
  const made = await page.evaluate(async (bytes) => {
    const data = new Uint8Array(bytes)
    const created = (await window.fanotes.createPdfNoteFromBytes({ bytes: data, parentPath: '', name: 'Kalender.pdf' })).relativePath
    const other = (await window.fanotes.createPdfNoteFromBytes({ bytes: data, parentPath: '', name: 'Anderes.pdf' })).relativePath
    const renamed = await window.fanotes.renameEntry(other, 'Kalender')
    await window.fanotes.createFolder('', 'Fach')
    const inside = (await window.fanotes.createPdfNoteFromBytes({ bytes: data, parentPath: 'Fach', name: 'Kalender.pdf' })).relativePath
    return { created, renamed, inside, moved: await window.fanotes.moveEntry(inside, '') }
  }, [...pdf('another')])
  ok('created, renamed and moved PDFs called Kalender get a label', JSON.stringify(made) === JSON.stringify({ created: 'Kalender (PDF).pdf', renamed: 'Kalender (PDF 2).pdf', inside: 'Fach/Kalender.pdf', moved: 'Kalender (PDF 3).pdf' }), JSON.stringify(made))
  ok('and the calendar is still there', (await shown(page)).events.includes('Konzert'))
} catch (error) {
  broken = true
  console.error(`loose list: ${step}: ${error?.stack ?? error}`)
} finally {
  await end()
  profile.dispose()
}
console.log(broken || failed() ? `loose list: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `loose list: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
