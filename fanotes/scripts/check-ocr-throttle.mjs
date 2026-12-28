// Real Electron check (Xvfb, device scale 2): background text recognition of a scanned PDF must stay gentle.
//
// A synthetic worksheet scan (JPEG page images, one unique word per page) is opened and indexed while a user scrolls.
// Measured on the app's whole process tree (Linux /proc): CPU over time, resident memory, long main-thread tasks
// during the scrolling, round-trip time to the Electron main process, and the time until the in-document search
// finds the word of page 1 and of the last page. A second open of the same file (after a real quit and restart) must
// not start the OCR host again and must find the last page's word without recognizing anything.
//
//   FANOTES_OCR_PAGES=12       pages of the scan (CI default 4; the measurement in the PR used 40)
//   FANOTES_OCR_LINES=38       text lines per page (the CI default is shorter)
//   FANOTES_OCR_CAP_S=420      give up waiting for the transcript after this many seconds
//   FANOTES_OCR_JSON=<file>    write the numbers
//   FANOTES_OCR_SHOTS=<dir>    save a screenshot of the app while the scan is being read
//   FANOTES_OCR_KEEP=1         keep the temp profile (and print its path)
//   FANOTES_OCR_PROFILE=<file> save a CPU profile of the window's renderer during the first open
//   FANOTES_OCR_SCROLL=0       do not scroll (measures the plain time to read the whole scan)
//   FANOTES_OCR_REST_MS=12000  pause between the 3 s scroll bursts of the simulated reader
//   FANOTES_OCR_NO_ASSERT=1    measure only (baseline runs on old builds)
// Needs `vite build` (dist/), the staged TrOCR model, xvfb-run, playwright-core and @napi-rs/canvas; skips without them.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`ocr-throttle: skipped (${why})`); process.exit(77) }
if (process.platform !== 'linux') skip('Linux only (/proc)')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(path.join(appRoot, 'dist', 'ocr', 'fanotes-trocr')) && !fs.existsSync(path.join(appRoot, 'public', 'ocr', 'fanotes-trocr'))) skip('no staged OCR model')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { buildScanJpegPdf, scanPageWord } = await import('./lib/scan-pdf-fixture.mjs')
const { createProfile, launch, connect, stop, quit, sleep, dismissNotices, openFile } = flow

const PAGES = Number(process.env.FANOTES_OCR_PAGES) || 4
const CAP_MS = (Number(process.env.FANOTES_OCR_CAP_S) || 420) * 1000
const REST_MS = Number(process.env.FANOTES_OCR_REST_MS) || 12_000
const SCROLL = process.env.FANOTES_OCR_SCROLL !== '0'
const MEASURE_ONLY = process.env.FANOTES_OCR_NO_ASSERT === '1'
const LIMITS = {
  /** Mean CPU of the whole app over the indexing window, in percent of one core. */
  meanCpuPercent: 100,
  /** Longest renderer task while the user scrolls. */
  scrollLongTaskMs: 100,
}

const LINES = Number(process.env.FANOTES_OCR_LINES) || 12
const pdf = await buildScanJpegPdf(PAGES, LINES)
if (!pdf) skip('no @napi-rs/canvas')

const tick = (pid) => {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    return { ticks: Number(fields[11]) + Number(fields[12]), nice: Number(fields[16]), parent: Number(fields[1]), threads: Number(fields[17]) }
  } catch { return null }
}
const processTree = (rootPid) => {
  const children = new Map()
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    const info = tick(entry)
    if (!info) continue
    if (!children.has(info.parent)) children.set(info.parent, [])
    children.get(info.parent).push(Number(entry))
  }
  const out = []
  const walk = (pid) => { out.push(pid); for (const child of children.get(pid) ?? []) walk(child) }
  walk(rootPid)
  return out
}
/** Ticks, resident and proportional memory of the app's tree; `low` = processes running below normal priority. */
const sample = (rootPid) => {
  let ticks = 0
  let lowTicks = 0
  let rssKb = 0
  let lowRssKb = 0
  let processes = 0
  for (const pid of processTree(rootPid)) {
    const info = tick(pid)
    if (!info) continue
    processes += 1
    ticks += info.ticks
    let rss = 0
    try { rss = Number(fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/mu)?.[1] ?? 0) } catch { /* gone */ }
    rssKb += rss
    if (info.nice > 0) { lowTicks += info.ticks; lowRssKb += rss }
  }
  return { at: Date.now(), ticks, lowTicks, rssMb: Math.round(rssKb / 1024), lowRssMb: Math.round(lowRssKb / 1024), processes }
}
const percent = (from, to, key = 'ticks') => (to.at > from.at ? Math.round(((to[key] - from[key]) / 100 / ((to.at - from.at) / 1000)) * 1000) / 10 : 0)

const installRecorder = () => {
  if (window.__ocrPerf) return
  const state = { tasks: [], on: false, bursts: [], pings: [] }
  window.__ocrPerf = state
  try {
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) state.tasks.push({ start: entry.startTime, ms: entry.duration }) }).observe({ type: 'longtask', buffered: false })
  } catch { /* long tasks are not reported */ }
  // Round trip to the Electron main process: a stalled main loop shows up as a slow answer.
  const ping = async () => {
    const started = performance.now()
    try { await window.fanotes.getOcrIndexInfo?.() } catch { /* ignored */ }
    state.pings.push({ start: started, ms: performance.now() - started })
    window.setTimeout(ping, 100)
  }
  void ping()
}

const findWord = async (page, word) => {
  const input = page.locator('.fanotes-find input[name="search"]')
  await input.fill(word)
}
const findCount = (page) => page.locator('.fanotes-find__count').first().textContent().catch(() => '')
/** "1 von 3", "2 Treffer": the bar shows a count. ("Keine Treffer" and the scanning state show none.) */
const found = (label) => /\d/u.test(label ?? '')

const runOnce = async (profile, { first }) => {
  const app = launch(profile, ['--force-device-scale-factor=2'])
  let browser
  const result = { samples: [], hostSeen: false }
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await sleep(1000)
    await dismissNotices(page)
    await page.evaluate(`(${installRecorder.toString()})()`)
    const cdp = await page.context().newCDPSession(page)
    const profileTo = first ? process.env.FANOTES_OCR_PROFILE : ''
    if (profileTo) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 5000 }); await cdp.send('Profiler.start') }
    const hostSeen = () => browser.contexts().flatMap((context) => context.pages()).some((candidate) => /ocr-host/u.test(candidate.url()))

    // Let the launch work (the vault index pass starts a few seconds after launch) calm down first when this is the
    // measurement of the open, not of the launch: the index pass over the vault is part of what the user feels.
    const base = sample(app.child.pid)
    await page.evaluate(() => { window.__ocrPerf.tasks = []; window.__ocrPerf.pings = []; window.__ocrPerf.t0 = performance.now() })
    const opened = Date.now()
    // A restarted app may bring the tab back by itself.
    if (!(await page.locator('.pdf-note-view').count())) await openFile(page, 'Arbeitsblaetter')
    try {
      await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 60_000 })
    } catch (error) {
      if (process.env.FANOTES_OCR_SHOT) await page.screenshot({ path: process.env.FANOTES_OCR_SHOT }).catch(() => undefined)
      throw error
    }
    result.firstPageMs = Date.now() - opened
    await page.focus('.pdf-note-view').catch(() => undefined)
    await page.keyboard.press('Control+f')
    await sleep(300)
    const firstWord = scanPageWord(0)
    await findWord(page, firstWord)
    const searchStart = Date.now()
    result.searchPage1Ms = null
    result.lastPageMs = null

    const box = await page.evaluate(() => { const rect = (document.querySelector('.paper-view') || document.body).getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } })
    await page.mouse.move(box.x, box.y)
    const wheelBursts = []
    let nextBurst = Date.now() + 3000
    let previous = sample(app.child.pid)
    let doneAt = null
    /**
     * The transcript file on disk has text for every page. The open note reads the page on screen first and then the
     * ones after it, so with a scrolling reader the last page can be stored long before the first ones: waiting for
     * the last page alone ended the first open with pages unread, and the second open then (rightly) read them.
     */
    const lastPageOnDisk = () => {
      const dir = path.join(profile.vault, '.fanotes', 'pdf-ocr')
      try {
        return fs.readdirSync(dir).some((name) => {
          try {
            const pages = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).pages
            return Array.from({ length: PAGES }, (_, index) => index + 1).every((number) => pages.some((entry) => entry.page === number && entry.text.trim().length > 0))
          } catch { return false }
        })
      } catch { return false }
    }
    while (Date.now() - opened < CAP_MS) {
      // A burst of wheel scrolling (3 s) after every pause, like a reader paging through while the indexing runs.
      if (first && SCROLL && Date.now() >= nextBurst) {
        const from = await page.evaluate(() => performance.now())
        const end = Date.now() + 3000
        let direction = 1
        while (Date.now() < end) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: 160 * direction })
          await sleep(60)
          if (Math.random() < 0.05) direction = -direction
        }
        wheelBursts.push({ from, to: await page.evaluate(() => performance.now()) })
        nextBurst = Date.now() + REST_MS
      } else {
        await sleep(1000)
      }
      const now = sample(app.child.pid)
      if (hostSeen()) result.hostSeen = true
      result.samples.push({ t: Math.round((now.at - opened) / 100) / 10, cpu: percent(previous, now), lowCpu: percent(previous, now, 'lowTicks'), rssMb: now.rssMb, lowRssMb: now.lowRssMb })
      previous = now
      const label = await findCount(page)
      if (first && process.env.FANOTES_OCR_SHOTS && !result.shot && Date.now() - opened > 25_000) { result.shot = true; fs.mkdirSync(process.env.FANOTES_OCR_SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.FANOTES_OCR_SHOTS, 'indexing-while-reading.png') }) }
      if (result.searchPage1Ms === null && found(label)) result.searchPage1Ms = Date.now() - searchStart
      // Every page's text is on disk once the last write is done (the app writes every second page and at the end).
      if (first && result.lastPageMs === null && lastPageOnDisk()) result.lastPageMs = Date.now() - opened
      if (first && result.lastPageMs !== null) { doneAt = Date.now(); break }
      if (!first && result.searchPage1Ms !== null && Date.now() - opened > 6000) { doneAt = Date.now(); break }
      if (!first && Date.now() - opened > 20_000) break
    }
    const end = sample(app.child.pid)
    const windowEnd = doneAt ?? Date.now()
    result.windowMs = windowEnd - opened
    result.completed = doneAt !== null
    result.meanCpuPercent = percent({ ...base, at: opened }, end)
    result.meanLowCpuPercent = percent({ ...base, at: opened }, end, 'lowTicks')
    result.peakRssMb = Math.max(...result.samples.map((entry) => entry.rssMb), 0)
    result.peakLowRssMb = Math.max(...result.samples.map((entry) => entry.lowRssMb), 0)
    result.hostSeen = result.hostSeen || hostSeen()
    const data = await page.evaluate(() => ({ tasks: window.__ocrPerf.tasks, pings: window.__ocrPerf.pings, t0: window.__ocrPerf.t0 }))
    const inBurst = (start) => wheelBursts.some((burst) => start >= burst.from - 50 && start <= burst.to + 50)
    result.longTasks = data.tasks.length
    result.longTaskMaxMs = Math.round(Math.max(0, ...data.tasks.map((task) => task.ms)))
    result.scrollLongTasks = data.tasks.filter((task) => inBurst(task.start)).length
    result.scrollLongTaskMaxMs = Math.round(Math.max(0, ...data.tasks.filter((task) => inBurst(task.start)).map((task) => task.ms)))
    const slowPings = data.pings.filter((ping) => ping.ms > 100)
    result.mainPings = data.pings.length
    result.mainSlowPings = slowPings.length
    result.mainPingMaxMs = Math.round(Math.max(0, ...data.pings.map((ping) => ping.ms)))
    result.mainScrollPingMaxMs = Math.round(Math.max(0, ...data.pings.filter((ping) => inBurst(ping.start)).map((ping) => ping.ms)))
    result.bursts = wheelBursts.length
    // Progress at the end of the window: hits of a word every scanned page has (about two per page that was read).
    if (first) { await findWord(page, 'wort'); await sleep(2500); result.wortHits = (await findCount(page)) ?? '' }
    result.sidecar = lastPageOnDisk()
    result.sidecarPages = (() => {
      try {
        const dir = path.join(profile.vault, '.fanotes', 'pdf-ocr')
        return Math.max(0, ...fs.readdirSync(dir).map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).pages.length))
      } catch { return 0 }
    })()
    if (profileTo) fs.writeFileSync(profileTo, JSON.stringify((await cdp.send('Profiler.stop')).profile))
    await page.keyboard.press('Escape').catch(() => undefined)
    await quit(app, page)
  } finally {
    await stop(app, browser)
  }
  return result
}

const profile = createProfile('ocr-throttle-')
const report = {}
let failed = 0
const expect = (condition, message) => { if (!condition) { failed += 1; console.error(`FAIL ${message}`) } else console.log(`PASS ${message}`) }
try {
  fs.writeFileSync(path.join(profile.vault, 'Arbeitsblaetter.pdf'), pdf)
  console.log(`ocr-throttle: ${PAGES} pages x ${LINES} lines, ${(pdf.length / 1048576).toFixed(1)} MB, device scale 2`)
  report.first = await runOnce(profile, { first: true })
  const { samples, ...firstNumbers } = report.first
  console.log('first open', JSON.stringify(firstNumbers))
  console.log('cpu/rss over time (t s: cpu% low-priority-cpu% rssMB):', report.first.samples.filter((_, index) => index % 5 === 0).map((entry) => `${entry.t}s:${entry.cpu}/${entry.lowCpu}/${entry.rssMb}`).join(' '))
  report.second = await runOnce(profile, { first: false })
  const { samples: secondSamples, ...secondNumbers } = report.second
  console.log('second open', JSON.stringify(secondNumbers))
  if (process.env.FANOTES_OCR_JSON) fs.writeFileSync(process.env.FANOTES_OCR_JSON, `${JSON.stringify(report, null, 2)}\n`)
  if (!MEASURE_ONLY) {
    expect(report.first.completed, `every page was read and stored within ${CAP_MS / 1000} s`)
    expect(report.first.searchPage1Ms !== null, 'search found the word of page 1')
    expect(report.first.bursts > 0, 'the user scrolled while the indexing ran')
    expect(report.first.meanCpuPercent <= LIMITS.meanCpuPercent, `indexing averages at most ${LIMITS.meanCpuPercent} % of one core (${report.first.meanCpuPercent} %)`)
    expect(report.first.scrollLongTaskMaxMs <= LIMITS.scrollLongTaskMs, `no renderer task over ${LIMITS.scrollLongTaskMs} ms while scrolling (${report.first.scrollLongTaskMaxMs} ms)`)
    expect(report.first.mainScrollPingMaxMs <= 250, `the main process answers within 250 ms while scrolling (${report.first.mainScrollPingMaxMs} ms)`)
    expect(report.second.hostSeen === false, 'a second open does not start the OCR host')
    expect(report.second.searchPage1Ms !== null && report.second.searchPage1Ms < 8000, `a second open finds page 1's word at once (${report.second.searchPage1Ms} ms)`)
    expect(report.second.sidecar, 'the stored transcript has text for the last page')
    expect(report.second.meanLowCpuPercent === 0 && report.second.peakLowRssMb === 0, `a second open does no OCR work (no low-priority OCR process: ${report.second.meanLowCpuPercent} % CPU, ${report.second.peakLowRssMb} MB)`)
  }
} finally {
  if (process.env.FANOTES_OCR_KEEP) process.env.KEEP_TEMP = '1' // prints the path at the end
  else profile.dispose()
}
if (failed) { console.error(`ocr-throttle: ${failed} failure(s)`); process.exit(1) }
console.log('ocr-throttle: ok')
