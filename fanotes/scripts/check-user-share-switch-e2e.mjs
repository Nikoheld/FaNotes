// Joining a shared note must never read another note's text: the friend opens the shared note A, switches to the private note B while
// the join is still running (an artificial delay on the live requests hits that moment every time), and B's text must not appear
// in A on the owner's side (real desktop app, Electron under Xvfb, two temp profiles, fanotes-site run locally).
// Run: npx vite build && node scripts/check-user-share-switch-e2e.mjs (needs Xvfb)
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
fs.writeFileSync(path.join(friend.vault, 'Privat.md'), '# Privat\n\nGEHEIM-B-TEXT\n')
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
  await sleep(1800)
  await pageO.locator('.share-user-permission label', { hasText: 'Bearbeiten' }).click()
  await pageO.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await sleep(2500)
  await pageO.keyboard.press('Escape')
  await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0, 'request', 90_000)
  await pageF.locator('.shared-with-me__request .primary-button').first().click()
  await until(async () => (await pageF.locator('.shared-with-me__item').count()) > 0, 'accepted', 60_000)
  const archiveF = path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren', 'Vektoren.fanote')
  await until(async () => fs.existsSync(archiveF), 'friend archive', 60_000)
  const editorText = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((line) => line.textContent.replace(/[\u200b-\u200d\u2060\ufeff]/gu, '')).join('\n'))
  const { execFileSync } = await import('node:child_process')
  const noteIn = (file) => { try { return execFileSync('unzip', ['-p', file, 'note.md'], { encoding: 'utf8' }) } catch { return '' } }
  const SECRET = 'GEHEIM-B-TEXT'
  const ownerArchive = path.join(owner.vault, 'Mathe', 'Vektoren.fanote')
  // The join of A takes seconds (delayed live requests); within it the friend opens the private note B.
  frontF.setLiveDelay(5000)
  await pageF.locator('.shared-with-me__item').first().click()
  await sleep(1200)
  await rowFor(pageF, 'Privat').click()
  await until(async () => /GEHEIM-B-TEXT/u.test(await editorText(pageF)), 'friend shows B', 20_000)
  ok('the friend is on the private note while the join of the shared note runs', true)
  await sleep(14_000)
  frontF.setLiveDelay(0)
  const shownB = await editorText(pageF)
  ok('B still shows its own text', shownB.includes(SECRET) && !shownB.includes('Skalarprodukt'), JSON.stringify(shownB).slice(0, 120))
  // Back to A: it joins correctly with its own text, B's text is nowhere in it.
  await pageF.locator('.shared-with-me__item').first().click()
  await until(async () => /Skalarprodukt/u.test(await editorText(pageF)), 'friend sees A again', 30_000)
  const shownA = await editorText(pageF)
  ok('A shows its own text and nothing of B', shownA.includes('Skalarprodukt') && !shownA.includes(SECRET), JSON.stringify(shownA).slice(0, 160))
  await sleep(8000)
  // The owner's side: neither the archive nor the editor holds anything of B.
  await pageO.evaluate(async () => { await window.fanotes.flushFanoteArchive('Mathe/Vektoren.fanote').catch(() => undefined) })
  await rowFor(pageO, 'Vektoren').click().catch(() => undefined)
  await sleep(3000)
  const ownerShown = await editorText(pageO)
  ok('the owner sees A without the text of B', ownerShown.includes('Skalarprodukt') && !ownerShown.includes(SECRET), JSON.stringify(ownerShown).slice(0, 160))
  ok('the owner archive holds nothing of B', !noteIn(ownerArchive).includes(SECRET), noteIn(ownerArchive).slice(0, 120))
  const friendDir = path.dirname(archiveF)
  const friendAll = fs.readdirSync(friendDir).filter((name) => name.endsWith('.fanote')).map((name) => noteIn(path.join(friendDir, name)))
  ok('the friend copy of A holds nothing of B', friendAll.every((text) => !text.includes(SECRET)), JSON.stringify(friendAll).slice(0, 160))
  ok('B itself is unchanged', fs.readFileSync(path.join(friend.vault, 'Privat.md'), 'utf8') === '# Privat\n\nGEHEIM-B-TEXT\n')
  await quit(appF, pageF)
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
