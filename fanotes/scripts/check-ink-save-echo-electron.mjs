// Real Electron: a save of the board that takes long (a page of 20,000 strokes on a busy computer) while the writer goes on.
// The next save is already waiting when the first one is through, so the page the app hands back is one save behind the
// board. It is the board's own page all the same: nothing of it is new. Taken for another device's page it doubled every
// stroke once the sheet had grown meanwhile (20,014 strokes became 40,033) and brought an erased stroke back.
// The answer of the first save is held (electron-test-stub.cjs), so the order is met every time. `.famd` and `.fanote`.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ink save echo electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink save echo electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const at = '2026-12-01T00:00:00.000Z'
const ROWS = 40
const seeded = Array.from({ length: ROWS }, (_, row) => ({
  color: '#1d3557', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 16 }, (_point, k) => ({ x: 0.1 + k * 0.004 + (row % 5) * 0.15, y: 0.05 + row * 0.02 + (k % 3) * 0.002, t: k * 8, pressure: 0.5 })),
}))

const run = async (fanote) => {
  const name = fanote ? '.fanote' : '.famd'
  const profile = createProfile('ink-save-echo-', { theme: 'light', shapeSnapSensitivity: 0, experimentalFanoteFormat: fanote })
  fs.writeFileSync(path.join(profile.vault, 'Seite.famd'), serializeFamd('# Seite\n\n', {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: 'Seite', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
    paperStyle: 'plain',
    textFields: [],
  }))
  const saved = async () => {
    const source = fanote
      ? Buffer.from(await (await store.readFanoteFile(path.join(profile.vault, 'Seite.fanote'))).archive.read('note.famd')).toString('utf8')
      : fs.readFileSync(path.join(profile.vault, 'Seite.famd'), 'utf8')
    return parseFamd(source).payload?.ink
  }
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    if (fanote) await until(() => fs.existsSync(path.join(profile.vault, 'Seite.fanote')), 'the note is a .fanote', 60_000)
    await page.locator('.file-tree__row', { hasText: 'Seite' }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    const cdp = await page.context().newCDPSession(page)
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    const send = (type, x, y, buttons = 1) => cdp.send('Input.dispatchMouseEvent', { type, x, y, buttons, clickCount: type === 'mouseMoved' ? 0 : 1, ...base })
    const draw = async (points) => {
      await send('mouseMoved', points[0].x, points[0].y, 0)
      await send('mousePressed', points[0].x, points[0].y)
      for (const next of points.slice(1)) { await send('mouseMoved', next.x, next.y); await sleep(12) }
      await send('mouseReleased', points.at(-1).x, points.at(-1).y, 0)
      await sleep(300)
    }
    const onBoard = async () => {
      await page.evaluate(() => { window.__beautifyTest = true })
      const count = await page.evaluate(() => window.__beautifyStrokes?.()?.length ?? -1)
      await page.evaluate(() => { window.__beautifyTest = false })
      return count
    }
    const sheet = () => page.evaluate(() => { const v = document.querySelector('.paper-view').getBoundingClientRect(); const p = document.querySelector('.unified-paper').getBoundingClientRect(); return { top: v.top, bottom: v.bottom, left: p.left, width: p.width, height: p.height, end: p.bottom } })
    const hold = `${profile.dialogs}.hold-ink-save`
    const held = `${profile.dialogs}.held-ink-save`
    check(`${name}: the page is open`, await onBoard() === ROWS, String(await onBoard()))

    // One save is held; the sheet grows under the pen; the next save waits behind the first. The first time the board has its
    // page from the file (all of it came twice), the second time from a save of its own (only what was drawn since did).
    let count = ROWS
    for (const turn of ['the first time', 'again']) {
      count += 2
      const first = await sheet()
      await page.mouse.move(first.left + 400, first.top + 300)
      for (let step = 0; step < 40 && (await sheet()).end > first.bottom - 120; step += 1) { await page.mouse.wheel(0, 120); await sleep(60) }
      await sleep(1000)
      const before = await sheet()
      const x = before.left + before.width * 0.2
        fs.writeFileSync(hold, '1')
      await draw(Array.from({ length: 12 }, (_, k) => ({ x: x + k * 8, y: before.end - 200 + (k % 2) * 4 })))
      await until(() => fs.existsSync(held), 'the first save is through', 60_000, 50)
      await draw(Array.from({ length: 60 }, (_, k) => ({ x: x + k * 5, y: before.end - 24 + Math.sin(k / 6) * 8 })))
      await sleep(400)
      const grown = await sheet()
      check(`${name}, ${turn}: the sheet grew while the save was on its way`, grown.height > before.height + 20, `${before.height} -> ${grown.height}`)
      await sleep(4000)
      check(`${name}, ${turn}: two strokes more on the board`, await onBoard() === count, String(await onBoard()))
      fs.rmSync(held)
      await sleep(6000)
      check(`${name}, ${turn}: still two strokes more once both saves are through`, await onBoard() === count, String(await onBoard()))
      const file = await until(async () => { const ink = await saved().catch(() => null); return ink && ink.strokes.length >= count ? ink : null }, 'the page is in the file', 60_000)
      check(`${name}, ${turn}: and in the file`, file.strokes.length === count, String(file.strokes.length))
    }

    // The same with a stroke taken back meanwhile: it stays away.
    fs.writeFileSync(hold, '1')
    const now = await sheet()
    await draw(Array.from({ length: 12 }, (_, k) => ({ x: now.left + now.width * 0.2 + 200 + k * 8, y: now.end - 420 + (k % 2) * 4 })))
    await until(() => fs.existsSync(held), 'the first save is through', 60_000, 50)
    await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus({ preventScroll: true }))
    await page.keyboard.press('Control+z')
    await sleep(4000)
    check(`${name}: the stroke is taken back`, await onBoard() === count, String(await onBoard()))
    fs.rmSync(held)
    await sleep(6000)
    check(`${name}: and stays away once both saves are through`, await onBoard() === count, String(await onBoard()))
    const after = await until(async () => { const ink = await saved().catch(() => null); return ink && ink.strokes.length === count ? ink : null }, 'the taken back stroke is out of the file', 30_000).catch(() => null)
    check(`${name}: in the file as well`, Boolean(after), String((await saved()).strokes.length))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}
await Promise.all([run(false), run(true)])
console.log(`ink save echo electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
