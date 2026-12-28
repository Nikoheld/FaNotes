// "The window is blocked for seconds while a sync or an index run is active": pauses of the window on a vault like the
// reports describe. Real Electron under Xvfb, temp profile, signed in to the real fanotes-site/server.mjs on a local port
// (never production); a second device (the sync engine in this process) keeps changing notes.
// Vault (all `.fanote` archives): ~250 notes (Markdown, some with pictures), 8 handwritten notes of 20k-120k points,
// 20 PDFs of 5-60 MB with ink on their side pages and a preview.pdf. Phases, each with the window's pauses (50 ms and
// more) and the main process's slowest loop turn:
//   download      the whole vault arrives (pull, hash, unzip, tree reload)
//   index         nothing is touched: search index and previews settle
//   cycle 1..N    the other device changes notes (text, ink, PDF ink); the desktop pulls them, the user types, the desktop
//                 changes notes too (push), once per cycle both change the same line (conflict check). Every cycle changes
//                 PDFs of the same sizes (one up to 8 MB, one of 10-20 MB, one of 25 or 30 MB): the window is blocked by a
//                 few ms per MB of a file, so cycles with other sizes look as if FaNotes became slower the longer it runs.
//   large PDFs    the other device changes the PDFs of 45 and 60 MB while the user types; a limit of its own (LARGE_MAX_TASK_MS)
// After every cycle, after a forced GC: renderer heap, DOM nodes, listeners, blob URLs and workers alive, ImageBitmaps,
// renderer / main / GPU RSS (growth per sync or index cycle).
//   SYNC_REAL_CYCLES=6        cycles after the index phase
//   SYNC_REAL_PDFS=20         number of PDF notes (sizes 5-60 MB, ~330 MB for 20)
//   SYNC_REAL_NOTES=250       notes in total
//   SYNC_REAL_INDEX_S=90      seconds of the index phase
//   SYNC_REAL_OPEN=ink|pdf   a 120k-point handwritten note / the 60 MB PDF stays open in the editor while the other device changes it (no typing then)
//   SYNC_REAL_PROFILE=<dir>   one .cpuprofile of the window per phase, and the top functions printed
//   SYNC_REAL_OUT=<file>      result as JSON
//   SYNC_REAL_BASELINE=1      report only
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE). Several GB of temp disk and memory:
// run it through heavy.sh, one at a time.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { famdV1, markdownNote, pdf, png, prng } from './bench-desktop/lib/fixture-formats.mjs'
import { connect, createProfile, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { takePauses, watchPauses } from './lib/window-pauses.mjs'
import { descendants, memory as processMemory } from './bench-desktop/lib/procs.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`sync realistic stalls: skipped (${skip})`); process.exit(77) }

const CYCLES = Number(process.env.SYNC_REAL_CYCLES || 6)
const PDFS = Number(process.env.SYNC_REAL_PDFS || 20)
const NOTES = Number(process.env.SYNC_REAL_NOTES || 250)
const INDEX_S = Number(process.env.SYNC_REAL_INDEX_S || 90)
const OPEN = process.env.SYNC_REAL_OPEN || ''
const PROFILE = process.env.SYNC_REAL_PROFILE || ''
const baseline = process.env.SYNC_REAL_BASELINE === '1'
// While files arrive. The limit was 250 ms until December 2026, with the browser's meter for long tasks. That one leaves out what runs
// right after an answer from the main process, so it showed 69 to 121 ms where the window really stood still for 143 to 315 ms per
// cycle and up to 338 ms in the download (lib/window-pauses.mjs, same app). GitHub's machines are about 1.25 times slower: 425 ms.
const MAX_TASK_MS = Number(process.env.SYNC_REAL_MAX_TASK_MS || 500)
// Nothing arrives in the index phase, and nothing of 50 ms was measured in it: the old limit stays.
const INDEX_MAX_TASK_MS = Math.min(250, MAX_TASK_MS)
// The PDFs of 45 and 60 MB, with a limit of their own: a synced file comes into the window as a whole, and the copy the browser
// makes of it for its checksum follows at once. With files this large that was 354 ms in December 2026, about 445 ms on GitHub,
// whatever else the app did before.
const LARGE_PDFS = 'large PDFs'
const LARGE_MAX_TASK_MS = Number(process.env.SYNC_REAL_LARGE_MAX_TASK_MS || 600)
const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-11-01T08:00:00.000Z'
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const GENERATOR = { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_FANOTE_MIGRATION = '1'
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const sidePagesLib = await vite.ssrLoadModule('/src/lib/pdfSidePages.ts')

// ── Synthetic notes ─────────────────────────────────────────────────────────
let strokeSeed = 1
const POINTS_PER_STROKE = 60
const makeStroke = (tag) => {
  const seed = strokeSeed++
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.02 + random(2) * 0.95
  return { id: `${tag}-${seed}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: POINTS_PER_STROKE }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }
}
const strokes = (count, tag) => Array.from({ length: count }, () => makeStroke(tag))
/** The preview counts as current (its source is the content hash), so the app does not render it again: like a vault that has been used. */
const packed = async (kind, title, entries, at = new Date().toISOString()) => {
  const listed = Object.fromEntries(Object.entries(entries).map(([name, bytes]) => [name, { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength }]))
  const source = await store.core.fanoteContentHash(listed)
  return new Uint8Array((await store.core.writeFanote({ kind, title, created: AT, modified: at, generator: GENERATOR, entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source } })).bytes)
}
const enc = (text) => new TextEncoder().encode(text)
const inkFamd = (note, at) => enc(famd.serializeFamd(note.text, { schema: 'fanotes-famd-v1', updatedAt: at, ink: { schemaVersion: 1, title: note.title, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: at, strokes: note.strokes }, worksheets: [], paperStyle: 'lines' }, 'v2'))
const sideFamd = (note, at) => enc(sidePagesLib.serializePdfSidePages({ schemaVersion: 1, kind: sidePagesLib.PDF_SIDE_PAGES_KIND, pdf: `${note.title}.pdf`, updatedAt: at, ink: note.sidePages.map((strokesOfPage, index) => ({ page: index + 1, width: 595, height: 842, ink: { schemaVersion: 1, strokes: strokesOfPage, sourceWidth: 900, sourceHeight: 1273 } })) }))
/** A PDF of about `mb` MB: text pages plus an unreferenced binary stream added with an incremental update (a scan's images weigh the same). */
const bigPdf = (seed, pages, mb) => {
  const base = pdf(prng(seed), pages, `Buch ${seed}`)
  const padding = randomBytes(Math.max(0, Math.round(mb * 1048576) - base.length))
  const trailer = /trailer\n<< \/Size (\d+) \/Root (\d+) 0 R >>\nstartxref\n(\d+)\n/u.exec(base.toString('latin1').slice(-400))
  const size = Number(trailer[1])
  const head = Buffer.from(`\n${size} 0 obj\n<< /Length ${padding.length} >>\nstream\n`, 'latin1')
  const offset = base.length + head.length - head.length
  const objectOffset = base.length + 1
  const tail = Buffer.from(`\nendstream\nendobj\n`, 'latin1')
  const xrefAt = base.length + head.length + padding.length + tail.length
  const update = Buffer.from(`xref\n${size} 1\n${String(objectOffset).padStart(10, '0')} 00000 n \ntrailer\n<< /Size ${size + 1} /Root ${trailer[2]} 0 R /Prev ${trailer[3]} >>\nstartxref\n${xrefAt}\n%%EOF\n`, 'latin1')
  void offset
  return Buffer.concat([base, head, padding, tail, update])
}

const files = new Map() // path -> { kind: 'md'|'ink'|'pdf', model, bytes, mtimeMs }
const PDF_SIZES = [5, 5, 5, 5, 8, 8, 8, 8, 10, 10, 12, 12, 15, 15, 20, 20, 25, 30, 45, 60]
const INK_POINTS = [20_000, 30_000, 40_000, 60_000, 80_000, 100_000, 120_000, 120_000]
const folders = ['Biologie', 'Mathe', 'Geschichte', 'Inbox', 'Schule/Physik', 'Schule/Chemie']
const buildModels = async () => {
  const random = prng(20261214)
  for (let index = 0; files.size < NOTES - INK_POINTS.length - PDFS; index += 1) {
    const title = `Notiz ${String(index).padStart(3, '0')}`
    const withPicture = index % 17 === 0
    files.set(`${folders[index % folders.length]}/${title}.fanote`, { kind: 'md', model: { title, text: `${markdownNote(random, title, 400 + ((index * 331) % 7000))}${withPicture ? '\n![Bild](pictures/bild.png)\n' : ''}`, picture: withPicture ? png(random, 400, 300) : null }, mtimeMs: 0 })
  }
  INK_POINTS.forEach((points, index) => {
    const title = `Heft ${points}-${index}`
    files.set(`Handschrift/${title}.fanote`, { kind: 'ink', model: { title, text: `# ${title}\n\nZeile eins\n\nZeile zwei`, strokes: strokes(Math.round(points / POINTS_PER_STROKE), 'basis') }, mtimeMs: 0 })
  })
  for (let index = 0; index < PDFS; index += 1) {
    const mb = PDF_SIZES[index % PDF_SIZES.length]
    const title = `Buch ${String(index).padStart(2, '0')} ${mb} MB`
    files.set(`PDFs/${title}.fanote`, { kind: 'pdf', model: { title, text: '', pdfSeed: 100 + index, pages: 6 + (index % 5) * 8, mb, sidePages: [strokes(60, 'seite1'), strokes(40, 'seite2'), strokes(30, 'seite3')] }, mtimeMs: 0 })
  }
}
const bytesOf = async (item, at = new Date().toISOString()) => {
  const { kind, model } = item
  if (kind === 'md') return packed('markdown', model.title, { 'note.md': enc(model.text), ...(model.picture ? { 'pictures/bild.png': new Uint8Array(model.picture) } : {}) }, at)
  if (kind === 'ink') return packed('famd', model.title, { 'note.famd': inkFamd(model, at) }, at)
  model.pdfBytes ??= new Uint8Array(bigPdf(model.pdfSeed, model.pages, model.mb))
  return packed('pdf', model.title, { 'document.pdf': model.pdfBytes, 'side-pages.famd': sideFamd(model, at) }, at)
}

const percentile = (values, p) => { if (!values.length) return 0; const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] }
const rows = []
const memoryRows = []
const problems = []
const result = { rows, memory: memoryRows, top: {} }
const profile = createProfile('sync-real-', { syncAutomatic: true, experimentalFanoteFormat: true, syncDeviceName: 'Laptop', reduceMotion: false })
fs.writeFileSync(path.join(profile.vault, 'Tippen.fanote'), await packed('markdown', 'Tippen', { 'note.md': enc('# Tippen\n\n') }, AT))
// A new account has 1 GB for its first week, old versions included. Twelve cycles need more, and then nothing would arrive any more.
process.env.FANOTES_SYNC_NEW_ACCOUNT_QUOTA_BYTES ??= String(8 * 1024 ** 3)
const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
const user = `real.${Date.now().toString(36)}`
await buildModels()
console.log(`vault model: ${files.size} notes (${[...files.values()].filter((item) => item.kind === 'pdf').length} PDFs, ${INK_POINTS.length} ink notes)`)

// ── The other device ──
const tabletFiles = new Map()
const states = new Map()
const secrets = new Map()
const tablet = new SyncEngine(new SyncApi(site.origin))
tablet.attach({
  async vaultId() { return 'vault-real-tablet' },
  async scan() { return [...tabletFiles.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
  async read(file) { const item = tabletFiles.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
  async write(file, bytes, mtimeMs) { tabletFiles.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: tabletFiles.get(file).mtimeMs } },
  async remove(file) { tabletFiles.delete(file) },
  async readState(id) { return states.get(id) ?? null },
  async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
  async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
  async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
}, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
await tablet.start()
await tablet.createAccount({ username: user, password: PASSWORD })
tablet.vaultSyncChanged()
const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); assert.equal(state.status, 'idle', `tablet: ${state.error}`); assert.deepEqual(state.failed ?? [], [], 'the other device could send everything') }
await tabletSync()
await tablet.fanoteFormatStep('claim')
await tablet.fanoteFormatStep('progress', { done: 0, total: 0 })
await tablet.fanoteFormatStep('done')
const tabletWrite = async (file) => { const item = files.get(file); tabletFiles.set(file, { bytes: await bytesOf(item), mtimeMs: Date.now() }) }
for (const file of files.keys()) await tabletWrite(file)
console.log(`tablet vault: ${Math.round([...tabletFiles.values()].reduce((sum, item) => sum + item.bytes.byteLength, 0) / 1048576)} MB`)
await tabletSync()
console.log('tablet uploaded')

const onDisk = (file) => path.join(profile.vault, file)
const inkInbox = inspectPortFor()
function inspectPortFor() { return 20_300 + Math.floor(Math.random() * 90) }
const app = launch(profile, [`--inspect=${inkInbox}`, ...front.args])
let browser = null
let ws = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  page.on('console', (message) => { if (/the sync worker/u.test(message.text())) problems.push(message.text()) })
  await page.addInitScript(() => {
    // Blob URLs and workers alive: a cache that keeps one per cycle shows here.
    const urls = (window.__urls = { made: 0, revoked: 0, workers: 0, workersEnded: 0 })
    const create = URL.createObjectURL.bind(URL)
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (value) => { urls.made += 1; return create(value) }
    URL.revokeObjectURL = (value) => { urls.revoked += 1; return revoke(value) }
    const RealWorker = window.Worker
    window.Worker = class extends RealWorker {
      constructor(...args) { super(...args); urls.workers += 1; const terminate = this.terminate.bind(this); let ended = false; this.terminate = () => { if (!ended) { ended = true; urls.workersEnded += 1 } terminate() } }
    }
  })
  await page.reload()
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('HeapProfiler.enable')
  if (PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }) }
  const list = await (await fetch(`http://127.0.0.1:${inkInbox}/json/list`)).json()
  ws = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((resolve) => { ws.onopen = resolve })
  let nextId = 0
  const pending = new Map()
  ws.onmessage = (message) => { const data = JSON.parse(message.data); pending.get(data.id)?.(data); pending.delete(data.id) }
  const mainEval = (expression) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })) }).then((answer) => answer.result?.result?.value)
  await mainEval(`globalThis.__loop = process.mainModule.require('perf_hooks').monitorEventLoopDelay({ resolution: 5 }); __loop.enable(); 1`)
  await page.evaluate(() => {
    window.__keys = []
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (entry.name === 'keydown') window.__keys.push(Math.round(entry.duration)) }).observe({ type: 'event', durationThreshold: 16 })
  })

  await watchPauses(page)

  const topFunctions = (profileData, limit = 12) => {
    const nodes = new Map(profileData.nodes.map((node) => [node.id, node]))
    const self = new Map()
    profileData.samples.forEach((id, index) => { const f = nodes.get(id).callFrame; const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-1)[0]}:${f.lineNumber}`; self.set(key, (self.get(key) ?? 0) + (profileData.timeDeltas[index] ?? 0) / 1000) })
    return [...self.entries()].filter(([key]) => !/^\(idle\)|^\(program\)/u.test(key)).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key, ms]) => `${Math.round(ms)} ms ${key}`)
  }
  const phase = async (name, work, { settle = 4000 } = {}) => {
    await page.evaluate(() => { window.__keys.splice(0) })
    await takePauses(page)
    await mainEval(`__loop.reset(); 1`)
    if (PROFILE) await cdp.send('Profiler.start')
    const started = Date.now()
    await work()
    const seconds = (Date.now() - started) / 1000
    await sleep(settle)
    const tasks = await takePauses(page)
    const keys = await page.evaluate(() => window.__keys.splice(0))
    const loop = await mainEval(`({ max: Math.round(__loop.max / 1e6), p99: Math.round(__loop.percentile(99) / 1e6) })`)
    if (PROFILE) {
      const captured = (await cdp.send('Profiler.stop')).profile
      fs.mkdirSync(PROFILE, { recursive: true })
      fs.writeFileSync(path.join(PROFILE, `${name.replace(/\W+/gu, '-')}.cpuprofile`), JSON.stringify(captured))
      result.top[name] = topFunctions(captured)
    }
    const row = { phase: name, seconds: Math.round(seconds), tasks: tasks.length, over100: tasks.filter((ms) => ms >= 100).length, over500: tasks.filter((ms) => ms >= 500).length, p95: percentile(tasks, 0.95), longest: Math.max(0, ...tasks), blocked: tasks.reduce((sum, ms) => sum + ms, 0), mainLoopMax: loop?.max ?? null, slowestKey: Math.max(0, ...keys) }
    rows.push(row)
    console.log(JSON.stringify(row))
    if (PROFILE && result.top[name]) console.log(`  top: ${result.top[name].slice(0, 6).join(' | ')}`)
  }
  const sample = async (label) => {
    await cdp.send('HeapProfiler.collectGarbage')
    const usage = await cdp.send('Runtime.getHeapUsage')
    const counters = await cdp.send('Memory.getDOMCounters')
    const urls = await page.evaluate(() => ({ ...window.__urls }))
    const mem = processMemory(app.child.pid)
    const kinds = {}
    for (const item of mem.processes) {
      let cmd = ''
      try { cmd = fs.readFileSync(`/proc/${item.pid}/cmdline`, 'utf8').replace(/\0/gu, ' ') } catch { continue }
      if (!/electron/u.test(cmd)) continue
      const kind = /--type=([\w-]+)/u.exec(cmd)?.[1] ?? 'main'
      kinds[kind] = Math.round((kinds[kind] ?? 0) + item.rssMb)
    }
    const row = { label, heapMb: Math.round(usage.usedSize / 104857.6) / 10, nodes: counters.nodes, listeners: counters.jsEventListeners, blobUrlsAlive: urls.made - urls.revoked, workersAlive: urls.workers - urls.workersEnded, rss: kinds }
    memoryRows.push(row)
    console.log(`memory ${JSON.stringify(row)}`)
  }
  const check = (label, pass, detail = '') => { console.log(`${pass ? 'PASS' : 'FAIL'}: ${label}${detail ? ` (${detail})` : ''}`); if (!pass) problems.push(`${label} ${detail}`) }
  const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  const present = () => [...files.keys()].filter((file) => fs.existsSync(onDisk(file)) && fs.statSync(onDisk(file)).size > 0).length
  const stale = () => [...files.keys()].filter((file) => !(fs.existsSync(onDisk(file)) && fs.statSync(onDisk(file)).mtimeMs >= (tabletFiles.get(file)?.mtimeMs ?? 0) - 2000))
  const arrived = () => [...files.keys()].every((file) => fs.existsSync(onDisk(file)) && fs.statSync(onDisk(file)).mtimeMs >= (tabletFiles.get(file)?.mtimeMs ?? 0) - 2000)
  const uploads = () => site.output().split('\n').filter((line) => line.includes('"method":"PUT"') && line.includes('"/files/:id"') && line.includes('"status":200')).length

  // Sign in (the first cycle downloads everything).
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav').first().waitFor({ timeout: 15_000 })
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(user)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await phase('download', async () => {
    await form.locator('button[type=submit]').click()
    await until(async () => (await page.locator('#settings-sync-account .sync-account-name').count()) > 0, 'desktop signed in', 90_000)
    const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
    if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
    await page.keyboard.press('Escape')
    await until(arrived, `download (${present()}/${files.size})`, 900_000, 1000)
  }, { settle: 6000 })
  check('every note arrived', present() === files.size, `${present()}/${files.size}`)
  await sample('after download')

  await phase('index', () => sleep(INDEX_S * 1000), { settle: 1000 })
  await sample('after index')

  await openFile(page, 'Tippen')
  const editor = page.locator('.cm-content').first()
  await editor.waitFor({ timeout: 30_000 })
  await editor.click()
  await page.keyboard.press('Control+End')
  let typed = ''
  const whileTyping = async (work) => {
    let running = true
    const typing = (async () => {
      if (openFileName) return
      for (let index = 0; running; index += 1) {
        const letter = index % 7 === 6 ? ' ' : 'abcdefghijklmnopqrstuvwxyz'[(typed.length * 7) % 26]
        await page.keyboard.press(letter === ' ' ? 'Space' : letter)
        typed += letter
        await sleep(60)
      }
    })()
    try { await work() } finally { running = false; await typing }
  }
  const openFileName = OPEN === 'ink' ? [...files.keys()].find((file) => file.startsWith('Handschrift/Heft 120000')) : OPEN === 'pdf' ? [...files.keys()].find((file) => file.includes('60 MB')) : null
  if (openFileName) {
    const stem = path.basename(openFileName, '.fanote')
    await phase(`open ${OPEN}`, async () => {
      await openFile(page, stem, openFileName.split('/')[0].split('/').pop())
      await page.locator(OPEN === 'ink' ? '.drawing-board, canvas' : '[data-pdf-page="1"] canvas').first().waitFor({ timeout: 60_000 })
    }, { settle: 5000 })
    await sample(`after open ${OPEN}`)
  }
  const mdFiles = [...files].filter(([, item]) => item.kind === 'md').map(([file]) => file)
  const inkFiles = [...files].filter(([, item]) => item.kind === 'ink').map(([file]) => file)
  const pdfFiles = [...files].filter(([, item]) => item.kind === 'pdf').map(([file]) => file)
  const pdfsOf = (from, to) => pdfFiles.filter((file) => files.get(file).model.mb >= from && files.get(file).model.mb < to)
  const pdfSizes = [pdfsOf(0, 9), pdfsOf(9, 25), pdfsOf(25, 45)].filter((sizes) => sizes.length)
  const largePdfs = pdfsOf(45, Infinity)
  for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
    await phase(`cycle ${cycle}`, () => whileTyping(async () => {
      // The other device changes 40 texts, 3 handwritten notes and the ink of 3 PDFs, one of each size.
      if (openFileName) {
        const item = files.get(openFileName)
        if (item.kind === 'ink') item.model.strokes.push(makeStroke('tablet'))
        else item.model.sidePages[0].push(makeStroke('tablet'))
        await tabletWrite(openFileName)
      }
      for (let k = 0; k < 40; k += 1) { const file = mdFiles[(cycle * 13 + k * 5) % mdFiles.length]; files.get(file).model.text += `\nTablet Zyklus ${cycle} Zeile ${k}\n`; await tabletWrite(file) }
      for (let k = 0; k < 3; k += 1) { const file = inkFiles[(cycle + k * 3) % inkFiles.length]; files.get(file).model.strokes.push(makeStroke('tablet')); await tabletWrite(file) }
      for (const [k, sizes] of pdfSizes.entries()) { const file = sizes[cycle % sizes.length]; files.get(file).model.sidePages[k].push(makeStroke('tablet')); await tabletWrite(file) }
      await tabletSync()
      await kick()
      await until(arrived, 'the other device\'s changes', Number(process.env.SYNC_REAL_WAIT_S || 300) * 1000, 1000).catch(async (error) => { console.log(`not arrived: ${stale().slice(0, 5).map((file) => `${file} disk=${fs.existsSync(onDisk(file)) ? Math.round(fs.statSync(onDisk(file)).mtimeMs) : 'none'} tablet=${tabletFiles.get(file)?.mtimeMs}`).join(' ; ')} (${stale().length} files)`)
      const first = stale()[0]
      const text = Buffer.from(await (await store.readFanoteFile(onDisk(first))).archive.read('note.md')).toString('utf8')
      console.log(`first stale on disk has tablet text: ${text.includes('Tablet Zyklus')}; tablet state: ${JSON.stringify(tablet.getState()).slice(0, 300)}; uploads PUT 200: ${uploads()}; site tail: ${site.output().split('\n').slice(-6).join(' | ').slice(0, 600)}`)
      throw error })
      // This device changes notes too (written on disk, as the editor's save does) and pushes them.
      const before = uploads()
      const mine = []
      for (let k = 0; k < 10; k += 1) { const file = mdFiles[(cycle * 7 + k * 11 + 1) % mdFiles.length]; const item = files.get(file); const text = `${item.model.text}\nLaptop Zyklus ${cycle} Zeile ${k}\n`; mine.push([file, await bytesOf({ ...item, model: { ...item.model, text } })]); item.model.text = text }
      for (const [file, bytes] of mine) fs.writeFileSync(onDisk(file), bytes)
      await kick()
      await until(() => uploads() >= before + mine.length, 'upload', 300_000, 500)
      // Conflict: both change the same line of one note.
      const conflicted = mdFiles[(cycle * 29) % mdFiles.length]
      const item = files.get(conflicted)
      const laptopText = `${item.model.text}\nLaptop-Zeile`
      fs.writeFileSync(onDisk(conflicted), await bytesOf({ ...item, model: { ...item.model, text: laptopText } }))
      item.model.text += '\nTablet-Zeile'
      await tabletWrite(conflicted)
      await tabletSync()
      await kick()
      await sleep(5000)
      await tabletSync()
      await sleep(2000)
    }), { settle: 6000 })
    await sample(`after cycle ${cycle}`)
  }
  if (largePdfs.length) {
    await phase(LARGE_PDFS, () => whileTyping(async () => {
      for (const file of largePdfs) { files.get(file).model.sidePages[0].push(makeStroke('tablet')); await tabletWrite(file) }
      await tabletSync()
      await kick()
      await until(arrived, 'the large PDFs', 300_000, 1000)
      await sleep(5000)
    }), { settle: 6000 })
    await sample(`after ${LARGE_PDFS}`)
  }
  const saved = await until(async () => { const note = Buffer.from(await (await store.readFanoteFile(onDisk('Tippen.fanote'))).archive.read('note.md')).toString('utf8'); return note.trimEnd().endsWith(typed.trimEnd()) }, 'typed text on disk', 60_000, 500).catch(() => false)
  check('every typed character was saved', openFileName ? true : saved, `${typed.length} typed`)
} finally {
  try { ws?.close() } catch { /* closed */ }
  await stop(app, browser)
  await front.stop()
  await site.stop()
  profile.dispose()
  await vite.close()
}
console.table(rows)
if (process.env.SYNC_REAL_OUT) fs.writeFileSync(process.env.SYNC_REAL_OUT, JSON.stringify(result, null, 1))
assert.deepEqual(problems, [], 'notes and typing stay whole')
if (!baseline) {
  for (const row of rows) {
    const limit = row.phase === LARGE_PDFS ? LARGE_MAX_TASK_MS : row.phase === 'index' ? INDEX_MAX_TASK_MS : MAX_TASK_MS
    assert.ok(row.longest <= limit, `${row.phase}: the window was blocked for ${row.longest} ms (limit ${limit} ms)`)
  }
  console.log('sync realistic stalls: ok')
}
process.exit(0)
