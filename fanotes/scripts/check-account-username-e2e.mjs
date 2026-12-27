// End to end: one username per person, in the real desktop app (Electron under Xvfb, temp profiles, synthetic
// vaults) against fanotes-site run locally on a spare port with temp data.
//   1. Signed out: the settings page "Konto & Sync" shows a device-local username ("nur auf diesem Gerät").
//   2. Signing in: the account's username takes over, and shows on a second device of the same account.
//   3. A link share: a signed-out owner (device name) joined it unverified; the signed-in account joins from two
//      devices with the account name (proven by the sync session); the owner sees that name as presence.
//   4. Signing out brings the device name back; nothing is lost.
//   5. The merged page has no repeated elements; old page names find it.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && PLAYWRIGHT_CORE=…/playwright-core/index.js node scripts/check-account-username-e2e.mjs
// FANOTES_ACCOUNT_SHOTS=<dir> writes the screenshots of the page (light and dark).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, openFile, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const shots = process.env.FANOTES_ACCOUNT_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'account-username-e2e-'))
const ID = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const NOTE = 'Gemeinsam/Hotel.md'
const TEXT = "# Hotel\n\nA) Bonjour, je voudrais réserver une chambre.\nB) Pour combien de nuits ?"
const PASSWORD = 'correct horse battery staple'
const ACCOUNT = 'anna.f'

const site = await startSite(base)
const record = async () => (await fetch(`${site.origin}/api/v1/share/${ID}`)).json()
fs.writeFileSync(path.join(site.data, 'shares', `${ID}.json`), JSON.stringify({
  schemaVersion: 1, id: ID, mode: 'edit', kind: 'note', rootPath: NOTE, title: 'Hotel',
  notes: [{ path: NOTE, title: 'Hotel', content: TEXT }],
  updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors: [], present: [], revision: 3, history: [],
}))

// The owner is signed out and has an earlier share in its directory: it joins on start with its device name.
const SHARE = { id: ID, link: `https://fanotes.fasrv.ch/share/?id=${ID}`, title: 'Hotel', rootPath: NOTE, mode: 'edit', kind: 'note', createdAt: '2026-11-24T11:00:00.000Z' }
const owner = createProfile('acct-owner-', { deviceUsername: 'gast.x', shareRecent: JSON.stringify({ shares: [SHARE] }) })
const deviceA = createProfile('acct-a-', { theme: 'light' })
const deviceB = createProfile('acct-b-', { theme: 'dark' })
fs.mkdirSync(path.join(owner.vault, 'Gemeinsam'), { recursive: true })
fs.writeFileSync(path.join(owner.vault, NOTE), TEXT)
const apps = []

const shoot = async (page, name) => {
  if (!shots) return
  // The dialog scrolled to each section: Konto, Synchronisierung, Geräte, Teilen & Profil.
  await page.setViewportSize({ width: 1280, height: 900 })
  await sleep(400)
  const modal = page.locator('.settings-modal')
  for (const id of ['settings-sync-account', 'settings-sync-status', 'settings-sync-devices', 'settings-profile']) {
    if (!(await page.locator(`#${id}`).count())) continue
    const subPage = { 'settings-sync-devices': 'devices', 'settings-profile': 'profile' }[id]
    if (subPage) await openSyncPage(page, subPage)
    await sleep(350)
    await modal.screenshot({ path: path.join(shots, name.replace('.png', `-${id.replace('settings-', '')}.png`)) })
    if (subPage) await syncOverview(page)
  }
}
/** The sub-pages of Konto & Sync open from a row of its overview. */
const openSyncPage = async (page, name) => { await page.locator(`.sync-page-row[data-sync-page="${name}"]`).click(); await page.locator(`.sync-page[data-page="${name}"]`).waitFor({ timeout: 5000 }) }
const syncOverview = async (page) => { await page.locator('.settings-back').click(); await page.locator('.sync-page[data-page="overview"]').waitFor({ timeout: 5000 }) }
const openSettings = async (page) => {
  if (!(await page.locator('.settings-nav').count())) {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  }
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
}
const closeSettings = async (page) => {
  await page.keyboard.press('Escape')
  await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }).catch(() => undefined)
}
const deviceNameInput = (page) => page.locator('input[aria-label="Benutzername auf diesem Gerät"]')
const accountName = (page) => page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)
const settingValue = (page, key) => page.evaluate((name) => window.fanotes.bootstrap().then((data) => data.settings[name]), key)
const signIn = async (page, mode, name) => {
  await page.locator('.sync-mode-switch button', { hasText: mode === 'register' ? 'Konto erstellen' : 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(name)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  if (mode === 'register') await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
}
const editorText = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((line) => {
  const copy = line.cloneNode(true)
  for (const widget of copy.querySelectorAll('.cm-ySelectionInfo, .cm-ySelectionCaret, .cm-ySelectionCaretDot')) widget.remove()
  return copy.textContent.replace(/[​-‍⁠﻿]/gu, '')
}).join('\n'))

try {
  // ---- Device A, signed out ------------------------------------------------------------------------------
  const appA = launch(deviceA)
  apps.push(appA)
  const connectedA = await connect(appA)
  const pageA = connectedA.page
  await routeSyncTo(pageA, site)
  await dismissNotices(pageA)
  await openSettings(pageA)
  await deviceNameInput(pageA).waitFor({ timeout: 30_000 }).catch(() => undefined)
  const signedOutText = await pageA.locator('.settings-content').innerText()
  ok('one page "Konto & Sync" (the old Profil page is gone)', (await pageA.locator('.settings-nav nav button[aria-label="Profil"]').count()) === 0 && /Konto & Sync/u.test(await pageA.locator('.settings-content h2').innerText()))
  ok('signed out: the username is device-local and says so', await deviceNameInput(pageA).count() === 1 && /nur auf diesem Gerät/iu.test(signedOutText), signedOutText.slice(0, 200))
  ok('signed out: the public overview has no second username field', (await pageA.locator('#settings-profile input[type=text]').count()) === 0 && (await pageA.locator('input[aria-label="Öffentlicher Benutzername"]').count()) === 0)
  await deviceNameInput(pageA).fill('laptop.a')
  ok('the device username is saved in the local settings', await until(async () => (await settingValue(pageA, 'deviceUsername')) === 'laptop.a', 'device name saved', 10_000).then(() => true, () => false))
  await shoot(pageA, 'konto-sync-signed-out-light.png')
  ok('nothing was claimed on the server for a device name', !fs.existsSync(path.join(site.data, 'profiles', 'names')) || fs.readdirSync(path.join(site.data, 'profiles', 'names')).length === 0)
  await pageA.locator('.settings-search input').fill('Profil')
  ok('the old name "Profil" still finds the public overview on the new page', await pageA.locator('.settings-search-results button', { hasText: 'Öffentliche Aktivitätsübersicht' }).count() === 1)
  await pageA.locator('.settings-search input').fill('')

  // ---- Create the account: the device name is offered, the account name takes over -------------------------
  const registerUsername = await (async () => { await pageA.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click(); return pageA.locator('form.sync-form').first().locator('input[type=text]').first().inputValue() })()
  ok('creating an account offers the device username first', registerUsername === 'laptop.a', registerUsername)
  await signIn(pageA, 'register', ACCOUNT)
  ok('signed in: the account username shows once, in the Konto card', await until(async () => (await accountName(pageA)) === ACCOUNT, 'account name', 90_000).then(() => true, () => false))
  await sleep(600)
  const content = pageA.locator('.settings-content')
  const text = await content.innerText()
  const count = (needle) => text.split(needle).length - 1
  const inputsWith = await pageA.evaluate((name) => [...document.querySelectorAll('.settings-content input')].filter((input) => input.value === name).length, ACCOUNT)
  ok('the username appears once on the page', count(ACCOUNT) === 1 && inputsWith === 0, `text ${count(ACCOUNT)} inputs ${inputsWith}`)
  ok('one sign-out button, one device name field, one public overview, no second Konto card', (await pageA.locator('.settings-content button', { hasText: /^\s*Abmelden\s*$/u }).count()) === 1
    && (await pageA.locator('.settings-content input[aria-label="Benutzername auf diesem Gerät"]').count()) === 0
    && (await pageA.locator('#settings-profile').count()) === 1 && (await pageA.locator('#settings-sync-account').count()) === 1
    && (await pageA.locator('.settings-content :text("Name dieses Geräts")').count()) === 1)
  const titles = await pageA.locator('.sync-page-row').allInnerTexts()
  ok('clear sections: Sync-Optionen, Geräte, Öffentliches Profil, Konto & Sicherheit', ['Sync-Optionen', 'Geräte', 'Öffentliches Profil', 'Konto & Sicherheit'].every((title) => titles.some((entry) => entry.startsWith(title))), JSON.stringify(titles))
  ok('the device username stays as the fallback in the settings', (await settingValue(pageA, 'deviceUsername')) === 'laptop.a')
  ok('the account username is stored on the server, case-insensitively unique', fs.readdirSync(path.join(site.data, 'sync', 'usernames')).length === 1)
  await shoot(pageA, 'konto-sync-light.png')

  // ---- The owner (signed out, device name) is in the share as an unverified name ----------------------------
  const ownerApp = launch(owner)
  apps.push(ownerApp)
  const ownerConnected = await connect(ownerApp)
  const ownerPage = ownerConnected.page
  await routeSyncTo(ownerPage, site)
  await ownerPage.reload()
  await ownerPage.waitForFunction(() => Boolean(document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  ok('a signed-out owner joined the share with its device name, unverified', await until(async () => (await record()).editors?.some((person) => person.name === 'gast.x' && !person.account), 'owner joined', 40_000).then(() => true, () => false), JSON.stringify((await record()).editors))

  // ---- Device A opens the link as the account: no question, the account name is the proof ------------------
  await closeSettings(pageA)
  const linkA = launch(deviceA, [`fanotes://share/${ID}`])
  apps.push(linkA)
  await pageA.getByRole('button', { name: 'Oberste Ebene' }).click({ timeout: 30_000 })
  ok('the signed-in account joins with its username, verified by the session', await until(async () => (await record()).editors?.some((person) => person.name === ACCOUNT && person.account === ACCOUNT), 'account joined', 30_000).then(() => true, () => false), JSON.stringify((await record()).editors))
  ok('no name was asked for: the account username is used', (await pageA.locator('.share-username-dialog').count()) === 0)
  const joinedA = () => fs.readdirSync(deviceA.vault).find((name) => /^Hotel.*\.md$/u.test(name))
  await until(() => Boolean(joinedA()), 'joined file on A', 20_000).catch(() => undefined)

  // ---- Device B: the same account on a second device -------------------------------------------------------
  const appB = launch(deviceB)
  apps.push(appB)
  const connectedB = await connect(appB)
  const pageB = connectedB.page
  await routeSyncTo(pageB, site)
  await dismissNotices(pageB)
  await openSettings(pageB)
  await deviceNameInput(pageB).fill('handy.b')
  await signIn(pageB, 'login', ACCOUNT)
  ok('the second device shows the same account username', await until(async () => (await accountName(pageB)) === ACCOUNT, 'account name on B', 90_000).then(() => true, () => false))
  await sleep(600)
  await openSyncPage(pageB, 'security')
  ok('the second device keeps its own device name as the signed-out fallback', (await settingValue(pageB, 'deviceUsername')) === 'handy.b' && /Ohne Anmeldung gilt auf diesem Gerät: handy.b/u.test(await pageB.locator('#settings-sync-security').innerText()))
  await syncOverview(pageB)
  await shoot(pageB, 'konto-sync-dark.png')
  await closeSettings(pageB)
  const linkB = launch(deviceB, [`fanotes://share/${ID}`])
  apps.push(linkB)
  await pageB.getByRole('button', { name: 'Oberste Ebene' }).click({ timeout: 30_000 })
  ok('the second device joins as the same person (one entry, no new name)', await until(async () => {
    const people = (await record()).editors ?? []
    return people.filter((person) => person.name === ACCOUNT).length === 1 && !people.some((person) => person.name === 'handy.b')
  }, 'B joined', 30_000).then(() => true, () => false), JSON.stringify((await record()).editors))

  // ---- Presence: the owner sees the account name next to the cursor ---------------------------------------
  await openFile(ownerPage, 'Hotel', 'Gemeinsam')
  await ownerPage.locator('.cm-content').waitFor({ timeout: 20_000 })
  await openFile(pageA, (joinedA() ?? 'Hotel.md').replace(/\.md$/u, ''))
  await pageA.locator('.cm-content').waitFor({ timeout: 20_000 })
  await sleep(1500)
  await pageA.locator('.cm-content').click()
  await pageA.keyboard.press('Control+End')
  await pageA.keyboard.type(' anna', { delay: 20 })
  ok('the owner sees the account\'s edit', await until(async () => (await editorText(ownerPage)).includes('anna'), 'edit arrives', 15_000).then(() => true, () => false))
  ok('presence shows the account name', await until(async () => (await ownerPage.locator('.cm-ySelectionInfo').allInnerTexts()).includes(ACCOUNT), 'presence name', 15_000).then(() => true, () => false), JSON.stringify(await ownerPage.locator('.cm-ySelectionInfo').allInnerTexts()))
  if (shots) await ownerPage.screenshot({ path: path.join(shots, 'owner-sees-account-name.png') })

  // ---- Sign out of device A: the device name returns ------------------------------------------------------
  await openSettings(pageA)
  await openSyncPage(pageA, 'security')
  await pageA.locator('.settings-content button', { hasText: /^\s*Abmelden\s*$/u }).click()
  ok('signing out shows the device-local username again', await until(async () => (await deviceNameInput(pageA).count()) === 1, 'device row', 30_000).then(() => true, () => false) && (await deviceNameInput(pageA).inputValue()) === 'laptop.a')
  ok('signing out lost nothing: notes and the device name are still there', fs.existsSync(path.join(deviceA.vault, joinedA() ?? 'missing.md')) && (await settingValue(pageA, 'deviceUsername')) === 'laptop.a')
  ok('the account name is gone from the page while signed out', !(await pageA.locator('.settings-content').innerText()).includes(ACCOUNT))
} catch (error) {
  ok('flow finished', false, error instanceof Error ? error.stack?.slice(0, 800) : String(error))
} finally {
  for (const app of apps.reverse()) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  deviceA.dispose()
  deviceB.dispose()
  owner.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
