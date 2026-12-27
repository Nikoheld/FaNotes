// Selection drag auto-scroll (MarkdownEditor `selectionDragAutoScroll`): the scroll must stop when the pointer that
// started it is released, even when a second pointer (a palm, a second finger, a pen next to a finger) was pressed and
// released in between. The release listeners used to be `once`, so the other pointer's release consumed them and the
// sheet kept scrolling by itself until the next pointer move.
//
// And it starts only with a drag: a press alone, on a tick, a picture, a button on the paper or the text, scrolled the
// page away near the edge and selected text, which the next typed letter then replaced.
// Run: node scripts/check-editor-drag-scroll.mjs   (FANOTES_SKIP_BROWSER=1 skips)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('SKIP  no chromium / playwright-core')
  process.exit(77)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root, appType: 'spa', logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-dragscroll-vite-')),
  server: { host: '127.0.0.1', port: 5300 + Math.floor(Math.random() * 90), strictPort: false, fs: { strict: false }, hmr: false },
  plugins: [noFileWatcher()],
})
await server.listen()
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/word-editor-harness/index.html`

let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}

// Cases with a page of their own run three at a time.
const queue = []
const together = (name, body) => { queue.push([name, body]) }
const runTogether = () => Promise.all([0, 1, 2].map(async () => { while (queue.length) await test(...queue.shift()) }))

const lines = Array.from({ length: 600 }, (_, index) => `line ${index}`).join('\n')
const open = async (content = lines) => {
  const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
  // The app reads pictures of the vault; without this the editor shows their text only.
  await page.addInitScript(() => {
    const picture = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="200" height="60" fill="teal"/></svg>')}`
    window.fanotes = { readAssetDataUrl: async () => picture }
  })
  await page.goto(`${base}?${new URLSearchParams({ content, marks: '0' })}`)
  await page.waitForSelector('.cm-content', { timeout: 60000 })
  // A fixed-height scroller around the editor: the auto-scroll walks up to the first scrollable ancestor.
  await page.evaluate(() => {
    const style = document.createElement('style')
    style.textContent = '.markdown-editor{height:auto !important;overflow:visible !important}.cm-editor{height:auto !important}'
    document.head.append(style)
    const surface = document.querySelector('.unified-note-view')
    surface.style.height = '320px'
    surface.style.overflow = 'auto'
    window.__surface = surface
    window.__fire = (type, target, init) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: false, pointerType: 'pen', ...init }))
  })
  await page.waitForTimeout(300)
  return page
}
const scrollTop = (page) => page.evaluate(() => window.__surface.scrollTop)

try {
  await test('one pointer: auto-scroll runs at the edge and stops on release', async () => {
    const page = await open()
    const y = await page.evaluate(() => { const r = window.__surface.getBoundingClientRect(); return r.bottom - 4 })
    await page.evaluate((y) => {
      window.__fire('pointerdown', window.__surface, { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: y - 10 })
      window.__fire('pointermove', window, { pointerId: 1, buttons: 1, clientX: 400, clientY: y })
    }, y)
    await page.waitForTimeout(250)
    const moving = await scrollTop(page)
    assert.ok(moving > 0, `the sheet scrolls while the pointer rests at the edge (scrollTop ${moving})`)
    await page.evaluate(() => window.__fire('pointerup', window, { pointerId: 1, button: 0, buttons: 0 }))
    const stopped = await scrollTop(page)
    await page.waitForTimeout(300)
    assert.equal(await scrollTop(page), stopped, 'no scrolling after the release')
    await page.close()
  })
  await test('a second pointer released first must not leave the auto-scroll running', async () => {
    const page = await open()
    const y = await page.evaluate(() => { const r = window.__surface.getBoundingClientRect(); return r.bottom - 4 })
    await page.evaluate((y) => {
      window.__fire('pointerdown', window.__surface, { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: y })
      window.__fire('pointerdown', window.__surface, { pointerId: 2, button: 0, buttons: 1, clientX: 400, clientY: y - 10 })
      window.__fire('pointermove', window, { pointerId: 2, buttons: 1, clientX: 400, clientY: y })
    }, y)
    await page.waitForTimeout(150)
    assert.ok(await scrollTop(page) > 0, 'the drag scrolls')
    // The first finger lifts; the second one is the tracked pointer and lifts afterwards.
    await page.evaluate(() => window.__fire('pointerup', window, { pointerId: 1, button: 0, buttons: 1 }))
    await page.waitForTimeout(100)
    await page.evaluate(() => window.__fire('pointerup', window, { pointerId: 2, button: 0, buttons: 0 }))
    const stopped = await scrollTop(page)
    await page.waitForTimeout(400)
    assert.equal(await scrollTop(page), stopped, 'the sheet keeps scrolling after every pointer was released')
    await page.close()
  })

  // ── A press alone, near both edges ──────────────────────────────────────────────────────────────────────────────
  const mixed = Array.from({ length: 200 }, (_, i) => (i === 80 ? '- [ ] a task to tick' : i === 82 ? '![picture](picture.png)' : `row ${i} with some words`)).join('\n')
  const state = (page) => page.evaluate(() => { const [anchor, head] = window.__selection(); return { anchor, head, top: Math.round(window.__surface.scrollTop) } })
  // Brings the element's middle this close to the edge of the page and waits until it stands still.
  const nearEdge = async (page, selector, edge) => {
    const middle = () => page.evaluate(([css, where]) => {
      const surface = window.__surface.getBoundingClientRect()
      const box = document.querySelector(css)?.getBoundingClientRect()
      if (!box) return null
      const goal = where === 'top' ? surface.top + 14 : Math.min(surface.bottom, innerHeight) - 14
      const off = box.top + box.height / 2 - goal
      if (Math.abs(off) > 1) window.__surface.scrollTop += off
      return { x: box.left + Math.min(box.width / 2, 60), y: box.top + box.height / 2, off }
    }, [selector, edge])
    let at = null
    for (let calm = 0, turn = 0; calm < 3 && turn < 80; turn += 1) { at = await middle(); calm = at && Math.abs(at.off) <= 1 ? calm + 1 : 0; await page.waitForTimeout(40) }
    assert.ok(at, `${selector} is on the page`)
    return at
  }
  const TARGETS = [['a tick', '.cm-content input[type="checkbox"], .cm-content [role="checkbox"]'], ['a picture', '.cm-content .cm-live-image'], ['a button on the paper', '#on-paper']]
  for (const [what, selector] of TARGETS) for (const edge of ['top', 'bottom']) for (const selected of [false, true]) {
    together(`holding ${what} at the ${edge} edge${selected ? ' with text selected' : ''}: page, caret and text stay`, async () => {
      const page = await open(mixed)
      const row = mixed.indexOf('row 84')
      await page.evaluate(([from, to]) => {
        document.querySelector('.cm-content').focus(); window.__setSelection(from, to)
        window.__surface.scrollTop = document.querySelector('.cm-content').scrollHeight * 80 / 200
      }, [row, selected ? row + 6 : row])
      await page.waitForTimeout(300)
      if (selector === '#on-paper') await page.evaluate(() => {
        // Like a section button of the ink board: beside the editor in the page, over the text.
        window.__surface.style.position = 'relative'
        const button = document.createElement('button')
        button.id = 'on-paper'; button.textContent = 'x'
        button.style.cssText = `position:absolute;left:300px;width:30px;height:30px;z-index:50;top:${window.__surface.scrollTop + 150}px`
        button.addEventListener('mousedown', (event) => event.preventDefault())
        window.__surface.append(button)
      })
      const at = await nearEdge(page, selector, edge)
      const before = await state(page)
      const text = await page.evaluate(() => window.__text())
      assert.equal(await page.evaluate(([x, y, css]) => Boolean(document.elementFromPoint(x, y)?.closest(css)), [at.x, at.y, selector]), true, 'the pointer is on it')
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      await page.waitForTimeout(250)
      const held = await state(page)
      assert.equal(held.top, before.top, `the page stays (${JSON.stringify(before)} -> ${JSON.stringify(held)})`)
      // The editor's own: a press on a picture puts the caret at the picture. Everything else leaves it alone.
      const picture = mixed.indexOf('![picture]')
      const atPicture = held.anchor >= picture && held.anchor <= picture + '![picture](picture.png)'.length
      if (what === 'a picture') assert.ok(held.anchor === held.head && atPicture, `the caret is at the picture, nothing is selected (${held.anchor} to ${held.head})`)
      else assert.deepEqual([held.anchor, held.head], [before.anchor, before.head], 'caret and selection stay')
      await page.mouse.up()
      await page.waitForTimeout(100)
      const now = await page.evaluate(() => window.__text())
      const caret = await state(page)
      await page.keyboard.type('Q')
      const from = Math.min(caret.anchor, caret.head); const to = Math.max(caret.anchor, caret.head)
      assert.deepEqual([caret.anchor, caret.head], [held.anchor, held.head], 'caret and selection stay after the release')
      assert.equal(await page.evaluate(() => window.__text()), `${now.slice(0, from)}Q${now.slice(to)}`, 'the letter lands at the caret and replaces nothing else')
      assert.equal(now.replace('[x]', '[ ]'), text, 'the press changes no text but the tick')
      await page.close()
    })
  }
  for (const edge of ['top', 'bottom']) together(`holding the text at the ${edge} edge: the caret goes there, the page stays`, async () => {
    const page = await open(mixed)
    await page.evaluate(() => { window.__surface.scrollTop = 900 })
    await page.waitForTimeout(300)
    const at = await page.evaluate((where) => { const r = window.__surface.getBoundingClientRect(); return { x: r.left + 90, y: where === 'top' ? Math.max(0, r.top) + 14 : Math.min(innerHeight, r.bottom) - 14 } }, edge)
    const before = await state(page)
    await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.waitForTimeout(250)
    const held = await state(page)
    await page.mouse.up()
    assert.equal(held.top, before.top, 'the page stays')
    assert.equal(held.anchor, held.head, 'nothing is selected')
    await page.close()
  })

  // ── A real drag of selected text, to both edges ─────────────────────────────────────────────────────────────────
  for (const pointerType of ['mouse', 'pen']) for (const edge of ['top', 'bottom']) for (const outside of [false, true]) {
    together(`dragging a selection (${pointerType}) to the ${edge}${outside ? ' and out of the window' : ''}: the page scrolls along until the release`, async () => {
      const page = await open(mixed)
      await page.evaluate(() => { window.__surface.scrollTop = 1200 })
      await page.waitForTimeout(300)
      const cdp = await page.context().newCDPSession(page)
      const send = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1, pointerType })
      const box = await page.evaluate(() => { const r = window.__surface.getBoundingClientRect(); return { left: r.left, top: Math.max(0, r.top), bottom: Math.min(innerHeight, r.bottom), high: innerHeight } })
      const middle = (box.top + box.bottom) / 2
      const end = outside ? (edge === 'top' ? -30 : box.high + 30) : (edge === 'top' ? box.top + 8 : box.bottom - 8)
      const before = await state(page)
      await send('mouseMoved', box.left + 120, middle, 0)
      await send('mousePressed', box.left + 120, middle, 1)
      for (let i = 1; i <= 8; i += 1) { await send('mouseMoved', box.left + 120, middle + (end - middle) * i / 8, 1); await page.waitForTimeout(15) }
      await page.waitForTimeout(350)
      const held = await state(page)
      const way = edge === 'top' ? -1 : 1
      assert.ok((held.top - before.top) * way > 60, `the page scrolls along (${before.top} -> ${held.top})`)
      assert.ok((held.head - held.anchor) * way > 0, `the text is selected (${held.anchor} to ${held.head})`)
      await send('mouseReleased', box.left + 120, end, 0)
      const stopped = await state(page)
      await page.waitForTimeout(250)
      assert.equal((await state(page)).top, stopped.top, 'it stops with the release')
      await page.close()
    })
  }
  together('a finger that moves the page from the edge selects nothing', async () => {
    const page = await open(mixed)
    const row = mixed.indexOf('row 60')
    await page.evaluate((at) => { document.querySelector('.cm-content').focus(); window.__setSelection(at); window.__surface.scrollTop = 1200 }, row)
    await page.waitForTimeout(300)
    const cdp = await page.context().newCDPSession(page)
    const box = await page.evaluate(() => { const r = window.__surface.getBoundingClientRect(); return { left: r.left, top: Math.max(0, r.top) } })
    const finger = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.left + 120, y, id: 1 }] })
    await finger('touchStart', box.top + 10)
    for (let i = 1; i <= 10; i += 1) { await finger('touchMove', box.top + 10 + i * 6); await page.waitForTimeout(16) }
    await finger('touchEnd')
    await page.waitForTimeout(200)
    const after = await state(page)
    assert.deepEqual([after.anchor, after.head], [row, row])
    await page.close()
  })
  together('the window loses the pointer without a release: the scrolling stops', async () => {
    const page = await open()
    await page.evaluate(() => {
      const y = window.__surface.getBoundingClientRect().bottom - 4
      window.__fire('pointerdown', window.__surface, { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: y - 10 })
      window.__fire('pointermove', window, { pointerId: 1, buttons: 1, clientX: 400, clientY: y })
    })
    await page.waitForTimeout(150)
    assert.ok(await scrollTop(page) > 0)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    const stopped = await scrollTop(page)
    await page.waitForTimeout(250)
    assert.equal(await scrollTop(page), stopped)
    await page.close()
  })
  await runTogether()
} finally {
  await browser.close()
  await server.close()
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('editor-drag-scroll ok')
