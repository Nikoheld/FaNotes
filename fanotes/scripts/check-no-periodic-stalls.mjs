// Regression check for "the app freezes for a second or two every few seconds" (owner report, 2026.11.3 Linux).
// Launches the built renderer in Electron under Xvfb with a temp profile and a synthetic vault (hundreds of notes,
// long notes, ink notes incl. one with thousands of strokes, PDFs), and watches the main window for a few minutes:
//   - idle with a note open: no main-thread task over IDLE_MAX_MS (a periodic job would show up here);
//   - a use loop (open, type, scroll, draw, close): no task over USE_MAX_MS;
//   - the JS heap after a GC does not keep growing while the same notes are opened and closed again and again
//     (a retained drawing document of the heavy ink note is ~5 MB per open, so a leak is obvious);
//   - render churn: every open, edit and close re-renders the app; the heap after a GC must not grow with the number of renders
//     (the memoised callbacks of App used to keep the scope of every render alive: ~3 MB per minute of use);
//   - listener, node and live-interval counts after the use loop stay near the counts after warm-up;
//   - the document's CSS rule count stays flat (every editor used to mount a new theme that CodeMirror never unmounts).
//   node scripts/check-no-periodic-stalls.mjs      (skips without xvfb, dist/, playwright)
//   FANOTES_STALLS_REPORT=1                        print every long task and the heap table
//   FANOTES_STALLS_IDLE_S / FANOTES_STALLS_USE_S   phase lengths in seconds (default 40 / 100)
//   FANOTES_STALLS_FANOTE=1                        .fanote on: the legacy vault converts at start (release review,
//                                                  beta.5: a 33 s stall). While it converts: idle with a note open
//                                                  (IDLE_MAX_MS), then the use loop (USE_MAX_MS) until every note is
//                                                  an archive; then the phases above run on the archive vault.
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildVault } from './lib-latency-vault.mjs'
import { famdV1, inkDrawing, markdownNote, prng } from './bench-desktop/lib/fixture-formats.mjs'
import { connectApp } from './lib/connect-app.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const skip = (why) => { console.log(`no periodic stalls: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(electron)) skip('no electron')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let playwright
try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const chromium = playwright.chromium ?? playwright.default.chromium

const report = process.env.FANOTES_STALLS_REPORT === '1'
const FANOTE = process.env.FANOTES_STALLS_FANOTE === '1'
const CONVERT_IDLE_S = Number(process.env.FANOTES_STALLS_CONVERT_IDLE_S || 20)
const CONVERT_MAX_S = Number(process.env.FANOTES_STALLS_CONVERT_MAX_S || 360)
const IDLE_S = Number(process.env.FANOTES_STALLS_IDLE_S || 40)
const USE_S = Number(process.env.FANOTES_STALLS_USE_S || 100)
// Generous: CI runners are slow and noisy. The owner saw ~2 s stalls; anything in this range is a regression.
const IDLE_MAX_MS = Number(process.env.FANOTES_STALLS_IDLE_MAX_MS || 250)
const USE_MAX_MS = Number(process.env.FANOTES_STALLS_USE_MAX_MS || 900)
const MAX_HEAP_GROWTH_MB = Number(process.env.FANOTES_STALLS_MAX_HEAP_GROWTH_MB || 14)
const MAX_RULE_GROWTH = Number(process.env.FANOTES_STALLS_MAX_RULE_GROWTH || 40)
const CHURN_CYCLES = Number(process.env.FANOTES_STALLS_CHURN_CYCLES || 250)
const MAX_CHURN_HEAP_MB = Number(process.env.FANOTES_STALLS_MAX_CHURN_HEAP_MB || 8)
const MAX_LISTENER_GROWTH = Number(process.env.FANOTES_STALLS_MAX_LISTENER_GROWTH || 3000)
const MAX_INTERVAL_GROWTH = Number(process.env.FANOTES_STALLS_MAX_INTERVAL_GROWTH || 4)

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-stalls-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
buildVault(vault, { notes: 300 })
{
  // One heavy ink note (~4 MB of stroke JSON): a document kept alive after the note is closed shows up as MB per open.
  const at = '2026-11-01T08:00:00.000Z'
  const ink = inkDrawing(prng(4242), 'famd-heavy', 'Schwer', 3000, at)
  fs.writeFileSync(path.join(vault, 'Handschrift', 'Schwer 3000.famd'), famdV1(markdownNote(prng(9), 'Schwer', 800), ink, at), { mode: 0o600 })
}
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: FANOTE, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: true, diagnosticsCrashes: true, diagnosticsLogs: true, diagnosticsPerf: true, diagnosticsUsage: true, diagnosticsSettingsVersion: 1, diagnosticsNoticeSeen: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const port = 20_100 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const cleanup = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } fs.rmSync(temporary, { recursive: true, force: true }) }
const fail = (message) => { console.error(`${message}\nelectron output (tail):\n${output.slice(-1200)}`); cleanup(); process.exit(1) }
const watchdog = setTimeout(() => fail('watchdog: check did not finish in time'), (IDLE_S + USE_S + (FANOTE ? CONVERT_MAX_S : 0)) * 1000 + 8 * 60_000)

let browser = null
for (let attempt = 0; attempt < 90 && !browser; attempt += 1) {
  try { browser = await connectApp(chromium, port) } catch { await sleep(1000) }
}
if (!browser) fail('could not connect to Electron')
let page = null
for (let attempt = 0; attempt < 90 && !page; attempt += 1) {
  page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => /index\.html|^file:|localhost/.test(candidate.url()) && !/ocr-host|recognition/.test(candidate.url())) ?? null
  if (!page) await sleep(1000)
}
if (!page) fail('no app window')
await page.waitForSelector('[role=treeitem]', { timeout: 90_000 }).catch(() => fail('file tree did not appear'))
await page.evaluate(pauseMeter)
await page.evaluate(() => {
  window.__stalls = []
  window.__phase = 'startup'
  // Live intervals (created minus cleared since now): an effect that re-registers a timer without cleanup shows up here.
  window.__intervals = { set: 0, cleared: 0 }
  const realSet = window.setInterval.bind(window)
  const realClear = window.clearInterval.bind(window)
  window.setInterval = (...args) => { window.__intervals.set += 1; return realSet(...args) }
  window.clearInterval = (...args) => { window.__intervals.cleared += 1; return realClear(...args) }
  window.__onPause((entry) => { window.__stalls.push({ phase: window.__phase, at: Math.round(entry.startTime), ms: Math.round(entry.duration) }) })
})
const cdp = await page.context().newCDPSession(page)
await cdp.send('HeapProfiler.enable')
await cdp.send('Memory.getDOMCounters').catch(() => {})
const heapMb = async () => {
  await cdp.send('HeapProfiler.collectGarbage')
  return Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576)
}
const cssRules = () => page.evaluate(() => {
  let count = 0
  for (const sheet of document.styleSheets) { try { count += sheet.cssRules.length } catch { /* cross-origin sheet */ } }
  return count
})
const domCounters = async () => { const counters = await cdp.send('Memory.getDOMCounters'); return { listeners: counters.jsEventListeners, nodes: counters.nodes } }
const liveIntervals = () => page.evaluate(() => window.__intervals.set - window.__intervals.cleared)
const phase = (name) => page.evaluate((value) => { window.__phase = value }, name)
/** Vault path without the extension: a note keeps it when it becomes an archive. */
const stemOf = (relative) => relative.normalize('NFC').replace(/\.(?:md|famd|fanote)$/u, '')
// The button of one row, by its path. Never the treeitem by its text: a folder's treeitem holds the rows of all its notes,
// so the first match was the folder, and the click went to whatever note lay in its middle.
const folderRow = (name) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`)
const noteRow = (stem) => page.locator(['md', 'famd', 'fanote'].map((extension) => `.file-tree__entry-button[data-path=${JSON.stringify(`${stem}.${extension}`)}]`).join(', '))
const activeNote = () => page.evaluate(() => document.querySelector('.file-tree__entry-button[aria-current="page"]')?.dataset.path ?? null).then((active) => active && stemOf(active))
/** Clicks a note and waits until it is the open one: what is typed or drawn next must not land in another note. */
const openNote = async (stem, timeout = 4000) => {
  await noteRow(stem).click({ timeout })
  const until = Date.now() + 8000
  while (await activeNote() !== stem) {
    if (Date.now() > until) throw new Error(`clicked ${stem}, open is ${await activeNote()}`)
    await sleep(25)
  }
}
const closeTab = () => page.locator('.note-tab-main[aria-current="true"] + .tab-close').first().click({ timeout: 3000 }).catch(() => {})
for (const folder of ['Ünï Fächer', 'Tagesnotizen', 'Gross', 'PDFs', 'Mathe', 'Inbox', 'Handschrift', 'Geschichte', 'Biologie']) {
  await folderRow(folder).click({ timeout: 8000 }).catch(() => {})
  await sleep(100)
}
const stems = (await page.evaluate(() => [...document.querySelectorAll('.file-tree__entry-button[data-path]')].map((element) => element.dataset.path))).map(stemOf)
const notes = stems.filter((stem) => /^(?:Notiz|Nötiz)/u.test(path.posix.basename(stem)))
const inkNotes = stems.filter((stem) => /^Hand \d/u.test(path.posix.basename(stem)))
const HEAVY_NOTE = 'Handschrift/Schwer 3000'
assert.ok(notes.length > 50 && inkNotes.length > 3, 'synthetic vault did not show up in the file tree')
await sleep(6000) // startup work (tree scan, index kick-off) is not part of the measurement

// Notes the use loop wrote to (typed into or drew on). The converter leaves a note alone for a while after a write,
// so one of these may still be legacy when the conversion pass ends; it is converted at the next pass.
// Vault path without the extension -> when it was last written to.
const editedNotes = new Map()
/** Steps that did not get their note open (a click that found no row, or another note opened). */
const failedSteps = []
const useStep = async (cycle) => {
  try {
    const kind = cycle % 3
    if (kind === 0) {
      const typedInto = notes[(cycle * 7) % notes.length]
      await openNote(typedInto)
      await sleep(500)
      editedNotes.set(typedInto, Date.now())
      await page.keyboard.type('hello world the quick brown fox ', { delay: 20 })
      await page.mouse.wheel(0, 600)
      await sleep(400)
    } else {
      const drawnOn = kind === 1 ? HEAVY_NOTE : inkNotes[cycle % inkNotes.length]
      await openNote(drawnOn)
      await sleep(1500)
      editedNotes.set(drawnOn, Date.now())
      const box = await page.locator('canvas').first().boundingBox().catch(() => null)
      if (box) {
        await page.mouse.move(box.x + 100, box.y + 100)
        await page.mouse.down()
        for (let step = 0; step < 30; step += 1) await page.mouse.move(box.x + 100 + step * 8, box.y + 100 + Math.sin(step / 3) * 30)
        await page.mouse.up()
      }
      await sleep(600)
    }
    await closeTab()
  } catch (error) { failedSteps.push(`step ${cycle}: ${String(error.message).split('\n')[0]}`) }
}

// --- .fanote: the conversion at start (FANOTES_STALLS_FANOTE=1) ----------------
// The vault's files below the visible folders. Never into `.fanotes` (or any dot folder): the importer empties
// `.fanotes/legacy-backup/<id>/.leaving` while this lists, and a folder that vanishes meanwhile means "look again".
const listVault = () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const found = []
      const walk = (relative) => {
        for (const entry of fs.readdirSync(path.join(vault, relative), { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue
          const next = relative ? path.join(relative, entry.name) : entry.name
          if (entry.isDirectory()) walk(next)
          else found.push(next)
        }
      }
      walk('')
      return found
    } catch (error) {
      if (error?.code !== 'ENOENT' || attempt === 4) throw error
    }
  }
  return []
}
const legacyFiles = () => listVault().filter((file) => /\.(?:md|famd)$/u.test(file))
const legacyLeft = () => legacyFiles().length
const archives = () => listVault().filter((file) => file.endsWith('.fanote')).length
/**
 * Why notes nobody touched are still in the old format: what one more pass says about each of them ('converted now' when it
 * was only waiting for a pass). Asked after the result is taken, so it changes nothing about it.
 */
const whyLeft = async (files) => {
  const vaultId = createHash('sha256').update(path.resolve(vault)).digest('hex').slice(0, 32)
  const times = files.map((file) => {
    const info = fs.statSync(path.join(vault, file), { throwIfNoEntry: false })
    const ago = (ms) => Math.round((Date.now() - ms) / 1000)
    const text = info ? fs.readFileSync(path.join(vault, file), 'utf8') : ''
    return { file, modifiedSecondsAgo: info && ago(info.mtimeMs), changedSecondsAgo: info && ago(info.ctimeMs), typedInto: text.includes('hello world') }
  })
  const pass = await page.evaluate((options) => window.fanotes.fanoteImport.run(options), { vault: vaultId, exclude: [], limit: 200 }).catch((error) => ({ error: String(error) }))
  return times.map((entry) => ({ ...entry, reason: pass.left?.find(({ path: left }) => left.normalize('NFC') === entry.file.normalize('NFC'))?.reason
    ?? (pass.error || pass.waiting ? JSON.stringify(pass.error ?? pass.waiting) : fs.existsSync(path.join(vault, entry.file)) ? 'not named by the pass' : 'converted now') }))
}
let conversion = null
if (FANOTE) {
  const legacyBefore = legacyLeft()
  const convertStarted = Date.now()
  await openNote(notes[1], 8000)
  await sleep(1000)
  await phase('convert-idle')
  await sleep(CONVERT_IDLE_S * 1000)
  await phase('convert-use')
  let convertCycle = 0
  let last = { left: legacyLeft(), at: Date.now() }
  const progress = [] // seconds since the start -> notes left, at every change
  while (Date.now() - convertStarted < CONVERT_MAX_S * 1000) {
    const left = legacyLeft()
    if (left !== last.left) {
      last = { left, at: Date.now() }
      progress.push(`${Math.round((last.at - convertStarted) / 1000)}s:${left}`)
    }
    if (left === 0 || (archives() > 0 && Date.now() - last.at > 30_000)) break
    await useStep(convertCycle)
    convertCycle += 1
  }
  // Typed into while it converted: those may still wait for the next run (deferred as busy); nothing else may.
  const stillLegacy = legacyFiles()
  const untouchedLeft = stillLegacy.filter((file) => !editedNotes.has(stemOf(file)))
  conversion = { legacyBefore, legacyLeft: stillLegacy.length, untouchedLeft, archives: archives(), seconds: Math.round((Date.now() - convertStarted) / 1000), useCycles: convertCycle }
  for (const file of stillLegacy) {
    const edited = editedNotes.get(stemOf(file))
    console.log(`left: ${file}${edited ? `, the check wrote to it ${Math.round((Date.now() - edited) / 1000)} s ago` : ', not touched by the check'}`)
  }
  if (untouchedLeft.length) console.log(`why: ${JSON.stringify(await whyLeft(untouchedLeft))}\nnotes left over time: ${progress.slice(-15).join(' ')}`)
  await phase('converted')
  await sleep(4000)
}

// --- idle with a note open ---------------------------------------------------
await openNote(notes[3], 8000)
await sleep(2500)
await phase('idle')
await sleep(IDLE_S * 1000)

// --- use loop ------------------------------------------------------------------
await phase('use')
const heap = []
const rules = []
let cycle = 0
const counts = []
const sample = async () => { heap.push(await heapMb()); rules.push(await cssRules()); await closeTab(); await sleep(800); counts.push({ ...(await domCounters()), intervals: await liveIntervals() }) }
const started = Date.now()
const warmCycles = 6
while (Date.now() - started < USE_S * 1000 || cycle < warmCycles + 6) {
  if (Date.now() - started > (USE_S + 120) * 1000) break
  await useStep(cycle)
  cycle += 1
  if (cycle === warmCycles) await sample()
}
await sleep(1500)
await sample()
// Render churn: hundreds of renders in a row, then a GC. A render that stays reachable is ~2-4 KB plus what it captured.
await phase('churn')
const churnBefore = await heapMb()
for (let index = 0; index < CHURN_CYCLES; index += 1) {
  try { await noteRow(notes[(index * 11) % notes.length]).click({ timeout: 3000 }) } catch { /* the row scrolled away */ }
  await sleep(120)
  await page.keyboard.type('ab', { delay: 5 })
  await closeTab()
}
await sleep(1500)
const churnAfter = await heapMb()
await phase('done')
// The anonymous stall statistics: a deliberate 700 ms task shows up as counts and durations only.
// (a timer task: code run by the debugger's evaluate is not a page task and is never reported)
await page.evaluate(() => new Promise((resolve) => setTimeout(() => { const end = performance.now() + 700; while (performance.now() < end) { /* busy */ } resolve(null) }, 0)))
await sleep(1500)
const preview = await page.evaluate(() => window.fanotes?.diagnostics?.preview?.().catch(() => null))
const reported = preview?.perf?.stalls
assert.ok(reported && reported.count >= 1 && reported.maxMs >= 600, `the stall statistics did not record a 700 ms task: ${JSON.stringify(preview?.perf)}`)
assert.deepEqual(Object.keys(reported).sort(), ['byPhase', 'count', 'mainLag', 'maxMs', 'p95Ms'])
const stalls = (await page.evaluate(() => window.__stalls.slice())).filter((entry) => entry.phase !== 'done')
clearTimeout(watchdog)
cleanup()

const idle = stalls.filter((entry) => entry.phase === 'idle')
const use = stalls.filter((entry) => entry.phase === 'use')
const worst = (list) => Math.max(0, ...list.map((entry) => entry.ms))
const minutes = (IDLE_S + USE_S) / 60
const convertIdle = stalls.filter((entry) => entry.phase === 'convert-idle')
const convertUse = stalls.filter((entry) => entry.phase === 'convert-use')
console.log(JSON.stringify({
  ...(conversion ? { conversion, convertIdleWorstMs: worst(convertIdle), convertIdleLongTasks: convertIdle.length, convertUseWorstMs: worst(convertUse), convertUseLongTasks: convertUse.length } : {}),
  cycles: cycle,
  failedSteps: failedSteps.length,
  idleSeconds: IDLE_S,
  idleLongTasks: idle.length,
  idleWorstMs: worst(idle),
  useSeconds: USE_S,
  useLongTasks: use.length,
  useOver250: use.filter((entry) => entry.ms > 250).length,
  useWorstMs: worst(use),
  heapMb: heap,
  churnHeapMb: [churnBefore, churnAfter],
  counts,
  cssRules: rules,
  perTenMinutes: { stallsOver250: Math.round((stalls.filter((entry) => entry.ms > 250).length / minutes) * 10) },
}))
for (const step of failedSteps.slice(0, 10)) console.log(step)
if (report) for (const entry of stalls.filter((candidate) => candidate.ms > 100)) console.log(`${entry.phase} +${Math.round(entry.at / 1000)} s  ${entry.ms} ms`)
clearTimeout(watchdog)
// One step may meet a row that is just being replaced; more than that and the loops did not use the app.
const allSteps = cycle + (conversion?.useCycles ?? 0)
assert.ok(failedSteps.length <= Math.ceil(allSteps / 10), `${failedSteps.length} of ${allSteps} steps did not open their note: ${failedSteps.slice(0, 5).join('; ')}`)
if (conversion) {
  assert.ok(conversion.archives >= 300 && conversion.untouchedLeft.length === 0, `the conversion did not finish: ${JSON.stringify(conversion)}`)
  assert.ok(worst(convertIdle) <= IDLE_MAX_MS, `a main-thread task of ${worst(convertIdle)} ms while the vault converted (idle, limit ${IDLE_MAX_MS} ms): ${JSON.stringify(convertIdle.filter((entry) => entry.ms > IDLE_MAX_MS))}`)
  assert.ok(worst(convertUse) <= USE_MAX_MS, `a main-thread task of ${worst(convertUse)} ms while using the app during the conversion (limit ${USE_MAX_MS} ms)`)
}
assert.ok(worst(idle) <= IDLE_MAX_MS, `a main-thread task of ${worst(idle)} ms while idle (limit ${IDLE_MAX_MS} ms): ${JSON.stringify(idle.filter((entry) => entry.ms > IDLE_MAX_MS))}`)
assert.ok(worst(use) <= USE_MAX_MS, `a main-thread task of ${worst(use)} ms while using the app (limit ${USE_MAX_MS} ms)`)
assert.ok(cycle > warmCycles + 3, `only ${cycle} use cycles ran`)
assert.ok(heap.at(-1) - heap[0] <= MAX_HEAP_GROWTH_MB, `JS heap kept growing while the same notes were opened and closed: ${heap.join(' -> ')} MB (limit +${MAX_HEAP_GROWTH_MB} MB)`)
assert.ok(churnAfter - churnBefore <= MAX_CHURN_HEAP_MB, `JS heap grew with the number of renders: ${churnBefore} -> ${churnAfter} MB after ${CHURN_CYCLES} open/type/close cycles (limit +${MAX_CHURN_HEAP_MB} MB)`)
assert.ok(counts.at(-1).listeners - counts[0].listeners <= MAX_LISTENER_GROWTH, `event listeners kept growing: ${JSON.stringify(counts)} (limit +${MAX_LISTENER_GROWTH})`)
assert.ok(counts.at(-1).nodes - counts[0].nodes <= MAX_LISTENER_GROWTH, `DOM nodes kept growing: ${JSON.stringify(counts)}`)
assert.ok(counts.at(-1).intervals - counts[0].intervals <= MAX_INTERVAL_GROWTH, `live intervals kept growing: ${JSON.stringify(counts)} (limit +${MAX_INTERVAL_GROWTH})`)
assert.ok(rules.at(-1) - rules[0] <= MAX_RULE_GROWTH, `CSS rule count kept growing: ${rules.join(' -> ')} (limit +${MAX_RULE_GROWTH})`)
console.log('no periodic stalls: ok')
