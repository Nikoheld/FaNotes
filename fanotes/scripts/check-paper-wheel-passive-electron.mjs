// Real Electron: a plain wheel scroll over the sheet stays passive (#1911 follow-up). Nothing on the event path of a
// wheel over the sheet (window, document, every ancestor of the sheet) has a non-passive wheel listener while no
// modifier is held, so Chromium scrolls without waiting for the main thread (the Windows scroll lag).
//   - hover + plain wheel: no blocking wheel listener, the wheel events arrive non-cancelable and the note scrolls
//   - Ctrl held: the blocking listener is attached before the first tick, which is cancelable and zooms the sheet
//   - after Ctrl is released the listener goes again
//   - ctrl+wheel with no key held (how a trackpad pinch arrives) zooms from its very first tick, and a synthesized
//     trackpad pinch zooms; afterwards the listener goes again
// Measured values are printed (cancelable flags, zoom, scroll offsets).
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
if (skipReason) { console.log(`paper wheel passive: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('paper wheel passive: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const line = (from, to) => ({
  color: '#ff00ff', baseWidth: 8, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 12 }, (_, k) => ({ x: from[0] + (to[0] - from[0]) * k / 11, y: from[1] + (to[1] - from[1]) * k / 11, t: k * 8, pressure: 0.5 })),
})
// Ink on three pages so the note scrolls.
const strokes = [line([0.1, 0.1], [0.8, 0.1]), line([0.1, 1.5], [0.8, 1.5]), line([0.1, 2.8], [0.8, 2.8])]
const profile = createProfile('paper-wheel-passive-')
fs.writeFileSync(path.join(profile.vault, 'Rad.famd'), serializeFamd('# Rad\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Rad', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273 * 3, createdAt: at, updatedAt: at, strokes },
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
  await page.locator('.file-tree__row', { hasText: 'Rad' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)

  const spot = await page.evaluate(() => { const r = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.4), y: Math.round(Math.max(r.top, 0) + 260) } })
  // Every wheel listener on the path of a wheel at `spot`: window, document and each ancestor of the hit element.
  const blocking = async () => {
    await cdp.send('DOM.getDocument', { depth: 0 })
    const objects = []
    const { result: win } = await cdp.send('Runtime.evaluate', { expression: 'window' })
    objects.push(['window', win.objectId])
    const { result: list } = await cdp.send('Runtime.evaluate', { expression: `(() => { const out = [document]; let node = document.elementFromPoint(${spot.x}, ${spot.y}); while (node) { out.push(node); node = node.parentElement } return out })()` })
    const { result: props } = await cdp.send('Runtime.getProperties', { objectId: list.objectId, ownProperties: true })
    for (const prop of props) if (/^\d+$/.test(prop.name) && prop.value?.objectId) objects.push([prop.value.description, prop.value.objectId])
    const found = []
    for (const [name, objectId] of objects) {
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId, depth: 0 })
      for (const listener of listeners) if ((listener.type === 'wheel' || listener.type === 'mousewheel') && !listener.passive) found.push(name)
    }
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'console' }).catch(() => {})
    return found
  }
  // The sheet point under the wheel, in unzoomed sheet pixels: a zoom around the pointer keeps it put.
  const anchorNow = () => page.evaluate((at) => { const paper = document.querySelector('.paper-view .unified-paper'); const r = paper.getBoundingClientRect(); const zoom = r.width / paper.offsetWidth; return { x: (at.x - r.left) / zoom, y: (at.y - r.top) / zoom } }, spot)
  const drift = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
  const zoomNow = () => page.evaluate(() => { const paper = document.querySelector('.paper-view .unified-paper'); return paper.getBoundingClientRect().width / paper.offsetWidth })
  const scrollNow = () => page.evaluate(() => { let max = 0; for (const node of document.querySelectorAll('.paper-view, .paper-view *')) if (node.scrollHeight > node.clientHeight + 4 && node.scrollTop > max) max = node.scrollTop; return max })
  // A passive window listener records how each wheel arrives.
  await page.evaluate(() => {
    window.__wheelLog = []
    window.addEventListener('wheel', (event) => window.__wheelLog.push({ ctrl: event.ctrlKey, cancelable: event.cancelable, at: performance.now() }), { capture: true, passive: true })
    window.__scrollLog = []
    document.addEventListener('scroll', (event) => window.__scrollLog.push({ at: performance.now(), el: event.target?.className?.toString?.().slice(0, 40), top: event.target?.scrollTop }), { capture: true, passive: true })
  })
  const wheelLog = () => page.evaluate(() => window.__wheelLog.splice(0))
  const wheel = (deltaY, modifiers = 0) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: spot.x, y: spot.y, deltaX: 0, deltaY, modifiers })

  // Hover and scroll plainly.
  await page.mouse.move(spot.x - 30, spot.y - 10)
  await page.mouse.move(spot.x, spot.y, { steps: 4 })
  await sleep(400)
  const hoverBlocking = await blocking()
  check('hovering the sheet adds no blocking wheel listener', hoverBlocking.length === 0, JSON.stringify(hoverBlocking))
  const scrollBefore = await scrollNow()
  const zoomBefore = await zoomNow()
  for (let n = 0; n < 3; n += 1) { await wheel(100); await sleep(80) }
  await sleep(500)
  const plain = await wheelLog()
  const scrollAfter = await scrollNow()
  console.log(`measured: plain wheel cancelable=${JSON.stringify(plain.map((entry) => entry.cancelable))} scroll ${scrollBefore} -> ${scrollAfter}`)
  check('plain wheel events arrive non-cancelable (Chromium did not wait for the main thread)', plain.length >= 3 && plain.every((entry) => !entry.cancelable), JSON.stringify(plain))
  check('the plain wheel scrolls the note', scrollAfter > scrollBefore, `${scrollBefore} -> ${scrollAfter}`)
  check('the plain wheel does not zoom', Math.abs((await zoomNow()) - zoomBefore) < 0.005)
  const afterScrollBlocking = await blocking()
  check('scrolling leaves no blocking wheel listener behind', afterScrollBlocking.length === 0, JSON.stringify(afterScrollBlocking))

  // Ctrl held: the blocking listener is there before the first tick.
  await page.keyboard.down('Control')
  await sleep(150)
  const heldBlocking = await blocking()
  check('holding Ctrl attaches a blocking wheel listener on the sheet', heldBlocking.length > 0, JSON.stringify(heldBlocking))
  const zoomCtrlBefore = await zoomNow()
  const anchorCtrlBefore = await anchorNow()
  const scrollCtrlBefore = await scrollNow()
  await wheel(-100, 2)
  await sleep(600)
  const ctrlFirst = await wheelLog()
  const zoomCtrl = await zoomNow()
  console.log(`measured: Ctrl held, first tick cancelable=${ctrlFirst[0]?.cancelable} zoom ${zoomCtrlBefore.toFixed(3)} -> ${zoomCtrl.toFixed(3)} scroll ${scrollCtrlBefore} -> ${await scrollNow()}`)
  check('with Ctrl held the first ctrl+wheel tick is cancelable', ctrlFirst.length >= 1 && ctrlFirst[0].ctrl && ctrlFirst[0].cancelable, JSON.stringify(ctrlFirst))
  check('with Ctrl held the first tick zooms the sheet', zoomCtrl > zoomCtrlBefore * 1.02, `${zoomCtrlBefore} -> ${zoomCtrl}`)
  const ctrlDrift = drift(anchorCtrlBefore, await anchorNow())
  console.log(`measured: Ctrl held, sheet point under the pointer moved ${ctrlDrift.toFixed(1)} px`)
  check('with Ctrl held the zoom stays anchored under the pointer', ctrlDrift < 6, ctrlDrift.toFixed(1))
  await page.keyboard.up('Control')
  await sleep(500)
  const releasedBlocking = await blocking()
  check('releasing Ctrl removes the blocking wheel listener', releasedBlocking.length === 0, JSON.stringify(releasedBlocking))

  // Ctrl held while the window had no keyboard focus: the pointer's modifier state attaches the listener too.
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x + 3, y: spot.y, modifiers: 2 })
  await sleep(150)
  check('a pointer move with Ctrl held attaches the blocking listener', (await blocking()).length > 0)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x, y: spot.y, modifiers: 0 })
  await sleep(500)
  check('a pointer move without Ctrl lets it go again', (await blocking()).length === 0)

  // ctrl+wheel without a key (a trackpad pinch reaches the page like this): zooms from its first tick.
  await sleep(1200)
  await page.evaluate(() => { window.__scrollLog.length = 0 })
  const zoomPinchBefore = await zoomNow()
  const anchorPinchBefore = await anchorNow()
  const scrollPinchBefore = await scrollNow()
  await wheel(-100, 2)
  await sleep(700)
  const keyless = await wheelLog()
  if (process.env.WHEEL_DEBUG) console.log('debug', JSON.stringify(keyless), JSON.stringify(await page.evaluate(() => window.__scrollLog.splice(0).slice(-12))))
  const zoomPinch = await zoomNow()
  console.log(`measured: keyless ctrl+wheel first tick cancelable=${keyless[0]?.cancelable} zoom ${zoomPinchBefore.toFixed(3)} -> ${zoomPinch.toFixed(3)} scroll ${scrollPinchBefore} -> ${await scrollNow()}`)
  check('a keyless ctrl+wheel zooms from its first tick', zoomPinch > zoomPinchBefore * 1.02, `${zoomPinchBefore} -> ${zoomPinch}`)
  // Its first tick is not cancelable, so Chromium also scrolls by its delta; the sheet undoes that scroll before it
  // zooms, so the zoom stays anchored (it drifted 90 px before, which moved the ink under a later eraser).
  const keylessDrift = drift(anchorPinchBefore, await anchorNow())
  console.log(`measured: keyless ctrl+wheel notch, sheet point under the pointer moved ${keylessDrift.toFixed(1)} px`)
  check('a keyless ctrl+wheel notch stays anchored under the pointer', keylessDrift < 6, keylessDrift.toFixed(1))
  await sleep(500)
  check('after the keyless zoom the blocking listener goes again', (await blocking()).length === 0)

  // A synthesized trackpad pinch (GesturePinch from a touchpad, delivered as ctrl+wheel).
  await sleep(1200)
  const zoomGestureBefore = await zoomNow()
  const anchorGestureBefore = await anchorNow()
  let pinchError = ''
  try { await cdp.send('Input.synthesizePinchGesture', { x: spot.x, y: spot.y, scaleFactor: 1.6, relativeSpeed: 400, gestureSourceType: 'mouse' }) } catch (error) { pinchError = String(error?.message ?? error) }
  await sleep(900)
  const pinchLog = await wheelLog()
  const zoomGesture = await zoomNow()
  console.log(`measured: trackpad pinch events=${pinchLog.length} first cancelable=${pinchLog[0]?.cancelable} zoom ${zoomGestureBefore.toFixed(3)} -> ${zoomGesture.toFixed(3)} ${pinchError}`)
  if (pinchError || pinchLog.length === 0) console.log('trackpad pinch: not synthesizable here, skipped')
  else {
    check('a trackpad pinch zooms the sheet', zoomGesture > zoomGestureBefore * 1.05, `${zoomGestureBefore} -> ${zoomGesture}`)
    const pinchDrift = drift(anchorGestureBefore, await anchorNow())
    console.log(`measured: trackpad pinch, sheet point under the fingers moved ${pinchDrift.toFixed(1)} px`)
    check('a trackpad pinch stays anchored under the fingers', pinchDrift < 10, pinchDrift.toFixed(1))
  }
  await sleep(500)
  check('after the pinch the blocking listener goes again', (await blocking()).length === 0)
  check('the window keeps its page zoom (Electron zoom stays 100%)', await page.evaluate(() => Math.abs(window.devicePixelRatio - 1) < 0.01 && Math.abs((window.visualViewport?.scale ?? 1) - 1) < 0.01), await page.evaluate(() => `${window.devicePixelRatio} ${window.visualViewport?.scale}`))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`paper wheel passive: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
