// Leaving a shared note while it is still being joined, with keys waiting (lib/heldTyping.ts): closing its tab, quitting the app
// and changing the vault keep what was typed, in the right note (real desktop app, Electron under Xvfb, two temp profiles,
// fanotes-site run locally). And a person who loses the right to write meanwhile, while the copy cannot be written: the vault does
// not change and the window does not close until it is there, once.
// Run: npx vite build && node scripts/check-live-join-leave-e2e.mjs (needs Xvfb)
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'live-leave-e2e-'))
const PASSWORD = 'correct horse battery staple'
const site = await startSite(base)
const owner = createProfile('ll-owner-')
const friend = createProfile('ll-friend-')
const file = path.join(owner.vault, 'Vektoren.md')
fs.writeFileSync(file, '# Vektoren\n\nSkalarprodukt\n')
fs.writeFileSync(path.join(owner.vault, 'Plain.md'), '# Plain\n\nnur Text\n')
// Another vault with a note of the same name.
const otherVault = path.join(owner.home, 'Andere')
const otherFile = path.join(otherVault, 'Vektoren.md')
const OTHER = '# Vektoren\n\nanderer Tresor\n'
fs.mkdirSync(otherVault)
fs.writeFileSync(otherFile, OTHER)
const friendOther = path.join(friend.home, 'Andere')
fs.mkdirSync(friendOther)
friend.answerDialogs({ open: [friendOther], message: [0] })
owner.answerDialogs({ open: [otherVault], message: [0] })
const apps = []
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
const rowFor = (page, name) => page.locator('.file-tree__row', { hasText: name }).first()
const contextOn = async (page, name) => {
  const row = rowFor(page, name)
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
}
const text = (page) => page.locator('.cm-content').first().innerText({ timeout: 1000 }).catch(() => '')
const locked = (page) => page.locator('.cm-content').first().getAttribute('contenteditable', { timeout: 1000 }).then((value) => value !== 'true', () => true)
const friendFolder = path.join(friend.vault, 'Mit mir geteilt', 'anna.f', 'Vektoren')
const openVaultSettings = async (page) => {
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button', { hasText: 'Dateien' }).first().click().catch(() => undefined)
}
const written = (what) => until(() => fs.readFileSync(file, 'utf8').includes(what), `${what} in the file`, 10_000).then(() => true, () => false)

try {
  const frontO = await startSyncFront(site, base)
  const frontF = await startSyncFront(site, base)
  let appO = launch(owner, frontO.args); apps.push(appO)
  const appF = launch(friend, frontF.args); apps.push(appF)
  let page = (await connect(appO)).page
  const pageF = (await connect(appF)).page
  await dismissNotices(page)
  await dismissNotices(pageF)
  await registerAccount(page, 'anna.f')
  await registerAccount(pageF, 'ben.k')
  await contextOn(page, 'Vektoren')
  await page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await page.locator('.share-user-dialog input[type=text]').fill('ben.k')
  await sleep(1800)
  await page.locator('.share-user-permission label', { hasText: 'Bearbeiten' }).click()
  await page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await sleep(2500)
  await page.keyboard.press('Escape')
  await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0, 'request', 90_000)
  await pageF.locator('.shared-with-me__request .primary-button').first().click()
  await sleep(3000)

  // ---- the friend types during the join, the owner takes the right to write away, and the folder takes no copy ----
  const friendCopies = () => fs.readdirSync(friendFolder).filter((name) => /Konflikt/u.test(name))
  frontF.setRoomDelay(25_000)
  await pageF.locator('.shared-with-me__item').first().click()
  await until(async () => /Skalarprodukt/u.test(await text(pageF)) && await locked(pageF), 'the friend waits for the join', 15_000, 50)
  await pageF.locator('.cm-content .cm-line', { hasText: 'Skalarprodukt' }).first().click()
  await pageF.keyboard.press('End')
  await pageF.keyboard.type(' LESER')
  fs.chmodSync(friendFolder, 0o555)
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await page.locator('[data-sync-page="shares"]').first().click()
  await page.locator('#settings-sync-shares button', { hasText: /^Nur lesen$/u }).filter({ visible: true }).first().click()
  // The first Escape leaves the page of the shares, the next one the settings.
  for (let press = 0; press < 4 && await page.locator('.settings-nav').count(); press += 1) { await page.keyboard.press('Escape'); await sleep(400) }
  const says = (pattern) => until(async () => pattern.test((await pageF.locator('.toast').allInnerTexts()).join(' ')), String(pattern), 20_000).then(() => true, () => false)
  ok('a copy that cannot be written is said', await says(/konnten nicht gesichert werden/u))
  await openVaultSettings(pageF)
  for (const time of ['first', 'second']) {
    await pageF.locator('.vault-path button').first().click()
    await sleep(2500)
    ok(`the vault does not change without the copy (${time} try)`, (await pageF.locator('.vault-path code').innerText()) === friend.vault, await pageF.locator('.vault-path code').innerText().catch(() => 'closed'))
  }
  await pageF.keyboard.press('Escape')
  await pageF.evaluate(() => { void window.fanotes.requestClose?.() })
  const dialog = pageF.locator('.unsaved-dialog__quit').first()
  ok('the window stays open and asks', await dialog.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false) && appF.child.exitCode === null)
  ok('nothing was written yet, and the shared note is as it was', friendCopies().length === 0 && !fs.readFileSync(path.join(friendFolder, 'Vektoren.md'), 'utf8').includes('LESER'))
  fs.chmodSync(friendFolder, 0o755)
  appF.ending = true
  await pageF.locator('[role="dialog"] .primary-button, [role="alertdialog"] .primary-button').first().click({ timeout: 5000 }).catch(() => undefined)
  ok('with the copy written the window closes', await until(() => appF.child.exitCode !== null, 'closed', 20_000).then(() => true, () => false))
  ok('one copy, with what was typed', friendCopies().length === 1 && fs.readFileSync(path.join(friendFolder, friendCopies()[0]), 'utf8').includes('Skalarprodukt LESER'), friendCopies().join(','))

  /** Opens the shared note again, stops its join and types into the locked note. */
  const typeDuringJoin = async (what) => {
    frontO.setRoomDelay(0)
    await rowFor(page, 'Vektoren').click()
    await until(async () => /Live/u.test(await page.locator('.live-people').innerText({ timeout: 500 }).catch(() => '')), 'the note is live', 90_000)
    await sleep(3000)
    await rowFor(page, 'Plain').click()
    await until(async () => /nur Text/u.test(await text(page)), 'another note is open', 15_000)
    await sleep(3000)
    frontO.setRoomDelay(25_000)
    await rowFor(page, 'Vektoren').click()
    await until(async () => /Skalarprodukt/u.test(await text(page)) && await locked(page), 'locked during the join', 15_000, 50)
    await page.locator('.cm-content .cm-line', { hasText: 'Skalarprodukt' }).first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(what)
    ok(`${what.trim()}: typed while the note is locked`, await locked(page) && !(await text(page)).includes(what))
  }

  await typeDuringJoin(' TAB')
  await page.keyboard.press('Control+w')
  ok('closing the tab saves what waited', await written('Skalarprodukt TAB'), JSON.stringify(fs.readFileSync(file, 'utf8')))

  await typeDuringJoin(' ENDE')
  await quit(appO, page)
  ok('quitting saves what waited', fs.readFileSync(file, 'utf8').includes('Skalarprodukt TAB ENDE'), JSON.stringify(fs.readFileSync(file, 'utf8')))
  frontO.setRoomDelay(0)

  appO = launch(owner, frontO.args); apps.push(appO)
  page = (await connect(appO)).page
  await dismissNotices(page)
  await typeDuringJoin(' TRESOR')
  await openVaultSettings(page)
  await page.locator('.vault-path button').first().click()
  await until(async () => /anderer Tresor/u.test(await text(page)) || !fs.readFileSync(otherFile, 'utf8').includes('anderer Tresor'), 'the other vault is open', 30_000).catch(() => undefined)
  await sleep(6000)
  ok('changing the vault saves what waited in the old one', fs.readFileSync(file, 'utf8').includes(' TRESOR'), JSON.stringify(fs.readFileSync(file, 'utf8')))
  // The owner's share is looked up by its path, so the file sync also finds the note of that name in the new vault and keeps
  // this one's text as a copy (as before the join held keys). Nothing of it may be lost.
  const texts = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith('.md')).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  ok('the text of the note of the same name in the new vault is kept', texts(otherVault).some(([, content]) => content === OTHER), JSON.stringify(texts(otherVault)))
  ok('no conflict copy in the old vault', !texts(owner.vault).some(([name]) => /Konflikt/u.test(name)), texts(owner.vault).map(([name]) => name).join(','))
  await quit(appO, page)
} catch (error) {
  console.log('ERROR', error?.stack || error)
  ok('script ran to the end', false, String(error).slice(0, 300))
} finally {
  for (const app of apps) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  if (fs.existsSync(friendFolder)) fs.chmodSync(friendFolder, 0o755)
  owner.dispose()
  friend.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
