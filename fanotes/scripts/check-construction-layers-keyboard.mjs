// Real Electron: the construction layers panel from the keyboard. Opened with Enter on its menu entry, the focus moves into
// the panel (it sits at the end of the page); Escape while renaming a layer cancels the rename; Escape closes the panel and
// the focus returns to the tool that opened it. Opened with the mouse, the focus stays where it was (a focused control would
// keep the pen from writing).
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`construction layers keyboard: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('construction layers keyboard: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-12-01T00:00:00.000Z'
const point = (x, y, k) => ({ x, y, t: k * 8, pressure: 0.5 })
// One ordinary red stroke keeps the page persistent from the start (low on the page, out of the way).
const seeded = [{ color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => point(0.1 + 0.3 * k / 19, 0.9, k)) }]
const profile = createProfile('construction-layers-keyboard-', { theme: 'light' })
const notePath = path.join(profile.vault, 'Ebenen.famd')
fs.writeFileSync(notePath, serializeFamd('# Ebenen\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Ebenen', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
  paperStyle: 'plain',
  textFields: [],
}))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Ebenen' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  // The note restores its remembered mode and camera after it opened, and the panel only exists while the pen input is
  // active (DrawingBoard: `layersPanelOpen && (!inline || inputActive)`). A fixed pause was not a readiness signal: on a
  // slow runner the menu was used before the mode had settled and the panel never appeared. Wait until the pen input has
  // been active, with its menu, for 1.5 s without a break.
  const penInputActive = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')) && Boolean(document.querySelector('.lw-ink-more button')))
  const penSettled = async () => {
    let since = 0
    for (let waited = 0; waited < 30_000; waited += 100) {
      if (await penInputActive()) { since ||= Date.now(); if (Date.now() - since >= 1500) return }
      else since = 0
      await sleep(100)
    }
    throw new Error('the pen input never settled')
  }
  await sleep(1000)
  if (!await penInputActive()) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
  }
  await penSettled()
  // Waits for the panel; a miss reports what the page looked like, so a flaky run can be told from a real bug.
  const waitPanel = async (step) => {
    try { await page.waitForSelector('.lw-layers-panel', { timeout: 10_000 }) } catch (error) {
      const state = await page.evaluate(() => ({
        inputActive: Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')),
        menuOpen: Boolean(document.querySelector('[role=menu]')),
        panels: document.querySelectorAll('.lw-layers-panel').length,
        focus: document.activeElement?.getAttribute?.('aria-label') ?? document.activeElement?.tagName ?? '',
      })).catch(() => ({}))
      throw new Error(`${step}: the layers panel did not open: ${JSON.stringify(state)} (${String(error.message).split('\n')[0]})`)
    }
  }
  const where = () => page.evaluate(() => {
    const a = document.activeElement
    return { inPanel: Boolean(a?.closest?.('.lw-layers-panel')), label: a?.getAttribute?.('aria-label') ?? '', tag: a?.tagName ?? '' }
  })
  const menuItem = () => page.getByRole('menuitem', { name: 'Konstruktionsebenen' }).first()
  const panelOpen = async () => (await page.locator('.lw-layers-panel').count()) > 0

  // ---- Mouse: the focus is not taken ----
  await page.locator('.lw-ink-more button').first().click()
  await menuItem().waitFor({ state: 'visible', timeout: 8000 })
  await menuItem().click()
  await waitPanel('mouse')
  await sleep(300)
  check('opened with the mouse, the focus does not move into the panel', !(await where()).inPanel, JSON.stringify(await where()))
  await page.locator('.lw-layers-panel button[aria-label="Schließen"]').click()
  await sleep(300)
  check('the panel closes with its close button', !await panelOpen())

  // ---- Keyboard: Enter on the menu entry ----
  await page.locator('.lw-ink-more button').first().focus()
  await page.keyboard.press('Enter')
  await menuItem().waitFor({ state: 'visible', timeout: 8000 })
  // The menu moves the focus to its first entry on a frame after it opens; focusing the entry before that lets the late
  // focus land on another entry (slow runners), and Enter would then run that one. Wait for the menu to have the focus.
  await page.waitForFunction(() => Boolean(document.activeElement?.closest?.('[role=menu]')), null, { timeout: 8000 })
  await menuItem().focus()
  await page.keyboard.press('Enter')
  await waitPanel('keyboard')
  await sleep(400)
  check('opened with the keyboard, the focus moves into the panel', (await where()).inPanel, JSON.stringify(await where()))
  await page.keyboard.press('Tab')
  check('Tab moves on inside the panel', (await where()).inPanel, JSON.stringify(await where()))

  // Rename with the keyboard and cancel with Escape: the name stays, the panel stays.
  await page.locator('.lw-layers-panel .lw-layers-rename').first().focus()
  await page.keyboard.press('Enter')
  await page.locator('.lw-layer-name-input').waitFor({ state: 'visible', timeout: 5000 })
  await page.keyboard.type('Abgebrochen')
  await page.keyboard.press('Escape')
  await sleep(400)
  check('Escape while renaming cancels the rename and keeps the panel', await panelOpen() && (await page.locator('.lw-layers-panel .lw-layer-name > span').allInnerTexts())[0] === 'Konstruktion 1')

  // Escape closes; the focus is back on the tool that opened the panel.
  await page.locator('.lw-layers-panel .lw-layer-radio').first().focus()
  await page.keyboard.press('Escape')
  await sleep(400)
  check('Escape closes the panel', !await panelOpen())
  const back = await page.evaluate(() => ({ label: document.activeElement?.getAttribute?.('aria-label') ?? '', inMore: Boolean(document.activeElement?.closest?.('.lw-ink-more')) }))
  check('the focus returns to the tool that opened the panel', back.inMore, JSON.stringify(back))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`construction layers keyboard: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
