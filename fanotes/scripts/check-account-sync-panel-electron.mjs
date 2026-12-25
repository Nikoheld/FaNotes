// Settings → Konto & Sync in the real app (Electron under Xvfb, temp profile, synthetic vault, local fanotes-site):
//   - signed in, the overview fits the pane without scrolling at 1080×760 and shows no problem line while all is well;
//   - every row opens its sub-page in the same pane, focus moves in, Back/Escape/Alt+← return focus to the row, and a
//     further Escape closes the settings;
//   - every control of the old one-page panel is still reachable; half-typed passwords and the folder list survive;
//   - every settings search target of the page, and the Kanti+ deep link, opens the right page and highlights it;
//   - failed files, a full storage, a conflict, notes of another account and an ended session each show one line.
// Usage: npx vite build && PLAYWRIGHT_CORE=…/playwright-core/index.mjs xvfb-run -a node scripts/check-account-sync-panel-electron.mjs
// FANOTES_PANEL_THEME=dark picks the theme, FANOTES_PANEL_SHOTS=<dir> writes screenshots.
import fs from 'node:fs'
import path from 'node:path'
import { NO_REAL_SYNC_HOST, connect, createProfile, createReporter, dismissNotices, launch, root, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { PASSWORD, account, addConflict, fillVault, linkSchool, openPanel, paneMetrics, routeBent, shareWith } from './lib/account-panel.mjs'

const { ok, failed, count } = createReporter()
const theme = process.env.FANOTES_PANEL_THEME || 'light'
const shots = process.env.FANOTES_PANEL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const profile = createProfile('account-panel-', { theme, syncDeviceName: 'Laptop' })
fillVault(profile.vault)
linkSchool(profile.temporary)
const site = await startSite(profile.temporary)
const app = launch(profile, [NO_REAL_SYNC_HOST])
const bend = { devices: true }
let browser = null

try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await routeBent(page, site, bend)
  await dismissNotices(page)
  await page.setViewportSize({ width: 1080, height: 760 })

  const shot = async (name) => { if (!shots) return; await page.locator('.toast button').first().click({ timeout: 300 }).catch(() => undefined); await page.mouse.move(540, 735); await sleep(450); await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`) }) }
  const title = () => page.locator('.settings-content h2').innerText()
  const shownPage = () => page.evaluate(() => [...document.querySelectorAll('.sync-page')].filter((node) => node.getClientRects().length > 0).map((node) => node.dataset.page).join(','))
  const wait = (check, what, timeout = 10_000) => until(check, what, timeout).then(() => true, () => false)
  const onPage = (name) => wait(async () => (await shownPage()) === name, `page ${name}`)
  const row = (name) => page.locator(`.sync-page-list [data-sync-page="${name}"]`)
  const open = async (name) => { await row(name).click(); await onPage(name) }
  const back = async () => { await page.locator('.settings-back').click(); await onPage('overview') }
  const focusIn = (name) => page.evaluate((id) => Boolean(document.activeElement?.closest(`.sync-page[data-page="${id}"]`)), name)
  const focusedRow = () => page.evaluate(() => document.activeElement?.getAttribute('data-sync-page'))
  const fits = async (label) => { const size = await paneMetrics(page); ok(`${label}: no vertical or horizontal overflow at 1080x760`, size.scroll <= size.client && size.wide <= 0, JSON.stringify(size)) }
  const visible = (locator) => locator.first().isVisible().catch(() => false)
  const syncNow = async () => {
    await page.locator('.sync-status-hero button', { hasText: 'Jetzt synchronisieren' }).click()
    await sleep(400)
    await wait(async () => !(await page.locator('.sync-status-hero button').isDisabled()), 'sync finished', 60_000)
  }
  const signOut = async () => { await open('security'); await page.locator('#settings-sync-logout button', { hasText: 'Abmelden' }).click(); await page.locator('.sync-mode-switch').waitFor({ timeout: 30_000 }) }

  // ---- Signed out -----------------------------------------------------------------------------------------------
  await openPanel(page)
  await page.locator('.sync-mode-switch').waitFor({ timeout: 60_000 })
  ok('signed out: the sign-in form, the device username and the public profile are there', await visible(page.locator('form.sync-form')) && await visible(page.locator('input[aria-label="Benutzername auf diesem Gerät"]')) && await visible(row('profile')))
  ok('signed out: no account rows', (await page.locator('[data-sync-page="devices"], [data-sync-page="security"], [data-sync-page="options"]').count()) === 0)
  await fits('signed out')
  await shot('signed-out')
  await open('profile')
  ok('signed out: the public profile says what it needs', /Melde dich an/u.test(await page.locator('#settings-profile').innerText()))
  await back()
  await page.locator('.sync-mode-switch button').nth(1).click()
  ok('creating an account says the cloud starts off', /Nichts wird hochgeladen/u.test(await page.locator('form.sync-form').first().innerText()))
  await page.locator('form.sync-form input[type=password]').first().fill('abc')
  ok('setting a password says it cannot be reset', /Kann nicht zurückgesetzt werden/u.test(await page.locator('form.sync-form').first().innerText()))
  await shot('signed-out-register')

  // ---- Two accounts on one device: the notes of the first one are held back -------------------------------------------
  await account(page, 'register', 'bob.test')
  await signOut()
  ok('signing out from the sub-page lands on the sign-in form and says so', (await onPage('overview')) && await wait(async () => /Die Notizen bleiben auf diesem Gerät/u.test(await page.locator('.backup-notice').first().innerText().catch(() => '')), 'sign-out notice'))
  await account(page, 'register', 'anna.f')
  ok('the next sign-in starts on the overview', (await shownPage()) === 'overview')
  const foreign = page.locator('.sync-problem', { hasText: 'bob.test' })
  ok('notes of another account: one line with one action, and the switch says when to use it', await wait(async () => (await foreign.count()) === 1 && (await foreign.locator('button').count()) === 1, 'foreign line') && /Nur einschalten, wenn/u.test(await page.locator('#settings-sync-account').innerText()))
  await foreign.locator('button').click()
  ok('its page explains what happens', (await onPage('foreign')) && /Cloud-Sync bleibt aus, damit sie nicht in dieses Konto kopiert werden/u.test(await page.locator('#settings-sync-foreign').innerText()))
  await shot('page-foreign')
  await page.keyboard.press('Escape')
  ok('Escape returns to the line it came from', (await onPage('overview')) && (await focusedRow()) === 'foreign')
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  ok('reading about it changed nothing: cloud sync is off', (await cloud.getAttribute('aria-checked')) === 'false')
  await cloud.click()
  await wait(async () => (await page.locator('.sync-problem').count()) === 0, 'problem gone')
  await syncNow()
  await page.keyboard.press('Escape')
  await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 })
  await shareWith(page, 'Reisetagebuch', 'bob.test')

  // ---- The overview, all well ------------------------------------------------------------------------------------
  await openPanel(page)
  await syncNow()
  await wait(async () => /^Synchronisiert · /mu.test(await page.locator('.sync-status-hero').innerText()), 'calm status', 30_000)
  const header = await page.locator('#settings-sync-account').innerText()
  ok('the header shows the name, one status line and the storage', /anna\.f/u.test(header) && /Synchronisiert · (gerade eben|vor \d+ Min)/u.test(header) && /\d+ Dateien · .+ von /u.test(header), header.replace(/\n+/gu, ' | '))
  ok('no problem line while all is well', (await page.locator('.sync-problem').count()) === 0)
  await fits('overview')
  const rows = await page.locator('.sync-page-list .sync-page-row').evaluateAll((nodes) => nodes.map((node) => [node.dataset.syncPage, node.querySelector('.sync-page-row-value')?.textContent ?? '']))
  ok('the rows show their current value', JSON.stringify(rows.slice(0, 6)) === JSON.stringify([['options', 'Automatisch'], ['devices', '3'], ['shares', '1'], ['profile', 'Aus'], ['school', 'An'], ['security', 'Ende-zu-Ende verschlüsselt']]) && rows[6]?.[0] === 'log' && rows.length === 7, JSON.stringify(rows))
  await shot('overview')

  // ---- Every row: opens in the pane, focus in, three ways back, focus on the row again ---------------------------------
  const switches = (id) => page.locator(`.sync-page[data-page="${id}"] button[role="switch"]`).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
  const pages = {
    options: { title: 'Sync-Optionen', check: async () => JSON.stringify(await switches('options')) === JSON.stringify(['Automatisch synchronisieren', 'Anhänge synchronisieren', 'Handschriftmodell synchronisieren', 'Versionsverlauf synchronisieren']) && await visible(page.locator('textarea[aria-label="Ordner nur auf diesem Gerät"]')) },
    devices: { title: 'Geräte', check: async () => (await page.locator('.sync-device-row').count()) === 3 && (await page.locator('.sync-device-row button', { hasText: 'Abmelden' }).count()) === 2 && (await page.locator('input[aria-label="Name dieses Geräts"]').inputValue()) === 'Laptop' },
    shares: { title: 'Freigaben', check: async () => /Reisetagebuch · an bob\.test/u.test(await page.locator('#settings-sync-shares').innerText()) && await visible(page.locator('#settings-sync-shares button', { hasText: 'Widerrufen' })) && await visible(page.locator('#settings-sync-shares button', { hasText: 'Bearbeiten erlauben' })) },
    profile: { title: 'Öffentliches Profil', check: async () => await visible(page.locator('button[aria-label="Die öffentliche Aktivitätsübersicht zeigen"]')) && /\/user\/anna\.f/u.test(await page.locator('#settings-profile').innerText()) },
    school: { title: 'Kanti+ Benachrichtigungen', check: async () => (await switches('school')).length === 5 },
    security: { title: 'Konto & Sicherheit', check: async () => {
      const text = await page.locator('.sync-page[data-page="security"]').innerText()
      return ['anna.f', 'E-Mail-Adresse', 'Abmelden', 'Passwort ändern', 'Der Server speichert nur Chiffrate', 'Ein vergessenes Passwort kann deshalb nicht zurückgesetzt werden', 'Konto und alle Daten auf dem Server löschen', 'Die Notizen auf deinen Geräten bleiben erhalten'].every((needle) => text.includes(needle))
        && await page.locator('.sync-page[data-page="security"] > :last-child').getAttribute('id') === 'settings-sync-delete'
    } },
    log: { title: 'Protokoll', check: async () => (await page.locator('#settings-sync-log li').count()) > 0 },
  }
  const waysBack = [() => page.locator('.settings-back').click(), () => page.keyboard.press('Escape'), () => page.keyboard.press('Alt+ArrowLeft')]
  let turn = 0
  for (const [id, expected] of Object.entries(pages)) {
    await row(id).focus()
    await page.keyboard.press('Enter')
    ok(`"${expected.title}" opens in the pane with its title and the focus`, (await onPage(id)) && (await title()) === expected.title && await focusIn(id) && (await page.locator('[role="dialog"]').count()) === 1)
    ok(`"${expected.title}" has its controls`, await wait(expected.check, `${id} controls`))
    ok(`"${expected.title}" is not cut off sideways`, (await paneMetrics(page)).wide <= 0)
    console.log(`  ${id}: ${JSON.stringify(await paneMetrics(page))}`)
    await shot(`page-${id}`)
    await waysBack[turn % waysBack.length]()
    turn += 1
    ok(`back from "${expected.title}" puts the focus on its row`, (await onPage('overview')) && (await title()) === 'Konto & Sync' && (await focusedRow()) === id, await focusedRow())
  }

  // ---- Nothing typed is lost ----------------------------------------------------------------------------------------
  await open('options')
  await page.locator('textarea[aria-label="Ordner nur auf diesem Gerät"]').fill('Physik/Buch\nChe')
  await back()
  await open('security')
  const current = page.locator('#settings-sync-password input[type=password]').first()
  await current.fill('halb getip')
  await page.locator('#settings-sync-security button[aria-label="E-Mail-Adresse hinzufügen"]').click()
  await page.locator('#settings-sync-security input[type=email]').fill('anna@exam')
  await page.locator('#settings-sync-security input[type=password]').fill('geheim')
  await page.locator('#settings-sync-delete button', { hasText: 'Konto löschen' }).click()
  ok('deleting the account asks for the password first', await visible(page.locator('#settings-sync-delete input[type=password]')) && await page.locator('#settings-sync-delete button', { hasText: 'Endgültig löschen' }).isDisabled())
  await shot('page-security-open')
  await page.locator('#settings-sync-delete').scrollIntoViewIfNeeded()
  await shot('page-security-delete')
  await page.locator('#settings-sync-delete button', { hasText: 'Abbrechen' }).click()
  await page.keyboard.press('Escape')
  await open('options')
  ok('the folder list is saved as typed', (await page.locator('textarea[aria-label="Ordner nur auf diesem Gerät"]').inputValue()) === 'Physik/Buch\nChe' && await wait(async () => (await page.evaluate(() => window.fanotes.bootstrap().then((data) => data.settings.syncExcludedFolders))) === 'Physik/Buch\nChe', 'folders saved'))
  await page.locator('textarea[aria-label="Ordner nur auf diesem Gerät"]').fill('')
  await back()
  await open('security')
  ok('half-typed passwords and the e-mail address are still there', (await current.inputValue()) === 'halb getip' && (await page.locator('#settings-sync-security input[type=email]').inputValue()) === 'anna@exam' && (await page.locator('#settings-sync-security input[type=password]').inputValue()) === 'geheim')
  await current.fill('')
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').click()
  ok('the page\'s entry in the sidebar leads to the overview', await onPage('overview'))

  // ---- Deep links: every search entry of the page, and the gear in Kanti+ ----------------------------------------------
  const source = fs.readFileSync(path.join(root, 'src/components/SettingsModal.tsx'), 'utf8')
  const entries = [...source.matchAll(/\{ label: '([^']+)', detail: 'Konto & Sync', section: 'sync', target: '([^']+)'/gu)].map((match) => ({ label: match[1], target: match[2] }))
  const landing = { 'settings-sync-account': 'overview', 'settings-sync-status': 'overview', 'settings-sync-options': 'options', 'settings-sync-deleted': 'options', 'settings-sync-security': 'security', 'settings-profile': 'profile', 'settings-school': 'school', 'settings-sync-devices': 'devices', 'settings-sync-shares': 'shares', 'settings-sync-password': 'security', 'settings-sync-delete': 'security', 'settings-sync-log': 'log' }
  ok('every search entry of the page has a known landing page', entries.length >= 11 && entries.every((entry) => landing[entry.target]), entries.map((entry) => entry.target).join(' '))
  const landed = (target) => page.evaluate((id) => {
    const node = document.getElementById(id)
    if (!node) return 'missing'
    const box = node.getBoundingClientRect()
    const pane = document.querySelector('.settings-scroll').getBoundingClientRect()
    if (!box.height || box.top < pane.top - 2 || box.top >= pane.bottom - 20) return `out of view ${Math.round(box.top)}`
    return node.classList.contains('setting-flash') ? 'ok' : 'not highlighted'
  }, target)
  for (const { label, target } of entries) {
    await page.locator('.settings-nav nav, .settings-search-results').first().waitFor()
    await page.locator('.settings-search input').fill(label)
    await page.locator('.settings-search-results button', { has: page.locator('b', { hasText: new RegExp(`^${label.replace(/[+]/gu, '\\+')}$`, 'u') }) }).first().click()
    let state = ''
    const good = await wait(async () => { state = `${await shownPage()} ${await landed(target)}`; return state === `${landing[target]} ok` }, target, 1800)
    ok(`search "${label}" lands on #${target}`, good, state)
  }
  await page.locator('button[aria-label="Schließen"]').first().click()
  await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 })
  await page.locator('nav.ribbon').getByRole('button', { name: 'Kanti+ öffnen' }).click()
  await page.getByRole('button', { name: 'Kanti+ Benachrichtigungen einstellen' }).click()
  ok('the gear in Kanti+ opens its notifications', (await onPage('school')) && await wait(async () => (await landed('settings-school')) === 'ok', 'school highlighted', 1800) && (await title()) === 'Kanti+ Benachrichtigungen')
  await page.keyboard.press('Escape')
  const overviewFirst = (await onPage('overview')) && (await page.locator('.settings-nav').count()) === 1
  await page.keyboard.press('Escape')
  ok('Escape goes to the overview first, then closes the settings', overviewFirst && await wait(async () => (await page.locator('.settings-nav').count()) === 0, 'settings closed'))
  await page.locator('nav.ribbon').getByRole('button', { name: 'Notizen', exact: true }).first().click()

  // ---- Problems -----------------------------------------------------------------------------------------------------
  bend.full = true
  bend.usage = { files: 412, bytes: 1023.4 * 1024 ** 2, quotaBytes: 1024 ** 3 }
  addConflict(profile.vault)
  for (const name of ['Optik', 'Wellen', 'Akustik']) fs.writeFileSync(path.join(profile.vault, `${name}.md`), `# ${name}\n\nNeu\n`)
  await openPanel(page)
  await syncNow()
  const problem = (text) => page.locator('.sync-problem', { hasText: text })
  const uploads = problem('nicht hochgeladen')
  ok('refused uploads: one line that names the full storage, one action', await wait(async () => (await uploads.count()) === 1 && /Speicher voll · 4 Dateien nicht hochgeladen/u.test(await uploads.innerText()) && (await uploads.locator('button').count()) === 1, 'failed line', 60_000), await page.locator('.sync-problems').innerText().catch(() => 'none'))
  ok('a conflict: one line, one action', (await problem('Eine Datei hat zwei Fassungen').locator('button').count()) === 1 && await visible(page.locator('#settings-sync-conflicts')))
  ok('the problems sit right below the account', await page.evaluate(() => document.getElementById('settings-sync-account')?.nextElementSibling?.classList.contains('sync-problems') === true))
  ok('every problem is one line high', (await page.locator('.sync-problem').evaluateAll((nodes) => Math.max(...nodes.map((node) => node.getBoundingClientRect().height)))) < 50)
  await fits('overview with problems')
  await shot('overview-problems')
  await uploads.locator('button').click()
  ok('the failed files are listed with their reason and a retry', (await onPage('failed')) && /Optik\.md[\s\S]*Speicher des Kontos ist voll/u.test(await page.locator('#settings-sync-failed').innerText()) && await visible(page.locator('#settings-sync-failed button', { hasText: 'Erneut versuchen' })))
  await shot('page-failed')
  bend.full = false
  bend.usage = null
  await page.locator('#settings-sync-failed button', { hasText: 'Erneut versuchen' }).click()
  ok('a retry that works empties the list in place', await wait(async () => /Keine offenen Dateien/u.test(await page.locator('#settings-sync-failed').innerText()), 'retry done', 60_000))
  await page.keyboard.press('Escape')
  ok('the line is gone once the files are up, and the focus stays on the page', (await onPage('overview')) && (await uploads.count()) === 0 && await focusIn('overview'))
  await problem('Eine Datei hat zwei Fassungen').locator('button').click()
  ok('"Vergleichen" opens the conflicts page', await wait(async () => (await title()) === 'Konflikte', 'conflicts page'))

  // ---- Narrow window, English ------------------------------------------------------------------------------------------
  await openPanel(page)
  await page.setViewportSize({ width: 700, height: 760 })
  for (const id of ['overview', 'options', 'devices', 'security']) {
    if (id !== 'overview') await open(id)
    const size = await paneMetrics(page)
    ok(`narrow window: ${id} is not cut off sideways`, size.wide <= 0, JSON.stringify(size))
    await shot(`narrow-${id}`)
    if (id !== 'overview') await back()
  }
  await page.setViewportSize({ width: 1080, height: 760 })
  await page.locator('.settings-nav nav button[aria-label="Darstellung"]').click()
  await page.locator('.language-options button', { hasText: 'English' }).click()
  await sleep(800)
  await openPanel(page)
  const english = await page.locator('.settings-content').innerText()
  ok('English: the overview is translated', /Synced · /u.test(english) && /Sync options/u.test(english) && /Account & security/u.test(english) && !/[äöüß]|Sync-Optionen|Freigaben/u.test(english), english.replace(/\n+/gu, ' | '))
  await shot('english-overview')
  await open('security')
  const englishSecurity = await page.locator('.settings-content').innerText()
  ok('English: Account & security is translated', !/[äöüß]|\b(?:und|nicht|auf|Konto)\b/u.test(englishSecurity) && (await title()) === 'Account & security', englishSecurity.replace(/\n+/gu, ' | '))
  await shot('english-security')
  await back()
  for (const [index, language, synced] of [[3, 'French', 'Synchronisé · '], [4, 'Italian', 'Sincronizzato · ']]) {
    await page.locator('.settings-nav nav button').first().click()
    await page.locator('.language-options button').nth(index).click()
    await sleep(800)
    await openPanel(page)
    ok(`${language}: the overview is translated`, await wait(async () => (await page.locator('.sync-status-hero').innerText()).includes(synced), language, 5000), await page.locator('.sync-status-hero').innerText())
    await fits(`${language} overview`)
    await shot(`${language.toLowerCase()}-overview`)
  }
  await page.locator('.settings-nav nav button').first().click()
  await page.locator('.language-options button').nth(1).click()
  await sleep(500)

  // ---- The session ended on the server: the page says that a sign-in is needed ---------------------------------------------
  await openPanel(page)
  bend.sessionEnded = true
  await page.locator('.sync-status-hero button', { hasText: 'Jetzt synchronisieren' }).click()
  ok('an ended session shows the sign-in form with the reason', await wait(async () => (await page.locator('.sync-mode-switch').count()) === 1 && /Anmeldung ist abgelaufen/u.test(await page.locator('.sync-page[data-page="overview"]').innerText()), 'signed out', 30_000))
  await shot('session-ended')
  bend.sessionEnded = false
  await account(page, 'login', 'anna.f', PASSWORD)
  ok('signing in again works and the message is gone', (await shownPage()) === 'overview' && !/abgelaufen/u.test(await page.locator('.settings-content').innerText()))
} catch (error) {
  ok('flow finished', false, error instanceof Error ? error.stack?.slice(0, 900) : String(error))
} finally {
  await stop(app, browser)
  await site.stop()
  profile.dispose()
}
console.log(failed() ? `account-sync-panel (${theme}): ${failed()} of ${count()} checks failed` : `account-sync-panel (${theme}): all ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
