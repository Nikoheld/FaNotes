// Colours for a lasso selection: while ink is selected the pen's colours stay on the bar, and one click paints the
// selection. The pen keeps its own colour, the selection stays, one undo takes the colour back, nothing else is painted.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
//   QOL_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`lasso-colours-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, emptyFamdPayload, parseFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
const bar = (color, x, y) => ({ color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, k) => ({ x: x + k * 0.004, y, t: k * 8, pressure: 0.5 })) })
const profile = createProfile('lasso-colours-electron-')
const file = path.join(profile.vault, 'Blatt.famd')
fs.writeFileSync(file, serializeFamd('# Blatt\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Blatt', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [bar('#ff00ff', 0.12, 0.08), bar('#ff00ff', 0.12, 0.1), bar('#00ffff', 0.6, 0.08)] },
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
  /** A pen stroke through these points of the page (0..1 of its width and height). */
  const pen = async (points) => {
    const sheet = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    const on = points.map(([x, y]) => ({ x: sheet.x + x * sheet.w, y: sheet.y + y * sheet.h }))
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...on[0], pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...on[0], buttons: 1, clickCount: 1, ...base })
    for (const point of on.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, buttons: 1, ...base }); await sleep(12) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...on.at(-1), buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const press = async (key) => { await page.keyboard.press(key); await sleep(250) }
  await openFile(page, 'Blatt')
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(1500)
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 20_000 })
  await sleep(600)
  // The place the pen works on (12 % down the page) comes to the middle of the window.
  const place = await page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const at = () => { const r = canvas.getBoundingClientRect(); return r.top + r.height * 0.12 }
    canvas.closest('.paper-view').scrollTop += at() - 450
    return at()
  })
  await sleep(400)
  ok('the drawn part is on the screen', place > 300 && place < 600, String(place))
  const shot = async (name) => { if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `${name}.png`) }) }
  const swatches = page.locator('.lw-draw-toolbar .lw-colors button')
  const count = (selector) => page.locator(selector).count()
  /** Pixels per colour on the committed canvas. */
  const ink = () => page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data
    let magenta = 0; let cyan = 0; let other = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200) continue
      if (data[i] > 200 && data[i + 1] < 90 && data[i + 2] > 200) magenta += 1
      else if (data[i] < 90 && data[i + 1] > 200 && data[i + 2] > 200) cyan += 1
      else other += 1
    }
    return { magenta, cyan, other }
  })
  const penColor = () => page.evaluate(() => document.querySelector('.lw-draw-toolbar .lw-colors button.is-active')?.getAttribute('aria-label') ?? '')
  const penBefore = await penColor()
  const penChoices = await swatches.count()
  const start = await ink()
  ok('fixture drawn', start.magenta > 50 && start.cyan > 50 && start.other < 20, JSON.stringify(start))

  await page.locator('button[data-ink-tool="lasso"]').click()
  await sleep(300)
  ok('no colours while nothing is selected', await swatches.count() === 0)
  await pen([[0.08, 0.05], [0.3, 0.05], [0.3, 0.13], [0.08, 0.13], [0.08, 0.05]])
  ok('the lasso holds the two strokes', await count('.lw-selection-actions') === 1)
  await shot('lasso-colours')
  ok('the colours of the pen are on the bar', penChoices > 3 && await swatches.count() >= penChoices, `${await swatches.count()} of ${penChoices}`)
  if (await swatches.count()) {
    await swatches.nth(3).click()
    await sleep(400)
    await shot('lasso-coloured')
    const painted = await ink()
    ok('one click paints the selected ink, nothing else', painted.magenta === 0 && painted.other > 50 && painted.cyan === start.cyan, JSON.stringify(painted))
    ok('the selection stays', await count('.lw-selection-actions') === 1)
    await press('Control+z')
    const back = await ink()
    ok('one Ctrl+Z right after the click takes the colour back', back.magenta === start.magenta && back.other === start.other, JSON.stringify(back))
    await press('p')
    ok('the pen keeps its own colour', penBefore !== '' && await penColor() === penBefore, `${penBefore} -> ${await penColor()}`)
    // The colour is saved with the note.
    await press('l')
    await pen([[0.08, 0.05], [0.3, 0.05], [0.3, 0.13], [0.08, 0.13], [0.08, 0.05]])
    await swatches.nth(2).click()
    const colours = () => parseFamd(fs.readFileSync(file, 'utf8')).payload.ink.strokes.map((stroke) => stroke.color)
    let saved = colours()
    for (let i = 0; i < 60 && saved[0] === '#ff00ff'; i += 1) { await sleep(250); saved = colours() }
    ok('the colour is in the note on disk', saved.length === 3 && saved[0] !== '#ff00ff' && saved[0] === saved[1] && saved[2] === '#00ffff', saved.join())
  }
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `lasso-colours-electron: ${failed()} failed` : 'lasso-colours-electron: ok')
process.exit(failed() ? 1 : 0)
