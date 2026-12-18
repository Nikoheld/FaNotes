// A note or folder moved to the trash leaves the sidebar at once, also after a restart that follows within a minute,
// and an undo brings it back. Driven in the real app (Electron under Xvfb, playwright-core over CDP, temp profile,
// synthetic vault), with the real context menu and the real confirm dialog.
//   - .fanote notes (created by the app), a folder with notes, a PDF note, a legacy note;
//   - trash each one: its tree row, its tab and every other list of the sidebar lose it; the file is gone on disk;
//   - undo (toast): row and file come back and the note opens;
//   - several selected at once;
//   - quit right after trashing (the tree cache that seeds the next start is written at most once a minute) and start
//     again: the first paint of the sidebar must not show the trashed entries.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
//   FANOTES_TRASH_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`trash sidebar: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('trash sidebar: skipped (no playwright-core)'); process.exit(0) }

const { ok, failed } = createReporter()
setTimeout(() => { console.error('trash sidebar: timed out'); process.exit(1) }, 420_000).unref()
const shots = process.env.FANOTES_TRASH_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const profile = createProfile('trash-sidebar-')
const trashFiles = path.join(profile.home, '.local', 'share', 'Trash', 'files')

fs.mkdirSync(path.join(profile.vault, 'Ordner'))
fs.writeFileSync(path.join(profile.vault, 'Ordner', 'Innen.md'), '# Innen\n\ninnen\n')
fs.writeFileSync(path.join(profile.vault, 'Ordner', 'Zweite.md'), '# Zweite\n\nzweite\n')
fs.writeFileSync(path.join(profile.vault, 'Altnotiz.md'), '# Altnotiz\n\nalt\n')
fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf())
fs.writeFileSync(path.join(profile.vault, 'Dritte.md'), '# Dritte\n\ndritte\n')
fs.writeFileSync(path.join(profile.vault, 'Vierte.md'), '# Vierte\n\nvierte\n')

const treeNames = (page) => page.locator('.file-tree__row').evaluateAll((rows) => rows.map((row) => row.textContent.replace(/\s+/gu, ' ').trim()))
const sidebarHas = (page, name) => page.evaluate((text) => [...document.querySelectorAll('.sidebar, aside, .file-tree')].some((node) => node.textContent.includes(text)), name)
const rowCount = (page, name) => page.locator('.file-tree__row', { hasText: name }).count()
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
/** A tab with the note's name in the strip above the note (right of the sidebar, top 60 px). */
const tabOpen = (page, name) => page.evaluate((text) => [...document.querySelectorAll('body *')].some((node) => {
  const box = node.getBoundingClientRect()
  return node.children.length === 0 && node.textContent.trim() === text && box.top < 60 && box.left > 290 && box.width > 0
}), name)
const yes = (promise) => promise.then(() => true, () => false)

const trashOne = async (page, name) => {
  await page.locator('.file-tree__row', { hasText: name }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
}
const gone = (page, name, timeout = 8000) => yes(until(async () => (await rowCount(page, name)) === 0, `${name} leaves the tree`, timeout))
const back = (page, name) => yes(until(async () => (await rowCount(page, name)) === 1, `${name} is back`, 8000))
const undo = (page) => page.locator('.toast-action', { hasText: 'Rückgängig' }).first().click({ timeout: 8000 })

let app = launch(profile)
let browser = null
try {
  let { browser: connectedBrowser, page } = await connect(app)
  browser = connectedBrowser
  await dismissNotices(page)

  // Notes the app creates itself (.fanote archives), one of them in a folder.
  const made = await page.evaluate(async () => {
    const a = await window.fanotes.createNote(undefined, 'Archiv Eins')
    const folder = await window.fanotes.createFolder(undefined, 'Mappe')
    const c = await window.fanotes.createNote(folder.relativePath ?? 'Mappe', 'Archiv Drei')
    return [a.relativePath, c.relativePath]
  })
  console.log('created', made.join(', '))
  await sleep(1500)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await yes(until(async () => (await rowCount(page, 'Archiv Eins')) > 0, 'created notes appear', 15_000))
  const folderRow = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Mappe' }).first()
  if (await folderRow.count()) await folderRow.click().catch(() => {})
  await shot(page, '00-start')

  // 1. A legacy note that is open.
  await page.locator('.file-tree__row', { hasText: 'Altnotiz' }).first().click()
  await page.waitForSelector('.cm-content', { timeout: 30_000 }).catch(() => {})
  await trashOne(page, 'Altnotiz')
  ok('legacy note: row leaves the tree', await gone(page, 'Altnotiz'))
  ok('legacy note: tab closed and nothing in the sidebar names it', !(await tabOpen(page, 'Altnotiz')) && !(await sidebarHas(page, 'Altnotiz')))
  ok('legacy note: file is in the system trash', fs.existsSync(path.join(trashFiles, 'Altnotiz.md')) && !fs.existsSync(path.join(profile.vault, 'Altnotiz.md')))
  await undo(page)
  ok('legacy note: undo brings the row back', await back(page, 'Altnotiz'))
  await page.locator('.file-tree__row', { hasText: 'Altnotiz' }).first().click()
  ok('legacy note: it opens again after undo', await yes(until(async () => /alt/u.test(await page.locator('.cm-content').innerText().catch(() => '')), 'opens', 10_000)))

  // 2. .fanote notes: top level and in a folder.
  for (const name of ['Archiv Eins', 'Archiv Drei']) {
    await page.locator('.file-tree__row', { hasText: name }).first().click().catch(() => {})
    await sleep(800)
    await trashOne(page, name)
    ok(`${name} (.fanote): row leaves the tree`, await gone(page, name))
    ok(`${name} (.fanote): no archive left in the vault, nothing in the sidebar`, !fs.readdirSync(profile.vault, { recursive: true }).some((file) => String(file).includes(name) && String(file).endsWith('.fanote')) && !(await sidebarHas(page, name)))
    await undo(page)
    ok(`${name} (.fanote): undo brings the row back`, await back(page, name))
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await sleep(800)
    ok(`${name} (.fanote): opens again after undo`, await yes(until(() => tabOpen(page, name), 'opens', 10_000)))
  }

  // 3. A PDF note, a folder, several selected.
  await trashOne(page, 'Blatt')
  ok('PDF note: row leaves the tree', await gone(page, 'Blatt'))
  await undo(page)
  ok('PDF note: undo brings it back', await back(page, 'Blatt'))
  await trashOne(page, 'Ordner')
  ok('folder: row leaves the tree', await gone(page, 'Ordner') && (await rowCount(page, 'Innen')) === 0)
  await undo(page)
  ok('folder: undo brings it back', await back(page, 'Ordner'))

  await page.locator('.file-tree__row', { hasText: 'Dritte' }).first().click({ modifiers: ['Control'] })
  await page.locator('.file-tree__row', { hasText: 'Vierte' }).first().click({ modifiers: ['Control'] })
  await page.locator('.file-tree__row', { hasText: 'Vierte' }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: /Papierkorb/u }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  ok('several selected: both rows leave the tree', await gone(page, 'Dritte') && await gone(page, 'Vierte'), (await treeNames(page)).join(' | '))
  await undo(page)
  ok('several selected: one undo brings both back', await back(page, 'Dritte') && await back(page, 'Vierte'))

  // 4. Trash and quit within a minute; the next start must not list the ghosts.
  await page.locator('.file-tree__row', { hasText: 'Dritte' }).first().click()
  await sleep(500)
  await trashOne(page, 'Dritte')
  ok('before restart: the row left', await gone(page, 'Dritte'))
  await trashOne(page, 'Vierte')
  ok('before restart: the second row left', await gone(page, 'Vierte'))
  await shot(page, '10-before-restart')
  await quit(app, page)
  await browser.close().catch(() => {})
  browser = null
  app = launch(profile)
  ;({ browser: connectedBrowser, page } = await connect(app))
  browser = connectedBrowser
  await dismissNotices(page)
  // First paint of the sidebar after the start: sample for a few seconds, the ghosts must never be listed.
  let ghostSeen = ''
  const sampleUntil = Date.now() + 6000
  while (Date.now() < sampleUntil) {
    const names = (await treeNames(page)).join(' | ')
    if (/Dritte|Vierte/u.test(names)) ghostSeen = names
    await sleep(150)
  }
  await shot(page, '11-after-restart')
  ok('after a restart within a minute: trashed notes are not listed', ghostSeen === '', ghostSeen)
} catch (error) {
  ok('script ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(failed() ? 1 : 0)
