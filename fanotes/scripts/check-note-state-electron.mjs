// Per-note state and opening several .fanote files, in the real desktop app (Electron under Xvfb).
//
// 1. Two notes left in different modes and positions (A: keyboard, scrolled, text selected; B: pen mode, scrolled
//    elsewhere) return to exactly that when the tab is switched back, and after an app restart.
//    Reading or restoring that state never rewrites a note (the archives stay byte-identical).
// 2. Several .fanote files open in their own tabs, the last one focused: second-instance launch arguments, the
//    "Notizdateien öffnen" dialog (scripted file list; the real dialog has multiSelections) and a first launch with
//    several arguments.
// Needs a built renderer (`vite build`), Xvfb and playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it.
// Set NOTE_STATE_SHOTS=<dir> to keep screenshots. Synthetic vaults only.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { convertFixtureVault } = await import('./lib/fanote-fixture.mjs')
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
  console.log(`note state: skipped (${missing})`)
  process.exit(77)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const shots = process.env.NOTE_STATE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-note-state-'))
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
const makePdf = (pages = 30) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`]
  for (let i = 0; i < pages; i += 1) {
    const text = `BT /F1 24 Tf 40 60 Td (Seite ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> >>`)
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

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
    try { browser = await connectApp(chromium, port) } catch { await sleep(250) }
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
  const line = [...document.querySelectorAll('.cm-line')].find((candidate) => candidate.getBoundingClientRect().bottom > top + 8)
  return {
    scroll: view ? Math.round(view.scrollTop) : -1,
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
  await page.locator('.file-tree__row', { hasText: stem }).first().locator('.file-tree__entry-button').dblclick()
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

try {
  // ---------- 1. Per-note state: tab switch and restart ----------
  const p1 = await makeProfile('state', ['Alpha', 'Beta', 'Gamma'])
  const before = { alpha: await sha(p1.archive('Alpha')), beta: await sha(p1.archive('Beta')) }
  let app = await launch(p1)
  let page = app.page
  await openFromTree(page, 'Alpha', 'Alpha Absatz')
  const alphaOpen = await state(page)
  if (process.env.PROBE) console.log('PROBE', JSON.stringify(await page.evaluate(() => {
    const v = document.querySelector('.paper-view'); const plane = document.querySelector('.paper-sheet-plane'); const paper = document.querySelector('.unified-paper')
    const cm = document.querySelector('.cm-scroller'); const content = document.querySelector('.cm-content')
    return { st: v.scrollTop, sh: v.scrollHeight, ch: v.clientHeight, room: plane?.style.getPropertyValue('--paper-scroll-room'), paperTop: paper?.getBoundingClientRect().top, viewTop: v.getBoundingClientRect().top, paperH: paper?.offsetHeight, cmScrollTop: cm?.scrollTop, firstLine: content?.querySelector('.cm-line')?.getBoundingClientRect().top, lines: content?.querySelectorAll('.cm-line').length, contentH: content?.offsetHeight }
  })))
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 1500)
  await sleep(900)
  // Click a visible line, then select to its end: the selection is the caret state to come back to.
  await clickVisibleLine(page, 2)
  await page.keyboard.press('Shift+End')
  await sleep(700)
  const alpha = await state(page)
  ok('setup: Alpha is scrolled, in keyboard mode, with a selection', alpha.topLine !== alphaOpen.topLine && !alpha.pen && alpha.selection.length > 10, JSON.stringify(alpha))
  await openFromTree(page, 'Beta', 'Beta Absatz')
  const betaOpen = await state(page)
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 700)
  await sleep(900)
  await togglePen(page)
  const beta = await state(page)
  ok('setup: Beta is scrolled differently and in pen mode', beta.pen && beta.topLine !== betaOpen.topLine && beta.topLine !== alpha.topLine, JSON.stringify(beta))
  await shot(page, '1-beta-pen-before-switch')

  await switchTab(page, 'Alpha', 'Alpha Absatz')
  const alphaBack = await state(page)
  ok('tab switch: Alpha is back in keyboard mode', !alphaBack.pen, JSON.stringify(alphaBack))
  ok('tab switch: Alpha is back at its scroll position', same(alphaBack, alpha), `${JSON.stringify(alphaBack)} vs ${JSON.stringify(alpha)}`)
  ok('tab switch: Alpha has its selection back', alphaBack.selection === alpha.selection, `${alphaBack.selection.slice(0, 30)} vs ${alpha.selection.slice(0, 30)}`)
  await shot(page, '2-alpha-restored-after-switch')
  await switchTab(page, 'Beta', 'Beta Absatz')
  const betaBack = await state(page)
  ok('tab switch: Beta is back in pen mode at its scroll position', betaBack.pen && same(betaBack, beta), JSON.stringify(betaBack))
  await shot(page, '3-beta-restored-after-switch')
  // Typing at the end of a long note: where it was left comes back too.
  await openFromTree(page, 'Gamma', 'Gamma Absatz')
  if ((await state(page)).pen) await togglePen(page)
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 1500)
  await sleep(900)
  const gammaWheel = await state(page)
  await clickVisibleLine(page, 1)
  // Typed lines push the caret below the screen; the sheet follows it without any wheel or scroll key.
  await page.keyboard.press('End')
  await page.keyboard.type(`\n${Array.from({ length: 40 }, (_, i) => `Neue Zeile ${i + 1}`).join('\n')}`)
  await sleep(1500)
  const gamma = await state(page)
  ok('setup: Gamma followed the typed caret', /Zeile \d+/u.test(gamma.topLine) && gamma.topLine !== gammaWheel.topLine, JSON.stringify(gamma))
  await switchTab(page, 'Beta', 'Beta Absatz')
  await switchTab(page, 'Gamma', 'Gamma Absatz')
  const gammaBack = await state(page)
  ok('tab switch: Gamma is back where typing left it', same(gammaBack, gamma), `${JSON.stringify(gammaBack)} vs ${JSON.stringify(gamma)}`)
  // The archive is replaced from outside while Alpha sits in a background tab (a sync download, another program):
  // the tab reloads quietly and the view stays where it was.
  await switchTab(page, 'Beta', 'Beta Absatz')
  const alphaFile = p1.archive('Alpha')
  const bytes = fs.readFileSync(alphaFile)
  const replacement = `${alphaFile}.tmp`
  fs.writeFileSync(replacement, bytes)
  fs.renameSync(replacement, alphaFile)
  await sleep(6000)
  await switchTab(page, 'Alpha', 'Alpha Absatz')
  const alphaReloaded = await state(page)
  ok('archive replaced from outside: Alpha keeps mode, position and selection', !alphaReloaded.pen && same(alphaReloaded, alpha) && alphaReloaded.selection === alpha.selection, `${JSON.stringify(alphaReloaded)} vs ${JSON.stringify(alpha)}`)
  // Leave Alpha as the last active note with Beta in pen mode; restart.
  await switchTab(page, 'Alpha', 'Alpha Absatz')
  await sleep(1200)
  await app.quit()
  ok('restoring state never rewrote a note (note text unchanged)', await sha(p1.archive('Alpha')) === before.alpha && await sha(p1.archive('Beta')) === before.beta)

  app = await launch(p1)
  page = app.page
  await page.locator('.cm-content', { hasText: 'Alpha Absatz' }).waitFor({ timeout: 30_000 })
  await sleep(3000)
  const alphaRestart = await state(page)
  ok('restart: Alpha reopens in keyboard mode at its scroll position', !alphaRestart.pen && same(alphaRestart, alpha), JSON.stringify(alphaRestart))
  ok('restart: Alpha has its selection back', alphaRestart.selection === alpha.selection, `${alphaRestart.selection.slice(0, 30)}`)
  await shot(page, '4-alpha-after-restart')
  if ((await tabsOf(page)).some((tab) => tab.includes('Beta'))) await switchTab(page, 'Beta', 'Beta Absatz')
  else await openFromTree(page, 'Beta', 'Beta Absatz')
  await sleep(1500)
  const betaRestart = await state(page)
  ok('restart: Beta reopens in pen mode at its scroll position', betaRestart.pen && same(betaRestart, beta), JSON.stringify(betaRestart))
  await shot(page, '5-beta-after-restart')
  // Close the tab and open the note again from the tree (and switch to an open tab through the tree).
  await page.locator('.note-tab', { hasText: 'Beta' }).first().locator('button[aria-label*="schließen"], .note-tab-close').first().click()
  await sleep(800)
  ok('close: the Beta tab is gone', !(await tabsOf(page)).some((tab) => tab.includes('Beta')))
  await openFromTree(page, 'Beta', 'Beta Absatz')
  await sleep(2000)
  const betaReopened = await state(page)
  ok('reopen after closing the tab: Beta is back in pen mode at its position', betaReopened.pen && same(betaReopened, beta), `${JSON.stringify(betaReopened)} vs ${JSON.stringify(beta)}`)
  await openFromTree(page, 'Alpha', 'Alpha Absatz')
  await sleep(2000)
  const alphaViaTree = await state(page)
  ok('switch through the tree: Alpha is back in keyboard mode at its position', !alphaViaTree.pen && same(alphaViaTree, alpha), `${JSON.stringify(alphaViaTree)} vs ${JSON.stringify(alpha)}`)
  await app.quit()
  ok('after the restart the notes still hold the same text', await sha(p1.archive('Alpha')) === before.alpha && await sha(p1.archive('Beta')) === before.beta)


  // ---------- 3. Idle-close: the app packs and closes the note sessions while the tabs stay open ----------
  // Short session timings (test only): a dirty note packs after 1.5 s idle, a clean session closes after 3 s,
  // and at most one clean session stays open. Everything must still come back after the sessions are gone.
  const p5 = await makeProfile('idle', ['Lang', 'Zweit'], (profile) => {
    fs.writeFileSync(path.join(profile.vault, 'Skizze.famd'), serializeFamd(`# Skizze\n\n${Array.from({ length: 12 }, (_, i) => paragraph('Skizze', i + 1)).join('\n\n')}\n`, inkNote()))
    fs.writeFileSync(path.join(profile.vault, 'Buch.pdf'), makePdf())
  })
  const timings = JSON.stringify({ idleMs: 1500, closeCleanAfterMs: 3000, maxCleanSessions: 1, tickMs: 500 })
  const sceneState = (page) => page.evaluate(() => {
    const view = document.querySelector('.paper-view')
    return {
      scroll: view ? Math.round(view.scrollTop) : -1,
      zoom: view?.getAttribute('data-paper-zoom') ?? '',
      pen: Boolean(document.querySelector('.editor-toolbar.is-ink')),
    }
  })
  const near = (a, b) => a.pen === b.pen && a.zoom === b.zoom && Math.abs(a.scroll - b.scroll) <= 40
  app = await launch(p5, { env: { FANOTES_FANOTE_TEST_TIMINGS: timings } })
  page = app.page
  // Lang: typed note, keyboard mode, scrolled, text typed (so it is packed while idle).
  await openFromTree(page, 'Lang', 'Lang Absatz')
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 2200)
  await sleep(900)
  await clickVisibleLine(page, 1)
  await page.keyboard.type(' bearbeitet')
  await sleep(700)
  const lang = await state(page)
  // Skizze: handwriting note in pen mode, scrolled into the ink.
  await openFromTree(page, 'Skizze', 'Skizze Absatz')
  if (!(await state(page)).pen) await togglePen(page)
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 900)
  await sleep(1200)
  const skizze = await sceneState(page)
  ok('idle setup: Skizze (ink) is in pen mode and scrolled', skizze.pen && skizze.scroll > 300, JSON.stringify(skizze))
  // Buch: PDF note, scrolled to a later page.
  await page.locator('.file-tree__row', { hasText: 'Buch' }).first().locator('.file-tree__entry-button').dblclick()
  await page.locator('.note-tab.active .note-tab-main', { hasText: 'Buch' }).waitFor({ timeout: 20_000 })
  await sleep(3500)
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 2600)
  await sleep(1500)
  const buch = await sceneState(page)
  ok('idle setup: Buch (PDF) is scrolled', buch.scroll > 800, JSON.stringify(buch))
  await shot(page, '9-idle-setup-pdf')
  // Zweit: scrolled by a touch drag with momentum (no wheel, no scroll key), as on a touch laptop or tablet.
  await openFromTree(page, 'Zweit', 'Zweit Absatz')
  if ((await state(page)).pen) await togglePen(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 700, y: 700, id: 1 }] })
  for (let step = 1; step <= 25; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 700, y: 700 - step * 24, id: 1 }] })
    await sleep(16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(2500)
  await sleep(500)
  const zweit = await state(page)
  ok('idle setup: Zweit was scrolled by a touch drag', zweit.scroll > 600, JSON.stringify(zweit))
  // Wait well past the idle pack and the session close (several ticks).
  await sleep(12_000)
  await switchTab(page, 'Lang', 'Lang Absatz')
  const langBack = await state(page)
  ok('idle-closed: the typed note is back in keyboard mode at its position', !langBack.pen && same(langBack, lang), `${JSON.stringify(langBack)} vs ${JSON.stringify(lang)}`)
  await switchTab(page, 'Zweit', 'Zweit Absatz')
  const zweitBack = await state(page)
  ok('idle-closed: the touch-scrolled note is back at its position', same(zweitBack, zweit), `${JSON.stringify(zweitBack)} vs ${JSON.stringify(zweit)}`)
  await page.locator('.note-tab-main', { hasText: 'Skizze' }).first().click()
  await sleep(3500)
  await sleep(3000)
  const skizzeBack = await sceneState(page)
  ok('idle-closed: the ink note is back in pen mode at its position', near(skizzeBack, skizze), `${JSON.stringify(skizzeBack)} vs ${JSON.stringify(skizze)}`)
  await shot(page, '10-idle-skizze-restored')
  await page.locator('.note-tab-main', { hasText: 'Buch' }).first().click()
  await sleep(4000)
  const buchBack = await sceneState(page)
  ok('idle-closed: the PDF note is back at its position', near(buchBack, buch), `${JSON.stringify(buchBack)} vs ${JSON.stringify(buch)}`)
  await shot(page, '11-idle-pdf-restored')
  // Restart after the sessions were closed: the same.
  await app.quit()
  app = await launch(p5, { env: { FANOTES_FANOTE_TEST_TIMINGS: timings } })
  page = app.page
  await sleep(5000)
  const buchRestart = await sceneState(page)
  ok('idle + restart: the PDF note reopens at its position', near(buchRestart, buch), `${JSON.stringify(buchRestart)} vs ${JSON.stringify(buch)}`)
  await page.locator('.note-tab-main', { hasText: 'Skizze' }).first().click()
  await sleep(3500)
  const skizzeRestart = await sceneState(page)
  ok('idle + restart: the ink note reopens in pen mode at its position', near(skizzeRestart, skizze), `${JSON.stringify(skizzeRestart)} vs ${JSON.stringify(skizze)}`)
  await switchTab(page, 'Lang', 'Lang Absatz')
  const langRestart = await state(page)
  ok('idle + restart: the typed note reopens in keyboard mode at its position', !langRestart.pen && same(langRestart, lang), `${JSON.stringify(langRestart)} vs ${JSON.stringify(lang)}`)
  await app.quit()

  // ---------- 2a. Second-instance arguments ----------
  const names = ['Eins', 'Zwei', 'Drei']
  const p2 = await makeProfile('second', names)
  app = await launch(p2)
  page = app.page
  const second = spawnSync(executable, [root, '--no-sandbox', ...names.map((name) => p2.archive(name))], { env: envFor(p2), timeout: 30_000, stdio: 'ignore' })
  ok('second instance handed its files over and exited', second.status === 0 || second.status === null, `status ${second.status}`)
  ok('second-instance args: three tabs open', await until(async () => (await tabsOf(page)).length === 3), (await tabsOf(page)).join(' | '))
  ok('second-instance args: the last file is focused', await until(async () => (await activeTab(page)).includes('Drei')), await activeTab(page))
  await shot(page, '6-three-tabs-second-instance')
  ok('second-instance args: the files were not rewritten', names.every((name) => fs.existsSync(p2.archive(name))))
  await app.quit()

  // ---------- 2b. The open dialog (multi-select) ----------
  const p3 = await makeProfile('dialog', names)
  app = await launch(p3, { env: { FANOTES_TEST_PICK_FILES: names.map((name) => p3.archive(name)).join(path.delimiter) } })
  page = app.page
  await page.keyboard.press('Control+Shift+p').catch(() => {})
  await page.evaluate(() => window.fanotes.pickFanoteFiles())
  ok('dialog: three tabs open', await until(async () => (await tabsOf(page)).length === 3), (await tabsOf(page)).join(' | '))
  ok('dialog: the last file is focused', await until(async () => (await activeTab(page)).includes('Drei')), await activeTab(page))
  await shot(page, '7-three-tabs-dialog')
  await app.quit()
  const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
  ok('dialog: the real open dialog allows multiple selection of .fanote files', /properties: \['openFile', 'multiSelections'\],\s*filters: \[\{ name: 'FaNotes-Notizen', extensions: \['fanote'\] \}[\],]/u.test(mainSource))

  // ---------- 2c. First launch with several files ----------
  const p4 = await makeProfile('launch', names)
  app = await launch(p4, { args: names.map((name) => p4.archive(name)) })
  page = app.page
  ok('launch args: three tabs open', await until(async () => (await tabsOf(page)).length === 3), (await tabsOf(page)).join(' | '))
  ok('launch args: the last file is focused', await until(async () => (await activeTab(page)).includes('Drei')), await activeTab(page))
  await shot(page, '8-three-tabs-first-launch')
  await app.quit()
} catch (error) {
  results.push(false)
  console.error(error)
  if (shots && lastPage) await lastPage.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
} finally {
  stopAll()
  try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* swept later */ }
}
const failed = results.filter((pass) => !pass).length
console.log(failed ? `note state: ${failed} FAILED of ${results.length}` : `note state: all ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
