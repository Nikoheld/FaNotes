// Real Electron: changing a setting in the settings dialog must not roll back what the app remembered on its own.
// The dialog saves a copy of the settings it was opened with; the last opened note (lastOpenNotePath) is written by the
// app when a note opens, and an older copy used to overwrite it in config.json. Needs `vite build`, xvfb-run and
// playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`settings last note: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('settings last note: skipped (no playwright-core)'); process.exit(77) }
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const profile = createProfile('settings-last-note-', { theme: 'light' })
fs.writeFileSync(path.join(profile.vault, 'Erste.md'), '# Erste\n\nA\n')
fs.writeFileSync(path.join(profile.vault, 'Zweite.md'), '# Zweite\n\nB\n')
const stored = () => JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings ?? {}
const waitFor = async (predicate, timeout = 15_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (predicate()) return true; await sleep(300) }
  return predicate()
}

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Erste' }).first().click()
  await sleep(1500)
  await page.locator('.file-tree__row', { hasText: 'Zweite' }).first().click()
  check('opening a note stores it as the last note', await waitFor(() => stored().lastOpenNotePath === 'Zweite.md'), String(stored().lastOpenNotePath))

  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav nav button', { timeout: 15_000 })
  await sleep(500)
  const toggle = page.locator('.settings-content button[role="switch"]').first()
  const before = await toggle.getAttribute('aria-checked')
  const label = await toggle.getAttribute('aria-label')
  await toggle.click()
  check('the settings dialog changed a setting', (await toggle.getAttribute('aria-checked')) !== before, label ?? '')
  await sleep(2500)
  check('the last note survives a setting changed in the dialog', stored().lastOpenNotePath === 'Zweite.md', String(stored().lastOpenNotePath))

  // A setting applied from the command palette waits a moment before it is saved; a note opened inside that moment must
  // still be the remembered one (the delayed save used to write the older snapshot over it).
  await page.keyboard.press('Escape')
  await sleep(600)
  await page.keyboard.press('Control+p')
  await page.waitForSelector('.command-palette input, [role="dialog"] input', { timeout: 10_000 })
  await page.keyboard.type('Dunkles Design')
  await sleep(300)
  await page.keyboard.press('Enter')
  await page.locator('.file-tree__row', { hasText: 'Erste' }).first().click({ noWaitAfter: true })
  check('the palette command changed the theme', await waitFor(() => stored().theme === 'dark'), String(stored().theme))
  await sleep(2500)
  check('a note opened right after a setting change stays the last note', stored().lastOpenNotePath === 'Erste.md', String(stored().lastOpenNotePath))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`settings last note: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
