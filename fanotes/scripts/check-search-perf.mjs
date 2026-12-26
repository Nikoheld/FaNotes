// Search performance check. Launches the built renderer in Electron under Xvfb with a temp profile and a
// synthetic vault (2,000 notes incl. umlauts and long notes, 40 .famd notes with handwriting transcripts,
// 200 PDF notes with OCR sidecars), types real queries into the sidebar vault search and the Ctrl+O switcher,
// and records keystroke-to-results latency, main-thread long tasks, main-process stalls, first-search time
// after a cold and a warm start, and memory.
//   node scripts/check-search-perf.mjs                  assert budgets (skips without xvfb/dist/playwright)
//   FANOTES_SEARCH_REPORT=1                             print every number
//   FANOTES_SEARCH_OUT=<file>                           write the numbers as JSON
//   FANOTES_SEARCH_NOTES / _PDFS                        vault size (default 2000 / 200)
// Budgets are scaled by a machine factor measured with a fixed CPU loop, so a slow runner gets proportionally
// more time; the long-task and main-process-stall budgets are absolute multiples of that factor too.
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSearchVault, memoryQueries, SEARCH_QUERIES } from './lib-search-vault.mjs'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skip = (why) => { console.log(`search perf: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!xvfb) skip('no xvfb-run')
if (!fs.existsSync(electron)) skip('no electron')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let playwright
try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const chromium = playwright.chromium ?? playwright.default.chromium

const report = process.env.FANOTES_SEARCH_REPORT === '1'
const NOTES = Number(process.env.FANOTES_SEARCH_NOTES || 2000)
const PDFS = Number(process.env.FANOTES_SEARCH_PDFS || 200)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Machine factor: a fixed CPU loop, 1.0 on the development server (~150 ms), larger on slow runners.
const machineFactor = (() => {
  const best = Math.min(...Array.from({ length: 5 }, () => {
    const started = performance.now()
    let sum = 0
    for (let index = 0; index < 4e7; index += 1) sum = (sum + index * 7) % 1000003
    if (sum < 0) console.log(sum)
    return performance.now() - started
  }))
  return Math.max(1, best / 150)
})()

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-search-perf-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
const built = buildSearchVault(vault, { notes: NOTES, pdfs: PDFS })
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

let current = null
const cleanup = () => {
  if (current) { try { process.kill(-current.child.pid, 'SIGKILL') } catch { /* gone */ } }
  fs.rmSync(temporary, { recursive: true, force: true })
}
const fail = (message) => { console.error(`${message}\nelectron output (tail):\n${(current?.output() ?? '').slice(-1500)}`); cleanup(); process.exit(1) }
const watchdog = setTimeout(() => fail('watchdog: check did not finish in time'), Number(process.env.FANOTES_SEARCH_WATCHDOG_MS) || 12 * 60_000)

const processTree = (rootPid) => {
  const parents = new Map()
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try { parents.set(Number(name), Number(fs.readFileSync(`/proc/${name}/stat`, 'utf8').split(')').pop().trim().split(' ')[1])) } catch { /* gone */ }
  }
  const tree = new Set([rootPid])
  for (let grew = true; grew;) { grew = false; for (const [pid, ppid] of parents) if (tree.has(ppid) && !tree.has(pid)) { tree.add(pid); grew = true } }
  return tree
}
const rssMb = (pid) => Number(/VmRSS:\s*(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024
const memory = (rootPid) => {
  let renderers = 0
  let main = 0
  for (const pid of processTree(rootPid)) {
    try {
      const command = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      if (/--type=renderer/.test(command)) renderers += rssMb(pid)
      else if (!/--type=|xvfb|Xvfb|xauth|sh\0|xvfb-run/i.test(command) && /electron/.test(command)) main = Math.max(main, rssMb(pid))
    } catch { /* gone */ }
  }
  return { rendererRssMb: Math.round(renderers), mainRssMb: Math.round(main) }
}

const launch = async () => {
  const port = 19_900 + Math.floor(Math.random() * 90)
  const started = performance.now()
  const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  current = { child, output: () => output }
  let browser = null
  for (let attempt = 0; attempt < 90 && !browser; attempt += 1) {
    try { browser = await connectApp(chromium, port) } catch { await sleep(1000) }
  }
  if (!browser) fail('could not connect to Electron')
  let page = null
  for (let attempt = 0; attempt < 90 && !page; attempt += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => /index\.html|^file:|localhost/.test(candidate.url()) && !/ocr-host|recognition/.test(candidate.url())) ?? null
    if (!page) await sleep(500)
  }
  if (!page) fail('no app window')
  // Observers must exist before the app mounts to catch startup tasks.
  await page.waitForSelector('[role=treeitem]', { timeout: 120_000 }).catch(() => fail('file tree did not appear'))
  const treeMs = Math.round(performance.now() - started)
  await page.evaluate(() => {
    window.__long = []
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__long.push({ at: entry.startTime, ms: entry.duration }) }).observe({ type: 'longtask', buffered: true })
    window.__lastKey = 0
    window.__docSearch = []
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__docSearch.push(entry.duration) }).observe({ type: 'measure' })
    // `beforeinput` covers characters typed through insertText (umlauts), which send no keydown.
    for (const type of ['keydown', 'beforeinput']) window.addEventListener(type, () => { window.__lastKey = performance.now() }, { capture: true })
    // Main-process stalls: a trivial IPC round trip, repeated while the test runs.
    window.__pingMax = 0
    window.__pinging = false
    window.__startPing = () => {
      window.__pingMax = 0
      window.__pinging = true
      void (async () => {
        while (window.__pinging) {
          const at = performance.now()
          try { await window.fanotes.getOcrIndexInfo() } catch { /* ignore */ }
          window.__pingMax = Math.max(window.__pingMax, performance.now() - at)
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      })()
    }
    window.__stopPing = () => { window.__pinging = false; return window.__pingMax }
  })
  return { child, browser, page, treeMs }
}

// Types `query` into the focused input and measures the last keystroke -> DOM settled.
const typeAndMeasure = async (page, query, { selector, resultSelector, delay = 70, quietMs = 450, maxWaitMs = 8000, input, busy }) => {
  if (input) await page.locator(input).first().focus()
  await page.evaluate(({ selector, resultSelector }) => {
    window.__long.length = 0
    window.__mut = []
    window.__observer?.disconnect()
    const target = document.querySelector(selector)
    window.__observer = new MutationObserver((records) => {
      const inResults = records.some((record) => (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(resultSelector))
      window.__mut.push({ at: performance.now(), inResults })
    })
    if (target) window.__observer.observe(target, { subtree: true, childList: true, characterData: true, attributes: true })
    window.__startPing()
  }, { selector, resultSelector })
  await page.keyboard.type(query, { delay })
  // Wait until the DOM was quiet for quietMs (or the cap).
  const waitStarted = Date.now()
  for (;;) {
    await sleep(60)
    const state = await page.evaluate((busy) => ({ now: performance.now(), last: window.__mut.at(-1)?.at ?? 0, key: window.__lastKey, busy: Boolean(busy && document.querySelector(busy)) }), busy ?? null)
    if ((!state.busy && state.now - Math.max(state.last, state.key) > quietMs) || Date.now() - waitStarted > maxWaitMs) break
  }
  return page.evaluate((process_debug) => {
    const ping = window.__stopPing()
    window.__observer?.disconnect()
    const key = window.__lastKey
    const after = window.__mut.filter((entry) => entry.at >= key)
    const firstResult = after.find((entry) => entry.inResults)
    return {
      firstMs: after.length ? after[0].at - key : null,
      resultsMs: firstResult ? firstResult.at - key : null,
      settledMs: after.length ? after.at(-1).at - key : null,
      debug: process_debug ? { keyAt: key, n: window.__mut.length, times: window.__mut.slice(-6).map((m) => Math.round(m.at - key)), now: performance.now() } : undefined,
      longMax: Math.round(Math.max(0, ...window.__long.map((entry) => entry.ms))),
      longTasks: window.__long.length,
      mainStallMs: Math.round(ping),
    }
  }, process.env.FANOTES_SEARCH_DEBUG === '1')
}

const clearField = async (page) => { await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); await sleep(300) }
const percentile = (values, fraction) => {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b)
  return sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]) : null
}
const summarize = (rows, key) => ({ p50: percentile(rows.map((row) => row[key]), 0.5), p95: percentile(rows.map((row) => row[key]), 0.95), max: percentile(rows.map((row) => row[key]), 1) })

const openSidebarSearch = async (page) => {
  await page.keyboard.press('Control+Shift+F')
  await page.waitForSelector('.search-panel input', { timeout: 15_000 })
  await page.locator('.search-panel input').first().focus()
}
const SIDEBAR = { busy: '.search-panel .sidebar-search .spin', input: '.search-panel input', selector: '.search-panel', resultSelector: '.search-results, .search-summary' }
const SWITCHER = { input: '.command-palette input', selector: '.command-palette', resultSelector: '.palette-results', quietMs: 250 }

const result = { vault: built, machineFactor: Math.round(machineFactor * 100) / 100 }

// --- Phase 1: cold start (no persisted index): first search as soon as the tree is there ------------------
let session = await launch()
result.startupTreeMs = session.treeMs
await openSidebarSearch(session.page)
const firstCold = await typeAndMeasure(session.page, SEARCH_QUERIES[0], { ...SIDEBAR, maxWaitMs: 20_000 })
result.firstSearchCold = firstCold
if (report) console.log('first search (cold start):', JSON.stringify(firstCold))
await clearField(session.page)

// Let the background indexer finish (status stops "working").
const INDEX_WAIT_MS = Number(process.env.FANOTES_SEARCH_INDEX_WAIT_MS || 600_000)
result.indexComplete = true
const indexStarted = Date.now()
for (;;) {
  const working = await session.page.evaluate(() => Boolean(document.querySelector('.doc-search-status.is-working')))
  if (!working && Date.now() - indexStarted > 6000) break
  if (Date.now() - indexStarted > INDEX_WAIT_MS) { result.indexComplete = false; break }
  await sleep(1000)
}
result.indexReadyMs = Date.now() - indexStarted
await sleep(2500)

// --- Steady state ---------------------------------------------------------------------------------------
const sidebarRows = []
for (const query of SEARCH_QUERIES) {
  const row = await typeAndMeasure(session.page, query, SIDEBAR)
  sidebarRows.push({ query, ...row })
  if (report) console.log('sidebar', JSON.stringify({ query, ...row }))
  await clearField(session.page)
}
await session.page.keyboard.press('Escape')
await sleep(300)
const switcherRows = []
for (const query of ['ableitung', 'übung', 'ueberblick 12', 'mathe sub', 'gesch rev']) {
  await session.page.keyboard.press('Control+o')
  await session.page.waitForSelector('.command-palette input', { timeout: 10_000 })
  const row = await typeAndMeasure(session.page, query, SWITCHER)
  switcherRows.push({ query, ...row })
  if (report) console.log('switcher', JSON.stringify({ query, ...row }))
  await session.page.keyboard.press('Escape')
  await sleep(300)
}
result.sidebar = { latency: summarize(sidebarRows, 'settledMs'), results: summarize(sidebarRows, 'resultsMs'), longMax: Math.max(...sidebarRows.map((row) => row.longMax)), mainStallMs: Math.max(...sidebarRows.map((row) => row.mainStallMs)), rows: sidebarRows }
result.switcher = { latency: summarize(switcherRows, 'settledMs'), longMax: Math.max(...switcherRows.map((row) => row.longMax)), mainStallMs: Math.max(...switcherRows.map((row) => row.mainStallMs)), rows: switcherRows }

// Direct probes: the main-process vault search and the in-renderer document index, without any UI around them.
result.hostSearchMs = await session.page.evaluate(async (queries) => {
  const times = []
  for (const query of queries) {
    for (let run = 0; run < 3; run += 1) {
      const at = performance.now()
      await window.fanotes.search(query)
      times.push(performance.now() - at)
    }
  }
  return times.sort((a, b) => a - b).map((value) => Math.round(value))
}, SEARCH_QUERIES)
result.hostSearch = { p50: percentile(result.hostSearchMs, 0.5), p95: percentile(result.hostSearchMs, 0.95) }
delete result.hostSearchMs
result.docSearch = await session.page.evaluate(() => {
  const times = window.__docSearch.map((value) => Math.round(value * 10) / 10).sort((a, b) => a - b)
  return { runs: times.length, p50: times[Math.floor(times.length * 0.5)] ?? null, p95: times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)] ?? null, max: times.at(-1) ?? null }
})

// --- Memory growth: 500 varied queries must not grow the renderer heap or the main process --------------------
const heapMb = async (cdpSession) => {
  await cdpSession.send('HeapProfiler.collectGarbage')
  return Math.round((await cdpSession.send('Runtime.getHeapUsage')).usedSize / 1048576)
}
const growthCdp = await session.page.context().newCDPSession(session.page)
await growthCdp.send('HeapProfiler.enable')
const runQueries = (queries) => session.page.evaluate(async (list) => {
  for (const query of list) await window.fanotes.search(query, { supersede: 'bench' })
}, queries)
const growthQueries = memoryQueries(550)
await runQueries(growthQueries.slice(0, 50))
await sleep(500)
const growthBefore = { heapMb: await heapMb(growthCdp), ...memory(session.child.pid) }
await runQueries(growthQueries.slice(50))
await sleep(500)
const growthAfter = { heapMb: await heapMb(growthCdp), ...memory(session.child.pid) }
result.growth = { after50: growthBefore, after550: growthAfter, rendererHeapMb: growthAfter.heapMb - growthBefore.heapMb, mainRssMb: growthAfter.mainRssMb - growthBefore.mainRssMb }

// --- Memory -----------------------------------------------------------------------------------------------
const cdp = await session.page.context().newCDPSession(session.page)
await cdp.send('HeapProfiler.enable')
await cdp.send('HeapProfiler.collectGarbage')
result.memory = { ...memory(session.child.pid), heapMb: Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576) }
await session.browser.close().catch(() => {})
try { process.kill(-session.child.pid, 'SIGKILL') } catch { /* gone */ }
await sleep(1500)

// --- Phase 2: warm start (persisted index): first search right after the tree appears --------------------
session = await launch()
await openSidebarSearch(session.page)
const firstWarm = await typeAndMeasure(session.page, SEARCH_QUERIES[0], { ...SIDEBAR, maxWaitMs: 20_000 })
result.firstSearchWarm = firstWarm
result.warmStartupTreeMs = session.treeMs
if (report) console.log('first search (warm start):', JSON.stringify(firstWarm))
await session.browser.close().catch(() => {})
try { process.kill(-session.child.pid, 'SIGKILL') } catch { /* gone */ }
clearTimeout(watchdog)

if (process.env.FANOTES_SEARCH_OUT) fs.writeFileSync(process.env.FANOTES_SEARCH_OUT, `${JSON.stringify(result, null, 2)}\n`)
const brief = { ...result, sidebar: { ...result.sidebar, rows: undefined }, switcher: { ...result.switcher, rows: undefined } }
console.log(JSON.stringify(brief, null, 2))
cleanup()

// --- Budgets ---------------------------------------------------------------------------------------------
// Every limit is multiplied by the machine factor (>= 1), so a slow runner gets proportionally more time.
const scale = machineFactor
const budget = (name, value, limit) => assert.ok(value === null || value <= limit * scale, `${name}: ${value} ms exceeds ${Math.round(limit * scale)} ms (limit ${limit} x ${scale.toFixed(2)})`)
if (process.env.FANOTES_SEARCH_NO_ASSERT !== '1') {
  const limits = JSON.parse(process.env.FANOTES_SEARCH_LIMITS || '{}')
  // Generous: the former implementation needed 4-8 s per sidebar query and 150-300 ms long tasks on the same data.
  const L = { sidebarP95: 700, switcherP95: 150, longTask: 250, mainStall: 400, firstWarm: 3000, hostSearchP95: 400, ...limits }
  budget('sidebar settled p95', result.sidebar.latency.p95, L.sidebarP95)
  budget('switcher settled p95', result.switcher.latency.p95, L.switcherP95)
  budget('sidebar long task', result.sidebar.longMax, L.longTask)
  budget('switcher long task', result.switcher.longMax, L.longTask)
  budget('main-process stall while searching', result.sidebar.mainStallMs, L.mainStall)
  assert.ok(result.growth.rendererHeapMb <= 10, `renderer heap grew ${result.growth.rendererHeapMb} MB over 500 queries (limit 10)`)
  assert.ok(result.growth.mainRssMb <= 40, `main process RSS grew ${result.growth.mainRssMb} MB over 500 queries (limit 40)`)
  budget('main-process vault search p95', result.hostSearch.p95, L.hostSearchP95)
  // Time to the first results, not to a quiet DOM: the document indexer's own pass bumps the result list again a few seconds
  // after a start (DocSearchStatus), which says nothing about the cached main-process index.
  budget('first search after warm start', result.firstSearchWarm.resultsMs, L.firstWarm)
  console.log('search perf: ok')
}
process.exit(0)
