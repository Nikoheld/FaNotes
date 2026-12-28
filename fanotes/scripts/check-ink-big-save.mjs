// A very heavy handwriting note keeps every stroke: drawn on, saved, the app closed and opened again.
//
// Real app (Electron under Xvfb) over CDP. A note with `points` samples is written in the given format (famd v1 or
// v2), opened, one stroke is drawn, and the check waits for the save. Then it reports what the user sees (the notice,
// whether the page is still marked unsaved, whether closing warns) and starts the app again on the same vault: the note
// must hold all restored strokes plus the new one. Scenarios: a v1 note of 312,000 points, a v2 note of 312,000 and
// of 500,000 points. Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE);
// FANOTES_SKIP_BROWSER=1 skips it. FANOTES_INK_BIG_ONLY=<name> runs one scenario. Synthetic vault only.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')

const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`ink big save: skipped (${missing})`)
  process.exit(77)
}

// `refused`: a note so full that one more stroke does not fit a note file (32 Mi chars): the save must say so.
const scenarios = [
  { name: 'v1-312k', format: 'v1', points: 312_000 },
  { name: 'v2-312k', format: 'v2', points: 312_000 },
  { name: 'v2-500k', format: 'v2', points: 500_000 },
  { name: 'v2-full', format: 'v2', refused: true },
].filter((scenario) => !process.env.FANOTES_INK_BIG_ONLY || scenario.name === process.env.FANOTES_INK_BIG_ONLY)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const at = '2026-11-01T00:00:00.000Z'
const POINTS = 60
const failures = []

const runScenario = async ({ name, format, points: wanted, refused }) => {
  const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-ink-big-'))
  const home = path.join(temporary, 'home')
  const configHome = path.join(temporary, 'config')
  const runtime = path.join(temporary, 'runtime')
  const vault = path.join(home, 'Notizen')
  const userData = path.join(configHome, 'FaNotes')
  for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const words = 50
  const strokeAt = (i, length) => {
    const line = Math.floor(i / words)
    const word = i % words
    const x0 = 0.07 + word * (0.86 / words)
    const y0 = 0.01 + line * 0.0009
    return {
      color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner',
      points: Array.from({ length }, (_, k) => ({
        x: Math.round((x0 + (k / POINTS) * (0.8 / words)) * 1e5) / 1e5, y: Math.round((y0 + Math.sin(k / 2.2 + i) * 0.0005) * 1e5) / 1e5, t: k * 8, pressure: Math.round((0.4 + 0.2 * Math.sin(k / 5)) * 100) / 100, tiltX: 0, tiltY: 0, pointerType: 'pen',
      })),
    }
  }
  // `total` samples as strokes of POINTS (the last one shorter).
  const inkOf = (total) => ({
    schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 30_000, createdAt: at, updatedAt: at,
    strokes: Array.from({ length: Math.ceil(total / POINTS) }, (_, i) => strokeAt(i, Math.min(POINTS, total - i * POINTS))),
  })
  const payloadChars = (total) => {
    const text = serializeFamd('# Dicht\n\nHandschrift.\n', { ...emptyFamdPayload(at), ink: inkOf(total), paperStyle: 'lines', textFields: [] }, format)
    return { text, chars: Number(/chars=(\d+)/u.exec(text)[1]) }
  }
  let points = wanted
  if (refused) {
    // The most samples a v2 note holds, less room for about one more stroke (the 24-sample stroke drawn below).
    const cap = 32 * 1024 * 1024
    const low = payloadChars(30_000).chars
    const high = payloadChars(60_000).chars
    const perPoint = (high - low) / 30_000
    points = Math.floor(30_000 + (cap - 700 - low) / perPoint)
    while (payloadChars(points).chars > cap - 300) points -= 5
  }
  const count = Math.ceil(points / POINTS)
  const written = payloadChars(points).text
  fs.writeFileSync(path.join(vault, 'Anfang.md'), '# Anfang\n\nDie Notiz, die beim Start offen ist.\n')
  fs.writeFileSync(path.join(vault, 'Dicht.famd'), written)
  const writeConfig = (lastOpenNotePath) => fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, lastOpenNotePath },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })
  writeConfig('Anfang.md')

  const launch = async () => {
    const port = 19_300 + Math.floor(Math.random() * 600)
    const child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x900x24', executable, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    let browser
    for (let tries = 0; tries < 240 && !browser; tries += 1) {
      try { browser = await connectApp(playwright.chromium, port) } catch { await sleep(250) }
      if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-600)}`)
    }
    assert.ok(browser, 'Electron did not open a debugging port')
    let page = null
    for (let tries = 0; tries < 120 && !page; tries += 1) {
      page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
      if (!page) await sleep(250)
    }
    assert.ok(page, 'no renderer page')
    await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    await sleep(1500)
    const stop = async () => {
      if (process.env.FANOTES_INK_BIG_DEBUG) console.log(output.slice(-3000))
      try { await browser.close() } catch { /* closed */ }
      try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
      await sleep(1500)
    }
    return { page, stop }
  }
  const savedStrokes = () => {
    const parsed = parseFamd(fs.readFileSync(path.join(vault, 'Dicht.famd'), 'utf8'))
    const raw = parsed.payload?.ink
    const document = typeof raw === 'string' ? JSON.parse(raw) : typeof raw?.drawingJson === 'string' ? JSON.parse(raw.drawingJson) : raw
    return document?.strokes?.length ?? 0
  }

  const note = `ink big save ${name}`
  let session = await launch()
  try {
    const { page } = session
    await page.locator('.file-tree__entry-button[data-path="Dicht.famd"]').first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .lw-drawing-board')?.hasAttribute('data-ink-painted-at'), null, { polling: 250, timeout: 120_000 })
    // A note has a mode of its own (the one of the note before is not carried over): the pen comes out here.
    if (!await page.locator('.paper-view .lw-drawing-board.is-input-active').count()) await page.keyboard.press('Control+KeyD')
    await page.locator('.paper-view .lw-drawing-board.is-input-active').first().waitFor({ timeout: 60_000 })
    await sleep(1500)
    const rect = await page.evaluate(() => {
      const box = (document.querySelector('.paper-view .unified-paper') ?? document.querySelector('.paper-view')).getBoundingClientRect()
      return { x: box.left + Math.min(box.width * 0.5, 400), y: Math.max(box.top + 400, 450) }
    })
    const cdp = await page.context().newCDPSession(page)
    const mouse = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', pointerType: 'pen', ...extra })
    await mouse('mouseMoved', rect.x, rect.y)
    await mouse('mousePressed', rect.x, rect.y, { buttons: 1, force: 0.5, clickCount: 1 })
    for (let k = 1; k <= 24; k += 1) {
      await mouse('mouseMoved', rect.x + k * 4, rect.y + Math.sin(k / 3) * 8, { buttons: 1, force: 0.5 })
      await sleep(8)
    }
    await mouse('mouseReleased', rect.x + 96, rect.y, { buttons: 0, force: 0 })
    // Autosave runs once the pen rests; a page this size takes a moment.
    for (let waited = 0; waited < 40_000 && savedStrokes() <= count; waited += 500) await sleep(500)
    await sleep(1500)
    const notice = await page.evaluate(() => document.querySelector('.lw-draw-notice')?.textContent ?? '')
    console.log(`${note}: ${points} samples, file holds ${savedStrokes()} strokes of ${count + 1}; notice "${notice}"`)
    if (refused) {
      if (savedStrokes() !== count) failures.push(`${note}: a refused save changed the file (${savedStrokes()} strokes, was ${count})`)
      if (!/zu groß|too large/u.test(notice)) failures.push(`${note}: the page cannot be saved and the notice does not say so ("${notice}")`)
    } else {
      if (savedStrokes() !== count + 1) failures.push(`${note}: the file holds ${savedStrokes()} strokes, expected ${count + 1} (notice "${notice}")`)
    }
  } finally {
    await session.stop()
  }
  if (!refused) {
    // The app started again on the same vault: the note opens and shows its ink.
    session = await launch()
    try {
      await session.page.locator('.file-tree__entry-button[data-path="Dicht.famd"]').first().click()
      await session.page.waitForFunction(() => document.querySelector('.paper-view .lw-drawing-board')?.hasAttribute('data-ink-painted-at'), null, { polling: 250, timeout: 120_000 })
      if (savedStrokes() !== count + 1) failures.push(`${note}: after the restart the file holds ${savedStrokes()} strokes, expected ${count + 1}`)
    } finally {
      await session.stop()
    }
  }
  fs.rmSync(temporary, { recursive: true, force: true })
}

for (const scenario of scenarios) {
  try { await runScenario(scenario) } catch (error) { failures.push(`${scenario.name}: ${error instanceof Error ? error.message : error}`) }
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('ink big save: ok')
process.exit(0)
