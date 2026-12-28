// The width and colour keys act on the tool in hand, also with the marker and the eraser: "." and "," wider and finer,
// 1 / 2 / 3 thin, medium and thick, C / X the next colour. The writing pen keeps its own width meanwhile.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`tool-width-keys-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
const bar = (color, x, y) => ({ color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, k) => ({ x: x + k * 0.004, y, t: k * 8, pressure: 0.5 })) })
const profile = createProfile('tool-width-keys-electron-')
fs.writeFileSync(path.join(profile.vault, 'Blatt.famd'), serializeFamd('# Blatt\n\n', {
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
  const width = () => page.evaluate(() => Number(document.querySelector('.lw-draw-toolbar .lw-size-chip > button')?.textContent?.trim()))
  const color = () => page.evaluate(() => document.querySelector('.lw-draw-toolbar .lw-colors button.is-active')?.getAttribute('aria-label') ?? '')
  /** Height of the ink at x between two heights of the page: how thick the stroke is, in canvas px. */
  const thickness = (x, from, to) => page.evaluate(([x, from, to]) => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const top = Math.round(from * canvas.height)
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(Math.round(x * canvas.width), top, 1, Math.round(to * canvas.height) - top).data
    let rows = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 60) rows += 1
    return rows
  }, [x, from, to])

  // One stroke first, as in real use: the keys reach the page once the pen has touched it.
  await pen([[0.7, 0.13], [0.75, 0.13], [0.8, 0.13]])
  const pen0 = await width()
  await press('h')
  const marker = await width()
  await press('.')
  const wider = await width()
  await press(',')
  ok('marker: "." is wider, "," finer again', wider > marker && await width() === marker, `${marker} ${wider} ${await width()}`)
  await press('1')
  const thin = await width()
  await pen([[0.3, 0.13], [0.4, 0.13], [0.5, 0.13]])
  await press('3')
  const thick = await width()
  await pen([[0.3, 0.19], [0.4, 0.19], [0.5, 0.19]])
  await press('2')
  ok('marker: 1, 2, 3 are thin, medium and thick', thin < await width() && await width() < thick, `${thin} ${await width()} ${thick}`)
  const drawn = [await thickness(0.4, 0.1, 0.16), await thickness(0.4, 0.16, 0.22)]
  ok('marker: the strokes really are thin and thick', drawn[0] > 0 && drawn[1] > drawn[0] * 2, drawn.join())
  const first = await color()
  await press('c')
  const second = await color()
  await press('x')
  ok('marker: C is the next colour, X the one before', first !== second && second !== '' && await color() === first, `${first} ${second} ${await color()}`)

  await press('p')
  ok('the writing pen kept its width', await width() === pen0, `${pen0} ${await width()}`)
  await press('e')
  const eraser = await width()
  await press('.')
  const bigger = await width()
  await press(',')
  ok('eraser: "." is larger, "," smaller again', bigger > eraser && await width() === eraser, `${eraser} ${bigger} ${await width()}`)
  await press('1')
  const small = await width()
  await press('3')
  ok('eraser: 1 is small, 3 is large', small < eraser && await width() > eraser, `${small} ${eraser} ${await width()}`)
  await press('p')
  ok('the writing pen still has its width', await width() === pen0, `${pen0} ${await width()}`)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `tool-width-keys-electron: ${failed()} failed` : 'tool-width-keys-electron: ok')
process.exit(failed() ? 1 : 0)
