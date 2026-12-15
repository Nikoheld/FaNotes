// Real Electron: strokes that another device added while an undo step is on the stack must not cost that step its extras.
// A section resize (keyboard mode) and a construction layer deleted with its strokes are undo steps that carry more than
// strokes (the shift of the sections below, the layers). After a page with one more stroke arrives, one Ctrl+Z still gives
// the sheet its old height / the layer its place back, and the arrived stroke stays.
// The arrival is handed to the app below the sync layer (`__injectRemoteInk`, only with `__beautifyTest`), after the file
// was written. Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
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
if (skipReason) { console.log(`ink arrival steps electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink arrival steps electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const at = '2026-12-01T00:00:00.000Z'
const near = (actual, wanted, tolerance) => Math.abs(actual - wanted) <= tolerance
const arrivedStroke = (y) => ({ color: '#1d3557', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 24 }, (_, k) => ({ x: 0.55 + k * 0.006, y: y + (k % 3) * 0.002, t: k * 8, pressure: 0.5 })) })

/** The other device writes the note: the page as saved, one stroke more. Then the app is handed the page. */
const arrive = async (page, notePath, y) => {
  const saved = parseFamd(fs.readFileSync(notePath, 'utf8'))
  const strokes = [...saved.payload.ink.strokes, arrivedStroke(y)]
  fs.writeFileSync(notePath, serializeFamd(saved.markdown, { ...saved.payload, updatedAt: new Date().toISOString(), ink: { ...saved.payload.ink, strokes } }))
  // The app's file watcher refreshes what it keeps of the file.
  await sleep(2500)
  await page.evaluate(() => window.__injectRemoteInk())
  const end = Date.now() + 20_000
  while (Date.now() < end) {
    if ((await page.evaluate(() => window.__inkExternalTrace)).some((event) => event.startsWith('added'))) return strokes.length
    await sleep(250)
  }
  return -1
}
const waitFor = async (predicate, timeout = 20_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = predicate(); if (value) return value; await sleep(300) }
  return predicate()
}

// ── A section resize, then an arrival, then one Ctrl+Z ──
{
  const profile = createProfile('ink-arrival-sections-', { theme: 'light' })
  const notePath = path.join(profile.vault, 'Probe.famd')
  const px = (y) => y / 2000
  const ink = (y0) => ({ color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', points: Array.from({ length: 24 }, (_, k) => ({ x: 0.2 + k * 0.01, y: px(y0 + k * 4), t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) })
  const sections = [
    { id: 's0', top: px(228), bodyTop: px(300), collapsed: false, title: 'Eins', hidden: null },
    { id: 's1', top: px(828), bodyTop: px(900), collapsed: false, title: 'Zwei', hidden: null },
  ]
  fs.writeFileSync(notePath, serializeFamd('# Probe\n\nText davor.\n\n## Thema\n\nText danach.\n', {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: 'Seite', paperStyle: 'grid', sourceWidth: 1224, sourceHeight: 2000, createdAt: at, updatedAt: at, strokes: [ink(400), ink(1000)], sections },
    paperStyle: 'grid',
    textFields: [],
  }))
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await dismissNotices(page)
    await page.locator('.file-tree__row', { hasText: 'Probe' }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas') && document.querySelectorAll('.lw-ink-section-height').length, null, { timeout: 90_000 })
    await sleep(2000)
    await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
    const measure = () => page.evaluate(() => {
      const paper = document.querySelector('.paper-view .unified-paper')
      const box = paper.getBoundingClientRect()
      const handle = document.querySelector('.paper-view .lw-ink-section-height').getBoundingClientRect()
      return { height: Math.round(box.height), handle: { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 }, second: Math.round(document.querySelectorAll('.paper-view .lw-ink-section-title-slot')[1].getBoundingClientRect().top - box.top) }
    })
    const before = await measure()
    await page.mouse.move(before.handle.x, before.handle.y)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) { await page.mouse.move(before.handle.x, before.handle.y + step * 20); await sleep(30) }
    await page.mouse.up()
    await sleep(800)
    const grown = await measure()
    check('the drag made the section taller by 200 px', near(grown.second - before.second, 200, 6), `${grown.second - before.second}`)
    const saved = await waitFor(() => { const doc = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink; return doc && doc.sourceHeight > 2150 ? doc : null })
    check('the resize is saved', Boolean(saved))
    const count = await arrive(page, notePath, 0.8)
    check('a page with one more stroke arrives in the open board', count === 3, `${count}`)
    await page.focus('.paper-view .lw-ink-section-height')
    await page.keyboard.press('Control+z')
    await sleep(1500)
    const undone = await measure()
    check('one Ctrl+Z gives the section its height back (the resize step still shifts the sections)', near(undone.height, before.height, 3) && near(undone.second, before.second, 3), `height ${undone.height} (was ${before.height}), second header ${undone.second} (was ${before.second}, grown ${grown.second})`)
    const after = await waitFor(() => { const doc = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink; return doc && Math.abs(doc.sourceHeight - 2000) < 4 ? doc : null })
    check('and the saved page has the old height and all three strokes', Boolean(after) && after.strokes.length === 3, JSON.stringify([after?.sourceHeight, after?.strokes?.length]))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

// ── A construction layer deleted with its strokes, then an arrival, then one Ctrl+Z ──
{
  const profile = createProfile('ink-arrival-layers-', { theme: 'light' })
  const notePath = path.join(profile.vault, 'Ebenen.famd')
  const seeded = [{ color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y: 0.9, t: k * 8, pressure: 0.5 })) }]
  fs.writeFileSync(notePath, serializeFamd('# Ebenen\n\n', {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: 'Ebenen', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
    paperStyle: 'plain',
    textFields: [],
  }))
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await dismissNotices(page)
    await page.locator('.file-tree__row', { hasText: 'Ebenen' }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
    const cdp = await page.context().newCDPSession(page)
    const drag = async (points) => {
      const base = { button: 'left', pointerType: 'pen', force: 0.5 }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
      for (const next of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(16) }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
      await sleep(400)
    }
    const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    const line = async (fraction) => {
      const box = await canvasBox()
      await drag(Array.from({ length: 17 }, (_, k) => ({ x: box.x + box.w * (0.3 + 0.3 * k / 16), y: box.y + box.h * fraction + (k % 2) * 4 })))
    }
    const rows = () => page.locator('.lw-layers-panel [data-layer-row]')
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: 'Konstruktionsebenen' }).first().click()
    await page.waitForSelector('.lw-layers-panel', { timeout: 10_000 })
    await page.locator('.lw-layers-panel [data-layer-add]').click()
    await page.locator('.lw-layers-panel [data-layer-add]').click()
    check('three layers', await rows().count() === 3)
    await page.locator('.lw-layers-panel .lw-layers-foot button[aria-pressed]').click()
    for (const [index, fraction] of [[0, 0.2], [1, 0.32], [2, 0.44]]) {
      await rows().nth(index).locator('input.lw-layer-radio').check()
      await sleep(200)
      await line(fraction)
    }
    await waitFor(() => (parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []).filter((stroke) => stroke.construction === true).length >= 3)
    await sleep(1500)
    await page.locator('.lw-layers-panel button[aria-label="Ebene löschen"]').nth(2).click()
    await page.waitForSelector('.lw-layers-confirm', { timeout: 5000 })
    await page.locator('.lw-layers-confirm [data-layer-delete="move"]').click()
    await sleep(1500)
    const two = await waitFor(() => { const doc = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink; return doc?.constructionLayers?.length === 2 ? doc : null })
    check('the layer is deleted and saved (two layers left)', Boolean(two))
    const count = await arrive(page, notePath, 0.7)
    check('a page with one more stroke arrives in the open board', count === (two?.strokes?.length ?? 0) + 1, `${count}`)
    await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus({ preventScroll: true }))
    await page.keyboard.press('Control+z')
    await sleep(1500)
    const back = await waitFor(() => { const doc = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink; return doc?.constructionLayers?.length === 3 ? doc : null })
    check('one Ctrl+Z brings the layer back (the step still carries the layers) and the arrived stroke stays', Boolean(back) && back.strokes.length === count, JSON.stringify([back?.constructionLayers?.length, back?.strokes?.length, count]))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}
console.log(`ink arrival steps electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
