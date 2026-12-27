// Stall check for the desktop app (night perf round 1): real Electron under Xvfb with a synthetic heavy vault.
//   OS-search initial sync   renderer long tasks and main-process event-loop lag while the sidecars are written
//   PDF regex find           a catastrophic user pattern must not freeze the renderer
//   Hyprland watcher         opening Settings must not leave inotify watches behind (Linux)
// Prints one JSON line per scenario (FANOTES_STALLS_REPORT=1 prints the numbers); budgets are generous so slow runners pass.
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE). Skips when one is missing.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const skip = (why) => { console.log(`night stalls: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (process.platform !== 'linux') skip('Linux only')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(electron)) skip('no electron')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let playwright
try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const chromium = playwright.chromium ?? playwright.default.chromium
const report = process.env.FANOTES_STALLS_REPORT === '1'
const NOTES = Number(process.env.FANOTES_STALLS_NOTES || 400)
const PDF_PAGES = 24
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-stalls-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData, path.join(vault, 'Biologie'), path.join(home, '.config', 'hypr')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(home, '.config', 'hypr', 'hyprland.conf'), 'general {\n  col.active_border = rgba(33ccffee)\n}\ndecoration {\n  rounding = 8\n}\n')
// Synthetic notes: enough text for the document index and the system-search mirror to have real work.
const sentence = 'Die Zelle ist die kleinste lebende Einheit und besteht aus Membran, Zellkern und Organellen. '
for (let index = 0; index < NOTES; index += 1) {
  const folder = path.join(vault, `Ordner ${index % 10}`)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, `Notiz ${index}.md`), `# Notiz ${index}\n\n${`${sentence}Eintrag ${index}. `.repeat(60)}\n`)
}
// A PDF whose every page carries one line that makes `(a+)+$` backtrack, plus plenty of ordinary text.
const makePdf = (pages) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`]
  for (let page = 0; page < pages; page += 1) {
    const lines = [`BT /F1 12 Tf 40 800 Td (${'a'.repeat(Number(process.env.FANOTES_STALLS_A || 23))}!) Tj ET`]
    for (let line = 0; line < 60; line += 1) lines.push(`BT /F1 9 Tf 40 ${780 - line * 12} Td (Seite ${page + 1} Zeile ${line} ${'Wort '.repeat(12)}) Tj ET`)
    const text = lines.join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${4 + page * 2} 0 R /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> >>`)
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
fs.writeFileSync(path.join(vault, 'Biologie', 'Blatt.pdf'), makePdf(PDF_PAGES))
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3, vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', ...(process.env.FANOTES_STALLS_OS_OFF === '1' ? { osSearchEnabled: false } : {}) },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

// Renderer probe: long tasks (>50 ms) and the largest gap between animation frames, with timestamps.
const probe = () => {
  const stats = { tasks: [], frames: [], last: performance.now() }
  try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) stats.tasks.push({ at: Math.round(entry.startTime), ms: Math.round(entry.duration) }) }).observe({ type: 'longtask', buffered: true }) } catch { /* unsupported */ }
  const tick = (now) => { if (now - stats.last > 100) stats.frames.push({ at: Math.round(stats.last), ms: Math.round(now - stats.last) }); stats.last = now; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  window.__stalls = stats
}

const inspectPort = 19_300 + Math.floor(Math.random() * 100)
const port = 19_700 + Math.floor(Math.random() * 200)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, `--inspect=${inspectPort}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, XDG_CURRENT_DESKTOP: 'Hyprland' },
  stdio: ['ignore', 'pipe', 'pipe'], detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })

// Main process: an inspector session measures the event-loop lag and counts inotify watches of the process.
const inspector = async () => {
  let target = null
  for (let tries = 0; tries < 80 && !target; tries += 1) {
    try { target = (await (await fetch(`http://127.0.0.1:${inspectPort}/json`)).json())[0] } catch { await sleep(250) }
  }
  assert.ok(target, 'no main-process inspector')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let id = 0
  const waiting = new Map()
  socket.onmessage = (message) => { const data = JSON.parse(message.data); waiting.get(data.id)?.(data); waiting.delete(data.id) }
  const send = (method, params = {}) => new Promise((resolve) => { id += 1; waiting.set(id, (data) => resolve(data.result)); socket.send(JSON.stringify({ id, method, params })) })
  const evaluate = (expression) => new Promise((resolve) => { id += 1; waiting.set(id, (data) => resolve(data.result?.result?.value)); socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })) })
  await evaluate(`(() => { const s = { max: 0, over: [], last: Date.now() }; globalThis.__lag = s; setInterval(() => { const now = Date.now(); const gap = now - s.last - 20; s.last = now; if (gap > s.max) s.max = gap; if (gap > 100) s.over.push(gap) }, 20); return process.pid })()`)
  return {
    pid: await evaluate('process.pid'),
    lag: async (reset = false) => { const value = await evaluate(`(() => { const s = globalThis.__lag; const r = { max: s.max, over: s.over.slice() }; ${reset ? 's.max = 0; s.over = []' : ''}; return r })()`); return value },
    send,
    close: () => socket.close(),
  }
}
const inotifyWatches = (pid) => {
  let count = 0
  try {
    for (const name of fs.readdirSync(`/proc/${pid}/fd`)) {
      let link = ''
      try { link = fs.readlinkSync(`/proc/${pid}/fd/${name}`) } catch { continue }
      if (link !== 'anon_inode:inotify') continue
      count += fs.readFileSync(`/proc/${pid}/fdinfo/${name}`, 'utf8').split('\n').filter((line) => line.startsWith('inotify wd:')).length
    }
  } catch { /* gone */ }
  return count
}
const sidecarCount = () => {
  let count = 0
  const walk = (dir) => { try { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { if (entry.isDirectory()) walk(path.join(dir, entry.name)); else if (entry.name.endsWith('.fnsearch')) count += 1 } } catch { /* none yet */ } }
  walk(home)
  return count
}

const results = {}
let browser = null
const watchdog = setTimeout(() => { console.error(`watchdog: no result after 8 min\n${output.slice(-1500)}`); try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } process.exit(1) }, 8 * 60_000)
let main = null
try {
  for (const deadline = Date.now() + 60_000; !browser && Date.now() < deadline;) {
    try { browser = await connectApp(chromium, port) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited: ${output.slice(-400)}`)
  }
  assert.ok(browser, 'Electron did not open a debugging port')
  main = await inspector()
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  await page.addInitScript(probe)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    page.evaluate(() => location.reload()).catch(() => {})
    if (await page.waitForFunction(() => Boolean(window.__stalls), null, { timeout: 20_000 }).then(() => true, () => false)) break
  }
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  const startedAt = Date.now()
  if (process.env.FANOTES_STALLS_PROFILE === '1') { await main.send('Profiler.enable'); await main.send('Profiler.setSamplingInterval', { interval: 500 }); await main.send('Profiler.start') }
  const cdp = process.env.FANOTES_STALLS_PROFILE === '1' ? await page.context().newCDPSession(page) : null
  if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start') }
  const watchesAtStart = inotifyWatches(main.pid)

  // 1. Initial system-search sync: wait until the sidecars stop growing (or the cap), then read the stall numbers.
  let last = -1
  let stable = 0
  for (let waited = 0; waited < (process.env.FANOTES_STALLS_OS_OFF === '1' ? 60_000 : 150_000) && (stable < 8 || process.env.FANOTES_STALLS_OS_OFF === '1'); waited += 1000) {
    await sleep(1000)
    const now = sidecarCount()
    stable = now === last && now > 0 ? stable + 1 : 0
    last = now
  }
  const syncLag = await main.lag(true)
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop')
    const self = new Map()
    const byId = new Map(profile.nodes.map((node) => [node.id, node]))
    profile.samples.forEach((nodeId, index) => {
      const frame = byId.get(nodeId).callFrame
      const key = `${frame.functionName || '(anon)'} ${frame.url.split('/').pop()}:${frame.lineNumber}`
      self.set(key, (self.get(key) || 0) + (profile.timeDeltas[index] || 0))
    })
    const mainProfile = (await main.send('Profiler.stop')).profile
    const mainSelf = new Map()
    const mainById = new Map(mainProfile.nodes.map((node) => [node.id, node]))
    mainProfile.samples.forEach((nodeId, index) => {
      const frame = mainById.get(nodeId).callFrame
      const key = `${frame.functionName || '(anon)'} ${frame.url.split('/').slice(-2).join('/')}:${frame.lineNumber}`
      mainSelf.set(key, (mainSelf.get(key) || 0) + (mainProfile.timeDeltas[index] || 0))
    })
    console.log('MAIN PROFILE self ms', JSON.stringify([...mainSelf].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([key, value]) => [key, Math.round(value / 1000)])))
    console.log('PROFILE self ms', JSON.stringify([...self].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([key, value]) => [key, Math.round(value / 1000)])))
  }
  const syncPage = await page.evaluate(() => ({ tasks: window.__stalls.tasks.slice(), frames: window.__stalls.frames.slice() }))
  results.osSearchSync = {
    sidecars: sidecarCount(), notes: NOTES + 1, seconds: Math.round((Date.now() - startedAt) / 1000),
    rendererLongTaskMaxMs: Math.max(0, ...syncPage.tasks.map((task) => task.ms)), rendererLongTasks: syncPage.tasks.length,
    rendererFrameGapMaxMs: Math.max(0, ...syncPage.frames.map((frame) => frame.ms)),
    mainLagMaxMs: syncLag.max, mainLagOver100: syncLag.over.length,
  }

  // 2. Hyprland watcher: Settings opens the palette preview; closing Settings must release the watches.
  await sleep(2000)
  const before = inotifyWatches(main.pid)
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-modal, [role="dialog"]', { timeout: 15_000 }).catch(() => {})
  await sleep(2500)
  const during = inotifyWatches(main.pid)
  await page.keyboard.press('Escape')
  await sleep(4000)
  const after = inotifyWatches(main.pid)
  results.hyprlandWatcher = { watchesAtStart, before, during, after }

  // 3. PDF regex find with a catastrophic pattern.
  const row = page.locator('.file-tree__row', { hasText: 'Blatt' }).first()
  for (let attempt = 0; attempt < 3 && !(await row.isVisible().catch(() => false)); attempt += 1) {
    await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Biologie' }).first().click()
    await row.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {})
  }
  await row.click()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page="1"] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 60_000 })
  await sleep(4000)
  await main.lag(true)
  await page.locator('button[aria-label="Im PDF suchen"]').first().click()
  const field = page.locator('.fanotes-find-host input').first()
  await field.waitFor({ state: 'visible', timeout: 10_000 })
  // Plain find first (many hits on every page): the paint path.
  await page.evaluate(() => { window.__stalls.tasks.length = 0; window.__stalls.frames.length = 0 })
  const findCdp = process.env.FANOTES_STALLS_PROFILE === '1' ? await page.context().newCDPSession(page) : null
  if (findCdp) { await findCdp.send('Profiler.enable'); await findCdp.send('Profiler.setSamplingInterval', { interval: 200 }); await findCdp.send('Profiler.start') }
  await field.fill('Wort')
  await sleep(6000)
  if (findCdp) {
    const { profile } = await findCdp.send('Profiler.stop')
    const self = new Map()
    const byId = new Map(profile.nodes.map((node) => [node.id, node]))
    profile.samples.forEach((nodeId, index) => { const frame = byId.get(nodeId).callFrame; const key = `${frame.functionName || '(anon)'} ${frame.url.split('/').pop()}:${frame.lineNumber}`; self.set(key, (self.get(key) || 0) + (profile.timeDeltas[index] || 0)) })
    console.log('FIND PROFILE self ms', JSON.stringify([...self].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, value]) => [key, Math.round(value / 1000)])))
  }
  const plain = await page.evaluate(() => ({ tasks: window.__stalls.tasks.slice(), counter: document.querySelector('.fanotes-find-host')?.textContent?.slice(0, 60) ?? '' }))
  results.pdfFindPlain = { counter: plain.counter, longTaskMaxMs: Math.max(0, ...plain.tasks.map((task) => task.ms)), longTasks: plain.tasks.length }
  await field.fill('')
  await page.locator('.fanotes-find-host button[title="Regulärer Ausdruck"], .fanotes-find-host button[aria-label="Regulärer Ausdruck"]').first().click()
  await page.evaluate(() => { window.__stalls.tasks.length = 0; window.__stalls.frames.length = 0 })
  const typedAt = Date.now()
  await field.fill('(a+)+$')
  // A frozen renderer cannot answer: time how long a trivial evaluate takes to come back.
  const pingStarted = Date.now()
  const pinged = await Promise.race([page.evaluate(() => 1).then(() => true), sleep(Number(process.env.FANOTES_STALLS_FREEZE_CAP_MS || 60_000)).then(() => false)])
  const pingMs = Date.now() - pingStarted
  await sleep(1500)
  const regex = pinged ? await page.evaluate(() => ({ tasks: window.__stalls.tasks.slice() })) : { tasks: [] }
  results.pdfFindRegex = { answeredWithinCap: pinged, pingMs, sinceTypedMs: Date.now() - typedAt, markedInvalid: await field.evaluate((input) => input.classList.contains('is-invalid')).catch(() => false), longTaskMaxMs: Math.max(0, ...regex.tasks.map((task) => task.ms)), longTasks: regex.tasks.length }
  if (report) console.log(JSON.stringify(results, null, 2))
  else console.log(JSON.stringify(results))

  // Budgets (loose on purpose: they catch the order-of-magnitude regressions, not slow runners).
  const budget = (name, value, max) => assert.ok(value <= max, `${name}: ${value} > ${max}`)
  if (process.env.FANOTES_STALLS_OS_OFF !== '1') assert.ok(results.osSearchSync.sidecars > 0, 'the system-search sync wrote no sidecars')
  budget('os-search sync renderer long task ms', results.osSearchSync.rendererLongTaskMaxMs, Number(process.env.FANOTES_STALLS_SYNC_TASK_MS || 5000))
  budget('os-search sync main lag ms', results.osSearchSync.mainLagMaxMs, Number(process.env.FANOTES_STALLS_SYNC_LAG_MS || 3000))
  assert.ok(results.pdfFindRegex.answeredWithinCap, 'a catastrophic PDF find regex froze the renderer')
  budget('pdf regex find long task ms', results.pdfFindRegex.longTaskMaxMs, Number(process.env.FANOTES_STALLS_REGEX_TASK_MS || 1500))
  assert.ok(results.hyprlandWatcher.after <= results.hyprlandWatcher.before, `Hyprland watcher left ${results.hyprlandWatcher.after - results.hyprlandWatcher.before} inotify watches after Settings closed`)
  console.log('night stalls: ok')
} finally {
  clearTimeout(watchdog)
  main?.close()
  await browser?.close().catch(() => {})
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
  await sleep(800)
  try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ }
  fs.rmSync(temporary, { recursive: true, force: true })
}
