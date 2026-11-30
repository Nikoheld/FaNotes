// The public share page paints a long PDF note (N1-SH2): a 450-page PDF without a `pages` array gets a box for
// every page (the page used to stop at page 400), and only the pages near the screen are painted, so the page
// does not hold 450 canvases. Chromium against a fake share API and a synthetic PDF.
// Usage: PLAYWRIGHT_CORE=/path/to/playwright-core [CHROMIUM=/usr/bin/chromium] node scripts/check-share-pdf-pages.mjs
// SHARE_PUBLIC=<dir> serves another copy of fanotes-site/public (to see the check fail on the old page).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makePdf } from './lib/desktop-flow.mjs'

const root = process.env.SHARE_PUBLIC || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fanotes-site', 'public')
const playwrightCore = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const chromium = playwrightCore.chromium ?? playwrightCore.default.chromium
const id = 'a57a1f938cefdafc18808c64784401b1'
const PAGES = 450
const pdf = makePdf(Array.from({ length: PAGES }, () => '[0 0 595 842]'), 'Seite')
const hash = createHash('sha256').update(pdf).digest('hex')
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' }
const record = {
  schemaVersion: 1, id, mode: 'copy', kind: 'note', rootPath: 'Skript.pdf', title: 'Skript',
  notes: [{ path: 'Skript.pdf', title: 'Skript', type: 'pdf', content: '', file: { hash, mime: 'application/pdf', size: pdf.length } }],
  updatedAt: '2026-11-29T10:00:00.000Z', stopped: false, revision: 1,
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (url.pathname === `/api/v1/share/${id}`) return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(record))
  if (url.pathname === `/api/v1/share/${id}/files/${hash}`) return response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(pdf)
  if (url.pathname.startsWith('/api/')) return response.writeHead(404).end()
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/u, '') || 'index.html'
  let file = path.resolve(root, relative)
  if (!file.startsWith(root)) return response.writeHead(403).end()
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
  if (!fs.existsSync(file)) return response.writeHead(404).end()
  response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(fs.readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

let failures = 0
const ok = (label, condition, detail = '') => { if (condition) console.log(`ok - ${label}`); else { failures += 1; console.log(`not ok - ${label}${detail ? `: ${detail}` : ''}`) } }
const until = async (check, timeout = 30_000) => {
  const end = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) return false
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await (await browser.newContext({ locale: 'de-CH', viewport: { width: 1000, height: 700 } })).newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.goto(`${origin}/share/?id=${id}`)
  const holders = () => page.locator('.share-pdf-page').count()
  await until(async () => (await holders()) > 0, 60_000)
  ok(`a box for every one of the ${PAGES} pages`, (await holders()) === PAGES, String(await holders()))
  ok('the last page has its box', (await page.locator(`.share-pdf-page[data-page="${PAGES}"]`).count()) === 1)
  ok('the first page is painted', await until(async () => (await page.locator('.share-pdf-page[data-page="1"] .share-pdf-canvas[data-painted="1"]').count()) === 1))
  const painted = await page.locator('.share-pdf-canvas').count()
  ok('only the pages near the screen hold a canvas', painted > 0 && painted < 40, String(painted))
  ok('a far page is not painted yet', (await page.locator(`.share-pdf-page[data-page="${PAGES}"] .share-pdf-canvas`).count()) === 0)

  await page.evaluate((number) => document.querySelector(`.share-pdf-page[data-page="${number}"]`)?.scrollIntoView({ block: 'center' }), PAGES)
  ok('scrolling to page 450 paints it', await until(async () => (await page.locator(`.share-pdf-page[data-page="${PAGES}"] .share-pdf-canvas[data-painted="1"]`).count()) === 1))
  ok('the first page lets go of its canvas', await until(async () => (await page.locator('.share-pdf-page[data-page="1"] .share-pdf-canvas').count()) === 0))
  const after = await page.locator('.share-pdf-canvas').count()
  ok('still only a few canvases after scrolling', after > 0 && after < 40, String(after))
  ok('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300))
} finally {
  await browser.close()
  server.close()
}
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1) }
console.log('share pdf pages ok')
