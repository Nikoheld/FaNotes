// The editor loads KaTeX and the spell checker lazily. A chunk that fails to load (offline web build, damaged
// install) must not raise unhandled rejections on every edit, and a failed KaTeX import must not be cached for good:
// math renders once the chunk is reachable again. Run: node scripts/check-editor-lazy-failures.mjs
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
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-lazyfail-vite-')),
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
const open = async (content, blocked) => {
  const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  const state = { blocked }
  await page.route((url) => blocked.test(url.pathname) || blocked.test(url.search), (route) => (state.blocked ? route.abort() : route.continue()))
  await page.goto(`${base}?${new URLSearchParams({ content, marks: '1' })}`)
  await page.waitForSelector('.cm-content', { timeout: 60000 })
  return { page, errors, state }
}

try {
  await test('a spell checker chunk that cannot load raises no unhandled rejection', async () => {
    const { page, errors } = await open('Hallo Welt', /\/src\/lib\/spelling\.ts$/u)
    await page.focus('.cm-content')
    await page.keyboard.type(' und mehr Text')
    await page.waitForTimeout(1500)
    assert.deepEqual(errors, [], 'no page errors')
    await page.close()
  })
  await test('a failed KaTeX import is not cached: math renders after the chunk is reachable', async () => {
    const note = 'Text\n\n$$\nx^2\n$$\n\nEnde\n'
    const { page, errors, state } = await open(note, /katex/u)
    await page.waitForTimeout(1200)
    assert.deepEqual(errors, [], 'no page errors while KaTeX is unreachable')
    state.blocked = false
    // Leave and re-enter the block so its widget is built again.
    await page.evaluate(() => window.__setSelection(0))
    await page.evaluate(() => window.__setSelection(7))
    await page.evaluate(() => window.__setSelection(0))
    await page.waitForSelector('.cm-live-math-block .katex', { timeout: 15000 })
    await page.close()
  })
} finally {
  await browser.close()
  await server.close()
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('editor-lazy-failures ok')
