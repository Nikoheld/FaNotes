// Trash in a running app, with the things that go wrong: real Electron under Xvfb (playwright-core over CDP, temp profile,
// synthetic vault), the real context menu and confirm dialog, and a system trash that can be made to fail
// (scripts/electron-test-stub.cjs, FANOTES_TEST_TRASH).
//   - the trash refuses (file locked, no trash on that drive): the row stays, the file stays, the note still opens;
//   - the trash reports an error although the file is gone: the row leaves, the tab closes, the undo is offered;
//   - a listed note whose file is gone (a stale first paint): opening it removes the row with a short notice;
//   - the same on a linked folder whose drive is not there: the note does NOT count as missing (unreachable is not missing);
//   - a linked folder that is there: trash and undo work, only the one entry goes;
//   - names with umlauts (NFC and NFD) and names that differ only in case: only the trashed one leaves.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
//   FANOTES_TRASH_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`trash live: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('trash live: skipped (no playwright-core)'); process.exit(77) }

const { ok, failed } = createReporter()
let lastStep = 'start'
const step = (text) => { lastStep = text; console.log(`STEP ${text}`) }
const limited = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not answer in ${ms} ms`)), ms))])
let app = null
let browser = null
let bare = null
// Hard limit: the app is ended by this script itself, whatever step is stuck.
setTimeout(async () => {
  console.error('trash live: timed out; last step:', lastStep)
  await stop(app, browser).catch(() => undefined)
  process.exit(1)
}, 400_000).unref()
const shots = process.env.FANOTES_TRASH_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const profile = createProfile('trash-live-')
const rule = path.join(profile.temporary, 'trash-rule.json')
process.env.FANOTES_TEST_TRASH = rule
const trashFiles = path.join(profile.home, '.local', 'share', 'Trash', 'files')
const external = path.join(profile.temporary, 'extern')
const nfc = 'Übung'.normalize('NFC')
const nfd = 'Übung'.normalize('NFD')

fs.mkdirSync(external)
fs.writeFileSync(path.join(external, 'Fern.md'), '# Fern\n\nfern\n')
fs.writeFileSync(path.join(external, 'Zweit.md'), '# Zweit\n\nzweit\n')
for (const [name, text] of [['Fest', 'fest'], ['Halb', 'halb'], ['Geist', 'geist'], ['abc', 'klein'], ['ABC', 'gross'], [`${nfc}`, 'nfc'], [`${nfd}`, 'nfd']]) fs.writeFileSync(path.join(profile.vault, `${name}.md`), `# ${name}\n\n${text}\n`)

const names = (page) => page.locator('.file-tree__row').evaluateAll((rows) => rows.map((row) => row.textContent.replace(/\s+/gu, ' ').trim()))
const rowCount = (page, name) => page.locator('.file-tree__row', { hasText: name }).count()
const yes = (promise) => promise.then(() => true, () => false)
const gone = (page, name, timeout = 8000) => yes(until(async () => (await rowCount(page, name)) === 0, `${name} leaves`, timeout))
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
// The row goes before the trash call returns; the Undo offer says it has finished.
const offered = (page) => yes(until(async () => (await page.locator('.toast-action', { hasText: 'Rückgängig' }).count()) > 0, 'undo offered', 8000))
const trashOne = async (page, name) => {
  await page.locator('.file-tree__row', { hasText: name }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
}
const tabOpen = (page, name) => page.evaluate((text) => [...document.querySelectorAll('body *')].some((node) => {
  const box = node.getBoundingClientRect()
  return node.children.length === 0 && node.textContent.trim() === text && box.top < 60 && box.left > 290 && box.width > 0
}), name)
const toastText = (page) => page.locator('.toast-stack').innerText().catch(() => '')

app = launch(profile)
try {
  step('launch')
  let { browser: b, page } = await connect(app)
  step('connected')
  browser = b
  step('dismiss')
  await limited(dismissNotices(page), 15_000, 'dismissNotices')
  step('create linked folder')
  // Linking a typed path asks in a native dialog; the stub answers "Ordner verbinden" (button 0).
  fs.writeFileSync(profile.dialogs, JSON.stringify({ message: [0, 0, 0] }))
  const made = await limited(page.evaluate(async (location) => { const folder = await window.fanotes.createFolder('', 'Extern'); const set = await window.fanotes.setFolderLocations(typeof folder === 'string' ? folder : (folder?.relativePath ?? 'Extern'), [location], false); return JSON.stringify({ folder, set }) }, external), 20_000, 'linking the folder')
  step(`linked: ${made}`)
  await sleep(1500)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await yes(until(async () => (await rowCount(page, 'Fern')) > 0 || (await rowCount(page, 'Extern')) > 0, 'linked folder listed', 15_000))
  if ((await rowCount(page, 'Fern')) === 0) await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Extern' }).first().click()
  await shot(page, '00-start')

  step('1 refuse')
  // 1. The trash refuses.
  fs.writeFileSync(rule, JSON.stringify({ mode: 'reject', match: 'Fest.md' }))
  await page.locator('.file-tree__row', { hasText: 'Fest' }).first().click()
  await sleep(500)
  await trashOne(page, 'Fest')
  await sleep(1500)
  ok('refused trash: the row stays', (await rowCount(page, 'Fest')) === 1)
  ok('refused trash: the file stays', fs.existsSync(path.join(profile.vault, 'Fest.md')))
  ok('refused trash: an error is shown', /Test: the trash refused|Papierkorb|nicht|fehlgeschlagen/u.test(await toastText(page)), (await toastText(page)).slice(0, 120))
  await page.locator('.file-tree__row', { hasText: 'Fest' }).first().click()
  ok('refused trash: the note still opens', await yes(until(async () => /fest/u.test(await page.locator('.cm-content').innerText().catch(() => '')), 'opens', 10_000)))
  ok('refused trash: its tab is still there', await tabOpen(page, 'Fest'))

  // The row leaves before the trash has answered, and comes back when it refuses.
  step('1b slow and blink')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'slow', match: 'Fest.md' }))
  await trashOne(page, 'Fest')
  ok('slow trash: the row is gone while the trash is still working', await gone(page, 'Fest', 2500))
  ok('slow trash: it comes back when the trash refuses', await yes(until(async () => (await rowCount(page, 'Fest')) === 1, 'back', 10_000)))
  fs.writeFileSync(rule, JSON.stringify({ mode: 'blink', match: 'Fest.md' }))
  await trashOne(page, 'Fest')
  await sleep(2000)
  ok('a file away for a moment only is not taken as trashed', fs.existsSync(path.join(profile.vault, 'Fest.md')) && (await rowCount(page, 'Fest')) === 1, (await names(page)).join(' | '))
  fs.writeFileSync(rule, '{}')

  step('2 half')
  // 2. The trash reports an error although the file is gone.
  fs.writeFileSync(rule, JSON.stringify({ mode: 'half', match: 'Halb.md' }))
  await page.locator('.file-tree__row', { hasText: 'Halb' }).first().click()
  await sleep(500)
  await trashOne(page, 'Halb')
  ok('half trash: the row leaves the tree', await gone(page, 'Halb'))
  await offered(page)
  ok('half trash: the tab closed', !(await tabOpen(page, 'Halb')))
  ok('half trash: the file is in the trash', fs.existsSync(path.join(trashFiles, 'Halb.md')))
  ok('half trash: an undo is offered', (await page.locator('.toast-action', { hasText: 'Rückgängig' }).count()) > 0)
  await page.locator('.toast-action', { hasText: 'Rückgängig' }).first().click()
  ok('half trash: undo brings the note back', await yes(until(async () => (await rowCount(page, 'Halb')) === 1 && fs.existsSync(path.join(profile.vault, 'Halb.md')), 'undo', 8000)))
  fs.writeFileSync(rule, '{}')

  step('3 linked')
  // 3. Linked folder that is there: one entry goes, the other stays, undo works.
  await trashOne(page, 'Fern')
  ok('linked folder: the row leaves, its neighbour stays', await gone(page, 'Fern') && await offered(page) && (await rowCount(page, 'Zweit')) === 1, (await names(page)).join(' | '))
  ok('linked folder: the file left the linked location', !fs.existsSync(path.join(external, 'Fern.md')) && fs.existsSync(path.join(external, 'Zweit.md')))
  await page.locator('.toast-action', { hasText: 'Rückgängig' }).first().click()
  ok('linked folder: undo restores it to the linked location', await yes(until(async () => (await rowCount(page, 'Fern')) === 1 && fs.existsSync(path.join(external, 'Fern.md')), 'undo', 8000)))

  step('4 names')
  // 4. Umlauts (NFC / NFD) and case: only the trashed one leaves.
  const before = await names(page)
  ok('both Unicode forms and both cases are listed', before.filter((entry) => entry.includes('bung')).length === 2 && before.some((entry) => entry === 'abc') && before.some((entry) => entry === 'ABC'), before.join(' | '))
  await page.locator('.file-tree__row', { hasText: /^ABC$/u }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  await sleep(1500)
  const afterCase = await names(page)
  ok('case: ABC left, abc stayed', !afterCase.includes('ABC') && afterCase.includes('abc') && fs.existsSync(path.join(profile.vault, 'abc.md')) && !fs.existsSync(path.join(profile.vault, 'ABC.md')), afterCase.join(' | '))
  const nfdRow = page.locator('.file-tree__row').filter({ hasText: nfd }).first()
  const nfdText = await nfdRow.textContent()
  await nfdRow.click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  await sleep(1500)
  const left = fs.readdirSync(profile.vault).filter((name) => name.includes('bung'))
  ok('umlaut: exactly one of the two forms is left on disk and in the tree', left.length === 1 && (await names(page)).filter((entry) => entry.includes('bung')).length === 1, `${left.map((n) => Buffer.from(n).toString('hex').slice(0, 12)).join(',')} | ${nfdText}`)

  step('5 ghost')
  // A note removed behind the app's back, and a click on its row before the watcher has refreshed the tree.
  const row = page.locator('.file-tree__row', { hasText: 'Geist' }).first()
  await row.waitFor({ state: 'visible' })
  fs.rmSync(path.join(profile.vault, 'Geist.md'))
  const clicked = await row.click({ timeout: 2000 }).then(() => true, () => false)
  console.log(`clicked the ghost row before the watcher: ${clicked}`)
  ok('ghost row: it leaves the tree', await gone(page, 'Geist', 10_000), (await names(page)).join(' | '))
  if (clicked) ok('ghost row: the open is answered with the short notice or the row left at once', /gibt es nicht mehr/u.test(await toastText(page)) || (await rowCount(page, 'Geist')) === 0, (await toastText(page)).slice(0, 100))
  ok('ghost row: the other notes are untouched', (await rowCount(page, 'Fest')) === 1 && (await rowCount(page, 'abc')) >= 1)
  await shot(page, '10-ghost')

  // 6. What the main process calls "missing": gone yes, unreachable drive no.
  step('6 missing vs unreachable')
  const missing = (rel) => page.evaluate((value) => window.fanotes.entryMissing(value), rel)
  ok('entryMissing: a note that is there is not missing', (await missing('Fest.md')) === false)
  ok('entryMissing: a removed note is missing', (await missing('Geist.md')) === true)
  fs.rmSync(path.join(external, 'Zweit.md'))
  ok('entryMissing: a removed file in a reachable linked folder is missing', (await missing('Extern/Zweit.md')) === true)
  const away = `${external}-away`
  fs.renameSync(external, away)
  ok('entryMissing: a file in a linked folder whose drive is away is NOT missing', (await missing('Extern/Fern.md')) === false)
  fs.renameSync(away, external)
  // The linked folder's mount point stays behind EMPTY: a removed file there is not "certainly missing" either.
  fs.renameSync(external, away)
  fs.mkdirSync(external)
  ok('entryMissing: a file in a linked folder whose mount point is empty is NOT missing', (await missing('Extern/Fern.md')) === false)
  // ...also when something has been written into that mount point since (a sync, another program): it is not the folder that was listed.
  fs.writeFileSync(path.join(external, 'Später.md'), 'nur im leeren Einhängepunkt\n')
  ok('entryMissing: a file in a linked folder whose mount point was written into is NOT missing', (await missing('Extern/Fern.md')) === false)
  fs.rmSync(external, { recursive: true, force: true })
  fs.renameSync(away, external)
  ok('entryMissing: with the drive back a removed file there is missing again', (await missing('Extern/Zweit.md')) === true)
  // The vault root itself on a mount that has gone: an empty folder at the same path (another device and inode).
  const vaultAway = `${profile.vault}-away`
  fs.renameSync(profile.vault, vaultAway)
  fs.mkdirSync(profile.vault)
  ok('entryMissing: an empty mount point at the vault path is NOT missing', (await missing('Fest.md')) === false)
  // Written into, and past the routine revalidation of the vault (every 5 s): still not the folder that was opened.
  fs.writeFileSync(path.join(profile.vault, 'Erste Notiz.md'), 'nur im leeren Einhängepunkt\n')
  await sleep(6000)
  ok('entryMissing: ...also not after it was written into and the vault was checked again', (await missing('Fest.md')) === false)
  fs.rmSync(profile.vault, { recursive: true, force: true })
  fs.renameSync(vaultAway, profile.vault)
  ok('entryMissing: with the real vault back a removed note is missing again', (await missing('Geist.md')) === true)
  await shot(page, '11-drive-away')

  // 7. The vault is already an empty mount point when the app opens it: its identity is not taken from that folder.
  step('7 empty at start')
  await stop(app, browser)
  app = null
  bare = createProfile('trash-bare-')
  app = launch(bare)
  ;({ browser: b, page } = await connect(app))
  browser = b
  await limited(dismissNotices(page), 15_000, 'dismissNotices')
  await sleep(1500)
  // Past the routine revalidation, with the app's first note in the folder by now.
  await sleep(6000)
  ok('entryMissing: nothing is missing in a vault that was empty when opened', (await missing('Top.md')) === false, fs.readdirSync(bare.vault).join(','))
  fs.mkdirSync(path.join(bare.vault, '.fanotes'), { recursive: true })
  ok('entryMissing: ...nor after the app or another program wrote there', (await missing('Top.md')) === false)
} catch (error) {
  ok('script ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
  bare?.dispose()
}
process.exit(failed() ? 1 : 0)
