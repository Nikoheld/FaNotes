// Looking at a note in the web app changes nothing of it, and a `.md` that holds its handwriting inside keeps it whatever is
// written into the note (before, the first save of any kind, also one that only stores the page statistics, put the statistics
// in its place, and the sync took that version to every device). dist/ in Chromium with made-up notes of every kind and in
// both formats, signed in at a local fanotes-site: look at each, change to another one, close the tab, sync, and compare what
// the browser holds and the revisions on the server.
//   ONLY=<parts of names, comma separated>   FANOTES_VIEW_REPORT=1 only reports
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createReporter, makePdf, root, sleep, startSite, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const dist = path.join(root, 'dist')
const skip = (why) => { console.log(`viewed note web: skipped (${why})`); process.exit(77) }
if (!fs.existsSync(path.join(dist, 'index.html'))) skip('no dist/ (run vite build)')
const executablePath = [process.env.FANOTES_CHROMIUM, process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((file) => file && fs.existsSync(file))
if (!executablePath) skip('no chromium')
const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core').catch(() => null)
if (!playwright) skip('no playwright-core')
const chromium = playwright.chromium ?? playwright.default.chromium
const famd = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const REPORT = process.env.FANOTES_VIEW_REPORT === '1'
const AT = '2026-11-01T08:00:00.000Z'
const PASSWORD = 'correct horse battery staple'
const temporary = tempFolder('viewed-note-web-')

const ink = { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [{ id: 's1', color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.3 + k / 100, y: 0.4, t: k * 8, pressure: 0.5 })) }] }
const companion = (text) => famd.serializeFamd(text, { updatedAt: AT, ink })
const foreign = (text) => {
  const { schema, ...rest } = JSON.parse(companion('').split('\n')[1])
  const json = JSON.stringify({ ...Object.fromEntries(Object.entries(rest).reverse()), schema })
  return `${text}\n\n\n<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n`
}
const body = (name) => `# ${name}\n\nErster Absatz von ${name}.\n\nLetzte Zeile`
const NOTES = [
  { name: 'Text gewoehnlich', kind: '.md', end: '\n' }, { name: 'Text ohne Ende', kind: '.md', end: '' }, { name: 'Text Leerzeilen', kind: '.md', end: '\n\n\n' },
  { name: 'Text Windows', kind: '.md', end: '\n\n', crlf: true }, { name: 'Text BOM Leerschlag', kind: '.md', end: '  \n', bom: true },
  { name: 'Tinte gewoehnlich', kind: '.md + .famd', end: '\n' }, { name: 'Tinte Leerzeilen', kind: '.md + .famd', end: '\n\n' }, { name: 'Tinte Windows', kind: '.md + .famd', end: '\n\n', crlf: true },
  { name: 'Allein', kind: '.famd', end: '\n\n' }, { name: 'Allein vom Tablet', kind: '.famd', end: '\n', foreign: true },
  { name: 'Blatt mit Tinte', kind: 'PDF + .famd' }, { name: 'Blatt vom Tablet', kind: 'PDF + .famd', foreign: true }, { name: 'Blatt nackt', kind: 'PDF' },
]
const filesOf = (note, name) => {
  let text = `${body(name)}${note.end ?? ''}`
  if (note.crlf) text = text.replaceAll('\n', '\r\n')
  if (note.bom) text = `\uFEFF${text}`
  const page = (note.foreign ? foreign : companion)(note.kind.startsWith('PDF') ? '' : text.replaceAll('\r\n', '\n'))
  return {
    ...(note.kind.startsWith('.md') ? { [`${name}.md`]: Buffer.from(text) } : {}), ...(note.kind.startsWith('PDF') ? { [`${name}.pdf`]: makePdf(['[0 0 595 842]'], name) } : {}),
    ...(note.kind.includes('.famd') ? { [`${name}.famd`]: Buffer.from(page) } : {}),
  }
}
// The page text of these holds its handwriting inside, as older versions stored it. `way`: what is done with the note.
const inside = (name) => `${body(name)}\n\n- [ ] Aufgabe`
const INSIDE = ['gelesen', 'getippt', 'abgehakt', 'umbenannt', 'verschoben', 'gezeichnet'].map((way) => ({ name: `Alt ${way}`, way }))
const files = Object.assign({}, ...NOTES.map((note) => filesOf(note, note.name)), { 'Andere.md': Buffer.from('# Andere\n\nandere Seite\n'), ...Object.fromEntries(INSIDE.map(({ name }) => [`${name}.md`, Buffer.from(companion(inside(name)))])) })
// The same notes as archives, made by the app's converter.
const old = path.join(temporary, 'vault')
fs.mkdirSync(old, { recursive: true })
for (const note of NOTES) for (const [name, bytes] of Object.entries(filesOf(note, `Archiv ${note.name}`))) fs.writeFileSync(path.join(old, name), bytes)
await convertFixtureVault(old)
for (const name of fs.readdirSync(old).filter((entry) => entry.endsWith('.fanote'))) files[name] = fs.readFileSync(path.join(old, name))

// The web app and its sync have one address: a small front serves dist/ and hands /api to the local fanotes-site.
const site = await startSite(temporary)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }
const uploads = []
const front = http.createServer((request, response) => {
  if (request.url.startsWith('/api/')) {
    const { host: _host, origin: _origin, referer: _referer, ...headers } = request.headers
    const target = new URL(site.origin)
    const upstream = http.request({ host: target.hostname, port: target.port, method: request.method, path: request.url, headers }, (answer) => {
      if (['PUT', 'POST', 'PATCH'].includes(request.method) && /\/files\//u.test(request.url)) uploads.push({ at: Date.now(), status: answer.statusCode })
      response.writeHead(answer.statusCode, answer.headers)
      answer.pipe(response)
    })
    upstream.on('error', () => response.destroy())
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
    return
  }
  const file = path.join(dist, path.normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(/\/$/u, '/index.html'))
  if (!file.startsWith(dist) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404).end(); return }
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => { front.listen(0, '127.0.0.1', resolve) })
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-gpu'] })
const context = await browser.newContext({ locale: 'de-CH', serviceWorkers: 'block', viewport: { width: 1300, height: 850 } })
const open = async () => {
  const page = await context.newPage()
  page.on('pageerror', (error) => console.log('pageerror', String(error).slice(0, 200)))
  await page.goto(`http://127.0.0.1:${front.address().port}/`)
  await page.waitForFunction(() => Boolean(window.fanotes))
  return page
}
/** What the browser holds, read past the app: every text and file, and what the sync knows of the server. */
const stored = (page) => page.evaluate(async () => {
  const out = { files: {}, sync: {} }
  const text = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    const all = (store) => new Promise((resolve) => { if (!db.objectStoreNames.contains(store)) { resolve([]); return } const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result) })
    for (const { path: file, content, modifiedAt } of await all('files')) out.files[file] = { bytes: text(new TextEncoder().encode(content)), modifiedAt }
    for (const record of await all('assets')) { const blob = record.blob ?? record.data ?? record.value; if (blob instanceof Blob) out.files[record.path] = { bytes: text(new Uint8Array(await blob.arrayBuffer())), modifiedAt: null } }
    db.close()
  }
  try { out.sync = JSON.parse(await window.fanotes.sync.readState(await window.fanotes.sync.vaultId()))?.files ?? {} } catch { /* not signed in yet */ }
  return out
})
const partsOf = (state, name) => {
  const text = (extension) => (state.files[`${name}.${extension}`] ? Buffer.from(state.files[`${name}.${extension}`].bytes, 'base64') : null)
  const result = { sent: ['md', 'famd', 'pdf', 'fanote'].filter((extension) => state.sync[`${name}.${extension}`]).map((extension) => `${extension}@${state.sync[`${name}.${extension}`].revision}`).join(' ') }
  const [md, page] = [text('md'), text('famd')]
  result.text = md && createHash('sha256').update(md).digest('hex').slice(0, 10)
  result.raw = md?.toString('utf8') ?? ''
  result.pdf = text('pdf')?.length ?? null
  result.archive = text('fanote') && createHash('sha256').update(text('fanote')).digest('hex').slice(0, 10)
  result.date = state.files[`${name}.md`]?.modifiedAt ?? null
  const { payload = null, markdown = null } = page ? famd.parseFamd(page.toString('utf8')) : {}
  const { pageStats, ...rest } = payload ?? {}
  result.page = payload && JSON.stringify([markdown, Object.entries(rest).sort(([a], [b]) => a.localeCompare(b))])
  result.paper = payload?.paperStyle ?? null
  result.dwell = pageStats?.dwellMs ?? famd.parseFamd(result.raw).payload?.pageStats?.dwellMs ?? 0
  return result
}
try {
  const setup = await open()
  await setup.evaluate(async (items) => {
    await window.fanotes.completeOnboarding([])
    await window.fanotes.saveSettings?.({ ...(await window.fanotes.bootstrap()).settings, autosaveDelay: 400, whatsNewSeenVersion: '9999.0.0', uiLanguage: 'de', syncAutomatic: true })
    for (const [name, base64] of items) await window.fanotes.sync.write(name, Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)), Date.parse('2026-11-01T08:00:00.000Z'))
  }, Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')]))
  await setup.close()
  const page = await open()
  await page.waitForSelector('.file-tree__row', { timeout: 30_000 })
  const settings = async () => {
    if (!await page.locator('.settings-nav').count()) { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+,'); await page.waitForSelector('.settings-nav', { timeout: 15_000 }) }
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  }
  const closeSettings = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }) }
  await settings()
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill('web.gelesen')
  for (const index of [0, 1]) await form.locator('input[type=password]').nth(index).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(() => page.evaluate(() => document.querySelector('#settings-sync-account .sync-account-name')?.innerText === 'web.gelesen'), 'signed in', 60_000)
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await until(async () => {
    if (await cloud.getAttribute('aria-checked') !== 'true') await cloud.click()
    await sleep(1200)
    return await cloud.getAttribute('aria-checked') === 'true'
  }, 'cloud sync is on', 20_000)
  const sync = async () => {
    await settings()
    const button = page.locator('button', { hasText: 'Jetzt synchronisieren' }).first()
    for (let round = 0; round < 2; round += 1) {
      await until(() => button.isEnabled(), 'the sync is free', 90_000)
      await button.click()
      await sleep(300)
      await until(() => button.isEnabled(), 'the sync is through', 90_000)
    }
    await closeSettings()
  }
  await sync()
  const loose = Object.keys(files).filter((name) => !name.endsWith('.fanote'))
  await until(async () => { const { sync: known } = await stored(page); return loose.every((name) => known[name]) }, 'every note is uploaded', 60_000).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify(Object.keys((await stored(page)).sync))} ${await page.evaluate(() => document.querySelector('.settings-modal')?.innerText.replace(/\s+/gu, ' ').slice(0, 600))}`) })
  const show = async (page, name) => {
    await page.bringToFront()
    await page.locator('.file-tree__row:not([data-kind="folder"])', { has: page.getByText(name, { exact: true }).and(page.locator('.file-tree__name')) }).first().dblclick()
    await page.locator('.note-tab-main').filter({ has: page.getByText(name, { exact: true }) }).first().waitFor({ timeout: 30_000 })
  }
  const view = async (page, name) => {
    await show(page, name)
    await sleep(4500)
    await show(page, 'Andere')
    await show(page, name)
    await sleep(3500)
    await page.locator('.note-tab', { has: page.getByText(name, { exact: true }) }).first().locator('button[aria-label*="chließen"]').first().click({ timeout: 5000 })
  }
  const all = [...NOTES.map((note) => ({ ...note })), { name: 'Alt gelesen', kind: '.md with its ink inside' }, ...NOTES.map((note) => ({ ...note, name: `Archiv ${note.name}`, kind: `${note.kind} as .fanote` }))]
  const wanted = all.filter(({ name }) => !process.env.ONLY || process.env.ONLY.split(',').some((part) => name.includes(part)))
  const before = await stored(page)
  // Several tabs side by side, each with its share of the notes.
  const LANES = 4
  await Promise.all(Array.from({ length: LANES }, async (_, lane) => {
    const tab = lane ? await open() : page
    await tab.waitForSelector('.file-tree__row', { timeout: 30_000 })
    for (const [index, { name }] of wanted.entries()) if (index % LANES === lane) await view(tab, name)
    // The statistics of the last note are on their way.
    await sleep(2000)
    if (lane) await tab.close()
  }))
  await sync()
  const after = await stored(page)
  for (const { name, kind } of wanted) {
    const [was, now] = [partsOf(before, name), partsOf(after, name)]
    const same = (key) => was[key] === now[key]
    console.log(`VIEWED ${kind}, ${name}: text ${same('text') ? 'same' : 'CHANGED'}, page ${same('page') ? 'same' : `CHANGED (paper ${was.paper} -> ${now.paper})`}, archive ${same('archive') ? 'same' : 'CHANGED'}, date ${same('date') ? 'same' : 'NEW'}, on the server ${was.sent} -> ${now.sent}, seconds seen ${Math.round(now.dwell / 1000)}`)
    if (!same('text')) console.log(`   ${JSON.stringify(was.raw.slice(-60))} -> ${JSON.stringify(now.raw.slice(-300))}`)
    ok(`${kind}, ${name}: only the page statistics are new`, same('text') && same('page') && same('archive') && same('pdf') && same('date'))
    ok(`${kind}, ${name}: not uploaded again`, same('sent'))
  }
  // The time spent is not lost: it stays in this browser, also after a reload.
  const again = await open()
  for (const { name, kind } of wanted.filter((note) => !note.kind.endsWith('.fanote'))) {
    const file = `${name}.${kind.startsWith('.md') ? 'md' : kind.startsWith('.famd') ? 'famd' : 'pdf'}`
    const [alone, together] = await again.evaluate(async (path) => [await window.fanotes.readNotePageStats(path), (await window.fanotes.readNoteCompanion(path))?.pageStats], file)
    ok(`${kind}, ${name}: the time it was looked at is kept`, alone?.dwellMs > 6000 && together?.dwellMs === alone.dwellMs, `${alone?.dwellMs} ${together?.dwellMs}`)
  }
  await again.close()
  const added = Object.keys(after.files).filter((name) => !before.files[name])
  ok('looking makes no new file', added.length === 0, added.join(', '))

  // Every way the web app writes into a note that holds its handwriting inside.
  const points = (raw) => famd.parseFamd(raw ?? '').payload?.ink?.strokes?.map((stroke) => stroke.points) ?? null
  const whole = JSON.stringify(points(files['Alt gelesen.md'].toString('utf8')))
  const heldBy = async (name) => { const { files: all } = await stored(page); return all[name] ? Buffer.from(all[name].bytes, 'base64').toString('utf8') : null }
  const WAYS = {
    getippt: async (name) => { await show(page, name); await page.locator('.cm-line', { hasText: 'Erster Absatz' }).first().click(); await page.keyboard.press('End'); await page.keyboard.type(' Neu getippt.'); return [`${name}.md`, 'Neu getippt.'] },
    abgehakt: async (name) => { await show(page, name); await page.locator('.cm-line', { hasText: 'Aufgabe' }).first().click(); await page.keyboard.press('End'); await page.keyboard.press('Control+Enter'); return [`${name}.md`, '[x] Aufgabe'] },
    umbenannt: async (name) => { await page.evaluate((path) => window.fanotes.renameEntry(path, 'Alt neu benannt'), `${name}.md`); return ['Alt neu benannt.md', 'Erster Absatz'] },
    verschoben: async (name) => { await page.evaluate(async (path) => { await window.fanotes.createFolder(null, 'Ablage'); await window.fanotes.moveEntry(path, 'Ablage') }, `${name}.md`); return [`Ablage/${name}.md`, 'Erster Absatz'] },
    gezeichnet: async (name) => { await page.evaluate(([path, ink]) => window.fanotes.saveDrawing({ title: 'Neu', drawingJson: ink, noteRelativePath: path }), [`${name}.md`, JSON.stringify({ ...ink, strokes: [{ ...ink.strokes[0], id: 'neu' }] })]); return [`${name}.md`, 'fanotes-ink:'] },
  }
  for (const { name, way } of INSIDE.filter((note) => WAYS[note.way] && (!process.env.ONLY || process.env.ONLY.includes(note.way)))) {
    const [file, words] = await WAYS[way](name)
    await until(async () => (await heldBy(file))?.includes(words), `${name} is written`, 15_000).catch(() => undefined)
    const now = await heldBy(file)
    ok(`ink inside a .md, ${way}: the change is there`, Boolean(now?.includes(words)), JSON.stringify(now?.slice(0, 200)))
    ok(`ink inside a .md, ${way}: every stroke is still in the file`, JSON.stringify(points(now)) === whole)
  }
} catch (error) {
  console.log(String(error?.stack ?? error))
  ok('the check went through', false, error?.message ?? error)
} finally {
  await browser.close()
  front.close()
  await site.stop()
  removeFolder(temporary)
}
console.log(`\nviewed note web: ${count() - failed()}/${count()} passed`)
process.exit(failed() && !REPORT ? 1 : 0)
