// Real Electron (QoL night, pen round 3): pen keyboard shortcuts and the lasso fixes on a synthetic note.
//   C / X cycle the pen colour, "." / "," step the width, L toggles the lasso, and a lasso Delete clears its
//   selection (a second Delete must not remove other strokes); D copies and selects the copies.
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
if (skipReason) { console.log(`qol night pen 3 electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('qol night pen 3 electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
// Group A (magenta) on the left, group B (cyan) on the right.
const bar = (color, x, y) => ({ color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, k) => ({ x: x + k * 0.004, y, t: k * 8, pressure: 0.5 })) })
const strokes = [bar('#ff00ff', 0.12, 0.2), bar('#ff00ff', 0.12, 0.23), bar('#00ffff', 0.6, 0.2), bar('#00ffff', 0.6, 0.23)]
const profile = createProfile('qol-pen-3-')
fs.writeFileSync(path.join(profile.vault, 'Stift.famd'), serializeFamd('# Stift\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Stift', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid',
  textFields: [],
}))
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const pen = async (points) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(12) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
  }
  await page.locator('.file-tree__row', { hasText: 'Stift' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const pixels = () => page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data
    let magenta = 0; let cyan = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200) continue
      if (data[i] > 200 && data[i + 1] < 90 && data[i + 2] > 200) magenta += 1
      else if (data[i] < 90 && data[i + 1] > 200 && data[i + 2] > 200) cyan += 1
    }
    return { magenta, cyan }
  })
  const activeColor = () => page.evaluate(() => document.querySelector('.lw-colors button.is-active')?.getAttribute('aria-label') ?? '')
  const widthText = () => page.evaluate(() => (document.querySelector('.lw-pen-strip .lw-size-chip > button') ?? document.querySelector('.lw-size-chip > button'))?.textContent?.trim() ?? '')
  const press = async (key) => { await page.keyboard.press(key); await sleep(250) }
  await page.locator('.lw-tablet-canvas-live').first().focus().catch(() => {})

  await press('c')
  const first = await activeColor()
  await press('c')
  const second = await activeColor()
  check('C picks the next colour', first !== '' && second !== '' && first !== second, `${first} -> ${second}`)
  await press('x')
  check('X goes back', await activeColor() === first)
  const w0 = await widthText()
  await press('.')
  const w1 = await widthText()
  await press(',')
  check('. widens and , narrows the pen', w0 !== w1 && await widthText() === w0, `${w0} -> ${w1}`)

  await page.screenshot({ path: path.join(process.env.QOL_SHOTS || profile.temporary, 'pen-strip.png') })
  const base = await pixels()
  check('fixture drawn', base.magenta > 50 && base.cyan > 50, JSON.stringify(base))

  await press('l')
  check('L toggles the lasso', await page.evaluate(() => [...document.querySelectorAll('button[aria-pressed="true"]')].some((b) => /Lasso/.test(b.textContent ?? ''))))
  const rect = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const at2 = (nx, ny) => ({ x: rect.x + nx * rect.w, y: rect.y + ny * rect.h })
  await pen([at2(0.08, 0.17), at2(0.3, 0.17), at2(0.3, 0.26), at2(0.08, 0.26), at2(0.08, 0.17)])
  await sleep(500)
  await page.screenshot({ path: path.join(process.env.QOL_SHOTS || profile.temporary, 'lasso-selected.png') })
  await press('d')
  const copied = await pixels()
  check('D copies the lassoed strokes', copied.magenta > base.magenta * 1.5 && copied.cyan === base.cyan, JSON.stringify(copied))
  await press('Delete')
  const afterDelete = await pixels()
  check('Delete removes the selected copies', afterDelete.magenta < copied.magenta && afterDelete.magenta > 0 && afterDelete.cyan === base.cyan, JSON.stringify(afterDelete))
  await press('Delete')
  const again = await pixels()
  check('a second Delete removes nothing else', again.magenta === afterDelete.magenta && again.cyan === afterDelete.cyan, JSON.stringify(again))
  await press('Control+z')
  check('undo restores the copies', (await pixels()).magenta === copied.magenta)

  // PL1: a nudge right after an undo must be undoable too (the burst flag is reset by undo).
  const leftEdge = () => page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const { width, height } = canvas
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data
    for (let x = 0; x < width; x += 1) for (let y = 0; y < height; y += 1) { const i = (y * width + x) * 4; if (data[i + 3] > 200 && data[i] > 200 && data[i + 1] < 90 && data[i + 2] > 200) return x }
    return -1
  })
  await pen([at2(0.08, 0.17), at2(0.3, 0.17), at2(0.3, 0.26), at2(0.08, 0.26), at2(0.08, 0.17)])
  await sleep(400)
  const x0 = await leftEdge()
  await press('Shift+ArrowRight'); await press('Shift+ArrowRight')
  const x1 = await leftEdge()
  await press('Control+z')
  check('PL1 undo reverts the nudge burst', await leftEdge() === x0 && x1 > x0, `${x0} ${x1}`)
  await press('Shift+ArrowRight')
  await press('Control+z')
  check('PL1 a nudge after undo is undoable', await leftEdge() === x0, `${await leftEdge()} vs ${x0}`)
  // PL2: copy, undo the copy, then Delete must not push phantom steps or touch other strokes.
  const beforeCopy = await pixels()
  await pen([at2(0.08, 0.17), at2(0.3, 0.17), at2(0.3, 0.26), at2(0.08, 0.26), at2(0.08, 0.17)])
  await sleep(300)
  await press('d'); await press('Control+z'); await press('Delete')
  const afterPhantom = await pixels()
  check('PL2 stale selection after undo does nothing', afterPhantom.magenta === beforeCopy.magenta && afterPhantom.cyan === beforeCopy.cyan, JSON.stringify(afterPhantom))
  // PL3: H (highlighter, drawing mode) turns the lasso off and removes its overlay.
  await press('h')
  const lassoGone = await page.evaluate(() => !document.querySelector('.lw-lasso-layer') && ![...document.querySelectorAll('button[aria-pressed="true"]')].some((b) => /Lasso/.test(b.title ?? '')))
  check('PL3 lasso is off in drawing mode', lassoGone)
  await page.screenshot({ path: path.join(process.env.QOL_SHOTS || profile.temporary, 'drawing-after-lasso.png') })
  // PL4: eraser from the toolbar, then E returns to the brush (drawing mode), not the plain pen.
  await page.locator('button[title^="Radierer"]').first().click()
  await sleep(250)
  await press('e')
  check('PL4 E after a toolbar eraser returns to the brush', await page.evaluate(() => Boolean(document.querySelector('.lw-pen-strip[data-ink-brush]'))))
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`qol night pen 3 electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
