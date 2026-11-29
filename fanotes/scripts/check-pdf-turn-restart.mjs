// A PDF note comes back in the rotation it was left in: page turn ("Seite drehen") and sheet rotation (zoom
// controls), after a tab switch, after closing and reopening the note and after an app restart. Driven in the
// real app (Electron under Xvfb, playwright-core over CDP, temp profile, synthetic vault). The pen stroke written
// while rotated must stay on the same spot of the page and the .famd must not change when only the view turns.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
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
  console.log(`pdf turn restart: skipped (${skipReason})`)
  process.exit(0)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('pdf turn restart: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(0)
}

const { ok, failed, count } = createReporter()
const waitFor = (check, what, timeout = 20_000) => until(check, what, timeout, 250).catch(() => false)
const readFamd = (file) => (fs.existsSync(file) ? famd.parseFamd(fs.readFileSync(file, 'utf8')) : null)
const strokesOf = (file) => readFamd(file)?.payload?.ink?.strokes ?? []

const drag = async (page, from, to, steps = 12) => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let step = 1; step <= steps; step += 1) await page.mouse.move(from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps)
  await page.mouse.up()
  await sleep(500)
}
const pagePoint = async (page, number, u, v) => {
  await page.evaluate((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center' }), `[data-pdf-page="${number}"]`)
  await sleep(500)
  const box = await page.locator(`[data-pdf-page="${number}"]`).first().boundingBox()
  return { x: box.x + box.width * u, y: box.y + box.height * v }
}

/** Page turn and sheet rotation as the DOM shows them right now. */
const viewState = (page) => page.evaluate(() => {
  const view = document.querySelector('[data-pdf-view-rotation]')
  const first = document.querySelector('[data-pdf-page="1"]')?.getBoundingClientRect()
  return {
    turn: Number(view?.getAttribute('data-pdf-view-rotation') ?? -1),
    landscape: first ? first.width > first.height : null,
  }
})

/** Centroid of the ink on the board, as a fraction of page 1's box (null without ink). */
const inkSpot = (page) => page.evaluate(() => {
  const box = document.querySelector('[data-pdf-page="1"]')?.getBoundingClientRect()
  if (!box) return null
  let sx = 0
  let sy = 0
  let n = 0
  for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
    const rect = canvas.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2 || !canvas.width || !canvas.height) continue
    let data
    try { data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data } catch { continue }
    const stride = 3
    for (let y = 0; y < canvas.height; y += stride) {
      for (let x = 0; x < canvas.width; x += stride) {
        if (data[(y * canvas.width + x) * 4 + 3] > 40) {
          sx += rect.left + (x / canvas.width) * rect.width
          sy += rect.top + (y / canvas.height) * rect.height
          n += 1
        }
      }
    }
  }
  return n ? { u: (sx / n - box.left) / box.width, v: (sy / n - box.top) / box.height, n } : null
})

/** Rotation of the sheet camera as applied to the plane (the zoom controls are hidden while the pen is active). */
const hudRotation = (page) => page.evaluate(() => {
  for (const node of document.querySelectorAll('[style*="--view-zoom"]')) {
    const match = /rotate\((-?[\d.]+)deg\)/u.exec(node.style.transform)
    if (match) return ((Number(match[1]) % 360) + 360) % 360
  }
  return 0
})

const scenario = async (name, { turn, sheetClicks }) => {
const profile = createProfile('flow-turn-')
fs.mkdirSync(path.join(profile.vault, 'Biologie'))
fs.writeFileSync(path.join(profile.vault, 'Biologie', 'Blatt.pdf'), makePdf(['[0 0 595 842]', '[0 0 595 842]']))
fs.writeFileSync(path.join(profile.vault, 'Biologie', 'Zweite.md'), '# Zweite\n\nText\n')
const companion = path.join(profile.vault, 'Biologie', 'Blatt.famd')

const session = async (body) => {
  const app = launch(profile)
  let browser = null
  let page = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    page = connected.page
    await dismissNotices(page)
    // The "what's new" card opens on a profile that has not seen this version; it covers the file tree.
    if (await page.waitForSelector('.wn-backdrop', { timeout: 4000 }).then(() => true, () => false)) {
      await page.mouse.click(4, 4)
      await page.waitForSelector('.wn-backdrop', { state: 'detached', timeout: 5000 }).catch(() => {})
    }
    await body(page)
    await sleep(2500)
    await quit(app, page)
  } finally {
    await stop(app, browser)
  }
}

const openPdf = async (page) => {
  await openFile(page, 'Blatt', 'Biologie')
  await waitPdfRendered(page)
  await sleep(1200)
}

let strokeBefore = ''
let spotBefore = null
const close = (a, b) => a && b && Math.abs(a.u - b.u) < 0.02 && Math.abs(a.v - b.v) < 0.02

try {
  await session(async (page) => {
    await openPdf(page)
    ok(`${name}: a fresh PDF note opens upright`, (await viewState(page)).turn === 0 && (await hudRotation(page)) === 0)
    if (turn) {
      await page.locator('.pdf-note-toolbar button[aria-label="Seite drehen"]').click()
      await waitFor(async () => (await viewState(page)).turn === 90, 'turned 90')
      ok(`${name}: "Seite drehen" turns the pages by 90 degrees`, (await viewState(page)).turn === 90)
    }
    for (let click = 0; click < sheetClicks; click += 1) await page.locator('button[aria-label="Blatt im Uhrzeigersinn drehen"]').click()
    if (sheetClicks) {
      await sleep(600)
      ok(`${name}: the sheet rotation button turns the sheet`, (await hudRotation(page)) === sheetClicks * 15, await hudRotation(page))
    }
    await sleep(900) // the camera memory is written after a short debounce

    await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
    await sleep(800)
    await drag(page, await pagePoint(page, 1, 0.25, 0.45), await pagePoint(page, 1, 0.65, 0.45))
    ok(`${name}: a stroke written in the rotated view is saved`, await waitFor(() => strokesOf(companion).length === 1, 'stroke saved'))
    strokeBefore = JSON.stringify(strokesOf(companion))
    spotBefore = await inkSpot(page)
    ok(`${name}: the stroke is on the board`, Boolean(spotBefore), JSON.stringify(spotBefore))
    await sleep(1500)
  })

  const expectKept = async (page, label) => {
    await waitFor(async () => (await viewState(page)).turn === (turn ? 90 : 0), `${label}: turn`, 20_000)
    const state = await viewState(page)
    ok(`${name} ${label}: the page turn is kept`, state.turn === (turn ? 90 : 0), JSON.stringify(state))
    ok(`${name} ${label}: the sheet rotation is kept`, (await hudRotation(page)) === sheetClicks * 15, await hudRotation(page))
    ok(`${name} ${label}: the .famd is unchanged by turning the view`, JSON.stringify(strokesOf(companion)) === strokeBefore)
    await sleep(800)
    const spot = await inkSpot(page)
    // The ink centroid is measured on unrotated canvases only.
    if (!sheetClicks) ok(`${name} ${label}: the stroke sits on the same spot of the page`, close(spot, spotBefore), `${JSON.stringify(spot)} vs ${JSON.stringify(spotBefore)}`)
  }

  await session(async (page) => {
    // Never a frame at another rotation: watch every commit while the note opens.
    await page.evaluate(() => {
      window.__turnSeen = new Set()
      const note = () => {
        const value = document.querySelector('[data-pdf-view-rotation]')?.getAttribute('data-pdf-view-rotation')
        if (value !== null && value !== undefined) window.__turnSeen.add(value)
      }
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-pdf-view-rotation'] })
    })
    await openPdf(page)
    await expectKept(page, 'after a restart')
    ok(`${name} after a restart: no frame was shown at another turn`, await page.evaluate((want) => [...window.__turnSeen].every((value) => value === want), turn ? '90' : '0'), await page.evaluate(() => [...window.__turnSeen].join(',')))

    // Tab switch and back.
    await openFile(page, 'Zweite', 'Biologie')
    await page.waitForSelector('.cm-content', { timeout: 20_000 })
    await sleep(800)
    await page.evaluate(() => { window.__turnSeen = new Set() })
    await openFile(page, 'Blatt', 'Biologie')
    await waitPdfRendered(page)
    await sleep(1500)
    await expectKept(page, 'after switching tabs')
    ok(`${name} after switching tabs: no frame was shown at another turn`, await page.evaluate((want) => [...window.__turnSeen].every((value) => value === want), turn ? '90' : '0'), await page.evaluate(() => [...window.__turnSeen].join(',')))

    // Close the tab and reopen the note.
    await page.keyboard.press('Control+w')
    await sleep(800)
    await page.keyboard.press('Control+w')
    await sleep(800)
    await openPdf(page)
    await sleep(1000)
    await expectKept(page, 'after closing and reopening')
  })
} catch (error) {
  console.log(String(error instanceof Error ? error.message : error).slice(0, 1500))
  ok('flow ran to the end', false)
} finally {
  profile.dispose()
}
}

await scenario('turn 90', { turn: true, sheetClicks: 0 })
await scenario('sheet 90 + turn', { turn: true, sheetClicks: 6 })
await scenario('sheet only', { turn: false, sheetClicks: 2 })
console.log(failed() ? `pdf turn restart: ${failed()} of ${count()} checks failed` : `pdf turn restart: all ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
