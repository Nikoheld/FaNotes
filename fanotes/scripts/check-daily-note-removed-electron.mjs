// The daily note is gone from the desktop app, and what people already have keeps working. Real Electron under Xvfb
// (playwright-core over CDP, temp profile, synthetic vault). The profile is "old": settings still name the daily-note
// folder, a saved toolbar still lists a daily-note item, a note written as a daily note exists.
//   - the command palette offers no daily-note command and nothing matches "Tagesnotiz";
//   - the "Werkzeuge" ribbon has no daily-note button, the note tab bar has no previous/next-day buttons;
//   - the settings list no daily-note row or search entry (the date format stays: it formats inserted dates);
//   - the calendar's day headers and agenda offer no daily-note link, and the calendar still opens;
//   - a note an old release wrote into "Tagesnotizen" is an ordinary note: listed, opens, shows its text;
//   - the old settings and the old toolbar file load without a page error or a gap in the bar.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
//   FANOTES_DAILY_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`daily note removed: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('daily note removed: skipped (no playwright-core)'); process.exit(77) }

const { ok, failed } = createReporter()
setTimeout(() => { console.error('daily note removed: timed out'); process.exit(1) }, 240_000).unref()
const shots = process.env.FANOTES_DAILY_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
/** "Tagesnotizen" is the name of the old folder: only the feature's own words count. */
const DAILY = /Tagesnotiz(?!en)|Daily note/u
const profile = createProfile('daily-removed-', { dailyNotesFolder: 'Tagesnotizen', dateFormat: 'YYYY-MM-DD' })
fs.mkdirSync(path.join(profile.vault, 'Tagesnotizen'))
fs.writeFileSync(path.join(profile.vault, 'Tagesnotizen', '2026-12-17.md'), '# 2026-12-17\n\nGestern geschrieben\n')
fs.writeFileSync(path.join(profile.vault, 'Andere.md'), '# Andere\n')
fs.mkdirSync(path.join(profile.vault, '.fanotes'), { recursive: true })
fs.writeFileSync(path.join(profile.vault, '.fanotes', 'toolbar.json'), JSON.stringify({ version: 1, default: { surfaces: { format: { order: ['daily', 'heading', 'bold'], hidden: ['daily-previous'], more: ['daily-next'] } } } }))

const app = launch(profile)
let browser = null
const errors = []
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)))
  await dismissNotices(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  if (!(await page.locator('.file-tree__row', { hasText: '2026-12-17' }).count())) await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Tagesnotizen' }).first().click()
  ok('the old daily-note folder is an ordinary folder with its note', (await page.locator('.file-tree__row', { hasText: '2026-12-17' }).count()) === 1)
  await page.locator('.file-tree__row', { hasText: '2026-12-17' }).first().click()
  await page.waitForSelector('.cm-content', { timeout: 30_000 })
  ok('the old daily note opens with its text', /Gestern geschrieben/u.test(await page.locator('.cm-content').innerText()))
  ok('no previous/next-day buttons next to the open old daily note', (await page.locator('.daily-nav, [aria-label="Vorherige Tagesnotiz"], [aria-label="Nächste Tagesnotiz"]').count()) === 0)
  ok('the toolbar with an old daily item still renders (bold is there, no gap)', (await page.locator('.formatting-toolbar button[aria-label="Fett"]').count()) > 0)
  await shot('01-old-note')

  // Palette
  await page.keyboard.press('Control+p')
  await page.waitForSelector('.command-palette input', { timeout: 8000 })
  await page.keyboard.type('Tagesnotiz')
  await sleep(500)
  const rows = await page.locator('.palette-results').innerText()
  ok('the palette finds no daily-note command', !DAILY.test(rows) && !/Heutige|Vorherige|Nächste/u.test(rows), rows.slice(0, 160))
  await page.keyboard.press('Control+a')
  await page.keyboard.type('daily')
  await sleep(400)
  ok('the palette finds nothing for "daily" either', !/Tagesnotiz(?!en)|daily/iu.test(await page.locator('.palette-results').innerText()))
  await page.keyboard.press('Escape')
  await sleep(300)

  // Ribbon
  await page.locator('button[aria-label="Zusätzliche Werkzeuge ausklappen"]').click()
  await sleep(300)
  const extras = await page.locator('.ribbon-extras').innerText()
  ok('the Werkzeuge ribbon has no daily-note button but keeps the others', !DAILY.test(extras) && /Übersicht/u.test(extras) && /Befehle/u.test(extras), extras.replace(/\s+/gu, ' '))
  await shot('02-ribbon')

  // Calendar
  await page.locator('button:has-text("Kalender")').first().click()
  await page.waitForSelector('.cal-grid, .cal-agenda, [class*="calendar"]', { timeout: 15_000 }).catch(() => {})
  await sleep(800)
  const calendarText = await page.locator('body').innerText()
  ok('the calendar still opens and mentions no daily note', calendarText.includes('Kalender') && !DAILY.test(calendarText))
  await shot('03-calendar')
  await page.keyboard.press('Escape')

  // Settings
  await page.locator('button:has-text("Einstellungen")').first().click()
  await page.waitForSelector('[role="dialog"], .settings-modal', { timeout: 10_000 })
  await sleep(600)
  await page.locator('[role="dialog"] button', { hasText: 'Dateien & Vault' }).first().click()
  await sleep(500)
  const settingsText = await page.locator('[role="dialog"], .settings-modal').first().innerText()
  ok('the settings have no daily-note row, the date format stays', !DAILY.test(settingsText) && !/Ordner für die täglichen/u.test(settingsText) && /Datumsformat/u.test(settingsText), settingsText.replace(/\s+/gu, ' ').slice(0, 200))
  await page.locator('[role="dialog"] input[placeholder*="suchen"]').first().fill('Tagesnotiz')
  await sleep(500)
  ok('the settings search finds no daily-note entry', !DAILY.test((await page.locator('[role="dialog"]').first().innerText()).replace(/Einstellungen suchen/u, '')), '')
  await shot('04-settings')
  ok('no page error while loading the old profile', errors.length === 0, errors.join(' | '))
} catch (error) {
  ok('script ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(failed() ? 1 : 0)
