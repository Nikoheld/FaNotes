// Text boxes and handwriting on a PDF note stay visible when the note gets a pasted picture (a worksheet), after
// an app restart that restores the tab, and after a renderer reload.
//
// Owner report (2026.12.1-beta.3): on a 12-page A4 PDF note with ink and 18 text boxes on pages 6-10, pasting a
// picture hid every text box (opacity 0, all on one spot) and the handwriting; after a restart the boxes stayed
// hidden. The sheet's `is-pdf-sized` mark had been dropped: the PDF view put it on the sheet by hand once, and the
// sheet's class list is React's, rewritten whenever `has-worksheet` comes or goes, so the mark was lost for good.
//
// Driven in the real app (Electron under Xvfb, playwright-core over CDP, temp profile, synthetic vault and PDF;
// the folder holding the PDF is linked from outside the vault like a "Ordner verknüpfen" folder). Asserts in every
// state: the sheet carries `is-pdf-sized`, every box is shown (opacity 1), sits on its own PDF page and no two
// share a spot, and the ink board is visible. Opening, restarting and reloading never write the companion.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, quit, root, sleep, stop, until, waitPdfRendered,
} from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`pdf text boxes with worksheet: skipped (${skipReason})`)
  process.exit(77)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('pdf text boxes with worksheet: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}

const { ok, failed, count } = createReporter()
const profile = createProfile('flow-pdf-boxes-ws-')
// The PDF's folder lives outside the vault and is linked into it (folder-locations.json), as in the report.
const outside = path.join(profile.home, 'Schule', 'Mathe')
fs.mkdirSync(outside, { recursive: true })
fs.mkdirSync(path.join(profile.vault, 'Mathe'))
fs.writeFileSync(path.join(profile.userData, 'folder-locations.json'), `${JSON.stringify({ version: 1, vaults: { [path.resolve(profile.vault)]: { Mathe: [outside] } } }, null, 2)}\n`)
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n\nText\n')
const pdfName = 'Skript'
fs.writeFileSync(path.join(outside, `${pdfName}.pdf`), makePdf(Array.from({ length: 12 }, () => '[0 0 595 842]')))
const companion = path.join(outside, `${pdfName}.famd`)
const readFamd = () => (fs.existsSync(companion) ? famd.parseFamd(fs.readFileSync(companion, 'utf8')) : null)
const strokesStored = () => readFamd()?.payload?.ink?.strokes?.length ?? 0
// Dwell-time statistics are written while a note is open; everything else must not change.
const companionHash = () => {
  const parsed = readFamd()
  if (!parsed) return ''
  const { pageStats: _stats, ...rest } = parsed.payload ?? {}
  return crypto.createHash('sha256').update(`${parsed.markdown}\u0000${JSON.stringify(rest)}`).digest('hex')
}

// 18 boxes on pages 6-10, as in the report.
const fields = Array.from({ length: 18 }, (_, index) => ({
  id: `tf-ws-${index + 1}`,
  page: 6 + (index % 5),
  x: 0.1 + (index % 3) * 0.25,
  y: 0.12 + Math.floor(index / 5) * 0.2,
  width: 0.22,
  fontSize: 14,
  text: `Kasten ${index + 1}`,
}))

const drag = async (page, from, to, steps = 12) => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let step = 1; step <= steps; step += 1) await page.mouse.move(from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps + (step % 2) * 5)
  await page.mouse.up()
  await sleep(500)
}
// A point on page 1 as it is shown now (the sheet opens at its top, where these strokes go).
const pagePoint = async (page, u, v) => {
  const box = await page.locator('[data-pdf-page="1"]').first().boundingBox()
  return { x: box.x + box.width * u, y: box.y + box.height * v }
}

/** Everything the report looked at, read from the DOM. */
const readState = (page) => page.evaluate(() => {
  const paper = document.querySelector('.unified-paper.is-pdf-note')
  if (!paper) return null
  const boxes = [...paper.querySelectorAll('.note-text-field')].map((node) => {
    const id = node.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field') ?? ''
    const style = getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    return { id, opacity: Number(style.opacity), visibility: style.visibility, left: node.style.left, top: node.style.top, x: rect.left, y: rect.top, w: rect.width, h: rect.height }
  })
  const pages = {}
  for (const node of paper.querySelectorAll('[data-pdf-page]')) {
    const rect = node.getBoundingClientRect()
    pages[node.getAttribute('data-pdf-page')] = { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
  }
  const board = paper.querySelector('.lw-drawing-board')
  return {
    classes: paper.className,
    sized: paper.classList.contains('is-pdf-sized'),
    worksheet: paper.classList.contains('has-worksheet'),
    boxes,
    pages,
    board: board ? getComputedStyle(board).visibility : 'none',
  }
})

const verify = async (page, label, { worksheet }) => {
  // Give the view time to settle (the worksheet layer loads after a startup delay), then wait for the boxes.
  await sleep(4500)
  const settled = await until(async () => {
    const state = await readState(page)
    return state && state.boxes.length === fields.length && state.sized && state.boxes.every((box) => box.opacity === 1) ? state : null
  }, `${label}: boxes shown`, 15_000, 250).catch(() => null)
  const state = settled ?? await readState(page)
  if (!state) {
    ok(`${label}: the PDF note is open`, false)
    return
  }
  if (worksheet !== null) ok(`${label}: the sheet ${worksheet ? 'has' : 'has no'} worksheet`, state.worksheet === worksheet, state.classes)
  ok(`${label}: the sheet is marked sized (is-pdf-sized)`, state.sized, state.classes)
  ok(`${label}: all ${fields.length} boxes are on the sheet`, state.boxes.length === fields.length, state.boxes.length)
  const hidden = state.boxes.filter((box) => box.opacity !== 1 || box.visibility === 'hidden')
  ok(`${label}: every box is shown`, hidden.length === 0, hidden.slice(0, 3).map((box) => `${box.id} opacity=${box.opacity} at ${box.left},${box.top}`).join('; '))
  const spots = new Set(state.boxes.map((box) => `${Math.round(box.x)},${Math.round(box.y)}`))
  ok(`${label}: no two boxes share a spot`, spots.size === state.boxes.length, `${spots.size} spots for ${state.boxes.length} boxes`)
  const misplaced = state.boxes.filter((box) => {
    const field = fields.find((item) => item.id === box.id)
    const host = field && state.pages[String(field.page)]
    if (!host) return true
    const u = (box.x - host.x) / host.w
    const v = (box.y - host.y) / host.h
    return Math.abs(u - field.x) > 0.02 || Math.abs(v - field.y) > 0.02
  })
  ok(`${label}: every box sits at its spot on its own page`, misplaced.length === 0, misplaced.slice(0, 3).map((box) => box.id).join(', '))
  ok(`${label}: the handwriting is visible`, state.board === 'visible', state.board)
}

const session = async (body) => {
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    await body(page)
    await sleep(2000)
    await quit(app, page)
  } finally {
    await stop(app, browser)
  }
}

try {
  // 1. Handwriting on page 1, drawn like a user would.
  await session(async (page) => {
    await openFile(page, pdfName, 'Mathe')
    await waitPdfRendered(page)
    await sleep(1500)
    await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
    await sleep(600)
    await drag(page, await pagePoint(page, 0.3, 0.15), await pagePoint(page, 0.6, 0.17))
    await drag(page, await pagePoint(page, 0.3, 0.3), await pagePoint(page, 0.7, 0.32))
    await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
    await until(() => strokesStored() >= 2, 'ink saved to the companion', 20_000)
    await openFile(page, 'Start')
    await sleep(1000)
  })
  ok('setup: the ink is in the companion', strokesStored() >= 2, strokesStored())
  // The boxes go in next to the saved ink, while the app is closed.
  {
    const parsed = readFamd()
    fs.writeFileSync(companion, famd.serializeFamd(parsed.markdown, { ...parsed.payload, textFields: fields }))
  }

  // 2. Open, then paste a picture into the PDF note.
  await session(async (page) => {
    await openFile(page, pdfName, 'Mathe')
    await waitPdfRendered(page)
    await verify(page, 'opened', { worksheet: false })
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 240
      canvas.height = 160
      const context = canvas.getContext('2d')
      context.fillStyle = '#2a7'
      context.fillRect(0, 0, 240, 160)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      const data = new DataTransfer()
      data.items.add(new File([blob], 'image.png', { type: 'image/png' }))
      document.querySelector('.paper-view')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await until(() => /fanotes-worksheet|worksheet/u.test(readFamd()?.markdown ?? '') || (readFamd()?.payload?.worksheets?.length ?? 0) > 0
      || page.evaluate(() => Boolean(document.querySelector('.unified-paper.has-worksheet'))), 'the pasted picture is attached', 20_000)
    await verify(page, 'after paste', { worksheet: true })
  })

  // 3. Restart: the tab comes back by itself, with its worksheet. Opening must not write the companion.
  const beforeRestart = companionHash()
  await session(async (page) => {
    await page.waitForSelector('.unified-paper.is-pdf-note', { timeout: 60_000 })
    await waitPdfRendered(page, 6).catch(() => {})
    await verify(page, 'after restart (tab restored)', { worksheet: true })
    // 4. A renderer reload.
    await page.reload()
    await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    await page.waitForSelector('.unified-paper.is-pdf-note', { timeout: 60_000 })
    await verify(page, 'after reload', { worksheet: true })
    // 5. A busy start (a heavy note hydrating its ink): idle callbacks run only at their timeout, so the worksheet
    // layer comes after the PDF's pages were sized. This is the restart the report saw.
    await page.addInitScript(() => {
      window.requestIdleCallback = (callback) => window.setTimeout(() => callback({ didTimeout: true, timeRemaining: () => 0 }), 2500)
    })
    await page.reload()
    await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    await page.waitForSelector('.unified-paper.is-pdf-note', { timeout: 60_000 })
    await verify(page, 'after a busy start (worksheet layer late)', { worksheet: true })
    // 6. Whatever writes the sheet's whole class list next must not hide the boxes for good.
    await page.evaluate(() => {
      const paper = document.querySelector('.unified-paper.is-pdf-note')
      paper.className = 'unified-paper is-pdf-note'
    })
    await verify(page, 'after the class list was rewritten', { worksheet: null })
  })
  ok('restart and reload leave the companion unchanged', companionHash() === beforeRestart)
} catch (error) {
  ok('flow ran', false, error instanceof Error ? error.message : String(error))
} finally {
  profile.dispose()
}

console.log(`pdf text boxes with worksheet: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
