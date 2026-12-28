// The lasso without a loop: a click or tap on one stroke selects that stroke. On top of each other the uppermost one counts, beside a
// line a few px of the screen are enough at every zoom, a figure counts with the box it is drawn in. A tap on empty paper only
// clears the selection, one inside the selection keeps it, and a text box does what it did. Only the selected stroke is moved,
// painted and deleted; read back from the file.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
//   LASSO_TAP_LOOKS=light,1024,finger for one of them   QOL_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFileTab, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`lasso-tap-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { serializeFamd, parseFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok: report, failed } = createReporter()
const at = '2026-11-01T00:00:00.000Z'
// Wider than any window here: a narrower page grows when it is opened, and every place on it shifts.
const [W, H] = [1600, 2263]
const line = (color, from, to) => ({ color, baseWidth: 6, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 21 }, (_, k) => ({ x: from[0] + (to[0] - from[0]) * k / 20, y: from[1] + (to[1] - from[1]) * k / 20, t: k * 8, pressure: 0.5 })) })
const area = (color, l, t, r, b) => ({ color, baseWidth: 1, pressureEnabled: false, purpose: 'art', brush: 'fill', points: [[l, t], [r, t], [r, b], [l, b]].map(([x, y]) => ({ x, y, t: 0, pressure: 0.5 })) })
const STROKES = {
  low: line('#ff00ff', [0.04, 0.1], [0.14, 0.1]),
  high: line('#00aa00', [0.06, 0.06], [0.06, 0.16]),
  area: area('#ffcc00', 0.17, 0.06, 0.28, 0.14),
  onArea: line('#0000ff', [0.19, 0.1], [0.26, 0.1]),
  figure: { color: '#aa00aa', baseWidth: 160, pressureEnabled: false, purpose: 'art', brush: 'fineliner', symbolId: 'star', symbolRotation: 0, points: [{ x: 0.36, y: 0.1, t: 0, pressure: 0.5 }] },
}
const NAMES = Object.keys(STROKES)

const run = async ({ name, theme, width, pointer }) => {
  if (process.env.LASSO_TAP_LOOKS && !process.env.LASSO_TAP_LOOKS.split(',').includes(name)) return
  const ok = (label, ...rest) => report(`${name}: ${label}`, ...rest)
  const profile = createProfile('lasso-tap-electron-', { theme })
  const file = path.join(profile.vault, 'Blatt.famd')
  fs.writeFileSync(file, serializeFamd('# Blatt\n\n', {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: 'Blatt', paperStyle: 'grid', sourceWidth: W, sourceHeight: H, createdAt: at, updatedAt: at, strokes: Object.values(STROKES) },
    paperStyle: 'grid',
    textFields: [{ id: 'kasten', x: 0.05, y: 0.2, w: 0.3, h: 0.05, text: 'Kasten', updatedAt: 1 }],
  }))
  /** The strokes on disk: colour and the first point in page px. */
  const stored = () => Object.fromEntries(parseFamd(fs.readFileSync(file, 'utf8')).payload.ink.strokes.map((stroke, index) => [`${index} ${stroke.color}`, `${Math.round(stroke.points[0].x * W)},${Math.round(stroke.points[0].y * H)}`]))
  const onDisk = async (wanted) => {
    let now = stored()
    for (let i = 0; i < 48 && JSON.stringify(now) !== JSON.stringify(wanted); i += 1) { await sleep(250); now = stored() }
    return JSON.stringify(now) === JSON.stringify(wanted)
  }
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    if (width !== 1440) await page.setViewportSize({ width, height: 900 })
    if (pointer === 'touch') await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
    const shot = async (label) => { if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `lasso-tap-${name}-${label}.png`) }) }
    const sheet = () => page.evaluate(() => { const box = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: box.left, y: box.top, w: box.width, h: box.height } })
    const place = async (point, dx = 0, dy = 0) => { const s = await sheet(); return { x: s.x + point[0] * s.w + dx, y: s.y + point[1] * s.h + dy } }
    const press = async (key) => { await page.keyboard.press(key); await sleep(300) }
    /** A tap on the page (0-1), `dx` and `dy` px of the screen beside it; `to` makes it a drag. */
    const tap = async (point, dx = 0, dy = 0, to = null) => {
      const from = await place(point, dx, dy)
      // Nobody holds a pen perfectly still.
      const path = to ? Array.from({ length: 8 }, (_, k) => ({ x: from.x + to[0] * (k + 1) / 8, y: from.y + to[1] * (k + 1) / 8 })) : [{ x: from.x + 1, y: from.y + 1 }]
      if (pointer === 'touch') {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] })
        for (const next of path) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...next, id: 1 }] }); await sleep(15) }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else {
        const base = { button: 'left', pointerType: pointer, ...(pointer === 'pen' ? { force: 0.5 } : {}) }
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...from, pointerType: pointer })
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, buttons: 1, clickCount: 1, ...base })
        for (const next of path) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...next, buttons: 1, ...base }); await sleep(15) }
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...path.at(-1), buttons: 0, clickCount: 1, ...base })
      }
      await sleep(350)
    }
    /** The stroke the selection frame stands around, by the middle and size of the frame, which leaves about 16 px around the ink. */
    const MIDDLE = { low: [0.09, 0.1, 0.1, 0], high: [0.06, 0.11, 0, 0.1], area: [0.225, 0.1, 0.11, 0.08], onArea: [0.225, 0.1, 0.07, 0], figure: [0.36, 0.1, 0.09, 0.06] }
    const selected = async () => {
      const frame = await page.evaluate(() => { const box = document.querySelector('.lw-selection-rect.is-editable')?.getBoundingClientRect(); return box ? { x: box.left, y: box.top, w: box.width, h: box.height } : null })
      if (!frame) return 'nothing'
      const s = await sheet()
      const found = NAMES.map((key) => {
        const [x, y, wide, high] = MIDDLE[key]
        return { key, off: Math.abs((frame.x + frame.w / 2 - s.x) / s.w - x) + Math.abs((frame.y + frame.h / 2 - s.y) / s.h - y) + Math.abs((frame.w - 32) / s.w - wide) + Math.abs((frame.h - 32) / s.h - high) }
      }).sort((a, b) => a.off - b.off)[0]
      return found.off < 0.05 ? found.key : `something else (${JSON.stringify(frame)})`
    }

    await openFileTab(page, 'Blatt')
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(1500)
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 20_000 })
    await sleep(600)
    const bringUp = async () => {
      await page.evaluate(() => { const sheet = document.querySelector('.paper-view .unified-paper'); const view = sheet.closest('.paper-view'); const box = sheet.getBoundingClientRect(); view.scrollTop += box.top + box.height * 0.1 - 420; view.scrollLeft += box.left - view.getBoundingClientRect().left })
      await sleep(300)
    }
    await bringUp()
    await page.locator('.lw-draw-toolbar button[data-ink-tool="lasso"]').click(); await sleep(300)

    // ── Which stroke ──
    const which = async (label, wanted, ...spot) => { await tap(...spot); const got = await selected(); ok(label, got === wanted, got) }
    await which('a tap on a line selects it', 'low', [0.08, 0.1])
    await shot('line')
    await which('a tap on another one selects that one', 'high', [0.06, 0.15])
    await which('a tap on empty paper clears the selection', 'nothing', [0.3, 0.17])
    await which('where two lie on top of each other: the uppermost', 'high', [0.06, 0.1])
    await tap([0.3, 0.17])
    await which('a line on a filled area', 'onArea', [0.225, 0.1])
    await tap([0.3, 0.17])
    await which('missed by a hair: the line, not the area below', 'onArea', [0.225, 0.1], 0, 8)
    await tap([0.3, 0.17])
    await which('the filled area', 'area', [0.225, 0.07])
    await tap([0.3, 0.17])
    await which('a figure, by its side', 'figure', [0.36, 0.1], 28, 10)
    await shot('figure')
    await tap([0.3, 0.17])

    // ── The same at every zoom ──
    const zoom = async (steps) => {
      const spot = await place([0.08, 0.1])
      await page.mouse.move(spot.x, spot.y)
      await page.keyboard.down('Control')
      for (let i = 0; i < Math.abs(steps); i += 1) { await page.mouse.wheel(0, steps > 0 ? -120 : 120); await sleep(60) }
      await page.keyboard.up('Control'); await sleep(700)
      return Math.round((await sheet()).w)
    }
    for (const [label, steps] of [['as opened', 0], ['closer', 5], ['farther', -9]]) {
      const wide = steps ? await zoom(steps) : Math.round((await sheet()).w)
      const half = 3 * wide / W
      const beside = `${label} (page ${wide} px wide)`
      await which(`${beside}: 5 px beside the line selects it`, 'low', [0.08, 0.1], 0, half + 5)
      // Beside the bar of the selection, and still in the window when the page is large.
      await tap([wide > 2000 ? 0.18 : 0.3, 0.17])
      await which(`${beside}: 20 px beside it does not`, 'nothing', [0.08, 0.1], 0, half + 20)
    }
    await page.keyboard.press('Control+0'); await sleep(700)
    await bringUp()

    // ── What is done to it ──
    const start = stored()
    const [LOW, ...REST] = Object.keys(start)
    await tap([0.08, 0.1])
    await tap([0.12, 0.1])
    ok('a tap inside the selection keeps it', await selected() === 'low', await selected())
    const wide = (await sheet()).w
    await tap([0.1, 0.1], 0, 0, [wide * 0.05, 0])
    ok('it can be dragged, and only it moves', await onDisk({ ...start, [LOW]: `${Math.round(0.09 * W)},${start[LOW].split(',')[1]}` }), JSON.stringify(stored()))
    await press('Control+z')
    ok('one undo puts it back', await onDisk(start), JSON.stringify(stored()))
    await tap([0.3, 0.17]); await tap([0.08, 0.1])
    await page.locator('.lw-draw-toolbar .lw-colors button').nth(3).click(); await sleep(300)
    let coloured = stored()
    for (let i = 0; i < 48 && Object.keys(coloured)[0] === LOW; i += 1) { await sleep(250); coloured = stored() }
    ok('a colour paints only it', Object.keys(coloured)[0] !== LOW && JSON.stringify(Object.entries(coloured).slice(1)) === JSON.stringify(Object.entries(start).slice(1)), JSON.stringify(coloured))
    await press('Control+z')
    await tap([0.3, 0.17]); await tap([0.08, 0.1])
    await page.locator('.lw-selection-actions button[aria-label="Löschen"]').click(); await sleep(300)
    ok('deleted: only it is gone', await onDisk(Object.fromEntries(REST.map((key) => [key.replace(/^\d+/u, (n) => String(n - 1)), start[key]]))), JSON.stringify(stored()))
    await press('Control+z')
    ok('and one undo brings it back', await onDisk(start), JSON.stringify(stored()))

    // ── What is no ink ──
    await tap([0.3, 0.17])
    const box = await page.locator('[data-note-text-field="kasten"]').first().boundingBox()
    const s = await sheet()
    await tap([(box.x + 20 - s.x) / s.w, (box.y + box.height / 2 - s.y) / s.h])
    ok('a tap on a text box still opens it, no ink is selected', await page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field'))) && await selected() === 'nothing', `${await page.evaluate(() => document.activeElement?.className)}, ${await selected()}`)
    await sleep(1500)
    ok('and the ink is as it was', JSON.stringify(stored()) === JSON.stringify(start), JSON.stringify(stored()))
  } catch (error) {
    ok('the check ran to its end', false, error?.stack ?? error)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

await run({ name: 'light', theme: 'light', width: 1440, pointer: 'mouse' })
await run({ name: '1024', theme: 'dark', width: 1024, pointer: 'pen' })
await run({ name: 'finger', theme: 'light', width: 1024, pointer: 'touch' })
console.log(failed() ? `lasso-tap-electron: ${failed()} failed` : 'lasso-tap-electron: ok')
process.exit(failed() ? 1 : 0)
