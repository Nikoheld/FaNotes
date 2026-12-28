// Trash with sync on, two real devices (Electron under Xvfb, temp profiles, synthetic vault) against fanotes-site run locally.
//   good case  : a trash that reports an error although the note is gone (half-failed) is a trash: the note is deleted on the
//                second device and does not come back.
//   other device: notes and a folder trashed there (context menu, Delete key) leave this window's sidebar with the next
//                sync, no restart; a note put back out of that device's system trash returns here.
//   drive away : the drive of a linked folder disappears while the note is trashed (the system trash fails): the note is NOT
//                marked deleted, it stays on the server and on the second device, and is back on the first device with the drive.
// FANOTES_TEST_TRASH (scripts/electron-test-stub.cjs) makes the system trash fail. Not in CI (Xvfb, vite build, playwright-core).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { createRequire } from 'node:module'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`trash sync live: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('trash sync live: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const { ok, failed } = createReporter()
let lastStep = 'start'
const step = (text) => { lastStep = text; console.log(`STEP ${text}`) }
const PASSWORD = 'correct horse battery staple'
const ACCOUNT = 'trash.sync'
const at = '2026-11-01T00:00:00.000Z'
const base = tempFolder('trash-sync-e2e-')
process.env.FANOTES_FANOTE_MIGRATION = '1'
const site = await startSite(base)
const profileA = createProfile('trash-sync-a-', { experimentalFanoteFormat: true, syncVaultEnabled: true })
const profileB = createProfile('trash-sync-b-', { experimentalFanoteFormat: true, syncVaultEnabled: true })
const rule = path.join(profileA.temporary, 'trash-rule.json')
process.env.FANOTES_TEST_TRASH = rule
const external = path.join(profileA.temporary, 'extern')
const away = `${external}-away`
const apps = []
const browsers = []
// Hard limit: the apps and the site are ended by this script itself, whatever step is stuck.
setTimeout(async () => {
  console.error('trash sync live: timed out; last step:', lastStep)
  for (const [index, app] of apps.entries()) await stop(app, browsers[index]).catch(() => undefined)
  await site.stop().catch(() => undefined)
  process.exit(1)
}, 760_000).unref()

const note = (name) => serializeFamd(`# ${name}\n\n`, {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
  paperStyle: 'plain',
  textFields: [],
})
fs.mkdirSync(external)
fs.writeFileSync(path.join(profileA.vault, 'Gut.famd'), note('Gut'))
fs.writeFileSync(path.join(profileA.vault, 'Halb.famd'), note('Halb'))
fs.writeFileSync(path.join(external, 'Fern.famd'), note('Fern'))
fs.writeFileSync(path.join(profileA.vault, 'Menue.famd'), note('Menue'))
fs.writeFileSync(path.join(profileA.vault, 'Taste.famd'), note('Taste'))
fs.mkdirSync(path.join(profileA.vault, 'Kiste'))
fs.writeFileSync(path.join(profileA.vault, 'Kiste', 'Inhalt.famd'), note('Inhalt'))

const signIn = async (page, mode) => {
  await page.locator('.sync-mode-switch button', { hasText: mode === 'register' ? 'Konto erstellen' : 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(ACCOUNT)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  if (mode === 'register') await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
}
const openSettings = async (page) => {
  if (!(await page.locator('.settings-nav').count())) {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  }
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(400)
}
const enableVaultSync = async (page) => {
  await openSettings(page)
  const toggle = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await toggle.waitFor({ timeout: 15_000 })
  if ((await toggle.getAttribute('aria-checked')) !== 'true') { await toggle.click(); await sleep(800) }
}
const closeSettings = async (page) => { await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => undefined); await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined); await sleep(300) }
const syncNow = async (page) => {
  await openSettings(page)
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click()
  await sleep(2500)
  await closeSettings(page)
}

const names = (dir) => { try { return fs.readdirSync(dir).filter((name) => !name.startsWith('.')) } catch { return [] } }
const has = (dir, stem) => names(dir).some((name) => name.startsWith(`${stem}.`))
// The paths the engine has recorded as deleted (its persisted state in the profile): this is what the server hears at the next cycle.
const pendingDeletes = (profile) => {
  const found = []
  const walk = (directory) => {
    let entries = []
    try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.endsWith('.json') || (fs.statSync(full, { throwIfNoEntry: false })?.size ?? Infinity) > 4_000_000) continue
      try { const parsed = JSON.parse(fs.readFileSync(full, 'utf8')); if (Array.isArray(parsed?.pendingDeletes)) found.push(...parsed.pendingDeletes) } catch { /* not a state file */ }
    }
  }
  walk(profile.userData)
  return found
}
const rowCount = (page, name) => page.locator('.file-tree__row', { hasText: name }).count()
const yes = (promise) => promise.then(() => true, () => false)
const trashOne = async (page, name) => {
  await page.locator('.file-tree__row', { hasText: name }).first().click({ button: 'right' })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
}
// The user comes back to the window: the main process rescans (scripts/electron-test-stub.cjs).
const focusWindow = (profile) => fs.appendFileSync(`${profile.dialogs}.commands`, 'focus\n')
const rounds = async (a, b, n = 2) => { for (let i = 0; i < n; i += 1) { await syncNow(a); await sleep(2000); await syncNow(b); await sleep(2000) } }

try {
  step('A: launch, link the folder, register')
  const appA = launch(profileA)
  apps.push(appA)
  const a = await connect(appA)
  browsers.push(a.browser)
  await routeSyncTo(a.page, site)
  await dismissNotices(a.page)
  fs.writeFileSync(profileA.dialogs, JSON.stringify({ message: [0, 0, 0] }))
  await a.page.evaluate(async (location) => { await window.fanotes.createFolder('', 'Extern'); await window.fanotes.setFolderLocations('Extern', [location], false) }, external)
  await openSettings(a.page)
  await signIn(a.page, 'register')
  ok('A is signed in', await yes(until(async () => (await a.page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)) === ACCOUNT, 'account', 90_000)))
  ok('the notes became archives', await yes(until(() => has(profileA.vault, 'Gut') && has(profileA.vault, 'Halb') && has(external, 'Fern'), 'converted', 120_000)), `${names(profileA.vault)} | ${names(external)}`)
  await enableVaultSync(a.page)
  await syncNow(a.page)
  step('B: login and receive')
  const appB = launch(profileB)
  apps.push(appB)
  const b = await connect(appB)
  browsers.push(b.browser)
  await routeSyncTo(b.page, site)
  await dismissNotices(b.page)
  await openSettings(b.page)
  await signIn(b.page, 'login')
  await until(async () => (await b.page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)) === ACCOUNT, 'account B', 90_000)
  await enableVaultSync(b.page)
  let received = false
  for (let attempt = 0; attempt < 4 && !received; attempt += 1) {
    await syncNow(a.page); await sleep(4000); await syncNow(b.page)
    received = await yes(until(() => has(profileB.vault, 'Gut') && has(profileB.vault, 'Halb') && has(path.join(profileB.vault, 'Extern'), 'Fern'), 'B has the notes', 15_000))
  }
  ok('B received all three notes', received, `${names(profileB.vault)} | ${names(path.join(profileB.vault, 'Extern'))}`)
  await closeSettings(a.page)
  await closeSettings(b.page)
  if ((await rowCount(a.page, 'Fern')) === 0) await a.page.locator('.file-tree__row', { hasText: 'Extern' }).first().click()

  step('good case: half-failed trash with sync on')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'half', match: 'Halb' }))
  await trashOne(a.page, 'Halb')
  ok('A: the row leaves at once', await yes(until(async () => (await rowCount(a.page, 'Halb')) === 0, 'row gone', 8000)))
  ok('A: an undo is offered', await yes(until(async () => (await a.page.locator('.toast-action', { hasText: 'Rückgängig' }).count()) > 0, 'undo offered', 8000)))
  ok('A: the delete is recorded for the server', await yes(until(() => pendingDeletes(profileA).some((entry) => entry.includes('Halb')), 'pending delete', 10_000)), pendingDeletes(profileA).join(','))
  fs.writeFileSync(rule, '{}')
  await rounds(a.page, b.page)
  ok('B: the note is deleted there too', await yes(until(() => !has(profileB.vault, 'Halb'), 'B lost it', 20_000)), names(profileB.vault).join(','))
  await rounds(a.page, b.page)
  ok('A: the note did not come back', !has(profileA.vault, 'Halb') && (await rowCount(a.page, 'Halb')) === 0, names(profileA.vault).join(','))
  ok('B: still not back', !has(profileB.vault, 'Halb'))
  ok('the other note is untouched on both', has(profileA.vault, 'Gut') && has(profileB.vault, 'Gut'))

  step('other device: B trashes two notes and a folder, A keeps running')
  const shots = process.env.FANOTES_TRASH_SHOTS || ''
  if (shots) fs.mkdirSync(shots, { recursive: true })
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  // B syncs first, then A: A's window is never reloaded.
  const fromB = async () => { for (let i = 0; i < 2; i += 1) { await syncNow(b.page); await sleep(2000); await syncNow(a.page); await sleep(2000) } }
  const goneOn = (page, name, timeout = 20_000) => yes(until(async () => (await rowCount(page, name)) === 0, `${name} gone`, timeout))
  await fromB()
  ok('A and B list the notes and the folder', (await rowCount(a.page, 'Menue')) === 1 && (await rowCount(a.page, 'Taste')) === 1 && (await rowCount(a.page, 'Kiste')) === 1 && (await rowCount(b.page, 'Menue')) === 1 && (await rowCount(b.page, 'Taste')) === 1 && (await rowCount(b.page, 'Kiste')) === 1)
  await shot(a.page, '30-other-device-before')
  await trashOne(b.page, 'Menue')
  ok('B: context menu, the row is gone at once', await goneOn(b.page, 'Menue', 3000))
  await b.page.locator('.file-tree__row .file-tree__entry-button', { hasText: 'Taste' }).first().click({ modifiers: ['Control'] })
  await b.page.keyboard.press('Delete')
  await b.page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  ok('B: Delete key, the row is gone at once', await goneOn(b.page, 'Taste', 3000))
  await trashOne(b.page, 'Kiste')
  ok('B: folder, the row is gone at once', await goneOn(b.page, 'Kiste', 3000))
  // The rows go before the trash calls return: sync once B has finished trashing.
  await yes(until(() => !has(profileB.vault, 'Menue') && !has(profileB.vault, 'Taste') && !has(path.join(profileB.vault, 'Kiste'), 'Inhalt'), 'B trashed', 10_000))
  await sleep(1500)
  await fromB()
  ok('A: both notes left the sidebar, no restart', await goneOn(a.page, 'Menue') && await goneOn(a.page, 'Taste'), (await a.page.locator('.file-tree__row').allInnerTexts()).join(' | '))
  ok('A: the note inside the trashed folder left the sidebar, no restart', await goneOn(a.page, 'Inhalt') && !has(path.join(profileA.vault, 'Kiste'), 'Inhalt'), JSON.stringify({ a: has(path.join(profileA.vault, 'Kiste'), 'Inhalt'), b: has(path.join(profileB.vault, 'Kiste'), 'Inhalt'), rows: await a.page.locator('.file-tree__row').allInnerTexts(), pendingB: pendingDeletes(profileB) }))
  console.log(`NOTE A still lists the emptied folder: ${(await rowCount(a.page, 'Kiste')) === 1} (sync carries files, not folders)`)
  await shot(a.page, '31-other-device-after')
  ok('neither device has them back', !has(profileA.vault, 'Menue') && !has(profileB.vault, 'Menue') && !has(profileA.vault, 'Taste') && !has(profileB.vault, 'Taste'))

  step('restore on B out of the system trash, A gets it back')
  const trashedOnB = path.join(profileB.home, '.local', 'share', 'Trash', 'files')
  const archive = names(trashedOnB).find((name) => name.startsWith('Menue.'))
  if (archive) fs.renameSync(path.join(trashedOnB, archive), path.join(profileB.vault, archive))
  await sleep(500)
  focusWindow(profileB)
  ok('B: the restored note is listed again without a restart', Boolean(archive) && await yes(until(async () => (await rowCount(b.page, 'Menue')) === 1, 'back on B', 20_000)), String(archive))
  await fromB()
  ok('A: the restored note is listed again without a restart', await yes(until(async () => (await rowCount(a.page, 'Menue')) === 1, 'back on A', 20_000)), (await a.page.locator('.file-tree__row').allInnerTexts()).join(' | '))
  await shot(a.page, '32-restored-on-other-device')

  step('drive away: the drive of the linked folder vanishes while the note is trashed')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'vanish', match: 'Fern', from: external, to: away }))
  await trashOne(a.page, 'Fern')
  await sleep(2500)
  fs.writeFileSync(rule, '{}')
  ok('A: no "moved to the trash" is claimed (no undo)', (await a.page.locator('.toast-action', { hasText: 'Rückgängig' }).count()) === 0)
  ok('A: no delete is recorded for the server', !pendingDeletes(profileA).some((entry) => entry.includes('Fern')), pendingDeletes(profileA).join(','))
  ok('the drive is away now', !fs.existsSync(external) && fs.existsSync(away))
  await rounds(a.page, b.page)
  ok('B: the note is still there (not deleted on the server)', has(path.join(profileB.vault, 'Extern'), 'Fern'), names(path.join(profileB.vault, 'Extern')).join(','))
  fs.renameSync(away, external)
  await rounds(a.page, b.page)
  ok('the drive is back: the note is on the drive', has(external, 'Fern'), names(external).join(','))
  ok('B: the note is still there after the drive came back', has(path.join(profileB.vault, 'Extern'), 'Fern'))
  focusWindow(profileA)
  ok('A: the note is in the sidebar again once the window is focused', await yes(until(async () => (await rowCount(a.page, 'Fern')) > 0, 'Fern row', 20_000)), (await a.page.locator('.file-tree__row').allInnerTexts()).join(' | '))

  step('drive away, mount point stays behind empty')
  fs.writeFileSync(rule, JSON.stringify({ mode: 'placeholder', match: 'Fern', from: external, to: away }))
  await trashOne(a.page, 'Fern')
  await sleep(2500)
  fs.writeFileSync(rule, '{}')
  ok('placeholder: no "moved to the trash" is claimed (no undo)', (await a.page.locator('.toast-action', { hasText: 'Rückgängig' }).count()) === 0)
  ok('placeholder: no delete is recorded for the server', !pendingDeletes(profileA).some((entry) => entry.includes('Fern')), pendingDeletes(profileA).join(','))
  await rounds(a.page, b.page)
  ok('placeholder: B still has the note', has(path.join(profileB.vault, 'Extern'), 'Fern'), names(path.join(profileB.vault, 'Extern')).join(','))
  fs.rmSync(external, { recursive: true, force: true })
  fs.renameSync(away, external)
  await rounds(a.page, b.page)
  ok('placeholder: the drive is back with the note, B still has it', has(external, 'Fern') && has(path.join(profileB.vault, 'Extern'), 'Fern'))
} catch (error) {
  ok('the run finished without an exception', false, error instanceof Error ? error.stack : String(error))
} finally {
  for (const [index, app] of apps.entries()) await stop(app, browsers[index]).catch(() => undefined)
  await site.stop().catch(() => undefined)
  for (const profile of [profileA, profileB]) profile.dispose()
  removeFolder(base)
}
if (failed()) { console.log(`trash sync live: ${failed()} check(s) failed`); process.exit(1) }
console.log('trash sync live: ok')
