// The public share page (fanotes-site/public/share) against a fake share API, in Chromium:
//   - edit gate: "In der Desktop-App bearbeiten" hands fanotes://share/<id> to the system at once; without an
//     app the install gate follows (with the version hint), and when the page loses focus the "opened" state shows;
//   - live view: the page long-polls /watch?rev=N, paints new text in place (scroll kept, ink kept), shows
//     who is editing, falls back to re-reading the share when /watch is missing, and shows the stopped state on 410;
//   - an English browser gets the page chrome translated and the note text untouched.
// Usage: PLAYWRIGHT_CORE=/path/to/playwright-core [CHROMIUM=/usr/bin/chromium] node scripts/check-share-page-live.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fanotes-site', 'public')
const playwrightCore = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const chromium = playwrightCore.chromium ?? playwrightCore.default.chromium
const id = 'f57a1f938cefdafc18808c64784401b1'
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' }

const longText = (head) => `# À l'hôtel: faire une réservation\n\n${head}\n\n${Array.from({ length: 120 }, (_, index) => `Zeile ${index + 1}: Bonjour, je voudrais une chambre.`).join('\n\n')}\n\nA) Au revoir.`
const state = {
  watch: 'on', // 'on' | 'missing' | 'stopped'
  revision: 17,
  content: longText('Erste Fassung.'),
  present: ['fabio'],
  waiters: [],
  watchCalls: 0,
  getCalls: 0,
}
const record = () => ({
  schemaVersion: 1, id, mode: 'edit', kind: 'note', rootPath: 'Französisch/Hotel.md', title: "À l'hôtel: faire une réservation",
  notes: [{ path: 'Französisch/Hotel.md', title: "À l'hôtel: faire une réservation", content: state.content }],
  updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors: [{ name: 'fabio' }], revision: state.revision,
})
const watchBody = () => ({ revision: state.revision, notes: [{ path: 'Französisch/Hotel.md', title: "À l'hôtel: faire une réservation", content: state.content }], present: state.present })
const json = (response, status, value) => {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(body)
}
const bump = (change) => {
  change()
  state.revision += 1
  for (const wake of state.waiters.splice(0)) wake()
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (url.pathname === `/api/v1/share/${id}`) {
    state.getCalls += 1
    if (state.watch === 'stopped') return json(response, 410, { stopped: true, notes: [] })
    return json(response, 200, record())
  }
  if (url.pathname === `/api/v1/share/${id}/watch`) {
    state.watchCalls += 1
    if (state.watch === 'missing') return json(response, 400, { error: 'Ungültige Freigabe-Kennung.' })
    if (state.watch === 'stopped') return json(response, 410, { stopped: true })
    const rev = Number(url.searchParams.get('rev'))
    if (state.revision > rev) return json(response, 200, watchBody())
    const wake = () => { clearTimeout(timer); json(response, 200, watchBody()) }
    const timer = setTimeout(() => {
      state.waiters = state.waiters.filter((waiter) => waiter !== wake)
      json(response, 200, { revision: state.revision, unchanged: true, present: state.present })
    }, 1500)
    state.waiters.push(wake)
    return
  }
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/u, '') || 'index.html'
  let file = path.resolve(root, relative.endsWith('/') ? `${relative}index.html` : relative)
  if (!file.startsWith(root)) return response.writeHead(403).end()
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
  if (!fs.existsSync(file)) return response.writeHead(404).end()
  response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(fs.readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const until = async (check, what, timeout = 8000) => {
  const end = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// DOM clicks: once a click has handed fanotes:// to the browser, Playwright's pointer clicks wait on that
// navigation that never completes (nothing handles the scheme here).
const press = (target, choice) => target.evaluate((name) => document.querySelector(`[data-share-choice="${name}"]`).click(), choice)

let passed = 0
const ok = (condition, label, detail = '') => { assert.ok(condition, `${label} ${detail}`); passed += 1; console.log(`ok ${label}`) }

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
try {
  const context = await browser.newContext({ locale: 'de-CH', viewport: { width: 1000, height: 700 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  const text = () => page.locator('#share-view').innerText()

  // Edit gate, then desktop: no app takes the link here, so the install gate follows.
  await page.goto(`${origin}/share/?id=${id}`)
  await until(async () => (await text()).includes('Im Browser ansehen oder in der Desktop-App bearbeiten?'), 'edit gate')
  await press(page, 'desktop')
  ok(await page.evaluate(() => window.__fanotesShareLaunch) === `fanotes://share/${id}`, 'desktop click launches the deep link at once')
  await until(async () => (await text()).includes('Installer herunterladen oder ist FaNotes schon installiert?'), 'install gate after no app took the link', 6000)
  ok((await text()).includes('FaNotes 2026.12 oder neuer'), 'install gate names the version needed for live editing')
  ok(await page.locator('[data-share-choice="installed"]').getAttribute('href') === `fanotes://share/${id}`, 'installed link is the deep link')
  ok(await page.locator('[data-share-choice="view"]').count() === 1, 'install gate still offers the browser view')

  // The app took the link: the page loses focus within the wait.
  await page.goto(`${origin}/share/?id=${id}`)
  await until(async () => (await text()).includes('Im Browser ansehen oder in der Desktop-App bearbeiten?'), 'edit gate again')
  await press(page, 'desktop')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await until(async () => (await text()).includes('Die Notiz ist in FaNotes geöffnet.'), 'opened state')
  ok(await page.locator('[data-share-choice="open-again"]').count() === 1, 'opened state offers opening again')
  ok(await page.locator('[data-share-choice="not-opened"]').count() === 1, 'opened state offers help when nothing opened')

  // Live view: text arrives in place, scroll stays, presence shows.
  await press(page, 'view')
  await until(async () => (await text()).includes('Erste Fassung.'), 'browser view')
  await until(async () => (await text()).includes('Gerade am Bearbeiten: fabio'), 'presence from the first watch answer')
  ok(true, 'presence line names who is editing')
  await until(() => state.waiters.length > 0, 'page waits on /watch')
  await page.evaluate(() => window.scrollTo(0, 900))
  const before = await page.evaluate(() => window.scrollY)
  bump(() => { state.content = longText('Zweite Fassung, live.'); state.present = ['fabio', 'Anna'] })
  await until(async () => (await text()).includes('Zweite Fassung, live.'), 'live text arrives', 4000)
  ok(!(await text()).includes('Erste Fassung.'), 'old text replaced')
  ok((await text()).includes('Gerade am Bearbeiten: fabio, Anna'), 'presence follows')
  const after = await page.evaluate(() => window.scrollY)
  ok(Math.abs(after - before) < 4, 'scroll position kept', `${before} -> ${after}`)
  ok(/A\) Au revoir\./u.test(await text()), 'whole dialogue shown')

  // Timeout answers (unchanged) keep the page as it is and the poll going.
  const calls = state.watchCalls
  await until(() => state.watchCalls >= calls + 2, 'poll continues after unchanged answers', 6000)
  ok((await text()).includes('Zweite Fassung, live.'), 'unchanged answers keep the text')

  // Hidden page: no polling; visible again: polling resumes.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await new Promise((resolve) => setTimeout(resolve, 2200))
  const hiddenCalls = state.watchCalls
  await new Promise((resolve) => setTimeout(resolve, 2500))
  ok(state.watchCalls <= hiddenCalls + 1, 'no polling while hidden', `${hiddenCalls} -> ${state.watchCalls}`)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  bump(() => { state.content = longText('Dritte Fassung nach dem Zurückkehren.') })
  await until(async () => (await text()).includes('Dritte Fassung nach dem Zurückkehren.'), 'resumes when visible', 5000)
  ok(true, 'polling resumes when the page is visible again')

  // Stopped share.
  bump(() => { state.watch = 'stopped' })
  await until(async () => (await text()).includes('Diese Freigabe wurde beendet.'), 'stopped state', 5000)
  ok(true, 'a stopped share shows the stopped state')

  // Older server without /watch: re-read every 5 s.
  state.watch = 'missing'
  await page.goto(`${origin}/share/?id=${id}`)
  await press(page, 'view')
  await until(async () => (await text()).includes('Dritte Fassung'), 'fallback view')
  const getsBefore = state.getCalls
  bump(() => { state.content = longText('Vierte Fassung über den Rückfall.') })
  await until(async () => (await text()).includes('Vierte Fassung über den Rückfall.'), 'fallback re-read picks up the change', 9000)
  ok(state.getCalls > getsBefore, 'fallback reads the share again')
  ok(errors.length === 0, 'no page errors (German)', errors.join(' | '))

  // English browser: chrome translated, note text untouched.
  state.watch = 'on'
  const english = await browser.newContext({ locale: 'en-US' })
  const en = await english.newPage()
  en.on('pageerror', (error) => errors.push(String(error)))
  await en.goto(`${origin}/share/?id=${id}`)
  await until(async () => (await en.locator('#share-view').innerText()).includes('View in the browser or edit in the desktop app?'), 'English gate')
  await press(en, 'view')
  await until(async () => (await en.locator('#share-view').innerText()).includes('Editing now:'), 'English presence label')
  const enText = await en.locator('#share-view').innerText()
  ok(enText.includes('Vierte Fassung über den Rückfall.') && enText.includes('Zeile 3: Bonjour, je voudrais une chambre.'), 'note text is never translated')
  ok(errors.length === 0, 'no page errors (English)', errors.join(' | '))
  await english.close()
} finally {
  await browser.close()
  server.close()
}
console.log(`share page live: ${passed} checks passed`)
