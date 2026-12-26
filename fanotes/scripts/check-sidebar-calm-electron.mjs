// Real Electron: the sidebar must not move by itself.
// A long tree is scrolled to the middle; then the person (or sync) does things OUTSIDE the sidebar and every visible
// row of the tree and of the quick access list ("Angeheftet" / "Zuletzt geöffnet") must stay at the very same screen
// position (0 px): opening a note by tab, by search or by the recent list, typing with autosave, and sync-like file
// changes in the vault (changed, new, removed and renamed notes, above and below what is visible).
// Opening a note with a click in the tree must not move the tree either.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   SIDEBAR_CALM_SHOTS=<dir> saves screenshots; SIDEBAR_CALM_REPORT=1 only reports (never fails).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`sidebar calm electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('sidebar calm electron: skipped (no playwright-core)'); process.exit(77) }
const reporter = createReporter()
setTimeout(() => { console.error('sidebar calm electron: timed out'); process.exit(1) }, 480_000).unref()
const reportOnly = process.env.SIDEBAR_CALM_REPORT === '1'
const shots = process.env.SIDEBAR_CALM_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const profile = createProfile('sidebar-calm-', { theme: process.env.SIDEBAR_CALM_THEME || 'light' })
const folders = 14
const perFolder = 10
const pad = (value) => String(value).padStart(2, '0')
const noteFile = (folder, index) => path.join(profile.vault, `Fach ${pad(folder)}`, `Notiz ${pad(folder)}-${pad(index)}.md`)
for (let folder = 1; folder <= folders; folder += 1) {
  fs.mkdirSync(path.join(profile.vault, `Fach ${pad(folder)}`), { recursive: true })
  for (let index = 1; index <= perFolder; index += 1) {
    const file = noteFile(folder, index)
    fs.writeFileSync(file, `# Notiz ${pad(folder)}-${pad(index)}\n\nText ${folder}/${index}\n`)
    const when = new Date(Date.now() - (folder * 20 + index) * 3_600_000)
    fs.utimesSync(file, when, when)
  }
}
for (let index = 1; index <= 4; index += 1) fs.writeFileSync(path.join(profile.vault, `Lose Notiz ${index}.md`), `# Lose Notiz ${index}\n`)

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await page.setViewportSize({ width: 1360, height: 900 }).catch(() => {})
  await sleep(1500)
  // Every folder open (the way a long tree is used), set the way the app remembers it, then reload once.
  const allFolders = Array.from({ length: folders }, (_, index) => `Fach ${pad(index + 1)}`)
  await page.evaluate(([key, list]) => { localStorage.setItem(key, JSON.stringify(list)) }, [`fanotes.treeExpanded.v1:${profile.vault}`, allFolders])
  await page.reload()
  await page.waitForSelector('.file-tree__row', { timeout: 60_000 })
  await sleep(2000)

  const snapshot = () => page.evaluate(() => {
    const wrap = document.querySelector('.file-tree-wrap')
    const frame = wrap.getBoundingClientRect()
    const rows = {}
    for (const button of wrap.querySelectorAll('.file-tree__row [data-path]')) {
      const box = button.closest('.file-tree__row').getBoundingClientRect()
      if (box.bottom > frame.top && box.top < frame.bottom) rows[`tree:${button.getAttribute('data-path')}`] = Math.round(box.top * 10) / 10
    }
    const quick = {}
    for (const section of document.querySelectorAll('.quick-access__section')) {
      for (const note of section.querySelectorAll('.quick-access__note')) quick[`${section.dataset.section}:${note.title}`] = Math.round(note.getBoundingClientRect().top * 10) / 10
      quick[`${section.dataset.section}:head`] = Math.round(section.querySelector('.quick-access__head').getBoundingClientRect().top * 10) / 10
    }
    return { rows, quick, wrapTop: Math.round(frame.top * 10) / 10, scrollTop: Math.round(wrap.scrollTop), scrollHeight: wrap.scrollHeight, openFolders: [...wrap.querySelectorAll('.file-tree__item.is-expanded')].length }
  })
  const scrollMiddle = async () => {
    await page.evaluate(() => { const wrap = document.querySelector('.file-tree-wrap'); wrap.scrollTop = Math.round((wrap.scrollHeight - wrap.clientHeight) / 2) })
    await sleep(300)
  }
  const rowOf = (name) => page.locator(`.file-tree__row [data-path$="${name}.md"]`)
  const park = () => page.mouse.move(900, 500)
  // The person is done in the sidebar: the pointer leaves it and the keyboard focus goes to the page.
  const leaveSidebar = async () => { await park(); await page.evaluate(() => document.activeElement?.blur?.()); await sleep(600) }
  const compare = (before, after) => {
    const moved = []
    for (const group of ['rows', 'quick']) {
      for (const [key, top] of Object.entries(before[group])) {
        if (key in after[group] && Math.abs(after[group][key] - top) > 0.5) moved.push(`${key} ${top}->${after[group][key]}`)
        if (!(key in after[group]) && group === 'quick') moved.push(`${key} gone`)
      }
    }
    if (Math.abs(after.wrapTop - before.wrapTop) > 0.5) moved.push(`tree top ${before.wrapTop}->${after.wrapTop}`)
    if (after.openFolders !== before.openFolders) moved.push(`open folders ${before.openFolders}->${after.openFolders}`)
    return moved
  }
  const results = []
  const measure = async (label, action, { settle = 1800, keepPointer = false, reveal = false } = {}) => {
    // The pointer is where the person has it: inside the sidebar for their own actions there, parked on the page otherwise.
    if (keepPointer) await page.mouse.move(60, 600); else await park()
    await sleep(700)
    const before = await snapshot()
    await action()
    await sleep(settle)
    const after = await snapshot()
    let moved = compare(before, after)
    if (reveal) {
      // The note was opened from elsewhere and had no visible row: the list may move, once, to show it.
      const shown = await page.evaluate(() => {
        const row = document.querySelector('.file-tree__item.is-active > .file-tree__row')
        const frame = document.querySelector('.file-tree-wrap').getBoundingClientRect()
        const box = row?.getBoundingClientRect()
        return Boolean(box && box.top >= frame.top && box.bottom <= frame.bottom)
      })
      moved = shown ? [] : ['the opened note has no visible row']
      console.log(`  (reveal: scrollTop ${before.scrollTop} -> ${after.scrollTop}, row visible ${shown})`)
    }
    results.push({ label, moved })
    reporter.ok(`${label}: visible sidebar rows stay put (${Object.keys(before.rows).length} tree rows, ${Object.keys(before.quick).length} quick access)`, moved.length === 0 || reportOnly, moved.slice(0, 6).join('; '))
    if (Math.abs(after.wrapTop - before.wrapTop) > 0.5) console.log(`  (tree top ${before.wrapTop} -> ${after.wrapTop})`)
    if (moved.length) console.log(`  MOVED in "${label}": ${moved.length} - ${moved.slice(0, 8).join('; ')}`)
    return after
  }
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }

  // Warm-up: open two notes near the middle so tabs and the recent list exist, then scroll to the middle again.
  await scrollMiddle()
  const visible = await page.evaluate(() => {
    const frame = document.querySelector('.file-tree-wrap').getBoundingClientRect()
    return [...document.querySelectorAll('.file-tree__row [data-path$=".md"]')].filter((button) => { const box = button.getBoundingClientRect(); return box.top > frame.top + 30 && box.bottom < frame.bottom - 30 }).map((button) => button.getAttribute('data-path'))
  })
  console.log(`visible note rows: ${visible.length}, e.g. ${visible.slice(0, 3).join(', ')}`)
  const pick = (index) => visible[Math.min(visible.length - 1, index)]
  const clickPath = (target) => page.locator(`.file-tree__row [data-path="${target}"]`).click()
  // Double clicks: tabs that stay (a single click opens the preview tab, which the next note replaces).
  const keepPath = (target) => page.locator(`.file-tree__row [data-path="${target}"]`).dblclick()
  await keepPath(pick(2)); await sleep(1200)
  await keepPath(pick(4)); await sleep(1200)
  await keepPath(pick(6)); await sleep(1200)
  await park(); await sleep(800)
  await scrollMiddle()
  await shot('before-actions')

  // The person acts in the sidebar: clicking a visible row opens the note and leaves the list where it is.
  await measure('open by click in the tree', () => clickPath(pick(3)), { keepPointer: true })
  await leaveSidebar()
  await scrollMiddle()
  await measure('switch tab (target row visible)', () => page.locator('.note-tab-main').first().click())
  await scrollMiddle()
  const far = noteFile(1, 2).replace(`${profile.vault}/`, '')
  // Search: typing into the search field is the person's own use of the sidebar; opening a hit is the measured step.
  await page.fill('.sidebar-search input', 'Notiz 01-02')
  await page.waitForSelector('.search-results button', { timeout: 8000 })
  await leaveSidebar()
  await measure('open a note whose row is far above from the search panel', async () => {
    await page.locator('.search-results button').first().click()
  }, { settle: 2200, reveal: true })
  const afterFar = await snapshot()
  console.log(`  after opening a far note: scrollTop ${afterFar.scrollTop}, open folders ${afterFar.openFolders}`)
  await scrollMiddle()
  await measure('switch to a tab whose row is far above', () => page.locator('.note-tab-main').first().click())
  await measure('switch tab back', () => page.locator('.note-tab-main').nth(1).click())
  await scrollMiddle()
  await measure('open from the recent list', async () => {
    const recent = page.locator('.quick-access__section[data-section="recent"] .quick-access__note').nth(1)
    if (await recent.count()) await recent.click()
  }, { keepPointer: true })
  await leaveSidebar()
  await scrollMiddle()
  await page.locator('.cm-content').first().click()
  await sleep(600)
  await measure('type and autosave', async () => {
    await page.keyboard.type(' mehr Text zum Speichern', { delay: 15 })
  }, { settle: 3500 })
  await scrollMiddle()

  // Sync-like changes in the vault: a changed note, a new, a removed and a renamed one, above and below the view.
  const touch = (file, text) => { fs.writeFileSync(file, text); const now = new Date(); fs.utimesSync(file, now, now) }
  await measure('sync pulls a changed note (above the view)', async () => { touch(noteFile(2, 3), '# Notiz 02-03\n\ngeändert\n') }, { settle: 3000 })
  await measure('sync pulls a changed note (in the view)', async () => { touch(noteFile(7, 4), '# Notiz 07-04\n\ngeändert\n') }, { settle: 3000 })
  await measure('sync pulls a new note (above the view)', async () => { touch(path.join(profile.vault, 'Fach 02', 'Neu von Sync.md'), '# Neu von Sync\n') }, { settle: 3000 })
  await measure('sync pulls a new note (below the view)', async () => { touch(path.join(profile.vault, 'Fach 12', 'Neu von Sync 2.md'), '# Neu von Sync 2\n') }, { settle: 3000 })
  await measure('sync removes a note (above the view)', async () => { fs.rmSync(noteFile(3, 5)) }, { settle: 3000 })
  await measure('sync renames a note (above the view)', async () => { fs.renameSync(noteFile(4, 6), path.join(profile.vault, 'Fach 04', 'Umbenannt von Sync.md')) }, { settle: 3000 })
  await measure('sync pulls a new folder (above the view)', async () => { fs.mkdirSync(path.join(profile.vault, 'Fach 00 Neu'), { recursive: true }); touch(path.join(profile.vault, 'Fach 00 Neu', 'Erste.md'), '# Erste\n') }, { settle: 3000 })
  await measure('sync pulls a new note (inside the view)', async () => { touch(path.join(profile.vault, 'Fach 07', 'Neu von Sync 3.md'), '# Neu von Sync 3\n') }, { settle: 3000 })
  await shot('after-actions')

  // A note in the held-back recent list is deleted while the pointer rests on the sidebar: the row stays, and a
  // click on it opens nothing and shows no error; the current list is applied instead.
  // Open a note and close its tab again: it stays in the recent list, and nothing else keeps it open.
  const victim = 'Fach 07/Notiz 07-09.md'
  await page.locator(`.file-tree__row [data-path="${victim}"]`).scrollIntoViewIfNeeded()
  await clickPath(victim)
  await sleep(1200)
  await page.keyboard.press('Control+w')
  // Its tab is gone before anything is counted (closing saves first, which takes longer on a busy machine).
  await page.locator(`.note-tab[title="${victim}"]`).waitFor({ state: 'detached', timeout: 10_000 })
  await sleep(300)
  await leaveSidebar()
  await sleep(500)
  await scrollMiddle()
  await page.mouse.move(60, 600)
  await sleep(500)
  if (victim) {
    const activeBefore = await page.locator('.note-tab.active').count()
    const tabsBefore = await page.locator('.note-tab').count()
    // Deleted in the tree (Delete key on its row): the app forgets the note, the held-back list still shows it.
    await page.locator(`.file-tree__row [data-path="${victim}"]`).focus()
    await page.keyboard.press('Delete')
    await page.locator('button:has-text("Verschieben")').last().press('Enter', { timeout: 8000 }) // the pointer stays on the sidebar: nothing may reorder under it
    await sleep(500)
    // The tree learns about the deletion from the vault watcher; the click below is the case where it knows.
    for (let tries = 0; tries < 40 && await page.locator(`.file-tree__row [data-path="${victim}"]`).count(); tries += 1) await sleep(500)
    await sleep(500)
    const stillListed = await page.locator(`.quick-access__note[title="${victim}"]`).count()
    const inTree = await page.locator(`.file-tree__row [data-path="${victim}"]`).count()
    reporter.ok('the held-back list keeps the deleted row where it is', stillListed === 1, `listed ${stillListed}, tree rows ${inTree}`)
    reporter.ok('the deleted row is marked as deleted', await page.locator(`.quick-access__list li.is-deleted .quick-access__note[title="${victim}"][aria-disabled="true"]`).count() === 1)
    await page.locator(`.quick-access__note[title="${victim}"]`).click({ force: true }) // aria-disabled: Playwright would wait for it to be enabled
    await sleep(1200)
    const gone = await page.locator(`.quick-access__note[title="${victim}"]`).count()
    const errors = await page.locator('.toast.error').count()
    reporter.ok('clicking it opens nothing, shows no error and applies the current list', gone === 0 && errors === 0 && await page.locator('.note-tab').count() === tabsBefore && await page.locator('.note-tab.active').count() === activeBefore, `listed ${gone}, errors ${errors}, tabs ${await page.locator('.note-tab').count()}/${tabsBefore}, toasts ${await page.locator('.toast').allInnerTexts()}`)
  } else console.log('  (no deletable recent note found)')

  // The modified-time sort must not reorder while a note is edited.
  await page.click('button[aria-pressed]:has(svg)', { timeout: 3000 }).catch(() => {})
  await scrollMiddle()
  await measure('modified-order: a note is saved', async () => { touch(noteFile(8, 8), '# Notiz 08-08\n\nnoch einmal\n') }, { settle: 3000 })

  const failed = results.filter((entry) => entry.moved.length)
  console.log(`sidebar calm: ${results.length - failed.length}/${results.length} actions left every visible row where it was`)
  await quit(app, page)
} catch (error) {
  console.error(error)
  reporter.ok('sidebar calm electron ran', false, String(error).slice(0, 300))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`sidebar calm electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
