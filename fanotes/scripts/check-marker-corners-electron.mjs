// Real Electron: corners of a recognized rectangle drawn with the Marker or the Textmarker.
//   - Every corner is a clean square (mitred) corner: the outer corner box is filled, as a broad nib leaves it,
//     not a round blob, and the corner where the figure starts and ends has no notch.
//   - No corner is darker than the edges (no double paint where the legs meet).
//   - All four corners of one figure look the same.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   MARKER_CORNERS_SHOTS=<dir> saves a screenshot.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`marker corners electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('marker corners electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
setTimeout(() => { console.error('marker corners electron: timed out'); process.exit(1) }, 300_000).unref()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.MARKER_CORNERS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

// The figures exactly as shape recognition stores them.
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { snapStrokeToShape } = await server.ssrLoadModule('/src/lib/shapeSnap.ts')
await server.close()
const SW = 900
const SH = 1273
let seed = 7
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
const rough = (corners) => {
  const points = []
  corners.forEach((a, side) => {
    const b = corners[(side + 1) % corners.length]
    for (let k = 0; k < 20; k += 1) { const t = k / 20; points.push({ x: a[0] + (b[0] - a[0]) * t + (rand() - 0.5) * 4, y: a[1] + (b[1] - a[1]) * t + (rand() - 0.5) * 4 }) }
  })
  points.push({ x: corners[0][0] + 2, y: corners[0][1] + 1 })
  return points.map((p, i) => ({ x: p.x / SW, y: p.y / SH, t: i * 16, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }))
}
const figures = [
  { label: 'Marker', rgb: [37, 99, 235], style: { purpose: 'art', brush: 'marker', baseWidth: 16, color: '#2563eb', colorEffect: 'solid', opacity: 1 }, corners: [[120, 220], [380, 220], [380, 400], [120, 400]] },
  { label: 'Textmarker', rgb: [225, 29, 72], style: { purpose: 'art', brush: 'highlighter', baseWidth: 20, color: '#e11d48', colorEffect: 'solid', opacity: 1 }, corners: [[480, 220], [740, 220], [740, 400], [480, 400]] },
]
const strokes = figures.map((figure) => {
  const base = { ...figure.style, pressureEnabled: false, points: rough(figure.corners) }
  const snapped = snapStrokeToShape(base, SW, SH, 50)
  check(`${figure.label}: the rough rectangle is recognized`, snapped?.kind === 'rectangle', snapped?.kind ?? 'none')
  return snapped ? { ...base, ...snapped.stroke } : base
})

const at = '2026-12-10T00:00:00.000Z'
const profile = createProfile('marker-corners-electron-', { theme: 'light' })
fs.writeFileSync(path.join(profile.vault, 'Ecken.famd'), serializeFamd('# Ecken\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Ecken', paperStyle: 'plain', sourceWidth: SW, sourceHeight: SH, createdAt: at, updatedAt: at, strokes },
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
  await page.locator('.file-tree__row', { hasText: 'Ecken' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .lw-tablet-canvas-committed'), null, { timeout: 60_000 })
  await sleep(3000)
  if (shots) await page.screenshot({ path: path.join(shots, 'marker-corners.png') })
  for (const figure of figures) {
    // Bounding box of the figure's colour on the committed canvas, then each outer corner box.
    const result = await page.evaluate((rgb) => {
      const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
      const { width, height } = canvas
      const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data
      const mine = (i) => data[i + 3] > 24 && Math.abs(data[i] - rgb[0]) < 40 && Math.abs(data[i + 1] - rgb[1]) < 40 && Math.abs(data[i + 2] - rgb[2]) < 40
      let x0 = width; let y0 = height; let x1 = -1; let y1 = -1
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (!mine((y * width + x) * 4)) continue
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
      if (x1 < 0) return null
      const alpha = (x, y) => data[(y * width + x) * 4 + 3]
      // Line width: covered rows through the middle of the top edge.
      const mid = Math.round((x0 + x1) / 2)
      let line = 0
      while (y0 + line < y1 && alpha(mid, y0 + line) > 24) line += 1
      const edgeAlpha = alpha(mid, y0 + Math.floor(line / 2))
      const side = Math.max(2, Math.floor(line * 0.45))
      const corners = [[x0, y0, 1, 1], [x1, y0, -1, 1], [x1, y1, -1, -1], [x0, y1, 1, -1]].map(([cx, cy, dx, dy]) => {
        let covered = 0
        let darkest = 0
        for (let j = 0; j < side; j += 1) {
          for (let i = 0; i < side; i += 1) {
            const a = alpha(cx + dx * i, cy + dy * j)
            if (a > 24) covered += 1
            darkest = Math.max(darkest, a)
          }
        }
        return { fill: covered / (side * side), darkest }
      })
      return { box: [x0, y0, x1, y1], line, edgeAlpha, corners }
    }, figure.rgb)
    check(`${figure.label}: the figure is painted`, result != null && result.line > 4, JSON.stringify(result))
    if (!result) continue
    const fills = result.corners.map((corner) => corner.fill)
    check(`${figure.label}: every corner is square and clean (no round blob, no notch)`, fills.every((fill) => fill >= 0.97), fills.map((fill) => fill.toFixed(3)).join(' '))
    check(`${figure.label}: all four corners look the same`, Math.max(...fills) - Math.min(...fills) <= 0.02, fills.map((fill) => fill.toFixed(3)).join(' '))
    const darkest = Math.max(...result.corners.map((corner) => corner.darkest))
    check(`${figure.label}: no corner is darker than the edges`, darkest <= result.edgeAlpha + 3, `corner ${darkest} edge ${result.edgeAlpha}`)
  }
  await quit(app, page)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`marker corners electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
