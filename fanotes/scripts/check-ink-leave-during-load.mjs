// Two pen strokes drawn while a heavy note is still restoring survive when that note is left at once, or the window closed.
//
// A stroke belongs to the note that was on the screen when the pen came down (src/lib/leavingInk.ts). So there are two moments:
//   unseen   the heavy note is the open one, but its first frame is not painted: the strokes are the plain note's that is still seen
//   seen     the heavy note is painted and restores the rest: the board keeps the strokes and replays them, they are the heavy note's
// and two ways to leave, `switch` (Alt+Left) and `close`. In each case both strokes are in the file of their note, on top of all it
// had, and the other note has none of them. The moment is forced, not hoped for: the frames of the window are held
// (requestAnimationFrame) from that moment until the strokes and the leave have come in, so neither the first frame nor the restore,
// which goes on once a frame, can get ahead of them.
// Drives the real app (Electron under Xvfb) over CDP like check-ink-open-draw. CASE=seen-switch,unseen-close runs some.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const CASES = ['unseen-switch', 'seen-switch', 'unseen-close', 'seen-close']
if (!process.env.FANOTES_INK_LEAVE_CASE) {
  const wanted = process.env.CASE ? process.env.CASE.split(',') : CASES
  const unknown = wanted.filter((name) => !CASES.includes(name))
  if (unknown.length) { console.error(`ink leave during load: no such case: ${unknown.join()}`); process.exit(1) }
  let worst = 0
  for (const name of wanted) {
    const code = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: 'inherit', env: { ...process.env, FANOTES_INK_LEAVE_CASE: name } }).status ?? 1
    if (code === 77) process.exit(77)
    if (code) worst = 1
  }
  process.exit(worst)
}
const label = process.env.FANOTES_INK_LEAVE_CASE
const [moment, leave] = label.split('-')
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
  console.log(`ink leave during load: skipped (${missing})`)
  process.exit(77)
}

const temporary = tempFolder('fanotes-ink-leave-')
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })

const at = '2026-11-01T00:00:00.000Z'
const LINES = 100
const WORDS = Number(process.env.FANOTES_INK_OPEN_DRAW_WORDS || 40)
// More than INK_OPEN_ONE_PASS_POINTS (src/lib/packedInk.ts) in all: only such a page is painted before its restore is over.
const POINTS = Number(process.env.FANOTES_INK_OPEN_DRAW_POINTS || 80)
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
  await page.evaluate((when) => {
    const at = { painted: 0, held: false, presses: [], leaveRestoring: null }
    window.__inkLeave = at
    const restoring = () => Boolean(document.querySelector('.paper-view .lw-drawing-board[data-ink-restoring]'))
    // Held frames are looked at when they are due: one that was asked for before the hold waits as well.
    const nextFrame = window.requestAnimationFrame.bind(window)
    const waiting = []
    window.requestAnimationFrame = (callback) => nextFrame((time) => { if (at.held) waiting.push(callback); else callback(time) })
    at.release = () => {
      if (!at.held) return
      at.leaveRestoring = restoring()
      at.held = false
      for (const callback of waiting.splice(0)) window.requestAnimationFrame(callback)
    }
    let shown = false
    new MutationObserver(() => {
      if (shown || !restoring() || !document.querySelector('.note-tab.active')?.textContent.includes('Dicht')) return
      shown = true
      if (when === 'unseen') { at.held = true; return }
      // The task after a frame's callbacks comes once that frame is painted.
      const channel = new MessageChannel()
      channel.port1.onmessage = () => { channel.port1.close(); at.painted = performance.now(); at.held = true }
      window.requestAnimationFrame(() => channel.port2.postMessage(0))
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ink-restoring', 'class'] })
    window.addEventListener('pointerdown', (event) => { if (event.pointerType === 'pen') at.presses.push({ at: event.timeStamp, restoring: restoring(), held: at.held }) }, true)
    // The app has the key before the frames go on.
    window.addEventListener('keydown', (event) => { if (event.altKey && event.key === 'ArrowLeft') setTimeout(at.release, 0) }, true)
  }, moment)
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
  await page.waitForFunction(() => window.__inkLeave.held, null, { polling: 20, timeout: 60_000 })
  // A word has many strokes: all must be kept, not the first.
  for (const dy of [0, 40]) {
    await mouse('mousePressed', point.x, point.y + dy, { buttons: 1, force: 0.5, clickCount: 1 })
    for (let k = 1; k <= 2; k += 1) await mouse('mouseMoved', point.x + k * 12, point.y + dy + Math.sin(k / 3) * 8, { buttons: 1, force: 0.5 })
    await mouse('mouseReleased', point.x + 96, point.y + dy, { buttons: 0, force: 0 })
  }
  const before = await page.evaluate(() => { const { presses, painted, held } = window.__inkLeave; return { presses, painted, held } })
  // The order this check is about. Without it the rest would prove nothing.
  assert.equal(before.presses.length, 2, `${label}: ${before.presses.length} presses reached the window, expected 2`)
  assert.ok(before.held && before.presses.every((press) => press.held && press.restoring && press.at >= before.painted), `${label}: the pen did not go down during the restore: ${JSON.stringify(before)}`)
  const gone = new Promise((resolve) => { child.once('exit', resolve) })
  if (leave === 'switch') {
    // Alt+Left goes back to the previous note (the keyboard needs no layout lookup in the busy renderer).
    const key = { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 1 }
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    await page.waitForFunction(() => window.__inkLeave.leaveRestoring !== null, null, { polling: 20, timeout: 20_000 })
    assert.ok(await page.evaluate(() => window.__inkLeave.leaveRestoring), `${label}: the restore was over before the note was left`)
  } else {
    // The close is on its way before the frames go on: the page goes on restoring while the app closes.
    assert.ok(await page.evaluate(() => { setTimeout(window.__inkLeave.release, 500); return Boolean(document.querySelector('.lw-drawing-board[data-ink-restoring]')) }), `${label}: the restore was over before the window closed`)
    const session = await browser.newBrowserCDPSession()
    void session.send('Browser.close').catch(() => {})
  }

  // Both strokes are in the saved note they were drawn on, and nowhere else.
  const saved = (name) => {
    let text
    try { text = fs.readFileSync(path.join(vault, `${name}.famd`), 'utf8') } catch (error) { if (error.code === 'ENOENT') return { strokes: [] }; throw error }
    const raw = parseFamd(text).payload?.ink
    return (typeof raw === 'string' ? JSON.parse(raw) : typeof raw?.drawingJson === 'string' ? JSON.parse(raw.drawingJson) : raw) ?? { strokes: [] }
  }
  const [owner, other] = moment === 'seen' ? ['Dicht', 'Anfang'] : ['Anfang', 'Dicht']
  const had = { Anfang: 0, Dicht: ink.strokes.length }
  if (leave === 'close') await Promise.race([gone, sleep(90_000).then(() => { throw new Error(`${label}: the app did not close`) })])
  // Autosave writes the page once the pen rests; a page this size takes a moment. After a close nothing more can come.
  else for (let waited = 0; waited < 60_000 && saved(owner).strokes.length < had[owner] + 2; waited += 500) await sleep(500)
  const [page1, page2] = [saved(owner), saved(other)]
  console.log(`ink leave during load (${label}): ${owner} holds ${page1.strokes.length} strokes (${had[owner]} before), ${other} ${page2.strokes.length} (${had[other]} before)`)
  if (page1.strokes.length !== had[owner] + 2) failures.push(`${label}: ${owner} holds ${page1.strokes.length} strokes, expected ${had[owner] + 2}: both were drawn while it was on the screen, then the heavy note was left`)
  else {
    for (const last of page1.strokes.slice(-2)) if (!(last.points.length >= 2)) failures.push(`${label}: a new stroke kept ${last.points.length} points`)
    if (page1.strokes.at(-1).points[0].y <= page1.strokes.at(-2).points[0].y) failures.push(`${label}: the two new strokes are out of order`)
  }
  if (page2.strokes.length !== had[other]) failures.push(`${label}: ${other} holds ${page2.strokes.length} strokes, expected ${had[other]}: it was not on the screen`)
  // Compared in sheet units: the sheet may be re-fitted when the note opens, the order and the shapes may not change.
  const heavy = saved('Dicht')
  if (!ink.strokes.every((stroke, index) => heavy.strokes[index]?.points.length === POINTS && Math.abs(heavy.strokes[index].points[0].y * heavy.sourceHeight - stroke.points[0].y * ink.sourceHeight) < 2)) failures.push(`${label}: the restored strokes were reordered or changed`)
} catch (error) {
  failure = error
}
for (const burner of burners) { try { burner.kill() } catch { /* gone */ } }
try { await browser?.close() } catch { /* closed */ }
try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
await sleep(500)
removeFolder(temporary)
if (failure) {
  console.error(failure instanceof Error ? failure.stack : failure)
  process.exit(1)
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log(`ink leave during load (${label}): ok`)
process.exit(0)
