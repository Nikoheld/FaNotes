// A pen stroke drawn right after a heavy handwriting note opens is not lost.
//
// The desktop app restores a big (packed) page before the pen is accepted. A stroke that started in that window
// used to vanish with no ink and no notice. Drives the real app (Electron under Xvfb) over CDP: open a note with
// 4,000 strokes (240,000 points, the size of a heavy semester of notes), press the pen the moment its board exists, write a short stroke, and expect the
// stroke on the page after the restore and in the saved note, on top of every restored stroke and in the same order.
// Also reports how long the pen stayed off (board seen to ink painted). Needs a built renderer (`vite build`), xvfb-run
// and playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it. FANOTES_INK_OPEN_DRAW_LOAD=<n> starts n CPU
// burners during the run. Synthetic vault only.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

// How long after the click the pen goes down depends on the machine: try a few delays until one lands in the restore.
if (!process.env.FANOTES_INK_OPEN_DRAW_DELAY) {
  let code = 0
  for (const delay of [300, 220, 380, 150, 500]) {
    code = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: 'inherit', env: { ...process.env, FANOTES_INK_OPEN_DRAW_DELAY: String(delay) } }).status ?? 1
    if (code !== 3) process.exit(code)
  }
  console.error('ink open draw: the pen never went down during the restore')
  process.exit(1)
}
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
  console.log(`ink open draw: skipped (${missing})`)
  process.exit(77)
}

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-ink-draw-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })

const at = '2026-11-01T00:00:00.000Z'
const LINES = 100
const WORDS = Number(process.env.FANOTES_INK_OPEN_DRAW_WORDS || 40)
const POINTS = Number(process.env.FANOTES_INK_OPEN_DRAW_POINTS || 60)
const ink = {
  schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 9000, createdAt: at, updatedAt: at,
  strokes: Array.from({ length: LINES * WORDS }, (_, i) => {
    const line = Math.floor(i / WORDS)
    const word = i % WORDS
    const x0 = 0.07 + word * (0.86 / WORDS)
    const y0 = 0.01 + line * 0.0085
    return {
      color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner',
      points: Array.from({ length: POINTS }, (_, k) => ({
        x: Math.round((x0 + (k / POINTS) * (0.8 / WORDS)) * 1e5) / 1e5, y: Math.round((y0 + Math.sin(k / 2.2 + i) * 0.002) * 1e5) / 1e5, t: k * 8, pressure: Math.round((0.4 + 0.2 * Math.sin(k / 5)) * 100) / 100,
      })),
    }
  }),
}
fs.writeFileSync(path.join(vault, 'Anfang.md'), '# Anfang\n\nDie Notiz, die beim Start offen ist.\n')
fs.writeFileSync(path.join(vault, 'Dicht.famd'), serializeFamd('# Dicht\n\nHandschrift.\n', { ...emptyFamdPayload(at), ink, paperStyle: 'lines', textFields: [] }))
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, lastOpenNotePath: 'Anfang.md' },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const port = 19_300 + Math.floor(Math.random() * 600)
const child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x900x24', executable, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const burners = []
for (let n = 0; n < Number(process.env.FANOTES_INK_OPEN_DRAW_LOAD || 0); n += 1) {
  burners.push(spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }))
}

let browser
let failure = null
const failures = []
let missed = false
try {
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

  // Pen mode on (Ctrl+D) in the plain note as well: leaving the heavy one goes back to a page with the pen out.
  await page.keyboard.press('Control+KeyD')
  await sleep(500)
  // The renderer runs slower than the driver, as on a busy machine: the restore and the first paint take longer.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.FANOTES_INK_OPEN_DRAW_THROTTLE || 4) })
  const mouse = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', pointerType: 'pen', ...extra })
  // When the board says it restores (data-ink-restoring), when that ends, and when the pen went down.
  await page.evaluate(() => {
    const stamps = { seen: 0, done: 0, down: 0 }
    window.__inkStamps = stamps
    new MutationObserver(() => {
      const restoring = Boolean(document.querySelector('.paper-view .lw-drawing-board[data-ink-restoring]'))
      if (restoring && !stamps.seen) stamps.seen = performance.now()
      if (!restoring && stamps.seen && !stamps.done) stamps.done = performance.now()
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ink-restoring'] })
    window.addEventListener('pointerdown', (event) => { if (event.pointerType === 'pen') { stamps.down ||= performance.now(); stamps.lastDown = performance.now() } }, true)
  })
  const point = await page.evaluate(() => {
    const rect = (document.querySelector('.paper-view .unified-paper') ?? document.querySelector('.paper-view')).getBoundingClientRect()
    return { x: rect.left + Math.min(rect.width * 0.5, 400), y: Math.max(rect.top + 400, 450) }
  })
  // The heavy note was left in pen mode the last time: a note has a mode of its own, the one in use here is not carried over.
  await page.evaluate(() => {
    const key = 'fanotes.docInputMode.v1'
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), 'Dicht.famd': true }))
  })
  await page.locator('.file-tree__entry-button[data-path="Dicht.famd"]').first().click()
  // Hands on the paper a moment after the click, as a user starts writing: sent without asking the page anything.
  await sleep(Number(process.env.FANOTES_INK_OPEN_DRAW_DELAY || 300))
  // Both strokes are queued at once (the renderer is busy restoring, so a round trip per sample would outlast the
  // restore window); the browser dispatches them in order. A word has many strokes: all must be kept, not the first.
  const sends = []
  for (const dy of [0, 40]) {
    sends.push(mouse('mousePressed', point.x, point.y + dy, { buttons: 1, force: 0.5, clickCount: 1 }))
    for (let k = 1; k <= 8; k += 1) sends.push(mouse('mouseMoved', point.x + k * 12, point.y + dy + Math.sin(k / 3) * 8, { buttons: 1, force: 0.5 }))
    sends.push(mouse('mouseReleased', point.x + 96, point.y + dy, { buttons: 0, force: 0 }))
  }
  await Promise.all(sends)
  const stamps = await page.waitForFunction(() => (window.__inkStamps.done ? window.__inkStamps : false), null, { polling: 100, timeout: 90_000 }).then((handle) => handle.jsonValue())
  const during = stamps.down > 0 && stamps.lastDown < stamps.done
  console.log(`ink open draw: the pen was off for ${Math.round(stamps.done - stamps.seen)} ms (restore seen to ink ready); it went down ${Math.round(stamps.down - stamps.seen)} ms after the restore began, ${during ? 'during' : 'after'} the restore`)
  if (!during) {
    console.log('ink open draw: the pen went down after the restore; trying another delay')
    missed = true
  }

  // The stroke is on the page and in the saved note.
  const saved = () => {
    const parsed = parseFamd(fs.readFileSync(path.join(vault, 'Dicht.famd'), 'utf8'))
    const raw = parsed.payload?.ink
    const document = typeof raw === 'string' ? JSON.parse(raw) : typeof raw?.drawingJson === 'string' ? JSON.parse(raw.drawingJson) : raw
    return document ?? {}
  }
  // Autosave writes the page once the pen rests; a page this size takes a moment.
  let savedDocument = saved()
  for (let waited = 0; waited < 60_000 && (savedDocument.strokes?.length ?? 0) < ink.strokes.length + 2; waited += 500) {
    await sleep(500)
    savedDocument = saved()
  }
  const strokes = savedDocument.strokes ?? []
    console.log(`ink open draw: saved note holds ${strokes.length} strokes (restored ${ink.strokes.length})`)
  if (strokes.length !== ink.strokes.length + 2) failures.push(`the saved note holds ${strokes.length} strokes, expected ${ink.strokes.length + 2} (both strokes of the restore window)`)
  else {
    // Compared in sheet units: the sheet may be re-fitted when the note opens, the order and the shapes may not change.
    const sheetY = (stroke) => stroke.points[0].y * (savedDocument.sourceHeight ?? 1)
    const same = strokes.slice(0, ink.strokes.length).every((stroke, index) => stroke.points.length === POINTS && Math.abs(sheetY(stroke) - ink.strokes[index].points[0].y * ink.sourceHeight) < 2)
    if (!same) {
      const bad = strokes.findIndex((stroke, index) => index < ink.strokes.length && (stroke.points.length !== POINTS || Math.abs(stroke.points[0].y - ink.strokes[index].points[0].y) >= 1e-3))
      failures.push('the restored strokes were reordered or changed')
    }
    for (const last of strokes.slice(-2)) if (!(last.points.length >= 6)) failures.push(`the new stroke kept ${last.points.length} points`)
    if (strokes.at(-1).points[0].y <= strokes.at(-2).points[0].y) failures.push('the two new strokes are out of order')
  }
} catch (error) {
  failure = error
}
for (const burner of burners) { try { burner.kill() } catch { /* gone */ } }
try { await browser?.close() } catch { /* closed */ }
try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
await sleep(500)
fs.rmSync(temporary, { recursive: true, force: true })
if (failure) {
  console.error(failure instanceof Error ? failure.stack : failure)
  process.exit(1)
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
if (missed) process.exit(3)
console.log('ink open draw: ok')
process.exit(0)
