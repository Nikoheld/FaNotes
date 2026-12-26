// Every way to a new note in the real app, with the .fanote format on: a note, its copy (a point in the name is no ending), a
// story, an import from OneNote, a picture opened as a PDF note (asked the first time). Then a default folder that is
// gone, and what Settings -> storage offers. Last, with an account on a local server: "Umwandeln" under Konto & Sync
// starts the conversion that failed before. Electron under Xvfb, temp profile, synthetic vault.
// Needs `npx vite build` first. FANOTES_SHOTS=<folder> keeps pictures.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { deflateSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { NO_REAL_SYNC_HOST, SYNC_HOST, connect, createProfile, createReporter, describeApp, dismissNotices, launch, makePdf, openFile, quit, root, sleep, startSite, stop, until } = await import('./lib/desktop-flow.mjs')
const { account, openPanel, routeBent } = await import('./lib/account-panel.mjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-newnotes-', { experimentalFanoteFormat: true, defaultFolder: 'Gibt es nicht' })
const shots = process.env.FANOTES_SHOTS || null
const file = (relative) => path.join(profile.vault, ...relative.split('/'))
/** Every file of the user below a folder. */
const files = (relative = '') => fs.readdirSync(file(relative), { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.'))
  .flatMap((entry) => entry.isDirectory() ? files(relative ? `${relative}/${entry.name}` : entry.name) : [relative ? `${relative}/${entry.name}` : entry.name])
const kindOf = async (relative) => (await store.readFanoteFile(file(relative))).archive.manifest.kind

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4); crc.writeUInt32BE(store.core.crc32(body) >>> 0)
  return Buffer.concat([length, body, crc])
}
const png = () => {
  const head = Buffer.alloc(13); head.writeUInt32BE(40, 0); head.writeUInt32BE(30, 4); head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 30 }, () => Buffer.concat([Buffer.alloc(1), Buffer.alloc(40 * 3, 0x55)]))))), chunk('IEND', Buffer.alloc(0))])
}

fs.mkdirSync(file('Fach'))
fs.mkdirSync(file('OneNote'))
fs.writeFileSync(file('Fach/Bild.png'), png())
fs.writeFileSync(file('Fach/Zweites.png'), png())
fs.mkdirSync(path.join(profile.userData, 'tool-cache', 'onenote', 'alt'), { recursive: true })
fs.writeFileSync(path.join(profile.userData, 'tool-cache', 'onenote', 'alt', 'x'), 'x'.repeat(300_000))
profile.answerDialogs({ open: [path.join(root, 'scripts', 'fixtures', 'onenote', 'New Section 1.one')] })

let app
let browser
let page
try {
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)

  // What the app said, for a failure: a notice is gone long before a wait gives up.
  await page.evaluate(() => {
    window.__notices = []
    new MutationObserver(() => { for (const toast of document.querySelectorAll('.toast')) if (window.__notices.at(-1) !== toast.textContent) window.__notices.push(toast.textContent) }).observe(document.body, { childList: true, subtree: true })
  })
  await page.keyboard.press('Control+n')
  const [first] = await until(() => { const found = files().filter((name) => name.endsWith('.fanote')); return found.length ? found : null }, 'the new note', 20_000)
  ok('a new note is a .fanote, in the main folder when the default folder is gone', !first.includes('/'), first)
  const told = page.locator('.toast', { hasText: 'Gibt es nicht' })
  ok('FN-61: the app says that the default folder is gone', await told.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))
  ok('FN-61: nothing was created for it', !fs.existsSync(file('Gibt es nicht')))

  const dotted = await page.evaluate(async () => {
    const note = await window.fanotes.createNote('Fach', 'Kapitel 1.2 Strom')
    return note.relativePath
  })
  ok('FN-32: a point in the name is no ending', files('Fach').includes('Fach/Kapitel 1.2 Strom.fanote'), `${dotted} | ${files('Fach').join()}`)
  const loose = () => files().filter((name) => !/\.(?:fanote|png)$/u.test(name))

  const story = await page.evaluate(() => window.fanotes.storyCreate('Fach', 'Roman.story', { 'story.json': '{"title":"Roman"}', 'chapters/eins.md': 'Es war einmal' }))
  ok('FN-30: a new story is one .fanote', files('Fach').includes('Fach/Roman.fanote') && await kindOf('Fach/Roman.fanote') === 'story', story)
  ok('and reads back through its path', /einmal/u.test(await page.evaluate((target) => window.fanotes.storyRead(`${target}/chapters/eins.md`), story) ?? ''))

  const imported = await page.evaluate(async () => {
    const scan = await window.fanotes.importOneNote()
    const pageIds = scan.sections.flatMap((section) => section.pages.map((entry) => entry.id))
    const request = { sessionId: scan.sessionId, pageIds, destination: 'OneNote', sectionFolders: false }
    const result = await window.fanotes.importOneNotePages(request)
    const again = await window.fanotes.importOneNotePages(request)
    await window.fanotes.closeOneNote(scan.sessionId)
    return { pages: pageIds.length, imported: result.imported.length, failed: result.failed, again: again.imported.length }
  })
  const pages = files('OneNote')
  ok('FN-30: OneNote pages become .fanote notes', imported.pages > 0 && imported.imported === imported.pages && pages.length === imported.pages && pages.every((name) => name.endsWith('.fanote')), `${JSON.stringify(imported)} ${pages.join()}`)
  ok('and are not imported a second time', imported.again === 0, imported.again)

  const book = path.join(profile.temporary, 'Lehrbuch.pdf')
  fs.writeFileSync(book, makePdf())
  profile.answerDialogs({ open: [book] })
  await page.evaluate(() => window.fanotes.importSubjectBook('Fach'))
  ok('FN-30: the book of a subject becomes a .fanote with its PDF', files('Fach').includes('Fach/Lehrbuch.fanote') && await kindOf('Fach/Lehrbuch.fanote') === 'pdf'
    && Buffer.from(await (await store.readFanoteFile(file('Fach/Lehrbuch.fanote'))).archive.read('document.pdf')).equals(makePdf()), files('Fach').join())

  await openFile(page, 'Bild.png', 'Fach')
  const question = page.locator('.confirm-dialog')
  await question.waitFor({ state: 'visible', timeout: 15_000 })
  if (shots) await page.screenshot({ path: path.join(shots, 'question.png') })
  ok('FN-58: the question warns of nothing red', await question.locator('.danger-button').count() === 0)
  await question.locator('button', { hasText: 'Abbrechen' }).click()
  await sleep(1_000)
  ok('FN-58: a no creates nothing', !files('Fach').includes('Fach/Bild.fanote'), files('Fach').join())
  await openFile(page, 'Bild.png')
  await question.locator('button', { hasText: 'PDF-Notiz anlegen' }).click()
  await until(() => files('Fach').includes('Fach/Bild.fanote'), 'the PDF note of the picture', 30_000)
  ok('FN-58: a yes makes the PDF note, the picture stays', await kindOf('Fach/Bild.fanote') === 'pdf' && fs.readFileSync(file('Fach/Bild.png')).equals(png()))
  await sleep(1_500)
  await openFile(page, 'Zweites.png')
  await until(() => files('Fach').includes('Fach/Zweites.fanote'), 'the PDF note of the second picture', 30_000)
  ok('FN-58: it is asked only once', await question.count() === 0)
  ok('no way leaves loose files', loose().length === 0, loose().join())

  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav button, .settings-sidebar button', { hasText: 'Dateien & Vault' }).first().click()
  const card = page.locator('#settings-storage')
  await card.scrollIntoViewIfNeeded()
  await card.getByRole('button', { name: 'Anzeigen' }).click()
  const tool = card.locator('[data-storage="onenote"]')
  await tool.waitFor({ state: 'visible', timeout: 20_000 })
  if (shots) await page.screenshot({ path: path.join(shots, 'storage.png') })
  await tool.locator('button').click()
  ok('FN-69: one click deletes nothing', /endgültig/u.test(await tool.innerText()) && fs.existsSync(path.join(profile.userData, 'tool-cache', 'onenote', 'alt', 'x')), await tool.innerText())
  await tool.locator('button').click()
  await until(async () => await tool.count() === 0, 'the row to go', 15_000)
  ok('FN-69: the second one deletes the import tool, and says how much', !fs.existsSync(path.join(profile.userData, 'tool-cache', 'onenote')) && /gelöscht/u.test(await card.innerText()), (await card.innerText()).replace(/\n+/gu, ' | '))
  await quit(app, page)
} catch (error) {
  ok('ran through', false, String(error?.stack || error))
  if (app) console.log(describeApp(app))
  console.log(`notices: ${await page?.evaluate(() => window.__notices.join(' | ')).catch(() => '?')}`)
  if (shots) await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined)
} finally {
  if (app) await stop(app, browser).catch(() => undefined)
  profile.dispose()
}

// The account is not converted because the server failed once. The app does not try again by itself for ten minutes.
process.env.FANOTES_FANOTE_MIGRATION = '1'
const synced = createProfile('fanotes-newnotes-sync-', { experimentalFanoteFormat: true, syncDeviceName: 'Laptop' })
fs.writeFileSync(path.join(synced.vault, 'Alt.md'), '# Alt\n\nText\n')
let site
app = browser = page = undefined
try {
  site = await startSite(synced.temporary)
  app = launch(synced, [NO_REAL_SYNC_HOST])
  ;({ browser, page } = await connect(app))
  await routeBent(page, site, {})
  const steps = []
  let down = true
  await page.context().route((url) => url.hostname === SYNC_HOST && url.pathname.includes('/formats/fanote/'), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const step = new URL(route.request().url()).pathname.split('/').at(-1)
    steps.push(`${step}${down ? ' (down)' : ''}`)
    return down ? route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{"error":"Testfehler"}' }) : route.fallback()
  })
  await dismissNotices(page)
  await until(() => fs.existsSync(path.join(synced.vault, 'Alt.fanote')), 'the note to be converted before there is an account', 40_000)
  await openPanel(page)
  await account(page, 'register', 'anna.f')
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  if (await cloud.getAttribute('aria-checked') !== 'true') await cloud.click()
  const line = page.locator('.sync-problem', { has: page.locator('button', { hasText: 'Umwandeln' }) })
  await line.waitFor({ state: 'visible', timeout: 60_000 })
  await until(() => steps.length > 0, 'the attempt that fails', 60_000)
  await sleep(3_000)
  down = false
  const before = steps.length
  await sleep(6_000)
  ok('FN-33: the app does not try again by itself', steps.length === before, steps.join())
  if (shots) await page.screenshot({ path: path.join(shots, 'convert-line.png') })
  await line.locator('button').click()
  await until(() => steps.slice(before).includes('done'), 'the conversion of the account', 60_000)
  ok('FN-33: a click on "Umwandeln" converts the account', steps[before] === 'claim', steps.join())
  await openPanel(page)
  ok('and the line is gone', await until(async () => await line.count() === 0, 'the line to go', 40_000).then(() => true, () => false))
  await quit(app, page)
} catch (error) {
  ok('the part with an account ran through', false, String(error?.stack || error))
  if (app) console.log(describeApp(app))
  if (shots) await page?.screenshot({ path: path.join(shots, 'failed-sync.png') }).catch(() => undefined)
} finally {
  if (app) await stop(app, browser).catch(() => undefined)
  await site?.stop()
  synced.dispose()
}
if (failed()) process.exit(1)
console.log('new notes app ok')
