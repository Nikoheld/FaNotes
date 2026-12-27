// Typed text must survive a live join in the real desktop app (Electron under Xvfb, two temp profiles, synthetic vaults, fanotes-site run locally):
// a converted note is edited offline on the friend's side and closed before its archive is packed; the owner changes it meanwhile;
// the friend opens it again online. The typed text must end up in the note or in a "(Konflikt …)" copy, never vanish.
// Run: npx vite build && node scripts/check-user-share-unsaved-e2e.mjs (needs Xvfb)
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 120_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_USERSHARE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const flag = true
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'user-share-e2e-'))
const PASSWORD = 'correct horse battery staple'
const site = await startSite(base)
const owner = createProfile('us-owner-', { experimentalFanoteFormat: flag })
const friend = createProfile('us-friend-', { experimentalFanoteFormat: false })
fs.mkdirSync(path.join(owner.vault, 'Mathe'), { recursive: true })
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Vektoren.md'), '# Vektoren\n\nSkalarprodukt\n')
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Skizze.famd'), '# Skizze\n\nParabel\n')
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
fs.writeFileSync(path.join(owner.vault, 'Plain.md'), '# Plain\n\nnur Text\n')
if (flag) owner.answerDialogs({ message: [0] })
const apps = []
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }).catch(() => undefined) }
const toasts = (page) => page.locator('.toast, [role="status"], [role="alert"]').allInnerTexts().catch(() => [])
const registerAccount = async (page, name) => {
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(name)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 1000 }).catch(() => null)) === name, `account ${name}`, 90_000)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }).catch(() => undefined)
}
const snap = (label) => { const list = (dir) => { try { return fs.readdirSync(dir) } catch { return null } }; console.log('SNAP', label, 'owner', JSON.stringify(list(path.join(owner.vault, 'Mathe'))), 'friend', JSON.stringify(list(path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren')))) }
const rowFor = (page, name) => page.locator('.file-tree__row', { hasText: name }).first()
const contextOn = async (page, name) => {
  const row = rowFor(page, name)
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
}
const shareDialogState = async (page) => (await page.locator('.share-user-dialog').innerText().catch(() => '')).replace(/\s+/gu, ' ')

try {
  const frontO = await startSyncFront(site, base)
  const frontF = await startSyncFront(site, base)
  const appO = launch(owner, frontO.args); apps.push(appO)
  const pageO = (await connect(appO)).page
  await dismissNotices(pageO)
  await registerAccount(pageO, 'anna.f')
  const appF = launch(friend, frontF.args); apps.push(appF)
  const pageF = (await connect(appF)).page
  await dismissNotices(pageF)
  await registerAccount(pageF, 'ben.k')
  await until(async () => fs.existsSync(path.join(owner.vault, 'Mathe', 'Vektoren.fanote')), 'converted', 90_000)
  await pageO.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Mathe' }).first().click().catch(() => undefined)
  await contextOn(pageO, 'Vektoren')
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await pageO.locator('.share-user-dialog input[type=text]').fill('ben.k')
  await pageO.locator('.share-user-dialog .share-user-status', { hasText: 'Gefunden: ben.k' }).waitFor({ timeout: 30_000 })
  await pageO.locator('.share-user-permission label', { hasText: 'Bearbeiten' }).click()
  await pageO.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await until(async () => (await toasts(pageO)).some((text) => /wurde mit ben\.k geteilt/u.test(text)), 'shared', 60_000)
  await pageO.keyboard.press('Escape')
  await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0, 'request', 90_000)
  await pageF.locator('.shared-with-me__request .primary-button').first().click()
  await until(async () => (await pageF.locator('.shared-with-me__item').count()) > 0, 'accepted', 60_000)
  const archiveF = path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren', 'Vektoren.fanote')
  await until(async () => fs.existsSync(archiveF), 'friend archive', 60_000)
  const editorText = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((line) => line.textContent.replace(/[\u200b-\u200d\u2060\ufeff]/gu, '')).join('\n'))
  // The friend opens the note (live), then goes offline, types, closes the note: the archive on disk is still the synced one.
  await pageF.locator('.shared-with-me__item').first().click()
  await until(async () => /Skalarprodukt/u.test(await editorText(pageF)), 'friend sees text', 30_000)
  await sleep(3000)
  frontF.setOnline(false)
  await sleep(1500)
  await pageF.locator('.cm-content').first().click()
  await pageF.keyboard.press('Control+End')
  await pageF.keyboard.type('\nLOKAL-GETIPPT')
  await sleep(1500)
  const before = fs.statSync(archiveF).mtimeMs
  // The owner changes the note meanwhile (saved and packed at once through the app's own calls).
  await pageO.evaluate(async () => { await window.fanotes.writeFile('Mathe/Vektoren.md', '# Vektoren\n\nSkalarprodukt\nvon Anna'); await window.fanotes.flushFanoteArchive('Mathe/Vektoren.fanote') })
  await sleep(6000)
  // close the tab, go online, open the note again
  await pageF.keyboard.press('Control+w')
  await sleep(1500)
  ok('the archive was not packed yet (the window of the race)', fs.statSync(archiveF).mtimeMs === before, `${before} -> ${fs.statSync(archiveF).mtimeMs}`)
  frontF.setOnline(true)
  await sleep(4000)
  await pageF.locator('.shared-with-me__item').first().click()
  await sleep(15_000)
  const shown = await editorText(pageF)
  console.log('FRIEND EDITOR:', JSON.stringify(shown))
  await quit(appF, pageF)
  const { execFileSync } = await import('node:child_process')
  const noteIn = (file) => { try { return execFileSync('unzip', ['-p', file, 'note.md'], { encoding: 'utf8' }) } catch { return '' } }
  const dir = path.dirname(archiveF)
  const all = fs.readdirSync(dir).filter((name) => /\.(fanote|md)$/u.test(name)).map((name) => [name, name.endsWith('.fanote') ? noteIn(path.join(dir, name)) : fs.readFileSync(path.join(dir, name), 'utf8')])
  console.log('FRIEND FILES AFTER QUIT:', JSON.stringify(all))
  ok('the typed text is still somewhere after the join and the quit', shown.includes('LOKAL-GETIPPT') || all.some(([, text]) => text.includes('LOKAL-GETIPPT')), JSON.stringify(all).slice(0, 300))
  ok('the other side change arrived', shown.includes('von Anna') || all.some(([, text]) => text.includes('von Anna')))
  await quit(appO, pageO)
} catch (error) {
  console.log('ERROR', error?.stack || error)
  ok('script ran to the end', false, String(error).slice(0, 300))
} finally {
  for (const app of apps) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  owner.dispose(); friend.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
