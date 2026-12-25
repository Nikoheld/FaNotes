// Writing while the app saves (FN-06): on a page with 2,500 strokes every save of the note packs its `.fanote`. The main
// process used to stand still for 100 to 400 ms several times in a save, and under X11 the window gets no pointer moves
// meanwhile: the curve on the page was a straight line, and was saved like that.
// Strokes are drawn with real pointer events of the X server (lib/x-strokes.py), so they go through the main process like a
// pen or a mouse, one after the other while the app saves and packs. Checked: the longest pause of the main process, how many
// of a stroke's moves reach the page, and that every stroke is in the archive with its points.
//   FANOTES_INK_SAVE_BASELINE=1   report only
//   FANOTES_INK_SAVE_PROFILE=<file>   also write the .cpuprofile of the main process (it slows the app down a little)
// Real Electron under Xvfb (X11), temp profile. Needs `vite build` (dist/), xvfb-run, python3, libXtst, playwright-core.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, dismissNotices, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : ''
if (skip) { console.log(`ink during save electron: skipped (${skip})`); process.exit(0) }
const baseline = process.env.FANOTES_INK_SAVE_BASELINE === '1'
const SECONDS = Number(process.env.FANOTES_INK_SAVE_SECONDS || 40)
const STROKES = 2500
const STEPS = 150
// Wide enough for a busy machine, which takes time from every process: before the fix it was a pause of 1,051 ms and a
// stroke with 3 of 150 moves. The tight limits, free of the window, are in check-fanote-main-pauses.mjs.
const MAX_PAUSE_MS = 250
/** So many of the 150 moves must reach the page in every stroke, and in half of them (X11 folds moves that come together). */
const MIN_MOVES = 50
const MIN_MEDIAN_MOVES = 110

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const AT = '2026-11-01T08:00:00.000Z'
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 200, idleMs: 500, previewIdleMs: 3_600_000 })

const stroke = (seed) => {
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.55 + random(2) * 0.42
  return { id: `basis-${seed}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 60 }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }
}
const profile = createProfile('ink-during-save-', { experimentalFanoteFormat: true, shapeSnapSensitivity: 0 })
const file = path.join(profile.vault, 'Handschrift', 'Heft.fanote')
const written = await store.core.writeFanote({
  kind: 'famd', title: 'Heft', created: AT, modified: AT, generator: store.generatorFor('0.0.0-check'),
  entries: {
    'note.famd': new TextEncoder().encode(famd.serializeFamd('# Heft\n\nZeile eins', { updatedAt: AT, paperStyle: 'lines', ink: { schemaVersion: 1, title: 'Heft', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 2546, createdAt: AT, updatedAt: AT, strokes: Array.from({ length: STROKES }, (_, index) => stroke(index + 1)) } }, 'v2')),
    'preview.pdf': store.placeholderPreviewPdf(),
  },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, written.bytes)
const strokesInArchive = async () => famd.parseFamd(Buffer.from(await (await store.readFanoteFile(file)).archive.read('note.famd')).toString('utf8')).payload.ink.strokes

const inspectPort = 20_700 + Math.floor(Math.random() * 90)
const app = launch(profile, [`--inspect=${inspectPort}`])
let browser = null
let inspector = null
const problems = []
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const targets = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  inspector = new WebSocket(targets[0].webSocketDebuggerUrl)
  await new Promise((resolve) => { inspector.onopen = resolve })
  let nextId = 0
  const pending = new Map()
  inspector.onmessage = (message) => { const data = JSON.parse(message.data); pending.get(data.id)?.(data); pending.delete(data.id) }
  const ask = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); inspector.send(JSON.stringify({ id, method, params })) })
  const inMain = async (expression) => (await ask('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value

  await openFile(page, 'Heft', 'Handschrift')
  await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 60_000 })
  await sleep(2500)
  if (await page.locator('.lw-drawing-board.is-input-active').count() === 0) { await page.locator('button[aria-label="Stift"]').first().click(); await sleep(1500) }
  await page.locator('button[data-ink-tool="write"]').first().click()
  await sleep(1500)
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()

  fs.appendFileSync(`${profile.dialogs}.commands`, 'display\n')
  const shown = `${profile.dialogs}.display`
  await until(() => fs.existsSync(shown), 'the display')
  await sleep(200)
  const env = { ...process.env, ...JSON.parse(fs.readFileSync(shown, 'utf8')) }
  const place = await page.evaluate(() => ({ x: window.screenX + (window.outerWidth - window.innerWidth) / 2, y: window.screenY + window.outerHeight - window.innerHeight, ratio: window.devicePixelRatio }))
  const starts = Array.from({ length: 12 }, (_, lane) => [(place.x + box.x + box.width / 2 - 320 + (lane % 2) * 330) * place.ratio, (place.y + 330 + Math.floor(lane / 2) * 70) * place.ratio])
  await page.evaluate(() => {
    window.__moves = []
    window.addEventListener('pointerdown', () => { window.__moves.push(0) }, true)
    window.addEventListener('pointermove', (event) => { if (event.buttons && window.__moves.length) window.__moves[window.__moves.length - 1] += event.getCoalescedEvents().length || 1 }, true)
  })
  const mtimes = new Set()
  const watching = setInterval(() => { try { mtimes.add(fs.statSync(file).mtimeMs) } catch { /* between two versions */ } }, 50)
  const profileTo = process.env.FANOTES_INK_SAVE_PROFILE
  if (profileTo) { await ask('Profiler.enable'); await ask('Profiler.setSamplingInterval', { interval: 500 }); await ask('Profiler.start'); await sleep(500) }
  await inMain('globalThis.__loop = process.mainModule.require("perf_hooks").monitorEventLoopDelay({ resolution: 2 }); __loop.enable(); 1')
  const drawing = spawn('python3', [path.join(root, 'scripts', 'lib', 'x-strokes.py')], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  let drawn = ''
  drawing.stdout.on('data', (chunk) => { drawn += chunk })
  drawing.stdin.end(JSON.stringify({ steps: STEPS, stepMs: 8, gapMs: 1300, seconds: SECONDS, width: 280 * place.ratio, starts }))
  const code = await new Promise((resolve) => { drawing.on('exit', resolve) })
  assert.equal(code, 0, 'the strokes were drawn')
  const pause = JSON.parse(await inMain('__loop.disable(); JSON.stringify({ max: Math.round(__loop.max / 1e6), p999: Math.round(__loop.percentile(99.9) / 1e6) })'))
  if (profileTo) fs.writeFileSync(profileTo, JSON.stringify((await ask('Profiler.stop')).result.profile))
  await sleep(1500)
  clearInterval(watching)
  const moves = await page.evaluate(() => window.__moves)
  const count = drawn.trim().split('\n').length
  const sorted = moves.toSorted((a, b) => a - b)
  const result = { strokes: count, archiveWrites: mtimes.size - 1, longestMainPauseMs: pause.max, movesSent: STEPS, fewestMovesInAStroke: sorted[0], median: sorted[Math.floor(sorted.length / 2)], strokesWithTooFew: moves.filter((value) => value < MIN_MOVES).length, moves: moves.join(' ') }
  console.log(JSON.stringify(result, null, 2))
  const judge = (pass, what) => { if (!pass) problems.push(what) }
  judge(moves.length === count, `${moves.length} of ${count} strokes began on the page`)
  judge(result.archiveWrites >= 5, `the archive was written only ${result.archiveWrites} times, nothing was measured`)
  judge(pause.max <= MAX_PAUSE_MS, `the main process stood still for ${pause.max} ms (limit ${MAX_PAUSE_MS})`)
  judge(result.strokesWithTooFew === 0, `${result.strokesWithTooFew} of ${count} strokes lost points (fewest ${sorted[0]} of ${STEPS})`)
  judge(result.median >= MIN_MEDIAN_MOVES, `half of the strokes have fewer than ${result.median + 1} of ${STEPS} moves (at least ${MIN_MEDIAN_MOVES})`)

  await quit(app, page)
  await stop(app, browser)
  browser = null
  const saved = await strokesInArchive()
  judge(saved.length === STROKES + count, `${saved.length - STROKES} of ${count} strokes are in the note`)
  const own = saved.filter((item) => !String(item.id ?? '').startsWith('basis-')).map((item) => item.points.length)
  console.log(`points saved per stroke: ${own.join(' ')}`)
} finally {
  inspector?.close()
  await stop(app, browser)
  profile.dispose()
}
for (const problem of problems) console.log(`${baseline ? 'NOTE' : 'FAIL'} ${problem}`)
if (problems.length && !baseline) process.exit(1)
console.log(`ink during save electron: ${problems.length ? 'report only' : 'ok'}`)
