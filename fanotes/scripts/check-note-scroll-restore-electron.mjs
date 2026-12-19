// Scroll position of long notes comes back after a tab switch, an app restart and a closed and
// reopened tab (real desktop app, Electron under Xvfb). Images load late and change the height of the sheet; the ink
// note has 220 strokes. A written note opened for the first time shows the top of its sheet, a PDF its first page, fitted to the width.
// What the user sees (the text line at the top edge and its offset) must be the same.
// Needs a built renderer (`vite build`), Xvfb and playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it.
// Set NOTE_SCROLL_SHOTS=<dir> to keep screenshots. Synthetic vaults only.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import zlib from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { convertFixtureVault } = await import('./lib/fanote-fixture.mjs')
const { plainPdf } = await import('./lib/pdf-mark-fixtures.mjs')
const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v Xvfb'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no Xvfb'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`note scroll: skipped (${missing})`)
  process.exit(0)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const shots = process.env.NOTE_SCROLL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-note-scroll-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, timeout = 20_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return true; await sleep(150) }
  return false
}
const results = []
const ok = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 240)}` : ''}`) }
const paragraph = (title, n) => `${title} Absatz ${n}: Der schnelle braune Fuchs springt über den faulen Hund und läuft weiter über die ganze Seite.`


// ---- Fixtures for the idle-close case: a typed note, an ink-heavy handwriting note and a PDF note.
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const at = '2026-11-01T00:00:00.000Z'
const inkNote = () => ({
  ...emptyFamdPayload(at),
  paperStyle: 'lines',
  ink: {
    schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 3600, createdAt: at, updatedAt: at,
    strokes: Array.from({ length: 220 }, (_, i) => ({
      color: '#1d4ed8', baseWidth: 3, pressureEnabled: false, brush: 'fineliner',
      points: Array.from({ length: 40 }, (_, k) => ({ x: 0.1 + (k / 40) * 0.7, y: 0.02 + (i / 220) * 0.95 + Math.sin(k / 4) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
    })),
  },
})
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buffer) => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
/** A solid-colour PNG (width x height), so the vault holds real images the editor has to load and measure. */
const png = (width, height, [r, g, b]) => {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const withImages = (title, count) => `# ${title}\n\n${Array.from({ length: count }, (_, i) => `${paragraph(title, i + 1)}\n\n${i % 4 === 1 ? `![Bild ${i}](bild-${i % 3}.png)\n\n` : ''}`).join('')}`

const display = `:${700 + Math.floor(Math.random() * 90)}`
const display_ = spawn(xvfb, [display, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
const children = []
let lastPage = null
const stopAll = () => {
  for (const child of children) { try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ } }
  try { display_.kill('SIGKILL') } catch { /* gone */ }
}
process.on('exit', stopAll)
await sleep(800)

/** A profile with a converted vault of `names` (each a long typed note). Returns the paths. */
async function makeProfile(label, names, extra = () => {}) {
  const dir = path.join(temporary, label)
  const profile = { dir, home: path.join(dir, 'home'), configHome: path.join(dir, 'config'), runtime: path.join(dir, 'runtime'), vault: path.join(dir, 'home', 'Notizen') }
  profile.userData = path.join(profile.configHome, 'FaNotes')
  for (const directory of [profile.home, profile.configHome, profile.runtime, profile.vault, profile.userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  for (const name of names) {
    fs.writeFileSync(path.join(profile.vault, `${name}.md`), `# ${name}\n\n${Array.from({ length: 80 }, (_, i) => paragraph(name, i + 1)).join('\n\n')}\n`)
  }
  extra(profile)
  await convertFixtureVault(profile.vault)
  fs.writeFileSync(path.join(profile.userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: profile.vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: true, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, reduceMotion: true },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })
  profile.archive = (name) => path.join(profile.vault, `${name}.fanote`)
  return profile
}

const envFor = (profile, extra = {}) => ({ ...process.env, DISPLAY: display, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime, ...extra })

async function launch(profile, { args = [], env = {} } = {}) {
  const port = 19_700 + Math.floor(Math.random() * 250)
  const child = spawn(executable, [root, `--remote-debugging-port=${port}`, '--no-sandbox', ...args], { env: envFor(profile, env), stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  let browser = null
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline && !browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-500)}`)
  }
  assert.ok(browser, 'Electron did not open a debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  lastPage = page
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const quit = async () => {
    await browser.close().catch(() => {})
    try { process.kill(child.pid, 'SIGTERM') } catch { /* gone */ }
    await until(() => child.exitCode !== null || child.signalCode !== null, 15_000)
    try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ }
  }
  return { page, child, quit, port }
}

const tabsOf = (page) => page.locator('.note-tab-main').allInnerTexts()
const activeTab = (page) => page.locator('.note-tab.active .note-tab-main').first().innerText().catch(() => '')
const state = (page) => page.evaluate(() => {
  const view = document.querySelector('.paper-view')
  const selection = window.getSelection()
  const top = view ? view.getBoundingClientRect().top : 0
  // The text line at the top edge of the sheet view and how far it sits below it: what the user sees, independent of
  // the editor's estimated pixel heights.
  const line = [...document.querySelectorAll('.cm-line')].find((candidate) => candidate.getBoundingClientRect().bottom > top + 8 && (candidate.textContent ?? '').trim().length > 0)
  return {
    scroll: view ? Math.round(view.scrollTop) : -1,
    height: view ? view.scrollHeight : -1,
    pen: Boolean(document.querySelector('.editor-toolbar.is-ink')),
    selection: selection ? selection.toString() : '',
    topLine: line ? (line.textContent ?? '').slice(0, 24) : '',
    topOffset: line ? Math.round(line.getBoundingClientRect().top - top) : 0,
    zoom: view?.getAttribute('data-paper-zoom') ?? '',
  }
})
const same = (a, b) => a.topLine === b.topLine && Math.abs(a.topOffset - b.topOffset) <= 12 && a.zoom === b.zoom
// What a note holds (its text), not the archive bytes: the app may add derived files (preview, index) in the background.
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const sha = async (file) => {
  const { archive } = await store.readFanoteFile(file)
  return crypto.createHash('sha256').update(Buffer.from(await archive.read('note.md'))).digest('hex')
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }

const openFromTree = async (page, stem, marker) => {
  await page.locator('.file-tree__row', { hasText: stem }).first().locator('.file-tree__entry-button').click()
  await page.locator('.cm-content', { hasText: marker }).waitFor({ timeout: 20_000 })
  await sleep(600)
}
const switchTab = async (page, stem, marker) => {
  await page.locator('.note-tab-main', { hasText: stem }).first().click()
  await page.locator('.cm-content', { hasText: marker }).waitFor({ timeout: 20_000 })
  await sleep(1800)
}
// Clicks into the n-th text line that is fully on screen (a real mouse click, no scrolling into view).
const clickVisibleLine = async (page, n) => {
  const point = await page.evaluate((index) => {
    const view = document.querySelector('.paper-view').getBoundingClientRect()
    const lines = [...document.querySelectorAll('.cm-line')].filter((line) => {
      const rect = line.getBoundingClientRect()
      return rect.top > view.top + 60 && rect.bottom < view.bottom - 60 && (line.textContent ?? '').length > 30
    })
    const rect = lines[index].getBoundingClientRect()
    return { x: rect.left + 50, y: rect.top + rect.height / 2 }
  }, n)
  await page.mouse.click(point.x, point.y)
}
const togglePen = async (page) => { await page.keyboard.press('Control+d'); await sleep(900) }


/** Where the sheet stands in its view: the distance of its top from the top of the view, and of its middle from the middle. */
const placed = (page, pane = '.unified-note-view') => page.evaluate((selector) => {
  const view = [...document.querySelectorAll(selector)].at(-1)
  const box = view?.getBoundingClientRect()
  const sheet = view?.querySelector('.unified-paper')?.getBoundingClientRect()
  return box && sheet ? { top: Math.round(sheet.top - box.top), middle: Math.round((sheet.top + sheet.bottom) / 2 - (box.top + box.bottom) / 2), sheet: Math.round(sheet.height), view: Math.round(box.height) } : null
}, pane)
/** The sheet starts just below the top edge of the view, and is taller than the view. */
const atTop = (value) => Boolean(value) && value.sheet > value.view && value.top >= 0 && value.top <= 60

let app = null
try {
  const profile = await makeProfile('scroll', [], (p) => {
    for (let i = 0; i < 3; i += 1) fs.writeFileSync(path.join(p.vault, `bild-${i}.png`), png(640, 320 + i * 60, [[200, 60, 60], [60, 160, 90], [70, 90, 200]][i]))
    fs.writeFileSync(path.join(p.vault, 'Bilder.md'), withImages('Bilder', 70))
    fs.writeFileSync(path.join(p.vault, 'Skizze.famd'), serializeFamd(withImages('Skizze', 40), inkNote()))
    fs.writeFileSync(path.join(p.vault, 'Lang.md'), withImages('Lang', 40).replace(/!\[[^\n]*\n\n/gu, ''))
    fs.writeFileSync(path.join(p.vault, 'Andere.md'), `# Andere\n\n${paragraph('Andere', 1)}\n`)
  })
  fs.writeFileSync(path.join(profile.vault, 'Druck.pdf'), await plainPdf())
  app = await launch(profile)
  let page = app.page
  const imagesLoaded = (p) => p.waitForFunction(() => { const imgs = [...document.querySelectorAll('.cm-content img')].filter((img) => !img.getAttribute('aria-hidden')); return imgs.length === 0 || imgs.every((img) => img.complete) }, null, { timeout: 20_000 }).catch(() => {})
  const scrollDown = async (p, delta) => { await p.mouse.move(700, 450); await p.mouse.wheel(0, delta); await sleep(1500); await imagesLoaded(p); await sleep(800) }

  const scenarios = [['Bilder', 'Bilder Absatz', false], ['Skizze', 'Skizze Absatz', true]]
  const saved = {}
  for (const [stem, marker, pen] of scenarios) {
    await openFromTree(page, stem, marker)
    await imagesLoaded(page)
    if (pen && !(await state(page)).pen) await togglePen(page)
    const first = await placed(page)
    ok(`first opening: ${stem} shows the top of its sheet`, atTop(first), JSON.stringify(first))
    await shot(page, `${stem}-first`)
    const imageCount = await page.evaluate(() => [...document.querySelectorAll('.cm-content img')].filter((img) => !img.getAttribute('aria-hidden')).length)
    await scrollDown(page, pen ? 900 : 2200)
    saved[stem] = await state(page)
    ok(`setup: ${stem} is scrolled deep into the note`, saved[stem].scroll > 500 && saved[stem].topLine.startsWith(stem), JSON.stringify(saved[stem]))
    ok(`setup: ${stem} shows images in the text`, imageCount > 0, String(imageCount))
    await shot(page, `${stem}-before`)
  }
  // A PDF is placed by its own fit to the width, not by the camera of the sheets: its first page starts at the top edge.
  await page.locator('.file-tree__row', { hasText: 'Druck' }).first().locator('.file-tree__entry-button').click()
  await page.waitForFunction(() => document.querySelector('.unified-paper.is-pdf-note [data-pdf-page] canvas'), null, { timeout: 30_000 })
  await sleep(1500)
  const print = await page.evaluate(() => {
    const view = document.querySelector('.unified-note-view').getBoundingClientRect()
    const sheet = document.querySelector('.unified-paper.is-pdf-note [data-pdf-page]').getBoundingClientRect()
    return { top: Math.round(sheet.top - view.top), page: Math.round(sheet.height), view: Math.round(view.height) }
  })
  ok('first opening: a PDF shows its first page from the top, as before', print.top >= 0 && print.top <= 40, JSON.stringify(print))
  await shot(page, 'Druck-first')
  await openFromTree(page, 'Andere', 'Andere Absatz')
  for (const [stem, marker, pen] of scenarios) {
    await switchTab(page, stem, marker)
    await imagesLoaded(page)
    await sleep(1200)
    const back = await state(page)
    ok(`tab switch: ${stem} is back at its position (${pen ? 'pen' : 'keyboard'} mode)`, back.pen === pen && same(back, saved[stem]), `${JSON.stringify(back)} vs ${JSON.stringify(saved[stem])}`)
    await shot(page, `${stem}-after-switch`)
  }
  await app.quit()
  app = await launch(profile)
  page = app.page
  for (const [stem, marker, pen] of scenarios) {
    if ((await tabsOf(page)).some((tab) => tab.includes(stem))) await switchTab(page, stem, marker)
    else await openFromTree(page, stem, marker)
    await imagesLoaded(page)
    await sleep(2500)
    const again = await state(page)
    ok(`restart: ${stem} reopens at its position (${pen ? 'pen' : 'keyboard'} mode)`, again.pen === pen && same(again, saved[stem]), `${JSON.stringify(again)} vs ${JSON.stringify(saved[stem])}`)
    await shot(page, `${stem}-after-restart`)
  }
  // A closed tab opened again from the tree.
  {
    await page.locator('.note-tab', { hasText: 'Bilder' }).first().locator('button[aria-label*="schließen"], .note-tab-close').first().click()
    await sleep(800)
    await openFromTree(page, 'Bilder', 'Bilder Absatz')
    await imagesLoaded(page)
    await sleep(2500)
    const reopened = await state(page)
    ok('closed and reopened: Bilder is back at its position', same(reopened, saved.Bilder), `${JSON.stringify(reopened)} vs ${JSON.stringify(saved.Bilder)}`)
  }
  // The second note of a split view has a place of its own: first its top, the other note stays where it was.
  {
    const before = await state(page)
    await page.locator('.file-tree__row', { hasText: 'Lang' }).first().click({ button: 'right' })
    await page.locator('[role="menuitem"], .context-menu button', { hasText: 'Rechts öffnen' }).first().click()
    await page.waitForFunction(() => document.querySelectorAll('.unified-note-view').length > 1, null, { timeout: 20_000 })
    await sleep(2000)
    const side = await placed(page)
    ok('split view: the second note shows the top of its sheet', atTop(side), JSON.stringify(side))
    const main = await state(page)
    ok('split view: the first note stays at its text line', main.topLine === before.topLine, `${JSON.stringify(main)} vs ${JSON.stringify(before)}`)
    await shot(page, 'split')
  }
  await app.quit()

  // Jumps into a note go to their target, whether the note was never opened or remembers another place.
  const jumps = await makeProfile('jumps', [], (p) => {
    const chapters = (title, extra = {}) => `# ${title}\n\n${Array.from({ length: 40 }, (_, i) => `## ${title} Kapitel ${i + 1}\n\n${paragraph(title, i + 1)}${extra[i + 1] ?? ''}`).join('\n\n')}\n`
    fs.writeFileSync(path.join(p.vault, 'Verweis.md'), '# Verweis\n\nZum Ziel: [[Sprung#Sprung Kapitel 30]]\n\nEnde.\n')
    fs.writeFileSync(path.join(p.vault, 'Sprung.md'), chapters('Sprung'))
    fs.writeFileSync(path.join(p.vault, 'Umriss.md'), chapters('Umriss'))
    fs.writeFileSync(path.join(p.vault, 'Fund.md'), chapters('Fund', { 28: ' Zitronenfalter.' }))
  })
  app = await launch(jumps)
  page = app.page
  /** The line with `text` is inside the window and stays there. */
  const landed = async (text) => {
    const where = () => page.evaluate((wanted) => {
      const view = document.querySelector('.paper-view').getBoundingClientRect()
      const line = [...document.querySelectorAll('.cm-line')].find((candidate) => candidate.textContent.includes(wanted))?.getBoundingClientRect()
      return { line: line ? Math.round(line.top - view.top) : null, view: Math.round(view.height) }
    }, text)
    const inside = (at) => at.line !== null && at.line >= 0 && at.line < at.view - 20
    await until(async () => inside(await where()), 6000)
    await sleep(2000)
    const at = await where()
    return { pass: inside(at), at: JSON.stringify(at) }
  }
  const followLink = async () => {
    await page.locator('.file-tree__row', { hasText: 'Verweis' }).first().locator('.file-tree__entry-button').click()
    await page.locator('.cm-line', { hasText: 'Ende.' }).click()
    await page.locator('.cm-content .cm-live-link', { hasText: 'Kapitel 30' }).first().click({ modifiers: ['Control'] })
    return landed('Sprung Kapitel 30')
  }
  const linked = await followLink()
  ok('a link to a heading lands there in a note never opened before', linked.pass, linked.at)
  await shot(page, 'jump-link')
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, -30_000)
  await sleep(1500)
  const left = await state(page)
  const again = await followLink()
  ok('a link to a heading lands there in a note that remembers another place', again.pass && !left.topLine.includes('Kapitel 30'), `${again.at}, remembered: ${JSON.stringify(left)}`)
  await openFromTree(page, 'Umriss', 'Umriss Kapitel')
  await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
  await page.locator('.editor-more-menu button', { hasText: 'Gliederung anzeigen' }).click()
  await page.locator('.outline-list button', { hasText: 'Umriss Kapitel 27' }).click()
  const outlined = await landed('Umriss Kapitel 27')
  ok('an entry of the outline lands at its heading', outlined.pass, outlined.at)
  await shot(page, 'jump-outline')
  await page.keyboard.press('Control+Shift+F')
  await page.locator('.search-panel input').fill('Zitronenfalter')
  await page.locator('.search-results button', { hasText: 'Fund' }).first().click({ timeout: 15_000 })
  await page.locator('.cm-content', { hasText: 'Fund' }).waitFor({ timeout: 20_000 })
  const found = await landed('Zitronenfalter')
  ok('a search hit lands at the words it found', found.pass, found.at)
  await shot(page, 'jump-search')
  await app.quit()
  app = null
} catch (error) {
  results.push(false)
  console.error(error)
  if (shots && lastPage) await lastPage.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
} finally {
  stopAll()
  try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* swept later */ }
}
const failed = results.filter((pass) => !pass).length
console.log(failed ? `note scroll: ${failed} FAILED of ${results.length}` : `note scroll: all ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
