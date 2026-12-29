// "At every sync it lags": measures what a sync cycle costs the desktop app's two threads.
// Real Electron under Xvfb with a temp profile, signed in to the real fanotes-site/server.mjs on a spare local port
// (never production); a second device (the sync engine in this process) owns a 300-note vault with ink notes and PDFs.
// Phases: download+apply (first sync into an empty vault), poll (cycles with nothing changed), remote (the other
// device changed 20 notes, the desktop pulls and applies them), upload (20 notes and 20 new files written on the desktop).
// Recorded per phase: the window's pauses (lib/window-pauses.mjs) and the main process event-loop delay
// (perf_hooks.monitorEventLoopDelay, read over the main process inspector).
//   FANOTES_SYNC_STALLS_REPORT=1   print the per-phase table
//   FANOTES_SYNC_STALLS_BASELINE=1 report only, do not assert
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, electronBinary, launch, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { buildVault } from './lib-latency-vault.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !xvfb ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`sync stalls: skipped (${skip})`); process.exit(77) }
const baseline = process.env.FANOTES_SYNC_STALLS_BASELINE === '1'
const report = process.env.FANOTES_SYNC_STALLS_REPORT === '1'
const MAX_TASK_MS = Number(process.env.FANOTES_SYNC_STALLS_MAX_TASK_MS || 400)
const MAX_LOOP_MS = Number(process.env.FANOTES_SYNC_STALLS_MAX_LOOP_MS || 400)
const PASSWORD = 'korrektes pferd batterie'
const USER = `stall.${Date.now().toString(36)}`

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})

const profile = createProfile('sync-stalls-', { syncAutomatic: true })
const source = path.join(profile.temporary, 'source')
fs.mkdirSync(source)
buildVault(source, { notes: Number(process.env.FANOTES_SYNC_STALLS_NOTES || 300) })
const site = await startSite(profile.temporary)
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')

const tabletFiles = new Map()
for (const relative of fs.readdirSync(source, { recursive: true }).map(String)) {
  const full = path.join(source, relative)
  if (fs.statSync(full).isFile()) tabletFiles.set(relative.split(path.sep).join('/'), { bytes: new Uint8Array(fs.readFileSync(full)), mtimeMs: Date.now() - 60_000 })
}
const tabletStore = { state: new Map(), secrets: new Map() }
const tablet = new SyncEngine(new SyncApi(site.origin))
tablet.attach({
  async vaultId() { return 'vault-stalls-tablet' },
  async scan() { return [...tabletFiles.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
  async read(file) { const item = tabletFiles.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
  async write(file, bytes, mtimeMs) { tabletFiles.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: tabletFiles.get(file).mtimeMs } },
  async remove(file) { tabletFiles.delete(file) },
  async readState(id) { return tabletStore.state.get(id) ?? null },
  async writeState(id, json) { if (json === null) tabletStore.state.delete(id); else tabletStore.state.set(id, json) },
  async readSecrets(slot = 'account') { return tabletStore.secrets.get(slot) ?? null },
  async writeSecrets(json, slot = 'account') { if (json === null) tabletStore.secrets.delete(slot); else tabletStore.secrets.set(slot, json) },
}, { platform: 'android', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
await tablet.start()
await tablet.createAccount({ username: USER, password: PASSWORD })
tablet.vaultSyncChanged()
const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); assert.equal(state.status, 'idle', `tablet: ${state.error}`) }
await tabletSync()

fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
const inspectPort = 20_500 + Math.floor(Math.random() * 90)
const app = launch(profile, [`--inspect=${inspectPort}`])
let browser = null
const phases = []
let ws = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await routeSyncTo(page, site)
  await dismissNotices(page)
  const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  ws = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((resolve) => { ws.onopen = resolve })
  let nextId = 0
  const pending = new Map()
  ws.onmessage = (message) => { const data = JSON.parse(message.data); pending.get(data.id)?.(data); pending.delete(data.id) }
  const mainEval = (expression) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })) })
  await mainEval(`globalThis.__loop = process.mainModule.require('perf_hooks').monitorEventLoopDelay({ resolution: 5 }); __loop.enable(); 1`)
  await page.evaluate(pauseMeter)
  await page.evaluate(() => { window.__tasks = []; window.__onPause((entry) => { window.__tasks.push(Math.round(entry.duration)) }) })
  const closePhase = async (name, ms) => {
    const main = JSON.parse((await mainEval(`(() => { const h = __loop; const r = { max: Math.round(h.max / 1e6), p99: Math.round(h.percentile(99) / 1e6) }; h.reset(); return JSON.stringify(r) })()`)).result.result.value)
    const tasks = await page.evaluate(() => window.__tasks.splice(0))
    phases.push({ phase: name, seconds: Math.round(ms / 1000), longTasks: tasks.length, worstTaskMs: Math.max(0, ...tasks), taskTotalMs: tasks.reduce((a, b) => a + b, 0), mainLoopMaxMs: main.max, mainLoopP99Ms: main.p99 })
  }
  const filesOnDisk = () => vaultFiles(profile.vault).filter((f) => /\.(md|famd|pdf|fanote)$/u.test(f)).length
  const wanted = tabletFiles.size

  // Sign in on the desktop: the first cycle downloads and applies the whole vault.
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await closePhase('setup', 0)
  let started = Date.now()
  await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(USER)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('button', { hasText: 'Abmelden' }).count()) > 0, 'desktop signed in', 90_000).catch(async (error) => { if (process.env.FANOTES_SYNC_STALLS_SHOT) await page.screenshot({ path: process.env.FANOTES_SYNC_STALLS_SHOT }); throw error })
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click().catch(() => {})
  await page.keyboard.press('Escape')
  await until(() => filesOnDisk() >= wanted - 3, 'download', 600_000, 500)
  await sleep(4000)
  await closePhase('download+apply', Date.now() - started)

  // Cycles with nothing changed: the engine polls every 60 s.
  started = Date.now()
  await sleep(Number(process.env.FANOTES_SYNC_STALLS_POLL_S || 70) * 1000)
  await closePhase('poll(no change)', Date.now() - started)

  // The other device changes 20 notes; the desktop pulls and applies them.
  const changed = [...tabletFiles.keys()].filter((f) => f.endsWith('.md') && !f.startsWith('Gross/')).slice(0, 20)
  for (const file of changed) tabletFiles.set(file, { bytes: new Uint8Array(Buffer.from(`${Buffer.from(tabletFiles.get(file).bytes).toString()}\nRemote edit ${Date.now()}\n`)), mtimeMs: Date.now() })
  await tabletSync()
  started = Date.now()
  await until(() => changed.every((f) => fs.existsSync(path.join(profile.vault, f)) && fs.readFileSync(path.join(profile.vault, f), 'utf8').includes('Remote edit')), 'remote edits applied', 150_000, 500)
  await sleep(3000)
  await closePhase('remote(20 changed)', Date.now() - started)

  // 20 notes edited and 20 created on the desktop: the engine scans, hashes and uploads them.
  for (const file of changed) fs.appendFileSync(path.join(profile.vault, file), '\nLocal edit\n')
  fs.mkdirSync(path.join(profile.vault, 'Neu'), { recursive: true })
  for (let index = 0; index < 20; index += 1) fs.writeFileSync(path.join(profile.vault, 'Neu', `Neu ${index}.md`), `# Neu ${index}\n\n${'Text '.repeat(300)}\n`)
  started = Date.now()
  await until(async () => { await tabletSync(); return [...tabletFiles.keys()].filter((f) => f.startsWith('Neu/')).length >= 20 }, 'upload reached the other device', 150_000, 3000)
  await sleep(3000)
  await closePhase('upload(40 files)', Date.now() - started)
} finally {
  ws?.close()
  await stop(app, browser)
  await site.stop()
  await vite.close()
  profile.dispose()
}
const rows = phases.filter((row) => row.phase !== 'setup')
console.log(JSON.stringify(rows))
if (report) console.table(rows)
if (!baseline) {
  for (const row of rows) {
    assert.ok(row.worstTaskMs <= MAX_TASK_MS, `${row.phase}: a renderer task of ${row.worstTaskMs} ms (limit ${MAX_TASK_MS} ms)`)
    assert.ok(row.mainLoopMaxMs <= MAX_LOOP_MS, `${row.phase}: main event-loop delay of ${row.mainLoopMaxMs} ms (limit ${MAX_LOOP_MS} ms)`)
  }
  console.log('sync stalls: ok')
}
process.exit(0)
