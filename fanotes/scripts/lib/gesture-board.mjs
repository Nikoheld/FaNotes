// One real DrawingBoard on a shared note in Chromium (live-ink-harness, `?gesture`) with a friend who draws, erases or changes
// the page in the middle of a gesture. Used by check-live-gesture-grow.mjs and check-live-held-ink.mjs.
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('live gesture checks skipped (no chromium / playwright-core)')
  process.exit(77)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const vite = await createServer({ root, appType: 'spa', logLevel: 'error', cacheDir: mkdtempSync(join(tmpdir(), 'fanotes-gesture-vite-')), server: { host: '127.0.0.1', port: 0, fs: { strict: false } } })
await vite.listen()
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const url = `http://127.0.0.1:${vite.httpServer.address().port}/scripts/live-ink-harness/index.html`
const PAGE = { x: 16, y: 16 }

/** One gesture on a fresh page; `during` happens in its middle. Boxes are [left, top, right, bottom] in px of the sheet. */
export const run = async (gesture, during = 'nothing', heavy = false, after = null) => {
  const context = await browser.newContext({ viewport: { width: 3000, height: 1900 }, locale: 'de-DE' })
  try {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${url}?gesture${heavy ? '&heavy' : ''}&erased`)
    await page.waitForFunction(() => window.__ready === true && window.__strokes(1) >= 4, null, { timeout: 60_000 })
    await page.waitForTimeout(1200)
    const at = (x, y) => [x + PAGE.x, y + PAGE.y]
    const line = async (from, to, steps = 10) => {
      for (let k = 1; k <= steps; k += 1) { await page.mouse.move(...at(from[0] + (to[0] - from[0]) * k / steps, from[1] + (to[1] - from[1]) * k / steps)); await page.waitForTimeout(18) }
    }
    const width = () => page.evaluate(() => document.querySelector('.unified-paper').offsetWidth)
    const event = async () => {
      if (during === 'taller') await page.evaluate(() => { document.querySelector('.unified-paper').style.minHeight = '1900px' })
      else if (during === 'erases') await page.evaluate(() => window.__friendErases('first'))
      else if (during === 'erases mine') await page.evaluate(() => window.__friendErases('down'))
      else if (during === 'version') await page.evaluate(() => window.__arrives())
      else if (during !== 'nothing') await page.evaluate(() => window.__friendDraws(1400, 1800))
      await page.waitForTimeout(700)
    }
    const press = async (label) => { await page.locator(`button[aria-label="${label}"]`).first().click(); await page.waitForTimeout(300) }
    /** What the screen shows of the magenta ink (the picture of a heavy drag included). */
    const seen = async () => {
      const shot = (await page.screenshot({ clip: { ...PAGE, width: 1300, height: 1500 } })).toString('base64')
      return page.evaluate(async (data) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
        const context2d = new OffscreenCanvas(image.width, image.height).getContext('2d')
        context2d.drawImage(image, 0, 0)
        const pixels = context2d.getImageData(0, 0, image.width, image.height).data
        const box = [Infinity, Infinity, -1, -1]
        for (let i = 0; i < pixels.length; i += 4) {
          if (!(pixels[i] > 225 && pixels[i + 1] < 60 && pixels[i + 2] > 225)) continue
          const x = i / 4 % image.width
          const y = Math.floor(i / 4 / image.width)
          box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x + 1); box[3] = Math.max(box[3], y + 1)
        }
        return box
      }, shot)
    }
    const centre = (selector) => page.evaluate(([target, left, top]) => { const box = document.querySelector(target).getBoundingClientRect(); return [box.x + box.width / 2 - left, box.y + box.height / 2 - top] }, [selector, PAGE.x, PAGE.y])
    const result = { gesture, during }
    const drag = async (from, to) => {
      const half = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
      await page.mouse.move(...at(...from))
      await page.mouse.down()
      await line(from, half)
      await event()
      result.waited = await width()
      if (during === 'cancelled') await page.evaluate(() => document.querySelector('.lw-selection-rect').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })))
      if (during === 'left') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      if (during === 'minute') await page.evaluate(() => { const real = performance.now.bind(performance); performance.now = () => real() + 61_000 })
      if (['cancelled', 'left', 'minute'].includes(during)) { await page.waitForTimeout(800); result.after = await width() }
      await line(half, to)
      await page.waitForTimeout(500)
      result.seen = await seen()
      await page.mouse.up()
    }
    if (gesture === 'pen') {
      await page.mouse.move(...at(600, 300))
      await page.mouse.down()
      await line([600, 300], [700, 330])
      await event()
      await line([700, 330], [800, 300])
      await page.mouse.up()
      await page.waitForTimeout(600)
      await page.keyboard.press('Control+z')
    } else if (gesture === 'redo') {
      const ids = () => page.evaluate(() => window.__ids(1))
      // Strokes drawn here have no id: the second is known by its smaller number of points.
      const stroke = async (y, middle) => { await page.mouse.move(...at(600, y)); await page.mouse.down(); await line([600, y], [700, y + 30], middle ? 12 : 4); if (middle) await event(); await line([700, y + 30], [800, y], middle ? 12 : 4); await page.mouse.up(); await page.waitForTimeout(600) }
      result.lists = [await ids()]
      await stroke(300, true); result.lists.push(await ids())
      await stroke(420, false); result.lists.push(await ids())
      for (const key of ['Control+z', 'Control+z', 'Control+y', 'Control+y']) { await page.keyboard.press(key); await page.waitForTimeout(500); result.lists.push(await ids()) }
    } else if (gesture === 'eraser') {
      await press('Radierer')
      await page.mouse.move(...at(800, 700))
      await page.mouse.down()
      await line([800, 700], [800, 780])
      await event()
      await line([800, 780], [880, 760])
      await page.mouse.up()
    } else {
      await press('Lasso')
      await page.mouse.move(...at(240, 440))
      await page.mouse.down()
      for (const [from, to] of [[[240, 440], [560, 440]], [[560, 440], [560, 760]], [[560, 760], [240, 760]], [[240, 760], [240, 450]]]) await line(from, to)
      await page.mouse.up()
      await page.waitForTimeout(400)
      if (gesture === 'move') await drag([400, 600], [550, 680])
      if (gesture === 'resize') { const grip = await centre('[data-handle="se"]'); await drag(grip, [grip[0] + 120, grip[1] + 120]) }
      if (gesture === 'turn') { const grip = await centre('[data-rotate]'); await drag(grip, [grip[0] + 200, grip[1] + 120]) }
      const button = { delete: 'Löschen', button: '90° drehen', recolour: 'Färben', copy: 'Duplizieren' }[gesture]
      if (button) {
        await event()
        result.box = await page.locator('.lw-selection-rect.is-editable').count()
        if (result.box) await press(button)
      }
      if (gesture === 'nudge') {
        await event()
        await page.locator('.lw-drawing-board').first().evaluate((board) => board.focus({ preventScroll: true }))
        for (let k = 0; k < 5; k += 1) await page.keyboard.press('ArrowRight')
      }
      // Moved or turned, undone, (redone,) deleted. `during` happens before the undo, between undo and redo, or before the Delete.
      if (['undo', 'undo a turn', 'undo, then', 'undo, then redo'].includes(gesture)) {
        const ids = () => page.evaluate(() => window.__ids(1))
        const frame = () => page.evaluate(([left, top]) => { const box = document.querySelector('.lw-selection-rect.is-editable')?.getBoundingClientRect(); return box ? [box.left - left, box.top - top, box.right - left, box.bottom - top] : null }, [PAGE.x, PAGE.y])
        const between = async () => {
          if (during !== 'version') return event()
          // Another device's page is made from the one saved here last, and is taken in once nothing here is unsaved.
          await page.waitForFunction(() => window.__saves[1].length > 0, null, { timeout: 15_000 })
          await page.evaluate(() => window.__arrives(window.__saves[1].at(-1)))
          await page.waitForFunction(() => window.__strokes(1) === 5, null, { timeout: 15_000 })
          await page.waitForTimeout(300)
        }
        result.lasso = await frame()
        if (gesture === 'undo a turn') await press('90° drehen')
        else {
          await page.locator('.lw-drawing-board').first().evaluate((board) => board.focus({ preventScroll: true }))
          for (let k = 0; k < 5; k += 1) await page.keyboard.press('ArrowRight')
          await page.waitForTimeout(200)
        }
        result.moved = await frame()
        if (gesture.startsWith('undo a') || gesture === 'undo') await between()
        await page.keyboard.press('Control+z')
        await page.waitForTimeout(300)
        if (gesture.startsWith('undo, then')) await between()
        if (gesture === 'undo, then redo') { await page.keyboard.press('Control+y'); await page.waitForTimeout(300) }
        result.box = await page.locator('.lw-selection-rect.is-editable').count()
        result.frame = await frame()
        result.before = await ids()
        await page.keyboard.press('Delete')
        await page.waitForTimeout(400)
        const left = await ids()
        result.taken = result.before.filter((id) => !left.includes(id))
      }
    }
    if (after) await after({ page, result, at, line, press, seen })
    // The autosave comes a few seconds after the last change; where nothing changes it never comes.
    await page.waitForFunction(() => window.__saves[1].length > 0, null, { timeout: 7000 }).catch(() => {})
    await page.waitForTimeout(3500)
    result.saved = await page.evaluate(() => {
      const last = window.__saves[1].at(-1)
      if (!last) return null
      const box = (color) => {
        const points = last.strokes.filter((stroke) => stroke.color === color).flatMap((stroke) => stroke.points.map((point) => [point.x * last.sourceWidth, point.y * last.sourceHeight, stroke.baseWidth / 2]))
        return points.length ? [Math.min(...points.map(([x, , r]) => x - r)), Math.min(...points.map(([, y, r]) => y - r)), Math.max(...points.map(([x, , r]) => x + r)), Math.max(...points.map(([, y, r]) => y + r))] : null
      }
      const count = (color) => last.strokes.filter((stroke) => stroke.color === color).length
      return { ink: box('#ff00ff'), inks: count('#ff00ff'), bar: box('#00ffff'), bars: count('#00ffff'), strokes: last.strokes.filter((stroke) => !/^x\d/u.test(stroke.id ?? '')).length, colours: last.strokes.map((stroke) => stroke.color).sort().join(' '), friend: count('#ff8800'), width: last.sourceWidth }
    })
    result.sent = await page.evaluate(() => window.__friendSees)
    result.now = await page.evaluate(() => window.__strokes(1))
    result.errors = errors
    return result
  } finally { await context.close() }
}

let bad = 0
let all = 0
export const ok = (name, good, detail) => { all += 1; if (!good) bad += 1; console.log(`${good ? 'PASS' : 'FAIL'} ${name}${detail ? ` -> ${detail}` : ''}`) }
export const apart = (a, b) => (a && b ? Math.max(...a.map((value, k) => Math.abs(value - b[k]))) : Infinity)
export const text = (box) => (box ? box.map((value) => Math.round(value)).join(' ') : 'none')
export const barWhole = ({ saved }) => saved === null || (saved.bars === 1 && apart(saved.bar, [697, 897, 1003, 903]) < 0.5)
const plain = new Map()
export const without = (gesture) => { if (!plain.has(gesture)) plain.set(gesture, run(gesture)); return plain.get(gesture) }

/** Runs the named cases, three at a time, and ends the process. */
export const finish = async (title, cases) => {
  const only = process.argv[2]?.split(',')
  const todo = Object.entries(cases).filter(([name]) => !only || only.some((part) => name.startsWith(part)))
  await Promise.all([0, 1, 2].map(async () => { while (todo.length) { const [name, check] = todo.shift(); await check().catch((error) => ok(name, false, String(error).slice(0, 300))) } }))
  await browser.close()
  await vite.close()
  console.log(`${title}: ${all - bad}/${all} checks passed`)
  process.exit(bad ? 1 : 0)
}
