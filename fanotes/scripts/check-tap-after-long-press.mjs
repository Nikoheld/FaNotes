// Check: a long press swallows the click of its own finger, and only that one. It used to swallow every click for 0.4 s after
// the finger lifted, so a quick tap on a button was lost. Real touch layer (src/lib/touchInput.ts) in a small page, real touch
// input through CDP; clicks no browser sends on request (late, or without a usable finger number) are made by the page.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (!existsSync(chromium) || !existsSync(playwrightEntry)) {
  if (process.env.CI) assert.fail('no chromium / playwright-core: this check needs a browser')
  console.log('tap-after-long-press skipped: no chromium / playwright-core')
  process.exit(77)
}
const bundle = await build({ entryPoints: [join(root, 'src/lib/touchInput.ts')], bundle: true, write: false, format: 'iife', globalName: 'touchInput' })
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const failures = []
const check = (name, act, expected) => { try { assert.deepEqual(act, expected); console.log(`ok ${name}`) } catch { failures.push(`${name}: got ${JSON.stringify(act)}, expected ${JSON.stringify(expected)}`) } }

try {
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 400, height: 600 }, hasTouch: true })
    const page = await context.newPage()
    await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>body{margin:0;user-select:none}#menu,#tap{position:absolute;left:0;width:400px;height:200px;touch-action:none}#tap{top:300px}</style><div id="menu"></div><button id="tap">Tap</button>' }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate(() => {
      window.seen = { menus: 0, clicks: [], ids: [], liftedAt: 0, tapAt: 0 }
      window.touchInput.installTouchInput()
      document.querySelector('#menu').addEventListener('contextmenu', (event) => { event.preventDefault(); window.seen.menus += 1 })
      window.addEventListener('pointerdown', (event) => window.seen.ids.push(event.pointerId), true)
      window.addEventListener('pointerup', (event) => { if (window.seen.ids.length === 1) window.seen.liftedAt = event.timeStamp }, true)
      window.addEventListener('click', (event) => { window.seen.tapAt = event.timeStamp }, true)
      for (const id of ['menu', 'tap']) document.querySelector(`#${id}`).addEventListener('click', () => window.seen.clicks.push(id))
      /** A click as a browser may send it; true when the page's controls got it. */
      window.click = (pointerId, pointerType, target = 'menu') => {
        const before = window.seen.clicks.length
        document.querySelector(`#${target}`).dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId, pointerType }))
        return window.seen.clicks.length > before
      }
    })
    const cdp = await context.newCDPSession(page)
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y, id: 1 }] })
    const longPress = async (move) => {
      await touch('touchStart', 60)
      await page.waitForFunction(() => window.seen.menus === 1, null, { timeout: 10_000 })
      if (move) {
        for (let y = 70; y <= 140; y += 10) await touch('touchMove', y)
        // Lifted in full swing, Chromium takes the next tap as stopping that swing and sends no click at all.
        for (let i = 0; i < 4; i += 1) { await delay(50); await touch('touchMove', 140 + (i % 2)) }
      }
      await touch('touchEnd')
    }
    const tap = async () => { await touch('touchStart', 400); await touch('touchEnd') }
    const clicks = async () => { await delay(100); return page.evaluate(() => window.seen.clicks) }
    return { page, touch, longPress, tap, clicks, close: () => context.close() }
  }

  for (const move of [false, true]) {
    const label = move ? 'long press with a move' : 'long press'
    // The tap must come within the 0.4 s that were blocked; on a machine too slow for that the round proves nothing.
    for (let attempt = 1; ; attempt += 1) {
      const p = await open()
      await p.longPress(move); await p.tap()
      const clicks = await p.clicks()
      const gap = await p.page.evaluate(() => Math.round(window.seen.tapAt - window.seen.liftedAt))
      await p.close()
      if (gap >= 350 && attempt < 6) { console.log(`again: the tap came ${gap} ms after the ${label}`); continue }
      check(`${label}: the tap ${gap} ms later reaches the button, the press itself clicks nothing`, { clicks, quick: gap < 350 }, { clicks: ['tap'], quick: true })
      break
    }
  }

  // The click of the finger that pressed long: swallowed at once and also when it comes late.
  for (const wait of [0, 900]) {
    const p = await open()
    await p.longPress(false); await delay(wait)
    check(`the click of the long press itself, ${wait} ms late, stays swallowed`, await p.page.evaluate(() => window.click(window.seen.ids[0], 'touch')), false)
    await p.tap()
    check('and still after a tap with another finger', [await p.clicks(), await p.page.evaluate(() => window.click(window.seen.ids[0], 'touch'))], [['tap'], false])
    await p.close()
  }

  // Clicks that name no finger, or one that never landed: held to the time, as before.
  {
    const p = await open()
    await p.longPress(false)
    // In one go with the lift, so the 0.4 s cannot be over on a slow machine.
    const wanted = [[0, 'touch'], [-1, 'touch'], [-1, ''], [1, 'mouse'], [0, 'mouse'], [9999, 'touch']]
    await p.page.evaluate((list) => {
      window.addEventListener('pointerup', () => queueMicrotask(() => { window.got = list.map(([id, type]) => window.click(id, type)) }), { once: true })
      window.seen.menus = 0
    }, wanted)
    await delay(500)
    await p.longPress(false)
    check(`right after the lift, clicks without a usable finger number stay swallowed (${wanted.map(([id, type]) => `${type || 'none'} ${id}`).join(', ')})`, await p.page.evaluate(() => window.got), wanted.map(() => false))
    await delay(600)
    check('after 0.6 s they count again', await p.page.evaluate((list) => list.map(([id, type]) => window.click(id, type)), wanted), wanted.map(() => true))
    await p.close()
  }

  // A second finger that another part of the page takes for itself: it cancels the long press.
  {
    const p = await open()
    await p.touch('touchStart', 60)
    await p.page.evaluate(() => window.touchInput.cancelTouchLongPress?.())
    await delay(900)
    await p.touch('touchEnd')
    check('a cancelled long press opens no menu', await p.page.evaluate(() => window.seen.menus), 0)
    await p.close()
  }
} finally {
  await browser.close()
}
if (failures.length) { console.error(`FAILED\n${failures.join('\n')}`); process.exit(1) }
console.log('tap after long press: ok')
