// Real Electron: (1) a trivial hint ("Nichts rückgängig zu machen.") is small, gone after about a second and does not
// stack when the key is pressed again and again; (3) the pen width is shown from 1 up (the stored width is unchanged),
// what the pen draws looks as before, and no width control shows a number below 1.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   CALM_HINTS_SHOTS=<dir> saves screenshots; CALM_HINTS_THEME=dark|light.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`calm hints electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('calm hints electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
setTimeout(() => { console.error('calm hints electron: timed out'); process.exit(1) }, 300_000).unref()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.CALM_HINTS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const at = '2026-12-14T00:00:00.000Z'
const profile = createProfile('calm-hints-electron-', { theme: process.env.CALM_HINTS_THEME || 'light' })
const notePath = path.join(profile.vault, 'Hinweise.famd')
fs.writeFileSync(notePath, serializeFamd('# Hinweise\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Hinweise', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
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
  const cdp = await page.context().newCDPSession(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}-${process.env.CALM_HINTS_THEME || 'light'}.png`) }) }
  await page.locator('.file-tree__row', { hasText: 'Hinweise' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const noticeCount = () => page.evaluate(() => document.querySelectorAll('.lw-draw-notice').length)
  const noticeInfo = () => page.evaluate(() => {
    const element = document.querySelector('.lw-draw-notice')
    if (!element) return null
    const box = element.getBoundingClientRect()
    return { text: element.textContent.trim(), height: Math.round(box.height), width: Math.round(box.width), close: Boolean(element.querySelector('button')?.offsetParent), fontSize: getComputedStyle(element).fontSize }
  })

  // ---- Point 1: "Nichts rückgängig zu machen." ----------------------------------------------------------
  await page.locator('.lw-tablet-canvas-live').first().focus().catch(() => {})
  const firstPress = Date.now()
  await page.keyboard.press('Control+z')
  await sleep(120)
  const first = await noticeInfo()
  check('Ctrl+Z with an empty history shows the hint', first?.text.includes('Nichts rückgängig zu machen'), JSON.stringify(first))
  check('the hint is a small pill that hugs its text, without a close button', first && first.height <= 34 && first.width <= 260 && !first.close, JSON.stringify(first))
  const shownAt = firstPress
  await shot('hint-shown')
  let goneAfter = null
  while (Date.now() - shownAt < 4000) { if (!await noticeCount()) { goneAfter = Date.now() - shownAt; break } await sleep(40) }
  check('the hint is gone after about a second', goneAfter !== null && goneAfter >= 700 && goneAfter <= 1700, `gone after ${goneAfter} ms`)
  // Pressed again and again: one hint, its time restarts with the last press.
  let maxCount = 0
  let lastPress = 0
  for (let index = 0; index < 6; index += 1) { lastPress = Date.now(); await page.keyboard.press('Control+z'); await sleep(350); maxCount = Math.max(maxCount, await noticeCount()) }
  check('repeated presses never stack hints', maxCount === 1, `most at once: ${maxCount}`)
  await sleep(Math.max(0, 600 - (Date.now() - lastPress)))
  check('the hint is still there 0.6 s after the last press (its time restarted)', await noticeCount() === 1)
  let gone2 = null
  while (Date.now() - lastPress < 4000) { if (!await noticeCount()) { gone2 = Date.now() - lastPress; break } await sleep(40) }
  check('and gone about a second after the last press', gone2 !== null && gone2 <= 1700, `gone after ${gone2} ms`)
  await page.keyboard.press('Control+y')
  await sleep(120)
  check('redo with nothing to redo shows the same short hint', (await noticeInfo())?.text.includes('Nichts wiederherzustellen'))
  await sleep(1500)

  // ---- Point 3: pen width from 1 -------------------------------------------------------------------------
  const chip = page.locator('.lw-pen-strip .lw-size-chip').first()
  const chipText = async () => (await chip.innerText()).trim()
  check('the default pen (stored 3.5) is shown as 4.5', (await chipText()).includes('4.5'), await chipText())
  await chip.locator('button').first().click()
  await sleep(300)
  const pop = await page.evaluate(() => {
    const input = document.querySelector('.lw-size-pop input[type="range"]')
    return { min: input.min, max: input.max, value: input.value, presets: [...document.querySelectorAll('.lw-size-presets button')].map((button) => button.textContent.trim()) }
  })
  check('the slider starts at 1', pop.min === '1' && Number(pop.max) > 18, JSON.stringify(pop))
  check('no preset shows a number under 1 and the old 2 is now about 3', pop.presets.every((label) => Number(label) >= 1) && pop.presets.join(' ') === '1 2 3 4.5 6 9', pop.presets.join(' '))
  const rows = await page.evaluate(() => new Set([...document.querySelectorAll('.lw-size-presets button')].map((button) => Math.round(button.getBoundingClientRect().top))).size)
  check('the presets fit in one row', rows === 1, `${rows} rows`)
  await shot('pen-width-popover')
  // Slider to its left end: the shown number is 1 and the stored width is the old hairline floor 0.1.
  await page.evaluate(() => {
    const input = document.querySelector('.lw-size-pop input[type="range"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, input.min)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await sleep(300)
  await page.keyboard.press('Escape')
  await sleep(200)
  check('the left end of the slider reads 1', (await chipText()).includes('1') && !/0\.\d/u.test(await chipText()), await chipText())
  await page.keyboard.press('Period')
  await sleep(250)
  await page.keyboard.press('Comma')
  await sleep(250)
  await page.keyboard.press('Comma')
  await sleep(250)
  check('the keyboard steps never go below 1', !/0\.\d/u.test(await chipText()) && Number.parseFloat(await chipText()) >= 1, await chipText())
  // What the pen draws: a stroke with the shown width 4.5 is saved with the stored width 3.5 (unchanged format).
  if (!await page.locator('.lw-size-pop input[type="range"]').count()) { await chip.locator('button').first().click(); await sleep(300) }
  await page.evaluate(() => {
    const input = document.querySelector('.lw-size-pop input[type="range"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, '4.5')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await sleep(250)
  await page.keyboard.press('Escape')
  const canvas = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width } })
  const base = { button: 'left', pointerType: 'pen', force: 0.5 }
  const y = 170
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvas.x + canvas.w * 0.2, y, pointerType: 'pen' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvas.x + canvas.w * 0.2, y, buttons: 1, clickCount: 1, ...base })
  for (let step = 1; step <= 24; step += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvas.x + canvas.w * (0.2 + 0.4 * step / 24), y, buttons: 1, ...base }); await sleep(16) }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvas.x + canvas.w * 0.6, y, buttons: 0, clickCount: 1, ...base })
  const end = Date.now() + 12_000
  let strokes = []
  while (Date.now() < end && !strokes.length) { await sleep(500); strokes = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? [] }
  check('a stroke drawn at the shown 4.5 is stored with the unchanged width 3.5', strokes.length === 1 && Math.abs(strokes[0].baseWidth - 3.5) < 1e-6, JSON.stringify(strokes.map((stroke) => stroke.baseWidth)))
  await shot('pen-width-after')
  await quit(app, page)
} catch (error) {
  console.error(error)
  check('calm hints electron ran', false, String(error).slice(0, 300))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`calm hints electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
