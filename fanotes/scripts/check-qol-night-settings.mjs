// Real Electron check (Xvfb, temp profile, synthetic vault) for the settings polish round:
//  - a changed tuning setting is marked (row marker, header count, sidebar dot) and its reset button restores the default
//  - "Seite zurücksetzen" needs a second click and resets every changed setting of the page
//  - Ctrl+F focuses the settings search, Escape first clears the search and only then closes the dialog,
//    Enter opens the first result, ArrowDown/ArrowUp/Home/End walk the sidebar and open the page
//  - the command palette deep-links to a setting (page opens, card is scrolled to and flashes)
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_QOL_SETTINGS_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`qol-night-settings: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices } = flow

const shots = process.env.FANOTES_QOL_SETTINGS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const fail = (message) => { failures.push(message); console.log(`  FAIL ${message}`) }
const expect = (ok, message) => { if (!ok) fail(message) }

const navButton = (page, label) => page.locator(`.settings-nav nav button[aria-label="${label}"]`).first()
const hasDot = (page, label) => navButton(page, label).locator('.settings-nav-changed').count().then((count) => count > 0)
const dialogOpen = (page) => page.locator('.settings-modal').count().then((count) => count > 0)
const rowChanged = (page, title) => page.evaluate((name) => [...document.querySelectorAll('.setting-row')].find((row) => row.querySelector('.setting-copy > span > span')?.textContent === name)?.getAttribute('data-changed') === 'true', title)

const profile = createProfile('qol-settings-', { editorFontSize: 20, theme: 'dark', smoothing: 0.9, penOnly: true })
fs.writeFileSync(path.join(profile.vault, 'Notiz.md'), '# Notiz\n\nText.\n')
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await page.setViewportSize({ width: 1366, height: 768 })
  await sleep(1200)
  await dismissNotices(page)
  for (let tries = 0; tries < 6 && await page.locator('.wn-backdrop').count(); tries += 1) { await page.keyboard.press('Escape'); await sleep(400) }

  // --- changed markers and per-setting reset
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav nav button', { timeout: 15_000 })
  await sleep(400)
  expect(await page.locator('.settings-content h2').textContent() === 'Darstellung', 'settings do not open on Darstellung')
  // Personal choices (theme, font size) have no default worth restoring: no marker, no dot, no reset button.
  expect(!(await hasDot(page, 'Darstellung')), 'Darstellung has a dot although only personal choices changed')
  expect(!(await rowChanged(page, 'Editor-Schriftgröße')), 'Editor-Schriftgröße must not be marked changed')
  expect(!(await rowChanged(page, 'Farbschema')), 'Farbschema must not be marked changed')
  expect(await page.locator('.setting-reset').count() === 0, 'the appearance page offers a reset button')
  // Tuning (pen smoothing, pen only) keeps markers, dot and reset.
  expect(await hasDot(page, 'Stift & Erkennung'), 'no sidebar dot on Stift & Erkennung although two settings differ')
  expect(!(await hasDot(page, 'Editor')), 'Editor has a dot although nothing changed there')
  await navButton(page, 'Stift & Erkennung').click()
  await sleep(400)
  expect(await rowChanged(page, 'Strichglättung'), 'Strichglättung row is not marked changed')
  expect(await rowChanged(page, 'Nur Stift'), 'Nur Stift row is not marked changed')
  expect((await page.locator('.settings-content .settings-changed-count').textContent()).includes('geändert'), 'header shows no changed count')
  if (shots) await page.screenshot({ path: path.join(shots, 'settings-changed-dark.png') })
  const resetButtons = await page.locator('.setting-reset').count()
  expect(resetButtons >= 2, `expected 2 reset buttons, found ${resetButtons}`)
  const sizeRow = page.locator('.setting-row', { has: page.locator('span', { hasText: /^Strichglättung$/u }) }).first()
  await sizeRow.locator('.setting-reset').click()
  await sleep(300)
  expect(!(await rowChanged(page, 'Strichglättung')), 'row still marked after reset')
  // Page reset needs a confirming second click.
  const pageReset = page.locator('.settings-page-reset')
  await pageReset.click()
  expect(await dialogOpen(page) && (await pageReset.textContent()).includes('zurücksetzen?'), 'page reset did not ask for confirmation')
  await pageReset.click()
  await sleep(400)
  expect(await page.locator('.settings-page-reset').count() === 0, 'page reset left changed settings behind')
  expect(!(await hasDot(page, 'Stift & Erkennung')), 'Stift & Erkennung keeps its dot after the page reset')

  // --- keyboard
  // Read the labels as they are now.
  const labels = await page.locator('.settings-nav nav button').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
  const title = () => page.locator('.settings-content h2').textContent()
  await page.keyboard.press('Control+f')
  expect(await page.evaluate(() => document.activeElement?.closest('.settings-search') !== null), 'Ctrl+F did not focus the settings search')
  await page.keyboard.type('spell')
  await page.waitForSelector('.settings-search-results button', { timeout: 5000 })
  await page.keyboard.press('Escape')
  await sleep(150)
  expect(await dialogOpen(page) && await page.locator('.settings-search input').inputValue() === '', 'first Escape should only clear the search')
  await page.keyboard.type('spell')
  await page.waitForSelector('.settings-search-results button', { timeout: 5000 })
  await page.keyboard.press('Enter')
  await sleep(500)
  expect(await title() === labels[1], `Enter in the search did not open the first result page (${await title()})`)
  expect(await page.locator('#settings-editor').count() === 1, 'search result target missing')
  await page.locator('.settings-nav nav button').first().focus()
  await page.keyboard.press('ArrowDown'); await sleep(150)
  expect(await title() === labels[1], `ArrowDown from the first row opened ${await title()}`)
  await page.keyboard.press('ArrowDown'); await sleep(150)
  expect(await title() === labels[2], `second ArrowDown opened ${await title()}`)
  await page.keyboard.press('ArrowUp'); await sleep(150)
  expect(await title() === labels[1], `ArrowUp opened ${await title()}`)
  await page.keyboard.press('End'); await sleep(150)
  expect(await title() === labels[labels.length - 1], `End opened ${await title()}`)
  await page.keyboard.press('Home'); await sleep(150)
  expect(await title() === labels[0], `Home opened ${await title()}`)
  await page.keyboard.press('Escape'); await sleep(300)
  expect(!(await dialogOpen(page)), 'Escape did not close the settings')

  // --- deep link from the command palette, and the dialog reopens on the last page
  await page.keyboard.press('Control+p')
  await page.waitForSelector('.palette-search input', { timeout: 5000 })
  await page.keyboard.type('Update-Kanal')
  await sleep(300)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.settings-modal', { timeout: 5000 })
  await sleep(500)
  expect((await title()).startsWith('Update'), `palette deep link opened ${await title()}`)
  const flashing = await page.evaluate(() => Boolean(document.getElementById('settings-update-channel')?.closest('.setting-row, .setting-card')?.classList.contains('setting-flash')))
  expect(flashing, 'deep-linked card is not highlighted')
  if (shots) await page.screenshot({ path: path.join(shots, 'settings-deeplink-dark.png') })
  await page.keyboard.press('Escape'); await sleep(300)
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-modal', { timeout: 5000 })
  await sleep(300)
  expect((await title()).startsWith('Update'), `settings reopened on ${await title()} instead of the last page`)
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failures.length) { console.log(`qol-night-settings: ${failures.length} failure(s)`); process.exit(1) }
console.log('qol-night-settings: ok')
