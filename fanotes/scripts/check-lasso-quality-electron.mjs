// Real Electron: stretching handwriting with the lasso keeps it sharp.
//   A handwriting selection is stretched 2.5x along one axis with the east grip of the 8-handle box (Shift held), once on a
//   heavy page (the cached-bitmap drag proxy of #1742) and once on a light page (live vector repaint).
//   1. After the commit the saved points are the exact linear map of the old ones (full precision, one axis only),
//      with the same count, pressure, timing and pen width (a stretch never makes strokes fat or thin).
//   2. After the commit the page looks like strokes drawn directly at that geometry (edge sharpness vs a reference note).
//   3. The frame in the middle of the gesture (pointer held) is not heavily blurred (edge sharpness vs the reference).
//   4. The stretch gesture produces no long task over 50 ms (the #1742 budget).
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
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
if (skipReason) { console.log(`lasso quality: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('lasso quality: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const FACTOR = 2.5
const BASE_WIDTH = 2.5
// Cursive-like handwriting: loops along a baseline, pressure varies, timing is irregular.
const handwriting = (count, pointsPerStroke) => Array.from({ length: count }, (_, n) => {
  const x0 = 0.05 + (n % 5) * 0.03
  const y0 = 0.3 + Math.floor(n / 5) * 0.03
  return {
    color: '#112233',
    baseWidth: BASE_WIDTH,
    pressureEnabled: true,
    brush: 'fineliner',
    purpose: 'handwriting',
    points: Array.from({ length: pointsPerStroke }, (_, k) => ({
      x: x0 + k * 0.0006 + 0.011 * Math.sin(k / 3.1 + n),
      y: y0 + 0.011 * Math.cos(k / 3.1 + n) + 0.004 * Math.sin(k / 9),
      t: k * 7 + (k % 3),
      pressure: 0.25 + 0.5 * ((k * 7 + n) % 11) / 11,
    })),
  }
})
const write = (profile, name, strokes, size = { sourceWidth: 900, sourceHeight: 1273 }) => {
  const file = path.join(profile.vault, `${name}.famd`)
  fs.writeFileSync(file, serializeFamd(`# ${name}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'blank', sourceWidth: size.sourceWidth, sourceHeight: size.sourceHeight, createdAt: at, updatedAt: at, strokes },
    paperStyle: 'blank',
    textFields: [],
  }))
  return file
}
const profile = createProfile('lasso-quality-')
// 40 x 70 = 2800 points: above the proxy threshold of 1500. 8 x 50 = 400 points: the live vector path.
const heavy = handwriting(40, 70)
const light = handwriting(8, 50)
const files = { Schwer: write(profile, 'Schwer', heavy), Leicht: write(profile, 'Leicht', light) }
const shots = process.env.LASSO_SHOTS || profile.temporary
const tag = process.env.LASSO_TAG ? `${process.env.LASSO_TAG}-` : ''
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const mouse = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', pointerType: 'pen', force: 0.5, ...extra })
  const steps = (from, to, count) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const box = () => page.evaluate(() => { const e = document.querySelector('.lw-selection-rect.is-editable'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const gripCenter = (handle) => page.evaluate((h) => { const r = document.querySelector(`.lw-selection-scale.is-${h}`)?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null }, handle)
  // Edge sharpness: gradient energy per unit of ink. A blurred copy keeps the ink but loses gradient energy.
  const sharpness = async (png) => page.evaluate(async (base64) => {
    const image = new Image()
    image.src = `data:image/png;base64,${base64}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(image, 0, 0)
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    const gray = new Float32Array(width * height)
    for (let i = 0; i < gray.length; i += 1) gray[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3
    let energy = 0
    let ink = 0
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const at = y * width + x
        const gx = gray[at + 1] - gray[at - 1]
        const gy = gray[at + width] - gray[at - width]
        energy += gx * gx + gy * gy
        ink += Math.max(0, 255 - gray[at])
      }
    }
    return { score: ink > 0 ? energy / ink : 0, ink }
  }, png.toString('base64'))
  const hideChrome = () => page.addStyleTag({ content: '.lw-selection-rect, .lw-selection-rect * { opacity: 0 !important; }' })

  const open = async (name, draw) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    if (draw) {
      await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
      await sleep(300)
      await page.keyboard.press('Control+a')
      await sleep(600)
    }
  }
  const saved = async (file, changed) => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const list = parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.strokes ?? []
      if (!changed || changed(list)) return list
      await sleep(500)
    }
    return parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.strokes ?? []
  }

  const stretch = async (label, name, original) => {
    await open(name, true)
    await hideChrome()
    const first = await box()
    check(`${label}: the lasso selects the handwriting`, Boolean(first), JSON.stringify(first))
    if (!first) return null
    const grip = await gripCenter('e')
    // The ink is the box minus its 10 px padding (a resize works on the ink itself, the box only shows it).
    const padPx = 10 / 900 * await page.evaluate(() => document.querySelector('.lw-page-overlay').getBoundingClientRect().width)
    const target = { x: grip.x + (first.w - 2 * padPx) * (FACTOR - 1), y: grip.y }
    // Shift (CDP modifier 8) is held: the free stretch along one axis; without it the grip scales evenly.
    const shift = { modifiers: 8 }
    await mouse('mouseMoved', grip, shift)
    await mouse('mousePressed', grip, { buttons: 1, clickCount: 1, ...shift })
    await page.evaluate(() => {
      const state = window.__lassoPerf = { long: [] }
      state.observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) state.long.push(entry.duration) })
      state.observer.observe({ entryTypes: ['longtask'] })
    })
    for (const point of steps(grip, target, 45).slice(1)) { await mouse('mouseMoved', point, { buttons: 1, ...shift }); await sleep(16) }
    // The pointer stays down: this is the frame the user looks at while stretching.
    await sleep(900)
    const grown = await box()
    const left = Math.max(0, Math.round(grown.x))
    const top = Math.max(0, Math.round(grown.y))
    const clip = { x: left, y: top, width: Math.round(grown.x + grown.w) - left, height: Math.round(grown.y + grown.h) - top }
    const mid = await page.screenshot({ clip })
    fs.writeFileSync(path.join(shots, `${tag}${label}-mid-gesture.png`), mid)
    const long = await page.evaluate(() => { const state = window.__lassoPerf; state.observer.disconnect(); return state.long })
    // The screenshot can make the browser replay a stale hover position; the pointer is put back where it was.
    await mouse('mouseMoved', target, { buttons: 1, ...shift })
    await mouse('mouseReleased', target, { buttons: 0, clickCount: 1, ...shift })
    await sleep(1200)
    const after = await page.screenshot({ clip })
    fs.writeFileSync(path.join(shots, `${tag}${label}-after-commit.png`), after)
    check(`${label}: the ink grew ${FACTOR}x (the box with its padding a bit less)`, Math.abs(grown.w / first.w - (FACTOR * (first.w - 2 * padPx) + 2 * padPx) / first.w) < 0.05, `${(grown.w / first.w).toFixed(3)}`)
    check(`${label}: no long task over 50 ms while stretching (one stray task up to 100 ms is machine noise)`, long.filter((ms) => ms > 50).length <= 1 && Math.max(0, ...long) <= 100, JSON.stringify(long.map(Math.round)))

    // 1. Point precision: the saved ink is the exact linear map along x, nothing else changed.
    const list = await saved(files[name], (strokes) => Math.abs(strokes[0].points.at(-1).x - original[0].points.at(-1).x) > 1e-4)
    const oldX = original.flatMap((stroke) => stroke.points.map((point) => point.x))
    const newX = list.flatMap((stroke) => stroke.points.map((point) => point.x))
    check(`${label}: no point lost, no stroke merged or simplified`, list.length === original.length && list.every((stroke, n) => stroke.points.length === original[n].points.length))
    const n = oldX.length
    const meanOld = oldX.reduce((a, b) => a + b, 0) / n
    const meanNew = newX.reduce((a, b) => a + b, 0) / n
    let cov = 0
    let variance = 0
    oldX.forEach((x, i) => { cov += (x - meanOld) * (newX[i] - meanNew); variance += (x - meanOld) ** 2 })
    const slope = cov / variance
    const intercept = meanNew - slope * meanOld
    const residual = Math.max(...oldX.map((x, i) => Math.abs(slope * x + intercept - newX[i])))
    // The app maps the stored x of this synthetic note onto its page width once on load, so the factor is
    // measured on what the box showed: the ink span before (box minus its 10 px padding) against the span saved.
    const sheetWidth = await page.evaluate(() => document.querySelector('.lw-page-overlay').getBoundingClientRect().width)
    const spanBefore = first.w / sheetWidth - 2 * 10 / 900
    const spanAfter = Math.max(...newX) - Math.min(...newX)
    check(`${label}: x stretched by ${FACTOR}`, Math.abs(spanAfter / spanBefore - FACTOR) < 0.02, `span ratio ${(spanAfter / spanBefore).toFixed(4)}`)
    check(`${label}: x is an exact linear map (full precision, no rounding)`, residual < 2e-6, `residual ${residual.toExponential(2)}`)
    let yDrift = 0
    let attributes = true
    list.forEach((stroke, i) => {
      if (stroke.baseWidth !== original[i].baseWidth || stroke.color !== original[i].color || stroke.brush !== original[i].brush) attributes = false
      stroke.points.forEach((point, k) => {
        const old = original[i].points[k]
        yDrift = Math.max(yDrift, Math.abs(point.y - old.y))
        if (point.pressure !== old.pressure || point.t !== old.t) attributes = false
      })
    })
    check(`${label}: y is untouched by a one-axis stretch`, yDrift < 1e-9, `drift ${yDrift.toExponential(2)}`)
    check(`${label}: pen width, pressure, timing and colour are kept (the stretch makes strokes neither fat nor thin)`, attributes)
    const ink = parseFamd(fs.readFileSync(files[name], 'utf8')).payload.ink
    return { clip, mid, after, slope, intercept, size: { sourceWidth: ink.sourceWidth, sourceHeight: ink.sourceHeight } }
  }

  const heavyRun = await stretch('heavy', 'Schwer', heavy)
  const lightRun = await stretch('light', 'Leicht', light)

  // The reference: the same handwriting drawn directly at the stretched geometry.
  const reference = async (label, name, original, run) => {
    if (!run) return
    const drawn = original.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: run.slope * point.x + run.intercept })) }))
    // Stored the way the app saved the stretched note (its own page size), so a fresh load maps it once.
    write(profile, `Ref-${name}`, drawn, run.size)
    await sleep(1500)
    await open(`Ref-${name}`, false)
    await sleep(1500)
    const ref = await page.screenshot({ clip: run.clip })
    fs.writeFileSync(path.join(shots, `${tag}${label}-reference-drawn-directly.png`), ref)
    const [sharpRef, sharpMid, sharpAfter] = [await sharpness(ref), await sharpness(run.mid), await sharpness(run.after)]
    const afterRatio = sharpAfter.score / sharpRef.score
    const midRatio = sharpMid.score / sharpRef.score
    console.log(`  ${label}: sharpness reference=${sharpRef.score.toFixed(1)} after=${sharpAfter.score.toFixed(1)} (${afterRatio.toFixed(2)}) mid-gesture=${sharpMid.score.toFixed(1)} (${midRatio.toFixed(2)}); ink ref=${Math.round(sharpRef.ink)} after=${Math.round(sharpAfter.ink)} mid=${Math.round(sharpMid.ink)}`)
    check(`${label}: after the commit the stretched ink is as sharp as ink drawn directly at that geometry`, afterRatio >= 0.9, afterRatio.toFixed(3))
    check(`${label}: the frame in the middle of the gesture is not blurred (edge sharpness vs the committed result)`, midRatio >= 0.8, midRatio.toFixed(3))
    check(`${label}: the stretched ink carries the same amount of ink as the reference (widths kept)`, Math.abs(sharpAfter.ink / sharpRef.ink - 1) < 0.08, (sharpAfter.ink / sharpRef.ink).toFixed(3))
  }
  await reference('heavy', 'Schwer', heavy, heavyRun)
  await reference('light', 'Leicht', light, lightRun)
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`lasso quality: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
