// Selection drag auto-scroll (MarkdownEditor `selectionDragAutoScroll`): the scroll must stop when the pointer that
// started it is released, even when a second pointer (a palm, a second finger, a pen next to a finger) was pressed and
// released in between. The release listeners used to be `once`, so the other pointer's release consumed them and the
// sheet kept scrolling by itself until the next pointer move.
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

const lines = Array.from({ length: 600 }, (_, index) => `line ${index}`).join('\n')
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
  await page.goto(`${base}?${new URLSearchParams({ content: lines, marks: '0' })}`)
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
    window.__fire = (type, target, init) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: false, pointerType: 'touch', ...init }))
  })
  await page.waitForTimeout(300)
  return page
}
const scrollTop = (page) => page.evaluate(() => window.__surface.scrollTop)

try {
  await test('one pointer: auto-scroll runs at the edge and stops on release', async () => {
    const page = await open()
    const y = await page.evaluate(() => { const r = window.__surface.getBoundingClientRect(); return r.bottom - 4 })
    await page.evaluate((y) => window.__fire('pointerdown', window.__surface, { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: y }), y)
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
      window.__fire('pointerdown', window.__surface, { pointerId: 2, button: 0, buttons: 1, clientX: 400, clientY: y })
    }, y)
    await page.waitForTimeout(150)
    // The first finger lifts; the second one is the tracked pointer and lifts afterwards.
    await page.evaluate(() => window.__fire('pointerup', window, { pointerId: 1, button: 0, buttons: 1 }))
    await page.waitForTimeout(100)
    await page.evaluate(() => window.__fire('pointerup', window, { pointerId: 2, button: 0, buttons: 0 }))
    const stopped = await scrollTop(page)
    await page.waitForTimeout(400)
    assert.equal(await scrollTop(page), stopped, 'the sheet keeps scrolling after every pointer was released')
    await page.close()
  })
} finally {
  await browser.close()
  await server.close()
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('editor-drag-scroll ok')
