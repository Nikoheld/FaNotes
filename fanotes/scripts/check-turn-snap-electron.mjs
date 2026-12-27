// Real Electron: the "Einrasten beim Drehen" setting on the lasso rotate handle, with real pen events.
//   Default 1 degree: a raw turn of about 0.7 degrees still reads 0, about 2 degrees reads 1-2 (not 0 as with the old
//   3/6 degree zones). Switching the setting to 6 degrees in the settings dialog applies at once (no restart) and gives
//   the old stickiness back; Aus turns without detents. The value is saved sanitised in the profile.
// TURN_SNAP_SHOTS=<dir> keeps the screenshots (the angle pill mid-turn).
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`turn snap electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('turn snap electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-12-01T00:00:00.000Z'
const line = (color, from, to) => ({
  color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 24 }, (_, k) => ({ x: from[0] + (to[0] - from[0]) * k / 23, y: from[1] + (to[1] - from[1]) * k / 23, t: k * 8, pressure: 0.5 })),
})
// A magenta "L" low on the page (room above it for a far pen) and a cyan bar that is not selected.
const strokes = [line('#ff00ff', [0.4, 0.62], [0.4, 0.74]), line('#ff00ff', [0.4, 0.74], [0.6, 0.74]), line('#00ffff', [0.1, 0.2], [0.3, 0.2])]
// No turnSnapDegrees in the profile: the default applies.
const profile = createProfile('turn-snap-', { theme: 'light' })
const notePath = path.join(profile.vault, 'Einrasten.famd')
fs.writeFileSync(notePath, serializeFamd('# Einrasten\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Einrasten', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid', textFields: [],
}))
const shots = process.env.TURN_SNAP_SHOTS || profile.temporary
fs.mkdirSync(shots, { recursive: true })
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const send = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', pointerType: 'pen', force: 0.5, ...extra })
  const drag = async (points) => {
    await send('mouseMoved', points[0])
    await send('mousePressed', points[0], { buttons: 1, clickCount: 1 })
    for (const point of points.slice(1)) { await send('mouseMoved', point, { buttons: 1 }); await sleep(16) }
    await send('mouseReleased', points.at(-1), { buttons: 0, clickCount: 1 })
    await sleep(450)
  }
  const rect = (selector) => page.evaluate((target) => { const r = document.querySelector(target)?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null }, selector)
  const readout = () => page.evaluate(() => document.querySelector('.lw-selection-angle')?.textContent ?? '')
  const detent = () => page.evaluate(() => document.querySelector('.lw-selection-rect.is-editable')?.dataset.detent ?? '')

  await page.locator('.file-tree__row', { hasText: 'Einrasten' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  /** Handwriting mode on and the lasso tool picked (again after the settings dialog). */
  const lassoTool = async () => {
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    const button = page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first()
    if (await button.getAttribute('aria-pressed') !== 'true') await button.click()
    await sleep(300)
  }
  await lassoTool()
  const canvasRect = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const on = (nx, ny) => ({ x: canvasRect.x + nx * canvasRect.w, y: canvasRect.y + ny * canvasRect.h })
  const lassoL = async () => {
    await drag([on(0.2, 0.52), on(0.8, 0.52), on(0.8, 0.8), on(0.2, 0.8), on(0.2, 0.52)])
    await sleep(300)
  }

  /**
   * Presses the pen on the rotate handle, goes straight out to a far radius (finer angles, no turn yet), then visits
   * `degrees` (raw turn, clockwise) one after the other and reads the pill at each. Lifts the pen back at 0.
   */
  const turnReads = async (degrees, { shot = null, shotAt = null } = {}) => {
    await lassoL()
    const handle = await rect('.lw-selection-rotate')
    const frame = await rect('.lw-selection-rect.is-editable')
    if (!handle || !frame) return { reads: [], detents: [], radius: 0 }
    const start = { x: handle.x + handle.w / 2, y: handle.y + handle.h / 2 }
    const pivot = { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 }
    const base = Math.atan2(start.x - pivot.x, pivot.y - start.y)
    const radius = Math.min(420, pivot.y - 24)
    const at = (deg) => ({ x: pivot.x + Math.sin(base + deg * Math.PI / 180) * radius, y: pivot.y - Math.cos(base + deg * Math.PI / 180) * radius })
    await send('mouseMoved', start)
    await send('mousePressed', start, { buttons: 1, clickCount: 1 })
    const near = Math.hypot(start.x - pivot.x, start.y - pivot.y)
    for (let k = 1; k <= 8; k += 1) {
      const r = near + (radius - near) * k / 8
      await send('mouseMoved', { x: pivot.x + Math.sin(base) * r, y: pivot.y - Math.cos(base) * r }, { buttons: 1 })
      await sleep(16)
    }
    const reads = []
    const detents = []
    let last = 0
    for (const target of degrees) {
      // Small steps on the way, like a real hand.
      const count = Math.max(2, Math.ceil(Math.abs(target - last) / 0.5))
      for (let k = 1; k <= count; k += 1) { await send('mouseMoved', at(last + (target - last) * k / count), { buttons: 1 }); await sleep(16) }
      last = target
      await sleep(80)
      reads.push(await readout())
      detents.push(await detent())
      if (shot && target === shotAt) await page.screenshot({ path: path.join(shots, shot) })
    }
    for (let k = 1; k <= 4; k += 1) { await send('mouseMoved', at(last * (1 - k / 4)), { buttons: 1 }); await sleep(16) }
    await send('mouseReleased', at(0), { buttons: 0, clickCount: 1 })
    await sleep(450)
    await page.keyboard.press('Escape')
    await sleep(200)
    return { reads, detents, radius }
  }

  // ---------------------------------------------------------------- the default: 1 degree
  const one = await turnReads([0.7, 2, -0.7, -2.2], { shot: 'turn-snap-default-2deg.png', shotAt: 2 })
  console.log(`default (1°): raw 0.7 -> ${one.reads[0]}, raw 2 -> ${one.reads[1]}, raw -0.7 -> ${one.reads[2]}, raw -2.2 -> ${one.reads[3]} (pen ${Math.round(one.radius)} px out)`)
  check('default 1°: a raw turn of 0.7° still holds at exactly 0', one.reads[0] === '0°' && one.detents[0] === 'strong', `${one.reads[0]} ${one.detents[0]}`)
  check('default 1°: a raw turn of 2° reads 1-2°, not 0', ['1°', '2°'].includes(one.reads[1]) && one.detents[1] === '', `${one.reads[1]} detent "${one.detents[1]}"`)
  check('default 1°: back to -0.7° holds at 0 again', one.reads[2] === '0°', one.reads[2])
  check('default 1°: -2.2° reads -2°/-1°, not 0', ['-2°', '-1°'].includes(one.reads[3]), one.reads[3])

  // ---------------------------------------------------------------- switch to 6 degrees in the settings dialog
  const choose = async (value) => {
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-modal', { timeout: 10_000 })
    await page.locator('.settings-nav nav button', { hasText: 'Stift & Erkennung' }).first().click()
    const select = page.locator('[data-testid="turn-snap-setting"]')
    await select.scrollIntoViewIfNeeded()
    const options = await select.locator('option').allTextContents()
    await select.selectOption(String(value))
    await sleep(300)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.settings-modal', { state: 'detached', timeout: 5000 }).catch(() => undefined)
    await sleep(400)
    await lassoTool()
    if (process.env.TURN_SNAP_DEBUG === '1') await page.screenshot({ path: path.join(shots, `after-settings-${value}.png`) })
    return options
  }
  const options = await choose(6)
  check('the setting offers Aus, 1°, 3°, 6°', JSON.stringify(options) === JSON.stringify(['Aus', '1°', '3°', '6°']), JSON.stringify(options))
  const six = await turnReads([0.7, 2, 5, 6.8], { shot: 'turn-snap-6deg-5deg.png', shotAt: 5 })
  console.log(`6°: raw 0.7 -> ${six.reads[0]}, raw 2 -> ${six.reads[1]}, raw 5 -> ${six.reads[2]}, raw 6.8 -> ${six.reads[3]}`)
  check('6° (no restart): 2° and 5° hold at 0 like before', six.reads[0] === '0°' && six.reads[1] === '0°' && six.reads[2] === '0°', JSON.stringify(six.reads))
  check('6°: past 6° the pen is followed in whole degrees', six.reads[3] === '7°', six.reads[3])
  let saved = null
  for (let n = 0; n < 20 && saved !== 6; n += 1) {
    try { saved = JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings?.turnSnapDegrees ?? null } catch { saved = null }
    if (saved !== 6) await sleep(250)
  }
  check('the choice is saved in the profile', saved === 6, String(saved))

  // ---------------------------------------------------------------- Aus: no detents
  await choose(0)
  const off = await turnReads([0.7, 2])
  console.log(`Aus: raw 0.7 -> ${off.reads[0]}, raw 2 -> ${off.reads[1]}`)
  check('Aus: no detent, 0.7° reads 1°', off.reads[0] === '1°' && off.detents[0] === '', `${off.reads[0]} "${off.detents[0]}"`)
  check('Aus: 2° reads 2°', off.reads[1] === '2°', off.reads[1])
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`turn snap electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
