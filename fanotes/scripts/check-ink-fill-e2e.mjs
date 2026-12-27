// End-to-end check of the fill and midpoint tools in the real web app (vite dev server, Playwright).
// Imports a PDF note, switches to ink, draws a closed circle and an open arc, fills both, sets a midpoint.
// Usage: node scripts/check-ink-fill-e2e.mjs   Env: FANOTES_SHOT_DIR, FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const shotDir = process.env.FANOTES_SHOT_DIR
if (shotDir) mkdirSync(shotDir, { recursive: true })
const require = createRequire(import.meta.url)
const entry = process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core'
let chromium
try { ({ chromium } = entry.startsWith('/') ? await import(entry) : require(entry)) } catch {
  if (process.env.CI) throw new Error('playwright-core is required in CI')
  console.log('ink fill e2e skipped (playwright-core is not installed)')
  process.exit(77)
}

const buildPdf = () => {
  const stream = 'BT /F1 24 Tf 60 760 Td (Fill) Tj ET'
  const objs = [null,
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let out = '%PDF-1.4\n'
  const offsets = []
  for (let i = 1; i < objs.length; i += 1) { offsets[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n` }
  const xref = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const tmp = mkdtempSync(join(tmpdir(), 'fanotes-fill-'))
const pdfPath = join(tmp, 'Fill.pdf')
writeFileSync(pdfPath, buildPdf())

const server = await createServer({ root, appType: 'spa', logLevel: 'error', server: { host: '127.0.0.1', port: 0, fs: { strict: false } } })
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/?web`
const browser = await chromium.launch({ executablePath: process.env.FANOTES_CHROMIUM, args: ['--no-sandbox', '--disable-gpu'] })
const shot = async (page, name) => { if (shotDir) await page.screenshot({ path: join(shotDir, `${name}.png`) }) }

/** Average colour of a 9x9 box at page coordinates, read from a screenshot. */
const sample = async (page, x, y) => {
  await page.mouse.move(5, 890)
  await page.waitForTimeout(80)
  const png = await page.screenshot({ clip: { x: x - 4, y: y - 4, width: 9, height: 9 } })
  return page.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob()
    const bitmap = await createImageBitmap(blob)
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    const px = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
    let r = 0; let g = 0; let b = 0; const n = px.length / 4
    for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2] }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
  }, png.toString('base64'))
}

const drawPath = async (page, points) => {
  await page.mouse.move(points[0][0], points[0][1])
  await page.mouse.down()
  for (const [x, y] of points.slice(1)) await page.mouse.move(x, y, { steps: 2 })
  await page.mouse.up()
  await page.waitForTimeout(250)
}
const circle = (cx, cy, r, from = 0, to = Math.PI * 2.08) => {
  const out = []
  for (let a = from; a <= to; a += 0.08) out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  return out
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-CH', colorScheme: 'light' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.first-run-continue, button.pdf-import-button', { timeout: 120_000 })
  for (let step = 0; step < 6 && await page.locator('.first-run-continue').count(); step += 1) {
    await page.locator('.first-run-continue').first().click()
    await page.waitForTimeout(700)
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button.pdf-import-button').first().click()])
    await chooser.setFiles(pdfPath)
    if (await page.waitForSelector('[data-pdf-page="1"]', { timeout: 30_000 }).then(() => true, () => false)) break
    if (attempt === 2) throw new Error('the PDF note did not open')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('button.pdf-import-button', { timeout: 60_000 })
  }
  await page.waitForTimeout(1500)
  await page.locator('.editor-toolbar .mode-switch button').nth(1).click()
  await page.waitForSelector('.lw-draw-toolgroup button[aria-label="Füllen"]', { timeout: 20_000 })
  const pageBox = await page.locator('[data-pdf-page="1"]').first().boundingBox()
  const cx = pageBox.x + pageBox.width * 0.35
  const cy = pageBox.y + Math.min(pageBox.height * 0.35, 360)
  // Writing pen (default black).
  await drawPath(page, circle(cx, cy, 70))
  const openX = cx + 230
  await drawPath(page, circle(openX, cy, 70, 0.6, Math.PI * 2 - 0.6))
  await shot(page, 'fill-e2e-1-drawn')
  const before = await sample(page, cx, cy)

  await page.locator('.lw-draw-toolgroup button[aria-label="Füllen"]').click()
  await page.mouse.click(cx, cy)
  await page.waitForTimeout(600)
  const filled = await sample(page, cx, cy)
  await shot(page, 'fill-e2e-2-filled')
  assert.ok(before[0] > 200, `paper before fill ${before}`)
  assert.ok(filled[0] < 80 && filled[1] < 80 && filled[2] < 80, `black fill inside the circle, got ${filled} (before ${before})`)
  const outside = await sample(page, cx + 120, cy)
  assert.ok(outside[0] > 200, `outside the circle stays paper, got ${outside}`)

  // The open arc does not fill and says so.
  await page.mouse.click(openX, cy)
  await page.waitForTimeout(500)
  const open = await sample(page, openX, cy)
  assert.ok(open[0] > 200, `open shape stays empty, got ${open}`)
  assert.ok(await page.getByText('Diese Fläche ist nicht geschlossen.').count(), 'open notice shown')

  // Undo removes the fill.
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(500)
  const undone = await sample(page, cx, cy)
  assert.ok(undone[0] > 200, `undo removed the fill, got ${undone}`)

  // Marker colour fill: pick the marker, a red colour, then fill.
  await page.locator('.lw-draw-toolgroup button[aria-label="Marker"]').click()
  await page.locator('.lw-pen-strip .lw-colors button[aria-label*="e81123"]').first().click()
  await page.locator('.lw-draw-toolgroup button[aria-label="Füllen"]').click()
  await page.mouse.click(cx, cy)
  await page.waitForTimeout(600)
  const red = await sample(page, cx, cy)
  await shot(page, 'fill-e2e-3-marker-red')
  assert.ok(red[0] > 150 && red[1] < 120 && red[2] < 120, `red marker fill, got ${red}`)
  // The circle outline is still visible above the fill.
  const edge = await sample(page, cx + 70, cy)
  assert.ok(edge[0] < 140 && edge[1] < 100, `outline stays on top of the fill, got ${edge}`)

  // Marker strokes are walls too: a closed marker ring fills with the writing pen.
  const mx = cx
  const my = cy + 200
  await page.locator('.lw-draw-toolgroup button[aria-label="Marker"]').click()
  await drawPath(page, circle(mx, my, 60))
  await page.locator('.lw-draw-toolgroup button[aria-label="Schreiben"]').click()
  await page.locator('.lw-pen-strip .lw-colors button[aria-label*="1a56f0"]').first().click()
  await page.locator('.lw-draw-toolgroup button[aria-label="Füllen"]').click()
  await page.mouse.click(mx, my)
  await page.waitForTimeout(600)
  const blue = await sample(page, mx, my)
  await shot(page, 'fill-e2e-4-marker-wall')
  assert.ok(blue[2] > 180 && blue[0] < 80, `blue fill inside the marker ring, got ${blue}`)

  // Midpoint: two taps leave a mark in the middle.
  await page.locator('.lw-ink-more button, .lw-ink-more [role="button"]').first().click()
  await page.getByText('Mittelpunkt', { exact: true }).first().click()
  const ax = cx + 160
  const bx = cx + 360
  const ly = cy + 200
  const mid = await sample(page, (ax + bx) / 2, ly)
  await page.mouse.click(ax, ly)
  await page.waitForTimeout(200)
  await page.mouse.click(bx, ly)
  await page.waitForTimeout(500)
  const marked = await sample(page, (ax + bx) / 2, ly)
  await shot(page, 'fill-e2e-5-midpoint')
  assert.ok(mid[0] > 200 && marked[2] > marked[0] + 20, `midpoint mark drawn, before ${mid}, after ${marked}`)

  assert.deepEqual(errors, [])
  console.log('ink fill e2e passed')
} finally {
  await browser.close()
  await server.close()
}
