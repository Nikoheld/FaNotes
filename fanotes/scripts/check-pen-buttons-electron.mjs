// Real Electron: pen and tablet button bindings and the 3D configurator.
//   - A simulated pen barrel press runs its bound command (Konstruktionsmodus toggles); the upper button changes the
//     colour; press-and-hold of the barrel opens the command palette; none of them leaves a stroke.
//   - The configurator opens with a WebGL canvas, no long task above 100 ms, no console or GL errors, picks a key,
//     learns a key combination and a scroll, and the learned key then runs its action outside the dialog.
//   - Keys the real tablets have can be clicked on the model (Kamvas 13 key 8, second dial of the Artist 22R Pro) and in
//     the flat view; nothing is drawn while nothing moves; a binding for a key a corrected model lost stays listed; the
//     graphics memory is given back when the dialog closes.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   PEN_BUTTONS_SHOTS=<dir> saves screenshots of the configurator for several tablets.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, still, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`pen buttons electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('pen buttons electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.PEN_BUTTONS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const at = '2026-12-01T00:00:00.000Z'
const profile = createProfile('pen-buttons-electron-', {
  theme: process.env.PEN_BUTTONS_THEME || 'dark',
  tabletButtons: { 'pen-barrel': 'construction.toggle', 'pen-upper': 'color.next', 'pen-barrel-hold': 'app.palette', 'tablet-1': 'construction.layerNext', 'tablet-2': 'construction.layerPrev' },
  // Saved when the Cintiq Pro 16 was still drawn with a ring.
  penBindings: { device: 'auto', profiles: { 'wacom-cintiq-pro-16': { actions: { 'ring-up': 'width.thicker' }, triggers: { 'ring-up': { kind: 'wheel', dir: 'up', mods: 'Alt+Shift' } } } } },
})
const notePath = path.join(profile.vault, 'Stifttasten.famd')
fs.writeFileSync(notePath, serializeFamd('# Stifttasten\n\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Stifttasten', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [],
    constructionLayers: [{ id: 'l1', name: 'Eins', visible: true, locked: false, order: 0 }, { id: 'l2', name: 'Zwei', visible: true, locked: false, order: 1 }],
    activeConstructionLayer: 'l1',
  },
  paperStyle: 'plain',
  textFields: [],
}))
const app = launch(profile, ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const consoleProblems = []
  page.on('console', (message) => { if (message.text().includes('PENTIME')) console.log(message.text().slice(0, 400)); if (message.type() === 'error' || /webgl|gl error|shader/i.test(message.text())) consoleProblems.push(message.text().slice(0, 200)) })
  const cdp = await page.context().newCDPSession(page)
  const mouse = (type, x, y, button, buttons, pointerType = 'pen') => cdp.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: 1, pointerType, force: 0.5 })
  const drag = async (from, to) => {
    await mouse('mouseMoved', from.x, from.y, 'none', 0)
    await mouse('mousePressed', from.x, from.y, 'left', 1)
    for (let k = 1; k <= 14; k += 1) { await mouse('mouseMoved', from.x + ((to.x - from.x) * k) / 14, from.y + ((to.y - from.y) * k) / 14, 'left', 1); await sleep(16) }
    await mouse('mouseReleased', to.x, to.y, 'left', 0)
    await sleep(350)
  }
  const press = async (x, y, button, buttons, holdMs = 60, pointerType = 'pen') => {
    await mouse('mouseMoved', x, y, 'none', 0, pointerType)
    await mouse('mousePressed', x, y, button, buttons, pointerType)
    await sleep(holdMs)
    await mouse('mouseReleased', x, y, button, 0, pointerType)
    await sleep(250)
  }
  const readStrokes = async (expected, timeout = 12_000) => {
    const end = Date.now() + timeout
    let list = []
    while (Date.now() < end) {
      list = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
      if (list.length >= expected) return list
      await sleep(500)
    }
    return list
  }

  await page.locator('.file-tree__row', { hasText: 'Stifttasten' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const canvas = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const spot = { x: canvas.x + canvas.w * 0.5, y: canvas.y + canvas.h * 0.4 }
  const line = (n) => [{ x: canvas.x + canvas.w * 0.3, y: canvas.y + canvas.h * (0.2 + n * 0.05) }, { x: canvas.x + canvas.w * 0.7, y: canvas.y + canvas.h * (0.21 + n * 0.05) }]

  // ---- Barrel button runs its command -----------------------------------------------------------------
  await drag(...line(0))
  let strokes = await readStrokes(1)
  check('a plain pen stroke is a normal stroke', strokes.length === 1 && !strokes[0].construction)
  const firstColor = strokes[0]?.color
  await press(spot.x, spot.y, 'right', 2)
  await drag(...line(1))
  strokes = await readStrokes(2)
  check('the barrel press toggled Konstruktionsmodus on (next stroke is construction)', strokes.length === 2 && strokes[1].construction === true, JSON.stringify(strokes.map((stroke) => stroke.construction)))
  await sleep(2200)
  check('the barrel press itself left no stroke', (await readStrokes(2)).length === 2)
  await press(spot.x, spot.y, 'right', 2)
  await drag(...line(2))
  strokes = await readStrokes(3)
  check('a second barrel press toggled it off again', strokes.length === 3 && !strokes[2].construction)
  // Upper button (middle): next colour.
  await press(spot.x, spot.y, 'middle', 4)
  await drag(...line(3))
  strokes = await readStrokes(4)
  check('the upper pen button switched to the next colour', strokes.length === 4 && strokes[3].color !== firstColor, `${firstColor} -> ${strokes[3]?.color}`)
  // Hold on the barrel: command palette. The short press toggled construction as well, which is expected.
  await press(spot.x, spot.y, 'right', 2, 900)
  check('press-and-hold of the barrel opens the command palette', await page.locator('.command-palette').first().isVisible().catch(() => false))
  await page.keyboard.press('Escape')
  await sleep(300)
  // That hold also began with a short press, which toggled Konstruktionsmodus on; toggle it off again for a known state.
  await press(spot.x, spot.y, 'right', 2)

  // The palette took the focus: bring the pen mode back.
  await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
  await sleep(700)
  // Pad buttons 3 and 4 (back/forward) are bound to the construction layer commands: next and previous layer.
  await press(spot.x, spot.y, 'right', 2)
  await press(spot.x, spot.y, 'back', 8, 60, 'mouse')
  await drag(...line(4))
  strokes = await readStrokes(5)
  check('a button bound to nextConstructionLayer moves the active layer (stroke lands on layer 2)', strokes.length === 5 && strokes[4].construction === true && strokes[4].layerId === 'l2', JSON.stringify(strokes.map((stroke) => stroke.layerId ?? null)))
  await press(spot.x, spot.y, 'forward', 16, 60, 'mouse')
  await drag(...line(5))
  strokes = await readStrokes(6)
  check('a button bound to previousConstructionLayer goes back (stroke lands on layer 1)', strokes.length === 6 && strokes[5].construction === true && (strokes[5].layerId ?? 'l1') === 'l1', JSON.stringify(strokes.map((stroke) => stroke.layerId ?? null)))
  await press(spot.x, spot.y, 'right', 2)

  // ---- Configurator -----------------------------------------------------------------------------------
  await page.evaluate(() => {
    window.__longTasks = []
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__longTasks.push(Math.round(entry.duration)) }).observe({ type: 'longtask', buffered: false })
  })
  await page.evaluate(() => {
    window.__draws = 0
    const draw = WebGLRenderingContext.prototype.drawElements
    WebGLRenderingContext.prototype.drawElements = function drawElements(...args) { window.__draws += 1; return draw.apply(this, args) }
  })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fanotes:open-pen-bindings')))
  await page.waitForSelector('.pen-dialog', { timeout: 15_000 })
  await page.waitForSelector('.pen-stage-canvas', { timeout: 15_000 })
  await sleep(2000)
  const gl = await page.evaluate(() => {
    const canvas = document.querySelector('.pen-stage-canvas')
    const context = canvas?.getContext('webgl')
    return { renderer: document.querySelector('.pen-stage')?.dataset.renderer, lost: context ? context.isContextLost() : null, error: context ? context.getError() : null, size: canvas ? [canvas.width, canvas.height] : null }
  })
  check('the configurator renders in WebGL', gl.renderer === '3d' && gl.lost === false && gl.error === 0, JSON.stringify(gl))
  const longTasks = await page.evaluate(() => window.__longTasks)
  check('opening the configurator causes no long task above 100 ms', longTasks.every((ms) => ms <= 100), JSON.stringify(longTasks))
  check('no WebGL or console errors while it is open', consoleProblems.length === 0, consoleProblems.join(' | '))

  const shotDialog = async (name) => { if (shots) await page.locator('.pen-dialog').screenshot({ path: path.join(shots, `${name}.png`) }) }
  await page.selectOption('[data-testid=pen-device]', 'wacom-intuos-pro-m')
  await sleep(1800)
  // Pick a key on the model itself: the key sits at a known place on screen, found by moving over the canvas.
  const box = await page.locator('.pen-stage-canvas').boundingBox()
  let picked = null
  for (let y = box.y + 80; y < box.y + box.height - 60 && !picked; y += 14) {
    for (let x = box.x + 80; x < box.x + box.width * 0.55 && !picked; x += 14) {
      await page.mouse.move(x, y)
      const hovered = await page.evaluate(() => document.querySelector('.pen-row.is-hover')?.getAttribute('data-control'))
      if (hovered) picked = { x, y, hovered }
    }
  }
  check('hovering a key on the 3D model highlights it', Boolean(picked), JSON.stringify(picked))
  if (picked) {
    await page.mouse.click(picked.x, picked.y)
    await sleep(300)
    check('clicking a key on the model selects it', await page.evaluate((id) => document.querySelector('.pen-row.is-selected')?.getAttribute('data-control') === id, picked.hovered))
  }
  // Learn a key combination on ExpressKey 2 and bind it to "Konstruktionsmodus".
  await page.locator('.pen-row[data-control="express-2"]').click()
  await page.getByTestId('pen-learn').click()
  await page.keyboard.press('Control+Shift+F5')
  await sleep(300)
  const learned = await page.locator('.pen-row[data-control="express-2"] .pen-row-trigger').innerText()
  check('learn mode captures the key combination the driver sends', learned === 'Ctrl+Shift+F5', learned)
  await page.getByTestId('pen-action-search').fill('konstruktionsmodus')
  await page.locator('[data-action="construction.toggle"]').click()
  await sleep(300)
  // And a scroll on the ring.
  await page.locator('.pen-row[data-control="ring-up"]').click()
  await page.getByTestId('pen-learn').click()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -120)
  await sleep(300)
  const ring = await page.locator('.pen-row[data-control="ring-up"] .pen-row-trigger').innerText()
  check('learn mode captures a ring scroll', /Scroll ↑/.test(ring), ring)
  await page.getByTestId('pen-action-search').fill('stift')
  await page.locator('[data-action="tool.pen"]').first().click()
  await shotDialog('intuos-pro-m')
  const saved = await page.evaluate(() => window.fanotes.getSettings ? 'api' : 'none').catch(() => 'none')
  void saved
  for (const [id, name] of [['wacom-intuos-pro-l', 'intuos-pro-l'], ['xppen-deco-pro-m', 'xp-pen-deco-pro'], ['huion-kamvas-16-pro', 'huion-kamvas-pro-16'], ['wacom-cintiq-pro-16', 'cintiq-pro-16'], ['wacom-express-remote', 'express-key-remote'], ['wacom-intuos-s', 'intuos-s'], ['surface-pro', 'surface-pro']]) {
    await page.selectOption('[data-testid=pen-device]', id)
    await sleep(1500)
    await shotDialog(name)
  }

  // ---- The corrected models -------------------------------------------------------------------------------
  const rowState = (id) => page.evaluate((control) => { const row = document.querySelector(`.pen-row[data-control="${control}"]`); return row ? row.innerText.replace(/\s+/g, ' ') : null }, id)
  const selectedRow = () => page.evaluate(() => document.querySelector('.pen-row.is-selected')?.getAttribute('data-control') ?? null)
  // The model turns to its first view after a change; slow software graphics need longer for that.
  const atRest = () => still(() => page.evaluate(() => window.__draws), 500, 12_000)
  // Points at a control in the list, reads where its callout ends on the model, and clicks exactly there.
  const clickOnModel = async (control) => {
    const row = page.locator(`.pen-row[data-control="${control}"]`)
    if (!await row.count()) return 'no such key'
    await row.scrollIntoViewIfNeeded()
    await row.hover()
    await atRest()
    const spotOnModel = await page.evaluate((id) => {
      const index = [...document.querySelectorAll('.pen-chip')].findIndex((chip) => chip.dataset.control === id)
      const dot = document.querySelectorAll('.pen-stage-lines [data-anchors] circle')[index]
      const stage = document.querySelector('.pen-stage').getBoundingClientRect()
      return dot ? { x: stage.left + Number(dot.getAttribute('cx')), y: stage.top + Number(dot.getAttribute('cy')) } : null
    }, control)
    if (!spotOnModel) return 'no callout'
    await page.mouse.move(spotOnModel.x + 1, spotOnModel.y)
    await page.mouse.move(spotOnModel.x, spotOnModel.y)
    await page.mouse.click(spotOnModel.x, spotOnModel.y)
    await sleep(200)
    return selectedRow()
  }
  for (const [id, wanted] of [['huion-kamvas-13', ['express-1', 'express-8']], ['xppen-artist-22', ['express-20', 'ring-up', 'ring2-down']], ['wacom-intuos-s', ['express-1', 'express-4']], ['wacom-express-remote', ['express-1', 'express-13', 'ring-button']]]) {
    await page.selectOption('[data-testid=pen-device]', id)
    await atRest()
    for (const control of wanted) {
      const got = await clickOnModel(control)
      check(`${id}: a click on ${control} on the 3D model selects it`, got === control, String(got))
    }
    await shotDialog(`${id}-selected`)
  }
  if (shots) {
    await page.setViewportSize({ width: 940, height: 700 })
    await atRest()
    await shotDialog('narrow-940')
    await page.setViewportSize({ width: 1280, height: 820 })
    await atRest()
  }
  await page.mouse.move(5, 5)
  check('the model comes to rest', await atRest())
  const draws = await page.evaluate(() => window.__draws)
  await sleep(1200)
  check('nothing is drawn while nothing moves', await page.evaluate(() => window.__draws) === draws)
  await page.mouse.move(box.x + box.width / 2, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + 60, { steps: 6 })
  await page.mouse.up()
  await sleep(200)
  check('dragging turns the model', await page.evaluate(() => window.__draws) > draws)
  await page.selectOption('[data-testid=pen-device]', 'wacom-cintiq-pro-16')
  await sleep(400)
  const kept = await rowState('ring-up')
  check('a binding for the ring a corrected model does not have stays in the list', /Touch-Ring hoch/.test(kept ?? '') && /Scroll ↑/.test(kept ?? ''), String(kept))

  await page.selectOption('[data-testid=pen-device]', 'wacom-intuos-pro-m')
  await sleep(600)
  // Without graphics acceleration the flat view takes over and shows the same keys.
  await page.evaluate(() => { window.__penGl = document.querySelector('.pen-stage-canvas').getContext('webgl') })
  await page.locator('.pen-dialog-header button[aria-label="Schließen"]').click()
  await page.waitForSelector('.pen-dialog', { state: 'detached', timeout: 5000 })
  check('closing the dialog gives the graphics memory back', await page.evaluate(() => window.__penGl.isContextLost()))
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fanotes:open-pen-bindings')))
  await page.waitForSelector('.pen-stage-canvas', { timeout: 15_000 })
  await sleep(1500)
  await page.selectOption('[data-testid=pen-device]', 'huion-kamvas-13')
  await page.evaluate(() => document.querySelector('.pen-stage-canvas').getContext('webgl').getExtension('WEBGL_lose_context').loseContext())
  await page.waitForSelector('.pen-flat', { timeout: 5000 })
  const flatKey = page.locator('.pen-flat [data-control="express-8"]')
  if (await flatKey.count()) await flatKey.click()
  check('the flat view shows and selects the same keys', await selectedRow() === 'express-8', String(await selectedRow()))
  await sleep(600)
  const offKey = await page.evaluate(() => {
    const key = document.querySelector('.pen-flat [data-control="express-8"]')?.getBoundingClientRect()
    const index = [...document.querySelectorAll('.pen-chip')].findIndex((chip) => chip.dataset.control === 'express-8')
    const dot = document.querySelectorAll('.pen-stage-lines [data-anchors] circle')[index]?.getBoundingClientRect()
    return key && dot ? Math.round(Math.hypot(key.x + key.width / 2 - dot.x - dot.width / 2, key.y + key.height / 2 - dot.y - dot.height / 2)) : null
  })
  check('the callout in the flat view ends on its key', offKey !== null && offKey <= 3, `${offKey} px away`)
  await shotDialog('kamvas-13-flat')
  await page.selectOption('[data-testid=pen-device]', 'xppen-deco-pro-m')
  await sleep(300)
  await shotDialog('deco-pro-flat')
  await page.selectOption('[data-testid=pen-device]', 'wacom-intuos-pro-m')
  await sleep(300)
  await page.locator('.pen-dialog-header button[aria-label="Schließen"]').click()
  await page.waitForSelector('.pen-dialog', { state: 'detached', timeout: 5000 })
  // The learned key now runs its action outside the dialog.
  const inputActive = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
  if (!await inputActive()) {
    // Pen mode is per open dialog-free note; bring it back the way a user does.
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(500)
  }
  await page.keyboard.press('Control+Shift+F5')
  await sleep(300)
  await drag(...line(6))
  strokes = await readStrokes(7)
  check('the learned ExpressKey combination runs its action (Konstruktionsmodus)', strokes.length >= 7 && strokes.at(-1).construction === true, JSON.stringify(strokes.map((stroke) => stroke.construction)))
  // An unlearned combination is left alone.
  await page.keyboard.press('Control+Shift+F6')
  await sleep(200)
  await drag(...line(7))
  strokes = await readStrokes(8)
  check('an unlearned combination does not run any binding', strokes.length >= 8 && strokes.at(-1).construction === true)
  console.log(JSON.stringify({ strokes: strokes.length }))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`pen buttons electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
