// A note or folder moved to the trash leaves the sidebar at once, also after a restart that follows within a minute,
// and an undo brings it back. Driven in the real app (Electron under Xvfb, playwright-core over CDP, temp profile,
// synthetic vault), with the real context menu and the real confirm dialog.
//   - .fanote notes (created by the app), a folder with notes, a PDF note, a legacy note;
//   - trash each one: its tree row, its tab and every other list of the sidebar lose it; the file is gone on disk;
//   - undo (toast): row and file come back and the note opens;
//   - several selected at once;
//   - the Delete key on a row, for a note and a folder, gone at once and not back after the window is focused again;
//   - a note put back out of the system trash by a file manager returns to the sidebar when the window is focused again
//     (Electron's recursive fs.watch on Linux reports nothing for a note the app has saved and that another program then
//     moves, so the focus rescan is what finds it);
//   - quit right after trashing (the tree cache that seeds the next start is written at most once a minute) and start
//     again: the first paint of the sidebar must not show the trashed entries.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
//   FANOTES_TRASH_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`trash sidebar: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('trash sidebar: skipped (no playwright-core)'); process.exit(77) }

const { ok, failed } = createReporter()
setTimeout(() => { console.error('trash sidebar: timed out'); process.exit(1) }, 480_000).unref()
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
fs.writeFileSync(path.join(profile.vault, 'Tippen.md'), '# Tippen\n\ntippen\n')
fs.mkdirSync(path.join(profile.vault, 'Kiste'))
fs.writeFileSync(path.join(profile.vault, 'Kiste', 'Inhalt.md'), '# Inhalt\n\ninhalt\n')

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
// The row goes before the trash call returns; the Undo offer says it has finished.
const offered = (page) => yes(until(async () => (await page.locator('.toast-action', { hasText: 'Rückgängig' }).count()) > 0, 'undo offered', 8000))
const done = async (page, name) => (await gone(page, name)) && offered(page)
/** "Zuletzt geöffnet" holds a trashed note's row, marked as deleted, until the pointer has left the sidebar. */
const recent = (page, name) => page.evaluate((text) => [...document.querySelectorAll('.quick-access__list li')].filter((row) => row.textContent.includes(text)).map((row) => (row.classList.contains('is-deleted') && row.querySelector('.quick-access__note').getAttribute('aria-disabled') === 'true' ? 'deleted' : 'normal')).join(), name)
const treeHas = (page, name) => page.evaluate((text) => [...document.querySelectorAll('.file-tree')].some((node) => node.textContent.includes(text)), name)
const crossSidebar = async (page) => { await page.mouse.move(60, 500); await sleep(200); await page.mouse.move(700, 500, { steps: 4 }); await sleep(300) }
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
  ok('legacy note: row leaves the tree', await done(page, 'Altnotiz'))
  ok('legacy note: tab closed, only "recent" names it, marked as deleted', !(await tabOpen(page, 'Altnotiz')) && !(await treeHas(page, 'Altnotiz')) && (await recent(page, 'Altnotiz')) === 'deleted', await recent(page, 'Altnotiz'))
  ok('legacy note: file is in the system trash', fs.existsSync(path.join(trashFiles, 'Altnotiz.md')) && !fs.existsSync(path.join(profile.vault, 'Altnotiz.md')))
  await undo(page)
  ok('legacy note: undo brings the row back', await back(page, 'Altnotiz'))
  ok('legacy note: undo makes the recent row an ordinary one', (await recent(page, 'Altnotiz')) === 'normal', await recent(page, 'Altnotiz'))
  await page.locator('.file-tree__row', { hasText: 'Altnotiz' }).first().click()
  ok('legacy note: it opens again after undo', await yes(until(async () => /alt/u.test(await page.locator('.cm-content').innerText().catch(() => '')), 'opens', 10_000)))

  // 2. .fanote notes: top level and in a folder.
  for (const name of ['Archiv Eins', 'Archiv Drei']) {
    await page.locator('.file-tree__row', { hasText: name }).first().click().catch(() => {})
    await sleep(800)
    await trashOne(page, name)
    ok(`${name} (.fanote): row leaves the tree`, await done(page, name))
    ok(`${name} (.fanote): the recent row is marked as deleted`, (await recent(page, name)) === 'deleted', await recent(page, name))
    await crossSidebar(page)
    ok(`${name} (.fanote): no archive left in the vault, nothing in the sidebar`, !vaultFiles(profile.vault, { hidden: true }).some((file) => file.includes(name) && file.endsWith('.fanote')) && !(await sidebarHas(page, name)))
    await undo(page)
    ok(`${name} (.fanote): undo brings the row back`, await back(page, name))
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await sleep(800)
    ok(`${name} (.fanote): opens again after undo`, await yes(until(() => tabOpen(page, name), 'opens', 10_000)))
  }

  // 3. A PDF note, a folder, several selected.
  await trashOne(page, 'Blatt')
  ok('PDF note: row leaves the tree', await done(page, 'Blatt'))
  await undo(page)
  ok('PDF note: undo brings it back', await back(page, 'Blatt'))
  // Undo opens the note, and a PDF scrolls while it loads, which closes a context menu: wait for it.
  await yes(until(() => tabOpen(page, 'Blatt'), 'PDF open', 10_000))
  await sleep(1500)
  await trashOne(page, 'Ordner')
  ok('folder: row leaves the tree', await done(page, 'Ordner') && (await rowCount(page, 'Innen')) === 0)
  await undo(page)
  ok('folder: undo brings it back', await back(page, 'Ordner'))

  await page.locator('.file-tree__row', { hasText: 'Dritte' }).first().click({ modifiers: ['Control'] })
  await page.locator('.file-tree__row', { hasText: 'Vierte' }).first().click({ modifiers: ['Control'] })
  await page.locator('.file-tree__row', { hasText: 'Vierte' }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: /Papierkorb/u }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  ok('several selected: both rows leave the tree', await gone(page, 'Dritte') && await done(page, 'Vierte'), (await treeNames(page)).join(' | '))
  await undo(page)
  ok('several selected: one undo brings both back', await back(page, 'Dritte') && await back(page, 'Vierte'))

  // The owner's gestures, timed from the confirmation: right-click and "In Papierkorb", and the Delete key on a row.
  const confirmAndTime = async (name) => {
    const started = Date.now()
    await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
    const left = await gone(page, name, 4000)
    return { left, ms: Date.now() - started }
  }
  const staysGone = async (name) => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await sleep(2500)
    return (await rowCount(page, name)) === 0
  }
  await shot(page, '20-menu-before')
  await page.locator('.file-tree__row', { hasText: 'Altnotiz' }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  let timed = await confirmAndTime('Altnotiz')
  await shot(page, '21-menu-after')
  ok(`context menu: the row is gone at once (${timed.ms} ms)`, timed.left && timed.ms < 3000)
  ok('context menu: still gone after the window is focused again', await staysGone('Altnotiz'))

  // A click that opens a note hands the keyboard to its editor: Delete there edits the text (recorded, not asserted).
  await page.locator('.file-tree__row', { hasText: 'Tippen' }).first().click()
  await page.waitForSelector('.cm-content', { timeout: 30_000 }).catch(() => {})
  await sleep(1200)
  await page.keyboard.press('Delete')
  await sleep(1500)
  console.log(`NOTE Delete right after a click that opened the note: dialog ${await page.locator('.confirm-dialog').count()}, text starts ${JSON.stringify(fs.readFileSync(path.join(profile.vault, 'Tippen.md'), 'utf8').slice(0, 9))}`)
  // Ctrl+click selects the row and leaves the keyboard in the sidebar (as arrow keys do).
  await page.locator('.file-tree__row', { hasText: 'Tippen' }).first().click({ modifiers: ['Control'] })
  await sleep(400)
  await shot(page, '22-key-before')
  await page.keyboard.press('Delete')
  const asked = await yes(page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).waitFor({ timeout: 4000 }))
  ok('Delete key on a selected note row: it asks to move the note to the trash', asked)
  if (asked) {
    timed = await confirmAndTime('Tippen')
    await shot(page, '23-key-after')
    ok(`Delete key: the row is gone at once (${timed.ms} ms)`, timed.left && timed.ms < 3000)
    await yes(until(async () => !(await tabOpen(page, 'Tippen')) && fs.existsSync(path.join(trashFiles, 'Tippen.md')), 'trashed', 8000))
    ok('Delete key: tab closed, file in the system trash, still gone after focus', !(await tabOpen(page, 'Tippen')) && fs.existsSync(path.join(trashFiles, 'Tippen.md')) && await staysGone('Tippen'))
  }

  await shot(page, '24-folder-key-before')
  await page.locator('.file-tree__row[data-kind="folder"] .file-tree__entry-button', { hasText: 'Kiste' }).first().focus()
  await page.keyboard.press('Delete')
  timed = await confirmAndTime('Kiste')
  await shot(page, '25-folder-key-after')
  ok(`Delete key on a folder: folder and content are gone at once (${timed.ms} ms)`, timed.left && (await rowCount(page, 'Inhalt')) === 0 && await staysGone('Kiste'))

  // Restore out of the system trash, as a file manager does it, with the app running; then back to the window.
  await shot(page, '26-restore-before')
  await page.evaluate(() => { window.__changes = []; window.fanotes.onVaultChanged((change) => window.__changes.push(`+${change.added} -${change.removed} ~${change.changed}`)) })
  if (fs.existsSync(path.join(trashFiles, 'Tippen.md'))) fs.renameSync(path.join(trashFiles, 'Tippen.md'), path.join(profile.vault, 'Tippen.md'))
  await sleep(500)
  fs.appendFileSync(`${profile.dialogs}.commands`, 'focus\n')
  const restored = await back(page, 'Tippen')
  ok('restored from the system trash: the row returns on focus, without a restart', restored, restored ? '' : JSON.stringify({ onDisk: fs.readdirSync(profile.vault), events: await page.evaluate(() => window.__changes), listed: await page.evaluate(async () => (await window.fanotes.getTree()).map((entry) => entry.relativePath)), rows: await treeNames(page) }))
  await shot(page, '27-restore-after')

  // The menu of a row stays while something scrolls that the person did not scroll (a note opening after the one before
  // it went to the trash, the tree holding its rows still); the wheel closes it.
  const menu = page.locator('.file-tree__context-menu')
  await page.locator('.file-tree__row', { hasText: 'Vierte' }).first().click({ button: 'right' })
  await menu.waitFor({ timeout: 5000 })
  const scrolled = await page.evaluate(async () => {
    const seen = new Set()
    const onScroll = (event) => seen.add(event.target)
    document.addEventListener('scroll', onScroll, true)
    const paper = document.createElement('div')
    paper.style.cssText = 'position:fixed;left:0;top:0;width:20px;height:20px;overflow:auto;opacity:0;pointer-events:none'
    paper.innerHTML = '<div style="height:400px"></div>'
    document.body.append(paper)
    paper.scrollTop = 200
    const tree = document.querySelector('.file-tree-wrap')
    const filler = document.createElement('div')
    filler.style.height = '3000px'
    tree.append(filler)
    tree.scrollTop += 30
    for (let frame = 0; frame < 6; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
    document.removeEventListener('scroll', onScroll, true)
    const both = seen.has(paper) && seen.has(tree)
    paper.remove(); filler.remove()
    return both
  })
  await sleep(200)
  ok('the menu of a row stays open when a note or the tree scrolls by itself', scrolled && (await menu.count()) === 1 && /Vierte/u.test(await menu.getAttribute('aria-label') ?? ''), JSON.stringify({ scrolled, menus: await menu.count() }))
  await page.mouse.move(700, 500)
  await page.mouse.wheel(0, 40)
  ok('and closes when the person scrolls', await yes(until(async () => (await menu.count()) === 0, 'the menu closes', 5000)))

  // 4. Trash and quit within a minute; the next start must not list the ghosts.
  await page.locator('.file-tree__row', { hasText: 'Dritte' }).first().click()
  await sleep(500)
  await trashOne(page, 'Dritte')
  ok('before restart: the row left', await gone(page, 'Dritte'))
  await trashOne(page, 'Vierte')
  ok('before restart: the second row left', await gone(page, 'Vierte'))
  await yes(until(() => ['Dritte.md', 'Vierte.md'].every((file) => !fs.existsSync(path.join(profile.vault, file))), 'both trashed', 8000))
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
