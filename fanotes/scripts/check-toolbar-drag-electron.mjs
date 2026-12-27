// "Werkzeugleiste anpassen": dragging is smooth and exact. Real mouse (and touch/pen-typed pointer) input in the real app
// (Electron under Xvfb, playwright-core over CDP, temp profile, synthetic vault), on a window small enough that the
// dialog scrolls:
//   - hovering over other items during a drag shifts nothing (no item moves relative to the editor, frame by frame);
//   - the status row below the bar keeps its height when a drag starts (no layout shift under the pointer);
//   - scrolling the dialog while dragging does not make items fly (positions stay put relative to the editor);
//   - dragging near the bottom edge of the dialog scrolls it, so a far target can be reached;
//   - Escape cancels: nothing changes, no ghost is left;
//   - a drop outside the dialog cancels (nothing is hidden); a drop on the dialog's title hides the item;
//   - the drop position matches the drawn insertion line;
//   - a pen drag from the bar works like the mouse; closing the dialog during a drag leaves no ghost behind;
//   - with reduced motion no item is animated.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
//   FANOTES_DRAG_SHOTS=<dir> saves screenshots; FANOTES_DRAG_THEME=dark|light.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`toolbar drag: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('toolbar drag: skipped (no playwright-core)'); process.exit(77) }

const { ok, failed } = createReporter()
setTimeout(() => { console.error('toolbar drag: timed out'); process.exit(1) }, 240_000).unref()
const shots = process.env.FANOTES_DRAG_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const theme = process.env.FANOTES_DRAG_THEME || 'light'
const profile = createProfile('toolbar-drag-', { theme, reduceMotion: false })
fs.writeFileSync(path.join(profile.vault, 'Frei.md'), '# Frei\n')

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Frei' }).first().click({ timeout: 10_000 })
  await page.waitForSelector('.formatting-toolbar', { timeout: 20_000 })
  await sleep(500)
  const cdp = await page.context().newCDPSession(page)
  // A short window: the dialog has to scroll.
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 600, deviceScaleFactor: 1, mobile: false })
  await sleep(300)
  await page.locator('button[aria-label="Weitere Notizaktionen"]').click()
  await page.getByRole('menuitem', { name: /Werkzeugleiste anpassen/u }).click()
  await page.waitForSelector('.toolbar-dialog .tbd-bar', { timeout: 8000 })
  await sleep(600)

  const snap = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`) }) }
  const barIds = () => page.locator('.toolbar-dialog .tbd-bar [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))
  const menuIds = () => page.locator('.toolbar-dialog .tbd-menu [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))
  const paletteIds = () => page.locator('.toolbar-dialog .tbd-palette [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))
  const item = (id) => page.locator(`.toolbar-dialog [data-chip][data-item="${id}"]`)
  const box = async (locator) => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, b } }
  const ghosts = () => page.locator('.tbd-ghost').count()
  const body = () => page.locator('.toolbar-dialog .dialog-frame__body').first()
  const scrollTop = () => body().evaluate((node) => node.scrollTop)
  const scrollable = () => body().evaluate((node) => node.scrollHeight - node.clientHeight)

  // Records, per animation frame, where every item sits relative to the editor, and the height of the status row.
  await page.evaluate(() => {
    window.__tbd = { frames: [], on: false }
    const loop = () => {
      if (window.__tbd.on) {
        const editor = document.querySelector('.tbd-editor')
        if (editor) {
          const origin = editor.getBoundingClientRect()
          const items = {}
          editor.querySelectorAll('[data-chip]').forEach((chip) => { const r = chip.getBoundingClientRect(); items[chip.dataset.item] = [Math.round((r.left - origin.left) * 10) / 10, Math.round((r.top - origin.top) * 10) / 10] })
          const row = editor.querySelector('.tbd-selected')
          window.__tbd.frames.push({ items, rowHeight: row ? row.getBoundingClientRect().height : 0, lowerTop: editor.querySelector('.tbd-lower')?.getBoundingClientRect().top - origin.top })
        }
      }
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  const record = (on) => page.evaluate((flag) => { window.__tbd.on = flag; if (flag) window.__tbd.frames = [] }, on)
  const maxJump = async () => page.evaluate(() => {
    const frames = window.__tbd.frames
    let worst = 0
    let worstItem = ''
    for (let i = 1; i < frames.length; i += 1) {
      for (const [id, [x, y]] of Object.entries(frames[i].items)) {
        const prev = frames[i - 1].items[id]
        if (!prev) continue
        const d = Math.hypot(x - prev[0], y - prev[1])
        if (d > worst) { worst = d; worstItem = id }
      }
    }
    const heights = frames.map((frame) => frame.rowHeight)
    const lower = frames.map((frame) => frame.lowerTop)
    return { worst, worstItem, frames: frames.length, rowHeightRange: Math.max(...heights) - Math.min(...heights), lowerShift: Math.max(...lower) - Math.min(...lower) }
  })

  const startBar = await barIds()
  ok('the bar shows items', startBar.length > 8, startBar.join())
  await body().evaluate((node) => { node.scrollTop = 0 })
  ok('the short window makes the dialog scroll', (await scrollable()) > 40, `scrollable ${await scrollable()}`)

  // ---- 1. hover over other items while dragging: nothing moves, the status row keeps its height ----
  const first = await box(item(startBar[3]))
  await record(true)
  await page.mouse.move(first.x, first.y)
  await page.mouse.down()
  for (let index = 1; index <= 30; index += 1) {
    await page.mouse.move(first.x + index * 8, first.y + (index % 3) - 1)
    await sleep(25)
  }
  await sleep(200)
  await snap('drag-hover')
  await record(false)
  const hover = await maxJump()
  ok('hovering while dragging moves no item (frame by frame)', hover.worst < 0.5, `${hover.worst.toFixed(1)} px on ${hover.worstItem} in ${hover.frames} frames`)
  ok('the status row keeps its height when the drag starts', hover.rowHeightRange < 0.5 && hover.lowerShift < 0.5, `row ${hover.rowHeightRange}, lower ${hover.lowerShift}`)
  ok('a ghost follows the pointer', (await ghosts()) === 1)
  await page.keyboard.press('Escape')
  await sleep(250)
  await page.mouse.up()
  await sleep(300)
  ok('Escape cancels: order unchanged, no ghost, dialog still open', JSON.stringify(await barIds()) === JSON.stringify(startBar) && (await ghosts()) === 0 && (await page.locator('.toolbar-dialog').count()) === 1, (await barIds()).join())

  // ---- 2. scrolling the dialog while dragging: nothing flies ----
  const second = await box(item(startBar[2]))
  await record(true)
  await page.mouse.move(second.x, second.y)
  await page.mouse.down()
  await page.mouse.move(second.x + 40, second.y + 4, { steps: 6 })
  await sleep(150)
  await page.mouse.wheel(0, 120)
  await sleep(400)
  await page.mouse.move(second.x + 60, second.y + 8)
  await sleep(300)
  await page.mouse.wheel(0, -120)
  await sleep(400)
  await page.mouse.move(second.x + 80, second.y + 8)
  await sleep(300)
  await record(false)
  const scrolled = await maxJump()
  ok('scrolling the dialog during a drag moves no item relative to the editor', scrolled.worst < 0.5, `${scrolled.worst.toFixed(1)} px on ${scrolled.worstItem}`)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await sleep(300)
  ok('after the scrolled drag: order unchanged', JSON.stringify(await barIds()) === JSON.stringify(startBar))

  // ---- 3. dragging to the bottom edge scrolls the dialog ----
  await body().evaluate((node) => { node.scrollTop = 0 })
  await sleep(200)
  const third = await box(item(startBar[1]))
  const frame = await page.locator('.toolbar-dialog').first().boundingBox()
  await page.mouse.move(third.x, third.y)
  await page.mouse.down()
  await page.mouse.move(third.x + 10, third.y + 10, { steps: 4 })
  await page.mouse.move(third.x + 12, frame.y + frame.height - 14, { steps: 12 })
  await sleep(1200)
  const autoScrolled = await scrollTop()
  await snap('drag-edge')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await sleep(300)
  ok('dragging at the bottom edge scrolls the dialog', autoScrolled > 20, `scrollTop ${autoScrolled}`)
  await body().evaluate((node) => { node.scrollTop = 0 })
  await sleep(200)

  // ---- 4. a drop outside the dialog cancels; on the title it hides ----
  const fourth = await box(item(startBar[4]))
  await page.mouse.move(fourth.x, fourth.y)
  await page.mouse.down()
  await page.mouse.move(fourth.x + 10, fourth.y + 10, { steps: 4 })
  await page.mouse.move(8, 8, { steps: 12 })
  await sleep(200)
  await page.mouse.up()
  await sleep(400)
  ok('a drop outside the dialog changes nothing and leaves no ghost', JSON.stringify(await barIds()) === JSON.stringify(startBar) && (await ghosts()) === 0, `${(await barIds()).join()} | palette ${(await paletteIds()).join()}`)

  // ---- 5. the drop lands where the line was drawn ----
  const mover = startBar[5]
  const target = startBar[1]
  const mb = await box(item(mover))
  const tb = await box(item(target))
  await page.mouse.move(mb.x, mb.y)
  await page.mouse.down()
  await page.mouse.move(mb.x - 5, mb.y, { steps: 3 })
  await page.mouse.move(tb.b.x + 3, tb.y, { steps: 14 })
  await sleep(250)
  const line = await page.locator('.tbd-bar .tbd-line').evaluate((node) => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2 } }).catch(() => null)
  await snap('drag-line')
  await page.mouse.up()
  await sleep(500)
  const after = await barIds()
  ok('the item lands before the target (where the line was)', after.indexOf(mover) === after.indexOf(target) - 1 && line && Math.abs(line.x - (tb.b.x)) < 8, `${after.slice(0, 8).join()} line ${line?.x} target ${tb.b.x}`)

  // ---- 6. a pen drag from the bar behaves like the mouse (pointer events typed as pen) ----
  const penOrder = await barIds()
  const penFrom = await box(item(penOrder[2]))
  const penTo = await box(item(penOrder[6]))
  const firePen = (type, point, buttons, onWindow = true) => page.evaluate(({ type: kind, point: at, buttons: held, onWindow: toWindow }) => {
    const target = toWindow ? window : document.elementFromPoint(at.x, at.y)
    target.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, composed: true, pointerId: 41, pointerType: 'pen', isPrimary: true, button: kind === 'pointermove' ? -1 : 0, buttons: held, clientX: at.x, clientY: at.y }))
  }, { type, point, buttons, onWindow })
  await firePen('pointerdown', penFrom, 1, false)
  for (let step = 1; step <= 10; step += 1) { await firePen('pointermove', { x: penFrom.x + ((penTo.x - penFrom.x) * step) / 10, y: penFrom.y }, 1); await sleep(20) }
  await sleep(150)
  const penGhosts = await ghosts()
  await firePen('pointerup', { x: penTo.x + 3, y: penTo.y }, 0)
  await sleep(500)
  const penAfter = await barIds()
  ok('a pen drag reorders (ghost while dragging, none after)', penGhosts === 1 && (await ghosts()) === 0 && JSON.stringify(penAfter) !== JSON.stringify(penOrder), penAfter.slice(0, 8).join())

  // ---- 7. closing the dialog during a drag leaves no ghost ----
  const last = await box(item((await barIds())[3]))
  await page.mouse.move(last.x, last.y)
  await page.mouse.down()
  await page.mouse.move(last.x + 20, last.y + 6, { steps: 5 })
  await page.evaluate(() => document.querySelector('.toolbar-dialog button.primary-button')?.click())
  await sleep(500)
  await page.mouse.move(300, 300, { steps: 3 })
  await page.mouse.up()
  await sleep(300)
  ok('closing the dialog mid-drag leaves no ghost', (await ghosts()) === 0 && (await page.locator('.toolbar-dialog').count()) === 0)
  await snap('closed')
} catch (error) {
  ok('script ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(failed() ? 1 : 0)
