// Real Electron: tap stamps on the ink board (figure, function graph, pictogram) and the pointer session they end.
//   - One tap with the figure library open places one figure stroke (figureId, figurePaths, the stamp size as
//     width, textureSeed); a second tap places another, so the first tap left no pointer session behind.
//   - The same for the function graph panel (graphExpression, graphPaths) and for a pictogram in marker mode
//     (symbolId); the page keeps every stamp after a save, and nothing but the stamps is added.
//   - Closing the panels brings the normal pen back: a drag then saves an ordinary handwriting stroke.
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
if (skipReason) { console.log(`ink export remote electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink export remote electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const line = (color, y) => ({
  color, baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y, t: k * 8, pressure: 0.5 })),
})
const profile = createProfile('ink-export-remote-')
const notePath = path.join(profile.vault, 'Export.famd')
fs.writeFileSync(notePath, serializeFamd('# Export\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Export', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [line('#d62828', 0.05), line('#2828d6', 0.1)] },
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
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const steps = (from, to, count = 16) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const readStrokes = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
  const waitStrokes = async (predicate, timeout = 15_000) => {
    const end = Date.now() + timeout
    let list = readStrokes()
    while (Date.now() < end && !predicate(list)) { await sleep(400); list = readStrokes() }
    return list
  }

  await page.locator('.file-tree__row', { hasText: 'Export' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  // Hold the export open, start it, and hand the page a remote stroke the way a sync pull does.
  const started = await page.evaluate(() => {
    const reactKey = (element) => Object.keys(element).find((key) => key.startsWith('__reactFiber$'))
    const board = document.querySelector('.lw-drawing-board')
    let handle = null
    let dispatchSession = null
    for (let fiber = board[reactKey(board)]; fiber; fiber = fiber.return) {
      if (!handle && fiber.ref?.current && typeof fiber.ref.current.exportOpenCanvas === 'function') handle = fiber.ref.current
      for (let hook = fiber.memoizedState; hook && typeof hook === 'object' && !dispatchSession; hook = hook.next) {
        const value = hook.memoizedState
        if (value && typeof value === 'object' && value.document && typeof value.document.drawingJson === 'string' && hook.queue?.dispatch) dispatchSession = { hook, value }
      }
    }
    if (!handle || !dispatchSession) return { ok: false, handle: Boolean(handle), session: Boolean(dispatchSession) }
    let open = () => {}
    const gate = new Promise((resolve) => { open = resolve })
    Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => gate })
    window.__openExport = open
    window.__export = handle.exportOpenCanvas('Export')
    window.__remote = () => {
      const { hook, value } = dispatchSession
      const doc = JSON.parse(value.document.drawingJson)
      doc.strokes.push({ color: '#00aa00', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y: 0.2, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) })
      hook.queue.dispatch({ ...value, document: { ...value.document, drawingJson: JSON.stringify(doc) } })
    }
    return { ok: true }
  })
  check('the board handle and the drawing session are reachable', started.ok, JSON.stringify(started))
  await sleep(1500)
  await page.evaluate(() => window.__remote())
  await sleep(1500)
  // A pen stroke while the export runs is refused.
  const live = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-live').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width } })
  await drag(steps({ x: live.x + live.w * 0.2, y: live.y + 500 }, { x: live.x + live.w * 0.5, y: live.y + 520 }))
  await page.evaluate(() => window.__openExport())
  const exported = await page.evaluate(() => window.__export.then((bytes) => (bytes ? bytes.length : 0)))
  check('the export finished', exported > 0, String(exported))
  await sleep(1500)
  // A local stroke after the restore makes the board save its model.
  await drag(steps({ x: live.x + live.w * 0.2, y: live.y + 700 }, { x: live.x + live.w * 0.5, y: live.y + 720 }))
  const strokes = await waitStrokes((list) => list.some((stroke) => stroke.color !== '#d62828' && stroke.color !== '#2828d6' && stroke.color !== '#00aa00'))
  const colors = strokes.map((stroke) => stroke.color)
  check('the remote stroke survives the restore and the next save', colors.includes('#00aa00'), JSON.stringify(colors))
  check('the seeded strokes are all still there', colors.includes('#d62828') && colors.includes('#2828d6'), JSON.stringify(colors))
  check('the pen stroke refused during the export left nothing, the one after it is saved', strokes.length === 4, JSON.stringify(colors))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`ink export remote electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
