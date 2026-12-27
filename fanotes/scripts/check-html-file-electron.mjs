// Real Electron check for web pages (.html/.htm) in the vault: listed in the tree, opened from the launch arguments
// ("Open with FaNotes") and the tree, shown read-only in a sandboxed frame where no script runs and nothing loads
// from the network, remote content only after "Einmal laden", links to the system browser, "Als Notiz übernehmen",
// and the Importieren button. Synthetic temp vault; a local HTTP server stands in for the page's remote hosts.
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`html-file-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, until, createReporter, dismissNotices } = flow

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const hits = []
const server = http.createServer((request, response) => {
  hits.push(request.url)
  if (request.url === '/remote.png') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(PNG); return }
  if (request.url === '/remote.css') { response.writeHead(200, { 'content-type': 'text/css' }); response.end('h1 { letter-spacing: 3px }'); return }
  response.writeHead(200, { 'content-type': 'text/html' }); response.end('<p>remote page</p>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Lernseite</title>
<meta http-equiv="refresh" content="0;url=${origin}/refresh">
<link rel="stylesheet" href="${origin}/remote.css">
<link rel="stylesheet" href="lokal.css">
<script>window.top.pwned = 1; document.documentElement.setAttribute('data-ran', 'head');</script>
</head><body onload="document.body.setAttribute('data-ran', 'onload')">
<h1>Sichtbarer Inhalt</h1>
<p>Ein <b>fetter</b> und <i>kursiver</i> Satz mit <code>code</code>.</p>
<ul><li>Eins</li><li>Zwei</li></ul>
<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
<p><img id="local" src="bild.png" alt="Lokal"></p>
<p><img id="remote" src="${origin}/remote.png" alt="Fern" onerror="document.body.setAttribute('data-ran', 'onerror')"></p>
<p><img id="missing" src="${origin}/missing.png" alt="Fehlt"></p>
<p><a id="ext" href="https://example.org/ziel">Externer Link</a></p>
<iframe src="${origin}/frame"></iframe>
<script>
  document.body.setAttribute('data-ran', 'body');
  try { window.parent.fanotes && document.body.setAttribute('data-fanotes', String(Object.keys(window.parent.fanotes).length)) } catch (error) { document.body.setAttribute('data-fanotes', 'blocked') }
  new Image().src = '${origin}/beacon';
</script>
</body></html>`

const profile = createProfile('fanotes-html-')
fs.mkdirSync(path.join(profile.vault, 'Web'), { recursive: true })
const pagePath = path.join(profile.vault, 'Web', 'Seite.html')
fs.writeFileSync(pagePath, PAGE)
fs.writeFileSync(path.join(profile.vault, 'Web', 'bild.png'), PNG)
fs.writeFileSync(path.join(profile.vault, 'Web', 'lokal.css'), 'p { color: rgb(1, 2, 3) }')
fs.writeFileSync(path.join(profile.vault, 'Web', 'Seite.md'), '# Bestehende Notiz\n')
const external = path.join(profile.temporary, 'outside', 'Extern.htm')
fs.mkdirSync(path.dirname(external), { recursive: true })
fs.writeFileSync(external, '<html><body><h2>Importierte Seite</h2></body></html>')

// Test-only switch (ignored by packaged builds): the guard for remote fetches lets this loopback server through.
process.env.FANOTES_TEST_ALLOW_LOOPBACK = '1'

const { ok, failed } = createReporter()
let app = null
let browser = null
try {
  // "Open with FaNotes": the page's path in the launch arguments.
  app = launch(profile, [pagePath])
  ;({ browser, page: globalThis.page } = await connect(app))
  const page = globalThis.page
  await dismissNotices(page)
  ok('the tree lists the page as a file', await page.locator('.file-tree__row', { hasText: 'Seite.html' }).first().waitFor({ timeout: 15_000 }).then(() => true, () => false))
  const opened = await page.locator('.html-file-view[data-html-file="Web/Seite.html"]').waitFor({ timeout: 20_000 }).then(() => true, () => false)
  ok('a page in the launch arguments opens in the HTML view', opened)
  ok('the page has its own tab', await page.locator('[data-html-tab="Web/Seite.html"].active').count() === 1)
  const frameHandle = await page.locator('iframe.html-file-frame').elementHandle()
  ok('the frame is sandboxed without scripts or same-origin', await frameHandle.getAttribute('sandbox') === 'allow-popups')
  const frame = await frameHandle.contentFrame()
  await until(async () => (await frame.locator('h1').count()) > 0, 'frame content', 15_000)
  ok('the content is visible', await frame.locator('h1').isVisible() && (await frame.locator('h1').textContent()) === 'Sichtbarer Inhalt')
  ok('the local picture loads as a data URL', /^data:image\/png;base64,/u.test(await frame.locator('#local').getAttribute('src') ?? ''))
  ok('the stylesheet next to the page applies', await frame.locator('p').first().evaluate((node) => getComputedStyle(node).color) === 'rgb(1, 2, 3)')
  await sleep(1500)
  const ran = await frame.evaluate(() => [document.documentElement.getAttribute('data-ran'), document.body.getAttribute('data-ran'), document.body.getAttribute('data-fanotes')])
  ok('no script, event handler or onerror ran in the page', ran.every((value) => value === null), JSON.stringify(ran))
  ok('the page set no global in the app', await page.evaluate(() => (window).pwned === undefined))
  ok('the frame has an opaque origin (no access to the app or its preload)', await frame.evaluate(() => window.origin) === 'null')
  ok('the frame stays on the page (no meta refresh, no navigation)', frame.url() === 'about:srcdoc')
  ok('no network request was made', hits.length === 0, JSON.stringify(hits))
  ok('the remote picture is blocked and the notice shows', await page.locator('.html-file-blocked', { hasText: 'Externe Inhalte blockiert' }).isVisible() && !(await frame.locator('#remote').getAttribute('src')))

  // A link opens in the system browser and never inside the app.
  const before = page.url()
  await frame.locator('#ext').click()
  await until(() => fs.existsSync(profile.external) && fs.readFileSync(profile.external, 'utf8').includes('https://example.org/ziel'), 'external link', 10_000).catch(() => false)
  ok('a link goes to the system browser', fs.existsSync(profile.external) && fs.readFileSync(profile.external, 'utf8').includes('https://example.org/ziel'))
  ok('the app and the frame did not navigate', page.url() === before && (await page.locator('iframe.html-file-frame').elementHandle().then((handle) => handle.contentFrame())).url() === 'about:srcdoc')

  // Remote content only after the user asks, once.
  await page.locator('.html-file-blocked button', { hasText: 'Einmal laden' }).click()
  // The frame is replaced when the remote content arrives: look it up afresh on every try.
  const reloaded = await until(async () => {
    try {
      const handle = await page.locator('iframe.html-file-frame').elementHandle({ timeout: 2000 })
      const next = await handle?.contentFrame()
      const src = next ? await next.locator('#remote').getAttribute('src', { timeout: 2000 }) : null
      return src && src.startsWith('data:image/png') ? next : null
    } catch {
      return null
    }
  }, 'remote picture', 30_000).catch(() => null)
  ok('"Einmal laden" shows the remote picture', Boolean(reloaded))
  ok('only the picture and the stylesheet were requested', JSON.stringify([...hits].sort()) === JSON.stringify(['/missing.png', '/remote.css', '/remote.png']), JSON.stringify(hits))

  ok('an item that failed to load leaves a notice with the count', await page.locator('.html-file-blocked', { hasText: 'Externe Inhalte nicht geladen: 1' }).isVisible())

  // "Als Notiz übernehmen": a Markdown note next to the page, never over Seite.md.
  await page.locator('.html-file-action', { hasText: 'Als Notiz übernehmen' }).click()
  const created = await until(() => fs.readdirSync(path.join(profile.vault, 'Web')).find((name) => /^Seite.+\.md$/u.test(name) && name !== 'Seite.md'), 'converted note', 20_000).catch(() => null)
  ok('the note is created next to the page under a new name', Boolean(created), String(created))
  ok('the existing note is untouched', fs.readFileSync(path.join(profile.vault, 'Web', 'Seite.md'), 'utf8') === '# Bestehende Notiz\n')
  // The app creates the note first and writes the page into it right after that.
  if (created) await until(() => fs.readFileSync(path.join(profile.vault, 'Web', created), 'utf8').includes('Sichtbarer Inhalt'), 'content of the note', 10_000).catch(() => null)
  const markdown = created ? fs.readFileSync(path.join(profile.vault, 'Web', created), 'utf8') : ''
  const image = /!\[Lokal\]\(\/(\.fanotes\/assets\/html\/[0-9a-f]{24}\.png)\)/u.exec(markdown)
  ok('the note has the expected Markdown', /^# Sichtbarer Inhalt$/mu.test(markdown) && markdown.includes('Ein **fetter** und *kursiver* Satz mit `code`.') && /^- Eins\n- Zwei$/mu.test(markdown) && /^\| A \| B \|$/mu.test(markdown) && markdown.includes('[Externer Link](https://example.org/ziel)') && !/pwned|data-ran/u.test(markdown), markdown.slice(0, 400))
  ok('the picture was copied into the attachment folder', Boolean(image) && fs.readFileSync(path.join(profile.vault, image[1])).equals(PNG))
  ok('the loaded remote picture was copied too', /!\[Fern\]\(\/\.fanotes\/assets\/html\/[0-9a-f]{24}\.png\)/u.test(markdown))
  ok('the note opens', await page.locator('.note-tab.active', { hasText: created?.replace(/\.md$/u, '') ?? '?' }).first().waitFor({ timeout: 10_000 }).then(() => true, () => false))

  // A drop with a page and a picture: one copy of the page, the picture goes the normal way (nothing is imported twice).
  const countFiles = (pattern) => { let total = 0; const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { if (entry.isDirectory()) walk(path.join(dir, entry.name)); else if (pattern.test(entry.name)) total += 1 } }; walk(profile.vault); return total }
  const pngBefore = countFiles(/\.png$/iu)
  await page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File(['<html><body><h2>Gemischt</h2></body></html>'], 'Gemischt.html', { type: 'text/html' }))
    transfer.items.add(new File([bytes], 'Gemischt.png', { type: 'image/png' }))
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
  }, PNG.toString('base64'))
  await until(() => countFiles(/^Gemischt.*\.html$/u) > 0 && countFiles(/\.png$/iu) > pngBefore, 'mixed drop', 15_000).catch(() => false)
  await sleep(1500)
  ok('a mixed drop imports the page exactly once', countFiles(/^Gemischt.*\.html$/u) === 1, String(countFiles(/^Gemischt.*\.html$/u)))
  ok('a mixed drop still imports the picture, once', countFiles(/\.png$/iu) === pngBefore + 1, `${pngBefore} -> ${countFiles(/\.png$/iu)}`)

  // From the tree again.
  await page.locator('.file-tree__row', { hasText: 'Seite.html' }).first().click()
  ok('the tree opens the page', await page.locator('.html-file-view[data-html-file="Web/Seite.html"]').waitFor({ timeout: 10_000 }).then(() => true, () => false))

  // The open page's tab follows a rename and closes when the page is trashed.
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Seite.html' }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
  const renameInput = page.locator('.file-tree__rename-input')
  await renameInput.fill('Neu.html')
  await renameInput.press('Enter')
  ok('renaming the open page retargets its tab', await page.locator('[data-html-tab="Web/Neu.html"]').waitFor({ timeout: 10_000 }).then(() => true, () => false) && await page.locator('[data-html-tab="Web/Seite.html"]').count() === 0)
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Neu.html' }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button, [role=menuitem]', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  ok('trashing the open page closes its tab', await until(async () => (await page.locator('[data-html-tab="Web/Neu.html"]').count()) === 0, 'tab closed', 10_000).then(() => true, () => false))

  // Importieren: a copy in the vault, never over an existing file; opened in the HTML view.
  profile.answerDialogs({ open: [external] })
  for (let round = 0; round < 2; round += 1) {
    await page.locator('.pdf-import-button').first().click()
    await sleep(1500)
  }
  const imported = fs.readdirSync(profile.vault).filter((name) => /^Extern.*\.htm$/u.test(name)).sort()
  ok('Importieren copies the page twice under free names', imported.length === 2 && imported.every((name) => fs.readFileSync(path.join(profile.vault, name), 'utf8').includes('Importierte Seite')), JSON.stringify(imported))
  ok('the imported page opens', await page.locator('.html-file-view[data-html-file$=".htm"]').waitFor({ timeout: 10_000 }).then(() => true, () => false))
  ok('the original file is unchanged', fs.readFileSync(external, 'utf8') === '<html><body><h2>Importierte Seite</h2></body></html>')
} catch (error) {
  ok('the check ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app ?? { child: { pid: -1 } }, browser).catch(() => {})
  server.close()
  profile.dispose()
}
if (failed()) {
  console.log(`html-file-electron: ${failed()} failed`)
  process.exit(1)
}
console.log('html-file-electron: all passed')
