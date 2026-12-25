// Marker seams and hairline pen widths, without the app shell.
//   - Same-colour marker strokes that overlap paint one even surface on a real canvas (Chromium): the
//     committed paint, with and without "Farben nicht mischen". No darker or lighter line in or beside the overlap.
//   - A pen width below 1 survives settings, saved ink, the width steps and the vector export plan.
// Needs playwright-core and Chromium for the canvas part (skipped without); the rest is pure.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const server = await createServer({
  root,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { host: '127.0.0.1', port: Number(process.env.PEN_MARKER_PORT) || 5352, strictPort: false, hmr: false },
  plugins: [noFileWatcher()],
})
// A stuck browser must never hold a CI job: give the whole script a deadline.
const deadline = setTimeout(() => { console.error('pen marker: timed out'); process.exit(1) }, 150_000)
deadline.unref()
await server.listen()
let passed = 0
const test = async (name, run) => {
  try { await run(); passed += 1 } catch (error) { console.error(`FAIL ${name}`); throw error }
}

try {
  const { stepPenWidth, PEN_WIDTH_MIN } = await server.ssrLoadModule('/src/lib/penShortcuts.ts')
  const penScale = await server.ssrLoadModule('/src/lib/penWidthScale.ts')
  const { readSavedInkStrokes } = await server.ssrLoadModule('/src/lib/inkDocument.ts')
  const { inkStrokeBitmapWidth, inkBrushPlan, markerKnockoutFraction } = await server.ssrLoadModule('/src/lib/inkStrokePaint.ts')
  const { sanitizeSettings } = require('../electron/settings-sanitize.cjs')

  await test('width steps: tenths below the shown 2, halves above, never under the shown 1', () => {
    const { penWidthShown } = penScale
    assert.equal(PEN_WIDTH_MIN, 0.1)
    assert.equal(stepPenWidth(1, -1), 0.91)
    assert.equal(stepPenWidth(0.91, 1), 1)
    assert.equal(stepPenWidth(0.1, -1), 0.1)
    assert.equal(penWidthShown(stepPenWidth(0.19, -1)), 1)
    assert.equal(stepPenWidth(1, 1), 1.5)
    assert.equal(stepPenWidth(18, 1), 18)
  })

  await test('a saved 0.3 stroke is read back as 0.3', () => {
    const [stroke] = readSavedInkStrokes([{ baseWidth: 0.3, color: '#202333', points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }] }], '#000000')
    assert.equal(stroke.baseWidth, 0.3)
    const [thin] = readSavedInkStrokes([{ baseWidth: 0.1, color: '#202333', points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }] }], '#000000')
    assert.equal(thin.baseWidth, 0.1)
  })

  await test('the pen width setting keeps 0.3', () => {
    const next = sanitizeSettings({ penWidth: 0.3 }, { penWidth: 3.5 }, { penWidth: 3.5 })
    assert.equal(next.penWidth, 0.3)
  })

  await test('a pen under one pixel is not widened to one pixel', () => {
    assert.equal(inkStrokeBitmapWidth({ baseWidth: 0.3 }, 0.5, 1), 0.3)
    assert.equal(inkStrokeBitmapWidth({ baseWidth: 0.3 }, 0.5, 0.5), 0.3)
    assert.equal(inkStrokeBitmapWidth({ baseWidth: 3.5 }, 0.5, 0.1), 1)
    assert.equal(inkStrokeBitmapWidth({ baseWidth: 3.5 }, 0.5, 2), 7)
  })

  await test('the marker is one opaque pass, so same-colour strokes cannot double up', () => {
    const plan = inkBrushPlan({ purpose: 'art', brush: 'marker', opacity: 1 })
    assert.deepEqual(plan.passes.map((pass) => pass.alpha), [1])
  })

  await test('keep-colour knock-out: solid cuts all, an opaque rim needs none, a see-through rim a part', () => {
    assert.equal(markerKnockoutFraction(1, 1), 1)
    assert.equal(markerKnockoutFraction(0, 1), 0)
    assert.equal(markerKnockoutFraction(128, 1), 0)
    const part = markerKnockoutFraction(128, 0.34)
    assert.ok(part > 0.2 && part < 0.6, String(part))
  })

  let chromium = null
  try {
    const loaded = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
    chromium = loaded.chromium ?? loaded.default.chromium
  } catch { /* no playwright */ }
  const executablePath = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((candidate) => existsSync(candidate))
  if (!chromium || (!executablePath && !process.env.PLAYWRIGHT_BROWSERS_PATH)) {
    console.log('pen marker: canvas seam test skipped (no browser)')
    process.exitCode = 77
  } else {
    console.log(`pen marker: canvas seam test in ${executablePath ?? 'the bundled browser'}`)
    const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-gpu'], timeout: 30_000 })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(60_000)
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`, { waitUntil: 'commit' })
      console.log('pen marker: page open, painting')
      const profiles = await page.evaluate(async () => {
        const paint = await import('/src/lib/inkStrokePaint.ts')
        const result = {}
        const column = (context, x, y0, count) => {
          const data = context.getImageData(x, y0, 1, count).data
          const rows = []
          for (let i = 0; i < data.length; i += 4) rows.push([data[i], data[i + 1], data[i + 2], data[i + 3]])
          return rows
        }
        for (const brush of ['marker', 'highlighter']) {
          for (const keep of [false, true]) {
            const canvas = document.createElement('canvas')
            canvas.width = 400
            canvas.height = 400
            const context = canvas.getContext('2d', { willReadFrequently: true })
            const coverage = paint.createMarkerCoverage(400, 400)
            // Three strokes: the second overlaps the first, the third overlaps the second by about two pixels.
            for (const y of [0.5, 0.5 + 3.3 / 400, 0.5 + 10 / 400]) {
              paint.drawInkStroke(context, { points: [{ x: 0.1, y }, { x: 0.9, y }], baseWidth: 9, pressureEnabled: false, color: '#202333', purpose: 'art', brush, colorEffect: 'solid', opacity: 1, keepColor: keep || undefined }, 400, 400, 0.68, 1, 400, 400, 2, { coverage, stamp: true })
            }
            result[`${brush}-${keep ? 'keep' : 'plain'}`] = column(context, 200, 190, 40)
          }
        }
        // Different colours still multiply where they cross.
        const canvas = document.createElement('canvas')
        canvas.width = 400
        canvas.height = 400
        const context = canvas.getContext('2d', { willReadFrequently: true })
        const coverage = paint.createMarkerCoverage(400, 400)
        for (const [color, y] of [['#f5d33d', 0.5], ['#3dd5f5', 0.5 + 5 / 400]]) {
          paint.drawInkStroke(context, { points: [{ x: 0.1, y }, { x: 0.9, y }], baseWidth: 12, pressureEnabled: false, color, purpose: 'art', brush: 'highlighter', colorEffect: 'solid', opacity: 1 }, 400, 400, 0.68, 1, 400, 400, 2, { coverage, stamp: true })
        }
        result.mixed = column(context, 200, 190, 30)
        return result
      })
      for (const [mode, rows] of Object.entries(profiles)) {
        if (mode === 'mixed') continue
        await test(`${mode.split('-')[0]} overlap has no seam (${mode.split('-')[1]})`, () => {
          const inked = rows.map((row, index) => (row[3] > 0 ? index : -1)).filter((index) => index >= 0)
          // Rows between the outer rims of the three strokes are one run of one colour and one alpha.
          const inner = rows.slice(inked[0] + 1, inked.at(-1))
          assert.ok(inner.length >= 14, `inner ${inner.length}`)
          const middle = inner[Math.floor(inner.length / 2)]
          const floor = mode.startsWith('marker') ? 250 : 0
          for (const row of inner) {
            assert.ok(row[3] >= floor, `alpha dip ${row[3]} in ${JSON.stringify(inner.map((entry) => entry[3]))}`)
            assert.ok(Math.abs(row[3] - middle[3]) <= 3, `alpha bump ${row[3]} against ${middle[3]} in ${JSON.stringify(inner.map((entry) => entry[3]))}`)
            if (floor > 0) assert.ok(Math.abs(row[0] - 32) <= 2 && Math.abs(row[1] - 35) <= 2 && Math.abs(row[2] - 51) <= 2, `colour drift ${row}`)
          }
        })
      }
      await test('different-colour Textmarker strokes still darken where they cross', () => {
        const rows = profiles.mixed
        const lum = (row) => row[0] + row[1] + row[2]
        const inked = rows.map((row, index) => (row[3] > 0 ? index : -1)).filter((index) => index >= 0)
        const lums = rows.slice(inked[0] + 2, inked.at(-1) - 1).map(lum)
        assert.ok(Math.min(...lums) < Math.max(lums[0], lums.at(-1)) - 30, `no darker crossing: ${lums}`)
      })
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
console.log(`pen marker: ${passed} checks passed`)
