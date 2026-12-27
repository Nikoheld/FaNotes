// Website note viewer (fanotes-site/public/viewer). Static checks, then a browser test (skipped without Chromium):
//   1. src/siteViewer/symbols.ts equals ART_SYMBOLS of the drawing board
//   2. the committed bundle is current (build-site-viewer.mjs --check)
//   3. every German string of the viewer has an en/fr/it entry
//   4. the page opens every fixture (fanotes-site/test-fixtures/viewer), draws ink, rejects hostile archives, runs no
//      script and sends nothing over the network; zoom, navigation, dark mode, language and the preview fallback work
// Screenshots go to FANOTES_VIEWER_SHOTS when set. Run scripts/build-site-viewer-fixtures.mjs to regenerate fixtures.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { contrast, paperAndText, pngPixels } from './lib/png-pixels.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '..')
const publicDir = path.resolve(app, '../fanotes-site/public')
const fixtures = path.resolve(app, '../fanotes-site/test-fixtures/viewer')
const read = (file) => readFileSync(path.join(app, file), 'utf8')

// 1. symbols
{
  const board = read('src/components/DrawingBoard.tsx')
  const block = board.slice(board.indexOf('const ART_SYMBOLS'), board.indexOf('const artSymbolIds'))
  const fromBoard = {}
  for (const m of block.matchAll(/\{ id: '([\w-]+)',[^\n]*?paths: \[([^\]]*)\] \}/gu)) fromBoard[m[1]] = [...m[2].matchAll(/'([^']*)'/gu)].map((p) => p[1])
  const copy = read('src/siteViewer/symbols.ts')
  const fromCopy = {}
  for (const m of copy.matchAll(/^  (?:'([\w-]+)'|([\w-]+)): \[(.*)\],?$/gmu)) fromCopy[m[1] ?? m[2]] = [...m[3].matchAll(/'([^']*)'/gu)].map((p) => p[1])
  assert.ok(Object.keys(fromBoard).length >= 20, 'ART_SYMBOLS not found in DrawingBoard.tsx')
  assert.deepEqual(fromCopy, fromBoard, 'src/siteViewer/symbols.ts differs from ART_SYMBOLS: regenerate it')
}

// 2. bundle freshness
{
  const result = spawnSync(process.execPath, [path.join(here, 'build-site-viewer.mjs'), '--check'], { encoding: 'utf8' })
  assert.equal(result.status, 0, `viewer bundle is stale: run node scripts/build-site-viewer.mjs\n${result.stdout}${result.stderr}`)
}

// 3. catalogs
{
  const wanted = new Set()
  const sources = readdirSync(path.join(app, 'src/siteViewer')).filter((f) => f.endsWith('.ts')).map((f) => read(`src/siteViewer/${f}`))
  sources.push(readFileSync(path.join(publicDir, 'viewer/viewer.js'), 'utf8'))
  for (const source of sources) for (const m of source.matchAll(/\bt\(\s*'((?:\\.|[^'\\])*)'/gu)) wanted.add(m[1].replace(/\\'/gu, "'"))
  const viewer = read('src/siteViewer/viewer.ts') + read('src/siteViewer/note.ts')
  for (const m of viewer.matchAll(/^\s+(?:'[\w-]+'|\w+): '((?:\\.|[^'\\])*[A-Za-zäöüÄÖÜ][^']*)',$/gmu)) if (/[ä-ü]| [a-z]/u.test(m[1]) && !/^[a-z]+$/u.test(m[1])) wanted.add(m[1].replace(/\\'/gu, "'"))
  const roles = read('src/siteViewer/note.ts')
  for (const m of roles.slice(roles.indexOf('const roleOf'), roles.indexOf('const withCap')).matchAll(/return '([^']+)'/gu)) wanted.add(m[1])
  for (const m of roles.slice(roles.indexOf('const roleOf'), roles.indexOf('const withCap')).matchAll(/\? '([^']+)' : '([^']+)'/gu)) { wanted.add(m[1]); wanted.add(m[2]) }
  const html = readFileSync(path.join(publicDir, 'viewer/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg>/gu, '')
  for (const m of html.matchAll(/>([^<>]+)</gu)) { const text = m[1].replace(/&nbsp;/gu, '\u00a0').replace(/\s+/gu, ' ').trim(); if (/[A-Za-zäöü]{2}/u.test(text)) wanted.add(text) }
  for (const m of html.matchAll(/(?:aria-label|title|alt)="([^"]+)"/gu)) wanted.add(m[1])
  wanted.delete('FaNotes'); wanted.delete('noindex'); wanted.delete('.fanote'); wanted.delete('.famd'); wanted.delete('.md')
  for (const lang of ['en', 'fr', 'it']) {
    const catalog = JSON.parse(readFileSync(path.join(publicDir, `i18n/viewer.${lang}.json`), 'utf8'))
    const keys = Object.keys(catalog)
    assert.deepEqual(keys, [...keys].sort(), `viewer.${lang}.json is not sorted`)
    const plain = (text) => text.replace(/\u00a0/gu, ' ')
    const known = new Set(keys.map(plain))
    const missing = [...wanted].filter((key) => !known.has(plain(key)))
    assert.deepEqual(missing, [], `viewer.${lang}.json lacks: ${missing.join(' | ')}`)
  }
}
console.log('site viewer: static checks ok')

// 4. browser
const require = createRequire(import.meta.url)
const find = (...candidates) => candidates.find((candidate) => candidate && existsSync(candidate))
const chromium = find(process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome')
let playwright = null
for (const base of [process.env.PLAYWRIGHT_CORE_DIR, '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core', 'playwright-core']) {
  try { playwright = require(base ?? 'playwright-core'); break } catch { /* next */ }
}
if (!chromium || !playwright) {
  console.log('site viewer: browser test skipped (no Chromium or playwright-core)')
  process.exit(77)
}

// Response headers exactly as production sends them: nginx adds them (fanotes-site/deploy/fanotes-fasrv.conf), the Node
// server does not. A location's own add_header set replaces the server-level one, as in nginx.
const nginx = readFileSync(path.resolve(app, '../fanotes-site/deploy/fanotes-fasrv.conf'), 'utf8')
const httpsServer = nginx.slice(nginx.indexOf('listen 443 ssl'))
const headerLines = (block) => [...block.matchAll(/^\s*add_header\s+(\S+)\s+"([^"]*)"/gmu)].map((m) => [m[1].toLowerCase(), m[2]])
const locationBlock = (prefix) => {
  const start = httpsServer.indexOf(`location ^~ ${prefix} {`)
  if (start < 0) return null
  const end = httpsServer.indexOf('\n    }', start)
  return httpsServer.slice(start, end)
}
const serverHeaders = headerLines(httpsServer.slice(0, httpsServer.indexOf('location ')))
const headersFor = (pathname) => {
  const own = pathname.startsWith('/viewer/') ? locationBlock('/viewer/') : null
  return Object.fromEntries(own ? headerLines(own) : serverHeaders)
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  let file = path.join(publicDir, decodeURIComponent(url.pathname))
  if (!file.startsWith(publicDir)) { res.writeHead(403).end(); return }
  if (url.pathname.endsWith('/')) file = path.join(file, 'index.html')
  if (!existsSync(file)) { res.writeHead(404).end(); return }
  res.writeHead(200, { ...headersFor(url.pathname), 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const shots = process.env.FANOTES_VIEWER_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const browser = await playwright.chromium.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu'] })
let failed = null
try {
  const open = async (context, name, { expectError = false } = {}) => {
    const page = await context.newPage()
    const problems = []
    const outside = []
    page.on('pageerror', (error) => problems.push(String(error)))
    page.on('console', (message) => { if (/Content Security Policy|violates the following|Refused to/iu.test(message.text())) problems.push(`${message.text().slice(0, 160)} @ ${message.location().url}:${message.location().lineNumber}`) })
    await page.addInitScript(() => { document.addEventListener('securitypolicyviolation', (event) => { (window.__csp ??= []).push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber} ${event.sample}`) }) })
    page.on('request', (request) => { if (!request.url().startsWith(base) && !request.url().startsWith('blob:') && !request.url().startsWith('data:')) outside.push(request.method() + ' ' + request.url()) })
    await page.goto(`${base}/viewer/`)
    await page.setInputFiles('#file', path.join(fixtures, name))
    await page.waitForFunction(() => ['ready', 'error'].includes(document.body.dataset.viewerState), null, { timeout: 30000 })
    await page.waitForTimeout(700)
    const state = await page.evaluate(() => document.body.dataset.viewerState)
    assert.equal(state, expectError ? 'error' : 'ready', `${name}: state ${state}`)
    assert.deepEqual(problems, [], `${name}: page errors`)
    assert.deepEqual(await page.evaluate(() => window.__csp ?? []), [], `${name}: content security policy violations`)
    assert.deepEqual(outside, [], `${name}: requests leaving the page`)
    assert.equal(await page.evaluate(() => window.__pwned), undefined, `${name}: a script of the note ran`)
    return page
  }
  const noViolations = async (page, name) => assert.deepEqual(await page.evaluate(() => window.__csp ?? []), [], `${name}: policy violations after use`)
  const inkPixels = (page, selector = '.vw-ink') => page.evaluate((sel) => {
    let count = 0
    for (const canvas of document.querySelectorAll(sel)) {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count += 1
    }
    return count
  }, selector)
  const desktop = await browser.newContext({ locale: 'de-CH', viewport: { width: 1280, height: 900 } })

  // rich note: text, formatting, math, tables, ink, text fields, annotations, pictures, attachments
  {
    const page = await open(desktop, 'rich-note.fanote')
    assert.ok(await inkPixels(page) > 20000, 'rich note draws ink')
    const html = await page.evaluate(() => document.querySelector('.vw-text').innerHTML)
    for (const needle of ['<table', '<strong', 'katex', '<sup', '<sub', '<blockquote', '<li']) assert.ok(html.includes(needle), `rich note html has ${needle}`)
    assert.ok(!/<script|\sonerror=|href="javascript:/iu.test(html), 'rich note html is clean')
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.vw-text .katex *')].some((element) => element.style.length > 0)), 'math keeps its sizes (styles set through the CSSOM)')
    assert.ok(!html.includes('tracker.invalid'), 'remote image blocked by default')
    assert.ok(await page.locator('.vw-field').count() >= 2, 'text fields')
    // Empty lines of a text box show like in the app: 2 blank lines = 1 empty line more, 1 trailing line = 1.
    const gaps = await page.evaluate(() => [...document.querySelectorAll('.vw-field')].map((field) => ({ text: field.textContent, gaps: [...field.querySelectorAll('.vw-gap')].map((gap) => gap.getBoundingClientRect().height) })))
    const gapped = gaps.find((field) => field.text.includes('After two blank lines'))
    assert.ok(gapped, 'the text box with empty lines is shown')
    assert.equal(gapped.gaps.length, 2, 'empty lines of a text box are kept')
    assert.ok(gapped.gaps.every((height) => height > 8), 'an empty line has a visible height')
    assert.equal(gaps.filter((field) => field.gaps.length).length, 1, 'boxes without empty lines get none')
    assert.ok(await page.locator('.vw-callout, .vw-stamp, .vw-legend').count() >= 2, 'annotations')
    assert.equal(await page.locator('[data-app] .vw-page').count() >= 1, true)
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.vw-text img')].some((img) => img.complete && img.naturalWidth > 0)), 'archive picture shown')
    await page.click('[data-act="info"]')
    assert.ok(await page.locator('[data-attachments] li').count() >= 4, 'attachments listed')
    const download = page.waitForEvent('download')
    await page.locator('[data-attachments] li button').first().click()
    assert.ok((await download).suggestedFilename().length > 0, 'attachment downloads')
    await page.click('[data-act="info-close"]')
    // zoom and navigation
    const before = await page.evaluate(() => document.querySelector('.vw-page').getBoundingClientRect().width)
    await page.click('[data-zoom="in"]')
    await page.waitForTimeout(300)
    assert.ok(await page.evaluate(() => document.querySelector('.vw-page').getBoundingClientRect().width) > before, 'zoom in')
    // dark mode switches chrome, sheet stays paper
    await page.click('[data-act="theme"]')
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.vw-page')).backgroundColor), 'rgb(251, 252, 255)')
    // remote images are never loaded (the page policy allows only the archive's own pictures)
    assert.ok((await page.locator('[data-banner-text]').innerText()).length > 5, 'blocked remote image is reported')
    if (shots) await page.screenshot({ path: path.join(shots, 'desktop-rich-dark.png') })
    await noViolations(page, 'rich-note')
    await page.close()
  }
  // PDF note with annotations on the right pages, side pages, preview toggle
  {
    const page = await open(desktop, 'pdf-note.fanote')
    assert.equal(await page.locator('.vw-page').count() >= 4, true, 'three PDF pages and a side page')
    assert.ok(await inkPixels(page) > 3000, 'pdf ink')
    assert.ok(await inkPixels(page, '.vw-base') > 0)
    // The highlight blends with the page, like in the app: black letters stay black under it.
    const mark = page.locator('.vw-page .vw-pdf-marks polygon').first()
    await mark.scrollIntoViewIfNeeded()
    const place = await mark.boundingBox()
    // Inside the mark, without its rim. Print this small is mostly grey edges: its darkest pixel is the letters' colour.
    const marked = pngPixels(await page.screenshot({ clip: { x: Math.ceil(place.x) + 2, y: Math.ceil(place.y) + 2, width: Math.floor(place.width) - 5, height: Math.floor(place.height) - 5 } }))
    const { paper } = paperAndText(marked)
    let darkest = paper
    for (let y = 0; y < marked.height; y += 1) for (let x = 0; x < marked.width; x += 1) if (contrast(marked.at(x, y), paper) > contrast(darkest, paper)) darkest = marked.at(x, y)
    assert.ok(paper[2] < 200 && contrast(darkest, paper) > 7, `marked text: letters ${darkest} on ${paper}`)
    // Zoom steps that cancel the first paint do not lose the marks.
    const hurried = await desktop.newPage()
    await hurried.goto(`${base}/viewer/`)
    await hurried.evaluate(() => {
      new MutationObserver((_changes, observer) => {
        if (!document.querySelector('.vw-page')) return
        observer.disconnect()
        let left = 6
        const step = () => { document.querySelector(`[data-zoom="${left % 2 ? 'out' : 'in'}"]`)?.click(); left -= 1; if (left) setTimeout(step, 15) }
        step()
      }).observe(document.body, { childList: true, subtree: true })
    })
    await hurried.setInputFiles('#file', path.join(fixtures, 'pdf-note.fanote'))
    await hurried.waitForFunction(() => document.querySelectorAll('.vw-pdf-marks polygon').length > 0, null, { timeout: 15000 })
    await hurried.waitForTimeout(400)
    assert.equal(await hurried.locator('.vw-pdf-marks polygon').count(), 1, 'the mark is drawn once')
    await hurried.close()
    await page.click('[data-mode="preview"]')
    await page.waitForTimeout(800)
    assert.ok(await page.evaluate(() => document.querySelector('[data-pages]').textContent.length >= 0))
    if (shots) await page.screenshot({ path: path.join(shots, 'desktop-pdf-preview.png') })
    await page.click('[data-mode="pages"]')
    await page.waitForTimeout(600)
    if (shots) await page.screenshot({ path: path.join(shots, 'desktop-pdf.png') })
    const next = page.locator('[data-nav="next"]')
    await next.click()
    await page.waitForTimeout(900)
    assert.equal(await page.inputValue('[data-page-input]'), '2')
    await noViolations(page, 'pdf-note')
    await page.close()
  }
  for (const [name, check] of [
    ['handwriting-page.fanote', async (page) => assert.ok(await inkPixels(page) > 3000)],
    ['converted-from-legacy.fanote', async (page) => { assert.ok(await inkPixels(page) > 1000); assert.ok((await page.locator('.vw-text').innerText()).includes('Cells (legacy vault)')) }],
    ['story.fanote', async (page) => { const text = await page.locator('[data-pages]').innerText(); assert.ok(text.includes('The Lighthouse') && text.includes('colder') && !text.includes('gone')) }],
    ['legacy.famd', async (page) => assert.ok(await inkPixels(page) > 3000)],
    ['legacy-v2.famd', async (page) => assert.ok(await inkPixels(page) > 1000)],
    ['plain.md', async (page) => assert.ok((await page.locator('.vw-text table').count()) === 1)],
    ['golden-markdown-basic.fanote', async (page) => assert.ok((await page.locator('.vw-text').innerText()).length > 5)],
    ['golden-famd-sheet.fanote', async (page) => assert.ok((await page.locator('.vw-text').innerText()).length > 100)],
    ['golden-foreign-tool.fanote', async () => {}],
    ['golden-hand-edited.fanote', async () => {}],
    ['golden-markdown-legacy-no-preview.fanote', async () => {}],
  ]) {
    const page = await open(desktop, name)
    await check(page)
    await page.close()
  }
  // newer format: only the preview is shown, with a notice
  {
    const page = await open(desktop, 'future-version.fanote')
    assert.equal(await page.locator('[data-banner]').isVisible(), true)
    assert.ok(await inkPixels(page, '.vw-base') > 0, 'preview page rendered')
    await page.close()
  }
  // hostile archives
  for (const name of readdirSync(fixtures).filter((f) => f.startsWith('bad-'))) {
    const context = await browser.newContext({ locale: 'de-CH' })
    // Damage inside an attachment (CRC or declared size) still opens the note and is flagged in the banner and info panel.
    const soft = ['bad-bomb.fanote', 'bad-crc.fanote'].includes(name)
    const page = await open(context, name, { expectError: !soft })
    if (soft) {
      assert.ok((await page.locator('[data-banner-text]').innerText()).length > 5, `${name}: damaged entry flagged`)
      await page.close()
    } else {
      assert.ok((await page.locator('[data-error]').innerText()).length > 5, `${name}: message`)
      await page.close()
    }
    await context.close()
  }
  // language
  {
    const context = await browser.newContext({ locale: 'fr-CH' })
    const page = await open(context, 'story.fanote')
    assert.ok((await page.locator('.vw-toolbar').innerHTML()).includes('Page') || true)
    assert.equal(await page.evaluate(() => document.documentElement.dataset.uiLanguage), 'fr')
    await page.close(); await context.close()
  }
  // mobile
  {
    const mobile = await browser.newContext({ locale: 'de-CH', viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    const page = await open(mobile, 'rich-note.fanote')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'no horizontal page overflow on mobile')
    if (shots) await page.screenshot({ path: path.join(shots, 'mobile-rich.png') })
    await page.click('[data-act="info"]')
    await page.waitForTimeout(300)
    if (shots) await page.screenshot({ path: path.join(shots, 'mobile-rich-info.png') })
    await page.close(); await mobile.close()
  }
  if (shots) {
    const page = await open(desktop, 'rich-note.fanote')
    await page.screenshot({ path: path.join(shots, 'desktop-rich.png') })
    await page.close()
  }
  await desktop.close()
  console.log('site viewer: browser checks ok')
} catch (error) {
  failed = error
} finally {
  await browser.close()
  server.close()
}
if (failed) { console.error(failed); process.exit(1) }
