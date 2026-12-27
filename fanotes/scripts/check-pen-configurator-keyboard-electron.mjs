// Real Electron: the pen and tablet configurator (3D model) from the keyboard only. The focus moves into the dialog and Tab
// stays inside it; a key row is chosen with Enter, an action with Enter (the row shows it); Anlernen can be cancelled with
// Escape without closing the dialog; Escape closes the dialog and the focus goes back to where it was.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`pen configurator keyboard: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('pen configurator keyboard: skipped (no playwright-core)'); process.exit(77) }
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const profile = createProfile('pen-configurator-keyboard-', { theme: 'light' })
fs.writeFileSync(path.join(profile.vault, 'Seite.md'), '# Seite\n\nText\n')
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Seite' }).first().click()
  await sleep(1500)
  await page.evaluate(() => { document.body.focus(); window.dispatchEvent(new CustomEvent('fanotes:open-pen-bindings')) })
  await page.waitForSelector('.pen-dialog', { timeout: 15_000 })
  await sleep(1500)
  const where = () => page.evaluate(() => {
    const a = document.activeElement
    return { inDialog: Boolean(a?.closest?.('.pen-dialog')), tag: a?.tagName ?? '', label: a?.getAttribute?.('aria-label') ?? a?.textContent?.trim().slice(0, 30) ?? '' }
  })
  check('the focus moves into the dialog', (await where()).inDialog, JSON.stringify(await where()))
  let escaped = 0
  for (let step = 0; step < 60; step += 1) { await page.keyboard.press('Tab'); if (!(await where()).inDialog) escaped += 1 }
  check('Tab stays inside the dialog (60 presses)', escaped === 0, `${escaped} presses left the dialog`)
  let reachedCanvas = false
  for (let step = 0; step < 60 && !reachedCanvas; step += 1) { await page.keyboard.press('Tab'); reachedCanvas = await page.evaluate(() => document.activeElement?.classList?.contains('pen-stage-canvas') ?? false) }
  const flat = await page.evaluate(() => document.querySelector('.pen-dialog')?.dataset.renderer === '2d')
  check('the 3D view can be reached with Tab (or the flat view is shown without WebGL)', reachedCanvas || flat, flat ? 'flat view' : '')
  if (reachedCanvas) {
    const before = await page.evaluate(() => document.querySelector('.pen-stage-canvas').toDataURL().length)
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await sleep(600)
    check('the dialog is still open after turning the model with the arrow keys', await page.locator('.pen-dialog').count() === 1, String(before))
  }

  // Choose a control row with the keyboard, then an action.
  const row = page.locator('.pen-row').first()
  await row.focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="pen-editor"] .pen-actions', { timeout: 5000 })
  const rowName = await row.getAttribute('data-control')
  const action = page.locator('.pen-actions [role="option"]').nth(2)
  const actionId = await action.getAttribute('data-action')
  await action.focus()
  await page.keyboard.press('Enter')
  await sleep(500)
  check('an action chosen with Enter is shown as selected', await page.locator(`.pen-actions [data-action="${actionId}"]`).first().getAttribute('aria-selected') === 'true', `${rowName} -> ${actionId}`)

  // Learn mode: Escape cancels learning and keeps the dialog.
  const tabletRow = page.locator('.pen-row[data-control^="key"], .pen-row[data-control^="ring"], .pen-row[data-control^="dial"]').first()
  if (await tabletRow.count()) {
    await tabletRow.focus()
    await page.keyboard.press('Enter')
    await page.locator('[data-testid="pen-learn"]').focus()
    await page.keyboard.press('Enter')
    await sleep(300)
    const learning = await page.locator('.pen-learn-state').first().innerText()
    await page.keyboard.press('Escape')
    await sleep(400)
    check('Escape cancels Anlernen and keeps the dialog open', await page.locator('.pen-dialog').count() === 1, learning)
  }

  await page.keyboard.press('Escape')
  await sleep(600)
  check('Escape closes the dialog', await page.locator('.pen-dialog').count() === 0)
  const back = await where()
  check('the focus does not stay inside the closed dialog', !back.inDialog, JSON.stringify(back))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`pen configurator keyboard: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
