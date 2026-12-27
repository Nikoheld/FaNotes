// Real Electron: existing handwriting stays put on screen while the sheet grows downward under a writing pen,
// the pen keeps up on a large note, and the page raises no ResizeObserver loop errors (Chromium's "ResizeObserver
// loop completed with undelivered notifications", which the diagnostics used to count as crashes).
//
// Old bug reports (2026.8 - 2026.11): "the handwriting jumps / moves up while I write or when the canvas grows or
// scrolls" and "it laggs while writing". The logic checks (check-bug-grow-down, check-midstroke-grow, ...) cover the
// maths and check-ink-stable covers the headless web build; this is the same thing in the desktop app itself.
//
// A magenta marker stroke is written on the page; its place on the SCREEN (screenshot pixels) is measured before,
// in the middle of and after a long pen stroke that runs past the bottom edge and makes the sheet grow, and
// again after the sheet settled. It may not move by more than a pixel. Pen latency: while a 700-sample stroke is
// written on a page with ~30,000 existing points, the frame gaps and long tasks are measured against a budget.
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
if (skipReason) {
  console.log(`ink grow electron: skipped (${skipReason})`)
  process.exit(77)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('ink grow electron: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const pass = (name, detail = '') => reporter.ok(name, true, detail)
const fail = (name, detail = '') => reporter.ok(name, false, detail)

const at = '2026-11-01T00:00:00.000Z'
// Generous: CI runners are slow software renderers. The numbers are printed so a regression shows up in the log.
const MAX_FRAME_GAP_P95_MS = Number(process.env.FANOTES_GROW_FRAME_P95_MS || 120)
const MAX_LONG_TASK_MS = Number(process.env.FANOTES_GROW_LONG_TASK_MS || 700)

const marker = (y) => ({ color: '#ff00ff', baseWidth: 8, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_, k) => ({ x: 0.1 + k * 0.01, y, t: k * 8, pressure: 0.5 })) })
const filler = (lines) => {
  const strokes = []
  for (let line = 0; line < lines; line += 1) {
    for (let word = 0; word < 6; word += 1) {
      const x0 = 0.06 + word * 0.15
      const y0 = 0.02 + line * 0.0085
      strokes.push({ color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', points: Array.from({ length: 24 }, (_, k) => ({ x: x0 + (k / 24) * 0.11, y: y0 + Math.sin(k / 2.2 + line) * 0.002, t: k * 8, pressure: 0.5 })) })
    }
  }
  return strokes
}
const famd = (title, strokes, height) => serializeFamd(`# ${title}\n\n`, {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title, paperStyle: 'grid', sourceWidth: 900, sourceHeight: height, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid',
  textFields: [],
})

const profile = createProfile('ink-grow-electron-')
fs.writeFileSync(path.join(profile.vault, 'Wachsen.famd'), famd('Wachsen', [marker(0.8)], 1273))
fs.writeFileSync(path.join(profile.vault, 'Gross.famd'), famd('Gross', filler(120), 2400))
fs.writeFileSync(path.join(profile.vault, 'Text.md'), `# Text\n\n${'Ein Absatz mit etwas Text, der umbricht und die Zeile füllt. '.repeat(30)}\n\n- [ ] Aufgabe\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`)
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  // Counts the errors the app's own handler would have recorded.
  await page.evaluate(() => {
    window.__roErrors = 0
    window.__otherErrors = []
    window.addEventListener('error', (event) => {
      if (/ResizeObserver loop/u.test(event.message)) window.__roErrors += 1
      else window.__otherErrors.push(String(event.message).slice(0, 120))
    })
  })
  const cdp = await page.context().newCDPSession(page)
  const pen = async (points, { perFrame = 2, frameMs = 16, onMove } = {}) => {
    const [first, ...rest] = points
    const base = { button: 'left', pointerType: 'pen', force: 0.5, tiltX: 10, tiltY: -5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: first.x, y: first.y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: first.x, y: first.y, buttons: 1, clickCount: 1, ...base })
    for (let index = 0; index < rest.length; index += 1) {
      void cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rest[index].x, y: rest[index].y, buttons: 1, ...base })
      if ((index + 1) % perFrame === 0) { await sleep(frameMs); await onMove?.(index) }
    }
    const last = points.at(-1)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, buttons: 0, clickCount: 1, ...base })
  }
  const open = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction((title) => document.querySelector('.paper-view .unified-paper canvas') && document.body.textContent.includes(title), name, { timeout: 60_000 })
    await sleep(2500)
    // Pen mode (Ctrl+D): the sheet takes ink instead of text.
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
  }
  const geometry = () => page.evaluate(() => {
    const view = document.querySelector('.paper-view')
    const box = view.getBoundingClientRect()
    const paper = document.querySelector('.unified-paper').getBoundingClientRect()
    return { view: { left: box.left, top: box.top, right: box.right, bottom: box.bottom }, paper: { left: paper.left, top: paper.top, right: paper.right, bottom: paper.bottom, width: paper.width, height: paper.height }, scrollTop: view.scrollTop, scrollHeight: view.scrollHeight }
  })
  // Where the magenta marker is, read from the committed canvas in one task (so a scrolling pane cannot skew it):
  // its box in CSS px from the sheet's top left corner, and on screen.
  const markerNow = () => page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const context = canvas.getContext('2d', { willReadFrequently: true })
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data
    let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity; let pixels = 0
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const i = (y * canvas.width + x) * 4
        if (data[i + 3] > 200 && data[i] > 200 && data[i + 1] < 90 && data[i + 2] > 200) { pixels += 1; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y) }
      }
    }
    if (pixels < 20) return null
    const kx = rect.width / canvas.width
    const ky = rect.height / canvas.height
    return { sheetLeft: left * kx, sheetTop: top * ky, screenTop: rect.top + top * ky, screenLeft: rect.left + left * kx, canvas: [canvas.width, canvas.height], css: [Math.round(rect.width), Math.round(rect.height)], scrollTop: document.querySelector('.paper-view').scrollTop }
  })

  // ---- Part 1: the marker stays where it is while the sheet grows under a pen at the bottom edge.
  await open('Wachsen')
  const before0 = await geometry()
  // Put the lower part of the sheet in view the way a user does: with the mouse wheel.
  await page.mouse.move(before0.view.left + 400, before0.view.top + 300)
  for (let step = 0; step < 40 && (await geometry()).paper.bottom > before0.view.bottom - 120; step += 1) { await page.mouse.wheel(0, 120); await sleep(60) }
  await sleep(1000)
  const before = await geometry()
  const start = await markerNow()
  if (!start) fail('Part 1: the marker stroke is visible before writing', JSON.stringify(before))
  else {
    pass('Part 1: the marker stroke is visible before writing')
    const edge = before.paper.bottom
    const x0 = before.paper.left + before.paper.width * 0.15
    // Write along the bottom edge, then keep going below it (the sheet has to grow, several times).
    const points = []
    for (let step = 0; step <= 360; step += 1) {
      points.push({ x: x0 + step * 2.4, y: edge - 24 + Math.sin(step / 6) * 10 + step * 0.35 })
    }
    const seen = []
    await pen(points, { perFrame: 3, frameMs: 16, onMove: async (index) => { if (index % 45 === 44) seen.push({ index, marker: await markerNow(), geometry: await geometry() }) } })
    await sleep(1500)
    const after = await geometry()
    const end = await markerNow()
    if (process.env.INK_GROW_VERBOSE === '1') { console.log('start', JSON.stringify({ start, before })); for (const item of seen) console.log('seen', JSON.stringify(item)); console.log('end', JSON.stringify({ end, after })) }
    const grew = after.paper.height > before.paper.height + 20 || after.scrollHeight > before.scrollHeight + 20
    if (!grew) fail('Part 1: the sheet grew downward while writing at the bottom edge', `${Math.round(before.paper.height)} -> ${Math.round(after.paper.height)}, scroll ${before.scrollHeight} -> ${after.scrollHeight}`)
    else pass(`Part 1: the sheet grew downward (${Math.round(before.paper.height)} -> ${Math.round(after.paper.height)} px, scroll height ${before.scrollHeight} -> ${after.scrollHeight})`)
    // Existing ink keeps its place on the sheet: its distance from the sheet's top left corner does not change.
    const drift = (marker) => (marker ? Math.max(Math.abs(marker.sheetLeft - start.sheetLeft), Math.abs(marker.sheetTop - start.sheetTop)) : Infinity)
    const samples = seen.map((item) => item.marker).filter(Boolean)
    const worst = Math.max(0, ...samples.map(drift))
    if (!end) fail('Part 1: the marker is still on the sheet after it grew')
    else if (drift(end) > 1.5) fail('Part 1: existing ink moved on the sheet after it grew', `drift ${drift(end).toFixed(1)} px`)
    else pass('Part 1: existing ink kept its place on the sheet after it grew')
    if (worst > 2.5) fail('Part 1: existing ink jumped during the stroke', `worst drift ${worst.toFixed(1)} px over ${samples.length} samples`)
    else pass(`Part 1: existing ink stayed on the sheet during the stroke (worst drift ${worst.toFixed(1)} px, ${samples.length} samples)`)
    // And on screen: unless the pane itself scrolled, the ink may not move.
    const screenMove = (marker) => Math.max(Math.abs(marker.screenTop - start.screenTop), Math.abs(marker.screenLeft - start.screenLeft))
    const still = [...seen.map((item) => item.marker), end].filter((marker) => marker && Math.abs(marker.scrollTop - start.scrollTop) < 1)
    const worstScreen = Math.max(0, ...still.map(screenMove))
    if (worstScreen > 2.5) fail('Part 1: existing ink moved on screen while the pane did not scroll', `${worstScreen.toFixed(1)} px`)
    else pass(`Part 1: existing ink did not move on screen while the pane stood still (${still.length} samples)`)
  }

  // ---- Part 2: pen latency on a large page.
  await open('Gross')
  await page.evaluate(() => {
    window.__gaps = []
    window.__long = []
    let last = performance.now()
    const tick = (now) => { window.__gaps.push(now - last); last = now; if (!window.__stopGaps) requestAnimationFrame(tick) }
    window.__stopGaps = false
    requestAnimationFrame(tick)
    try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__long.push(entry.duration) }).observe({ entryTypes: ['longtask'] }) } catch { /* not supported */ }
  })
  const view = await geometry()
  const line = []
  const x0 = view.view.left + 120
  const y0 = view.view.top + 260
  for (let step = 0; step < 700; step += 1) line.push({ x: x0 + step * 1.5, y: y0 + Math.sin(step / 9) * 40 })
  await page.evaluate(() => { window.__gaps.length = 0; window.__long.length = 0 })
  if (process.env.INK_GROW_PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start') }
  await pen(line, { perFrame: 2, frameMs: 8 })
  await sleep(600)
  if (process.env.INK_GROW_PROFILE) {
    const { profile } = await cdp.send('Profiler.stop')
    const self = new Map(); const byId = new Map(profile.nodes.map((node) => [node.id, node]))
    profile.samples.forEach((id, index) => { const node = byId.get(id); const key = `${node.callFrame.functionName || '(anon)'} ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber}`; self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[index] ?? 0) / 1000) })
    console.log('PROFILE', [...self].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([key, ms]) => `${ms.toFixed(0)}ms ${key}`).join('\n  '))
  }
  const timing = await page.evaluate(() => { window.__stopGaps = true; return { gaps: window.__gaps.slice(), long: window.__long.slice() } })
  const sorted = timing.gaps.slice().sort((a, b) => a - b)
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  const longest = Math.max(0, ...timing.long)
  console.log(`pen on a large page: ${sorted.length} frames, median gap ${sorted[Math.floor(sorted.length / 2)]?.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${sorted.at(-1)?.toFixed(1)} ms, long tasks ${timing.long.length} (longest ${longest.toFixed(0)} ms)`)
  if (p95 > MAX_FRAME_GAP_P95_MS) fail('Part 2: the pen keeps up on a large page', `p95 frame gap ${p95.toFixed(1)} ms > ${MAX_FRAME_GAP_P95_MS} ms`)
  else pass(`Part 2: pen frame gap p95 ${p95.toFixed(1)} ms on a large page`)
  if (longest > MAX_LONG_TASK_MS) fail('Part 2: no long task while writing', `${longest.toFixed(0)} ms > ${MAX_LONG_TASK_MS} ms`)
  else pass(`Part 2: longest task while writing ${longest.toFixed(0)} ms`)

  // ---- Part 3: no ResizeObserver loop errors through all of that, a window resize and a note switch.
  // The viewport, in steps from wide to narrow and back (toolbars re-fit, the split and the sheet re-measure).
  const resizeTo = async (width, height) => { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false }); await sleep(250) }
  for (const name of ['Text', 'Wachsen', 'Gross']) {
    await open(name)
    for (const width of [1300, 1100, 900, 760, 640, 900, 1200, 1440]) await resizeTo(width, 900)
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  const errors = await page.evaluate(() => ({ ro: window.__roErrors, other: window.__otherErrors }))
  if (errors.ro > 0) fail('Part 3: no ResizeObserver loop error', `${errors.ro} error event(s)`)
  else pass('Part 3: no ResizeObserver loop error while opening, writing, growing, resizing and switching notes')
  if (errors.other.length) fail('Part 3: no other uncaught error', errors.other.join(' | '))
  else pass('Part 3: no other uncaught error')
} catch (error) {
  fail('check ran to the end', String(error?.stack ?? error).slice(0, 800))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`ink grow electron: ${reporter.count() - reporter.failed()}/${reporter.count()} checks passed`)
process.exit(reporter.failed() === 0 ? 0 : 1)
