// "The UI stalls every few seconds while I type": measures what continuous editing with autosave costs the Electron
// MAIN process when the vault is large and signed in to sync (thousands of tracked files, a multi-hundred-KB sync state).
// Real Electron under Xvfb with a temp profile, signed in to the real fanotes-site/server.mjs on a spare local port
// (never production). A second device (the sync engine in this process) seeds the vault; the desktop downloads it,
// then a note is typed into for FANOTES_AUTOSAVE_STALLS_SECONDS (default 60).
// Recorded: main-process event-loop delay (perf_hooks.monitorEventLoopDelay read over the main inspector), the
// window's pauses (lib/window-pauses.mjs), how often and why the sync state / tree cache / page stats / session files were rewritten, and the main
// process CPU time. The check fails when the main loop is blocked for more than FANOTES_AUTOSAVE_STALLS_MAX_LOOP_MS (50).
//   FANOTES_AUTOSAVE_STALLS_NOTES=3000       files seeded
//   FANOTES_AUTOSAVE_STALLS_REPORT=1         print the table / top main-thread functions
//   FANOTES_AUTOSAVE_STALLS_BASELINE=1       report only, do not assert
//   FANOTES_AUTOSAVE_STALLS_PROFILE=<file>   also write the main-thread .cpuprofile of the typing phase
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, electronBinary, launch, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !xvfb ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`autosave main stalls: skipped (${skip})`); process.exit(77) }
const baseline = process.env.FANOTES_AUTOSAVE_STALLS_BASELINE === '1'
const report = process.env.FANOTES_AUTOSAVE_STALLS_REPORT === '1'
const NOTES = Number(process.env.FANOTES_AUTOSAVE_STALLS_NOTES || 3000)
const SECONDS = Number(process.env.FANOTES_AUTOSAVE_STALLS_SECONDS || 60)
const MAX_LOOP_MS = Number(process.env.FANOTES_AUTOSAVE_STALLS_MAX_LOOP_MS || 50)
const PASSWORD = 'korrektes pferd batterie'
const USER = `autosave.${Date.now().toString(36)}`

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})

const FANOTE = process.env.FANOTES_AUTOSAVE_STALLS_FANOTE === '1'
const profile = createProfile('autosave-stalls-', { syncAutomatic: true, experimentalFanoteFormat: FANOTE })
const site = FANOTE ? null : await startSite(profile.temporary)
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')

const tabletFiles = new Map()
// FANOTES_AUTOSAVE_STALLS_FANOTE=1: every note is a .fanote archive (the owner's vault), otherwise a Markdown file.
const fanoteStore = FANOTE ? createRequire(import.meta.url)(path.join(root, 'electron', 'fanote-store.cjs')) : null
const fanoteCore = fanoteStore?.core ?? null
const generator = fanoteStore?.generatorFor('0.0.0') ?? ''
const noteBytes = async (title, body) => {
  if (!FANOTE) return new Uint8Array(Buffer.from(body))
  const now = new Date().toISOString()
  // The preview belongs to the content (a note whose preview is current is not re-rendered, like a note in a real vault).
  const text = new TextEncoder().encode(body)
  const source = await fanoteCore.fanoteContentHash({ 'note.md': { sha256: createHash('sha256').update(text).digest('hex'), size: text.length } })
  const { bytes } = await fanoteCore.writeFanote({ kind: 'markdown', title, created: now, modified: now, generator, entries: new Map([['note.md', text], ['preview.pdf', fanoteStore.placeholderPreviewPdf()]]), preview: { source } })
  return new Uint8Array(bytes)
}
const extension = FANOTE ? 'fanote' : 'md'
for (let index = 0; index < NOTES; index += 1) {
  const folder = `Fach ${String(index % 40).padStart(2, '0')}/Thema ${String(Math.floor(index / 40) % 10)}`
  const body = `# Notiz ${index}\n\n${`Zeile ${index} Lorem ipsum dolor sit amet. `.repeat(8)}\n`
  tabletFiles.set(`${folder}/Notiz ${index}.${extension}`, { bytes: await noteBytes(`Notiz ${index}`, body), mtimeMs: Date.now() - 600_000 })
}
tabletFiles.set(`Eingang/Tippen.${extension}`, { bytes: await noteBytes('Tippen', '# Tippen\n\n'), mtimeMs: Date.now() - 600_000 })
// FANOTES_AUTOSAVE_STALLS_FANOTE=1 has no sync account (a .fanote needs the account's format migration): the archives are
// written straight into the vault, which measures the session layer and the watcher.
if (FANOTE) {
  for (const [file, item] of tabletFiles) { const target = path.join(profile.vault, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, item.bytes) }
} else {
  const tabletStore = { state: new Map(), secrets: new Map() }
  const tablet = new SyncEngine(new SyncApi(site.origin))
  tablet.attach({
    async vaultId() { return 'vault-autosave-tablet' },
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
  // The server throttles a large first upload (1200 requests a minute); the engine pauses, the check goes on.
  for (let round = 0; round < 40; round += 1) {
    await tablet.syncNow('manual')
    const state = tablet.getState()
    if (state.status === 'idle') break
    assert.equal(state.status, 'paused', `tablet: ${state.status} ${state.error}`)
    await sleep(Math.max(1000, Math.min(60_000, (state.pausedUntil ?? 0) - Date.now())))
  }
  assert.equal(tablet.getState().status, 'idle', `tablet: ${tablet.getState().error}`)
}

const inspectPort = 20_500 + Math.floor(Math.random() * 90)
// FANOTES_AUTOSAVE_STALLS_SWITCH=<seconds>: the app writes its own CPU profile (the --fanotes-profile switch) to <userData>/logs.
const app = launch(profile, [`--inspect=${inspectPort}`, ...(process.env.FANOTES_AUTOSAVE_STALLS_SWITCH ? [`--fanotes-profile=${process.env.FANOTES_AUTOSAVE_STALLS_SWITCH}`] : [])])
let browser = null
let ws = null
const result = {}
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  if (site) await routeSyncTo(page, site)
  await dismissNotices(page)
  const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  ws = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((resolve) => { ws.onopen = resolve })
  let nextId = 0
  const pending = new Map()
  ws.onmessage = (message) => { const data = JSON.parse(message.data); pending.get(data.id)?.(data); pending.delete(data.id) }
  const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  const mainEval = (expression) => cdp('Runtime.evaluate', { expression, returnByValue: true })

  if (!FANOTE) {
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
    await sleep(500)
    await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill(USER)
    await form.locator('input[type=password]').first().fill(PASSWORD)
    await form.locator('button[type=submit]').click()
    await until(async () => (await page.locator('button', { hasText: 'Abmelden' }).count()) > 0, 'desktop signed in', 90_000)
    const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
    if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
    await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click().catch(() => {})
    await page.keyboard.press('Escape')
    const filesOnDisk = () => fs.readdirSync(profile.vault, { recursive: true }).map(String).filter((f) => f.endsWith(`.${extension}`)).length
    await until(() => filesOnDisk() >= tabletFiles.size - 3, 'download', 900_000, 1000)
  }
  await sleep(FANOTE ? 15_000 : 8000)
  const syncDir = path.join(profile.userData, 'sync')
  const stateFiles = () => fs.existsSync(syncDir) ? fs.readdirSync(syncDir).filter((f) => /^state-.*\.json$/u.test(f)).map((f) => ({ f, size: fs.statSync(path.join(syncDir, f)).size })).sort((a, b) => b.size - a.size) : []
  result.vaultStateBytes = stateFiles()[0]?.size ?? 0
  result.stateFiles = stateFiles().length

  // Open the note and type into it for SECONDS: autosave fires over and over.
  await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Eingang' }).first().click({ timeout: 10_000 }).catch(() => {})
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Tippen' }).first().click({ timeout: 30_000 }).catch(() => undefined)
  await page.locator('.note-tab-main', { hasText: 'Tippen' }).first().waitFor({ timeout: 30_000 }).catch(async (error) => {
    if (process.env.FANOTES_AUTOSAVE_STALLS_SHOT) await page.screenshot({ path: process.env.FANOTES_AUTOSAVE_STALLS_SHOT })
    throw error
  })
  await sleep(1500)
  await page.locator('.cm-content, [contenteditable=true], textarea').first().click()
  await page.keyboard.press('Control+End')
  await page.evaluate(pauseMeter)
  await page.evaluate(() => { window.__tasks = []; window.__onPause((entry) => { window.__tasks.push(Math.round(entry.duration)) }) })
  await cdp('Profiler.enable')
  await cdp('Profiler.setSamplingInterval', { interval: 500 })
  await cdp('Profiler.start')
  // The profiler's own start stalls the loop for 40-60 ms: measure after it, not across it.
  await sleep(500)
  await mainEval(`globalThis.__loop = process.mainModule.require('perf_hooks').monitorEventLoopDelay({ resolution: 5 }); __loop.enable(); globalThis.__cpu0 = process.cpuUsage(); globalThis.__t0 = Date.now(); 1`)
  for (const dir of ['tree-cache-v1', 'page-stats', 'fanote-work']) fs.mkdirSync(path.join(profile.userData, dir), { recursive: true })
  fs.mkdirSync(path.join(profile.vault, '.fanotes', 'history'), { recursive: true })
  const writes = new Map()
  const seenSnapshots = new Set()
  const snapshotLog = []
  const startedAt = Date.now()
  const count = (key, name = '') => {
    // A snapshot file is written once; its name says how many there are (file events repeat).
    if (key === 'history snapshot') { if (seenSnapshots.has(name)) return; seenSnapshots.add(name); snapshotLog.push(`${Math.round((Date.now() - startedAt) / 1000)}s ${name}`) }
    writes.set(key, (writes.get(key) ?? 0) + 1) }
  // What each written sync state says about the files, compared with the one before: why it was written.
  const stateWrites = { uploads: 0, corrections: 0, others: 0, sameAgain: [], unseen: 0 }
  let known = null
  const lookAtState = (leaf) => {
    let files
    try { files = JSON.parse(fs.readFileSync(path.join(syncDir, leaf), 'utf8')).files } catch { return }
    if (!files) return
    const newest = (entries) => Math.max(0, ...Object.values(entries).map((entry) => entry.revision ?? 0))
    if (known) {
      const changed = Object.entries(files).filter(([file, entry]) => JSON.stringify(entry) !== JSON.stringify(known[file]))
      const sent = changed.filter(([file, entry]) => entry.revision !== known[file]?.revision)
      stateWrites[sent.length ? 'uploads' : changed.length ? 'corrections' : 'others'] += 1
      // The server counts every upload of the account; the other device rests. More than the files show: one went up twice in a cycle.
      stateWrites.unseen += Math.max(0, newest(files) - newest(known) - sent.length)
      stateWrites.sameAgain.push(...sent.filter(([file, entry]) => entry.sha256 && entry.sha256 === known[file]?.sha256).map(([file, entry]) => `${file} revision ${entry.revision}`))
    }
    known = files
  }
  const watchers = []
  const watch = (dir, label, recursive = false) => {
    if (!fs.existsSync(dir)) return
    const watcher = fs.watch(dir, { recursive }, (event, name) => { const leaf = String(name ?? ''); if (event === 'rename' && leaf && !/\.tmp$|\.tmp\./u.test(leaf)) count(label(leaf), leaf) })
    watcher.on('error', () => undefined)
    watchers.push(watcher)
  }
  const isVaultState = (leaf) => /^state-[0-9a-f]{32}\.json$/u.test(leaf)
  const stateNow = fs.existsSync(syncDir) ? fs.readdirSync(syncDir).find(isVaultState) : null
  if (stateNow) lookAtState(stateNow)
  watch(syncDir, (n) => { if (isVaultState(n)) lookAtState(n); return isVaultState(n) ? 'sync/vault-state' : /^state-/u.test(n) ? 'sync/merge-base-slot' : `sync/${n}` })
  watch(path.join(profile.userData, 'tree-cache-v1'), () => 'tree-cache-v1')
  watch(path.join(profile.userData, 'page-stats'), () => 'page-stats')
  watch(path.join(profile.userData, 'fanote-work'), (n) => (/session\.json$/u.test(n) ? 'fanote-work/session.json' : 'fanote-work/other'), true)
  watch(path.join(profile.vault, '.fanotes', 'history'), (n) => (/\.fanote-snapshot$/u.test(n) ? 'history snapshot' : /\.md$|\.famd$/u.test(n) ? 'history note snapshot' : 'history index'), true)
  // Typing the way people do: a burst of text, then a pause (autosave, the sync cycle that follows a quiet moment of
  // 2.5 s, and for a .fanote the idle pack after 10 s all happen in the pauses).
  const end = Date.now() + SECONDS * 1000
  const pause = FANOTE ? 12_000 : 3500
  while (Date.now() < end) {
    const burstEnd = Date.now() + 4000
    while (Date.now() < burstEnd && Date.now() < end) {
      await page.keyboard.type('hello world the quick brown fox ', { delay: 25 })
      await sleep(250)
    }
    await page.keyboard.press('Enter')
    await sleep(Math.min(pause, Math.max(0, end - Date.now())))
  }
  await sleep(2500)
  watchers.forEach((w) => w.close())
  const profileResult = await cdp('Profiler.stop')
  const main = JSON.parse((await mainEval(`(() => { const h = __loop; const c = process.cpuUsage(__cpu0); return JSON.stringify({ max: Math.round(h.max / 1e6), p99: Math.round(h.percentile(99) / 1e6), p50: +(h.percentile(50) / 1e6).toFixed(1), cpuMs: Math.round((c.user + c.system) / 1000), wallMs: Date.now() - __t0 }) })()`)).result.result.value)
  const tasks = await page.evaluate(() => window.__tasks.splice(0))
  Object.assign(result, { stateWrites, notes: NOTES, seconds: SECONDS, mainLoopMaxMs: main.max, mainLoopP99Ms: main.p99, mainLoopP50Ms: main.p50, mainCpuPercent: Math.round((main.cpuMs / main.wallMs) * 100), longTasks: tasks.length, worstTaskMs: Math.max(0, ...tasks), writes: Object.fromEntries(writes) })
  const nodes = new Map(profileResult.result.profile.nodes.map((node) => [node.id, node]))
  const self = new Map()
  const deltas = profileResult.result.profile.timeDeltas
  profileResult.result.profile.samples.forEach((id, index) => { const f = nodes.get(id).callFrame; const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-1)[0]}:${f.lineNumber}`; self.set(key, (self.get(key) ?? 0) + (deltas[index] ?? 0) / 1000) })
  result.topMain = [...self.entries()].filter(([key]) => !/^\(idle\)|^\(program\)/u.test(key)).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, ms]) => `${Math.round(ms)} ms ${key}`)
  if (process.env.FANOTES_AUTOSAVE_STALLS_PROFILE) fs.writeFileSync(process.env.FANOTES_AUTOSAVE_STALLS_PROFILE, JSON.stringify(profileResult.result.profile))
  result.snapshotLog = snapshotLog
  result.noteText = fs.readFileSync(path.join(profile.vault, 'Eingang', `Tippen.${extension}`), 'latin1').length
  result.conflictCopies = fs.readdirSync(profile.vault, { recursive: true }).map(String).filter((f) => /Konflikt/u.test(f)).length
} finally {
  if (process.env.FANOTES_AUTOSAVE_STALLS_SWITCH_OUT) {
    const logs = path.join(profile.userData, 'logs')
    await until(() => fs.existsSync(logs) && fs.readdirSync(logs).some((name) => /^fanotes-profile-.*\.json$/u.test(name)), 'the profile switch wrote its files', 240_000, 500).catch(() => undefined)
    await sleep(1000)
    for (const name of fs.existsSync(logs) ? fs.readdirSync(logs) : []) if (/\.(cpuprofile|json)$/u.test(name)) fs.copyFileSync(path.join(logs, name), path.join(process.env.FANOTES_AUTOSAVE_STALLS_SWITCH_OUT, name))
  }
  if (process.env.FANOTES_AUTOSAVE_STALLS_APPLOG) fs.writeFileSync(process.env.FANOTES_AUTOSAVE_STALLS_APPLOG, app.output())
  ws?.close()
  await stop(app, browser)
  await site?.stop()
  await vite.close()
  profile.dispose()
}
console.log(JSON.stringify(result))
if (report) { console.table({ ...result, writes: undefined, topMain: undefined }); console.log(result.writes); console.log(result.topMain?.join('\n')) }
if (!baseline) {
  if (!FANOTE) assert.ok(result.noteText > 200, 'the typed text reached the note on disk')
  assert.equal(result.conflictCopies, 0, 'typing created a conflict copy')
  // What the main process writes while typing (fs events of files appearing or replaced; the limits are generous
  // multiples of what the fixed code does, far under what the stuttering build did).
  const written = (key) => result.writes[key] ?? 0
  // The sync state, one write for each thing that happened, whatever the speed of the machine. How often the note goes up depends on
  // how fast it types here: 7 to 9 times on GitHub, up to 13 elsewhere, and other devices are meant to see text while someone types.
  if (!FANOTE) {
    const { uploads, corrections, others, sameAgain, unseen } = result.stateWrites
    assert.ok(uploads >= 3, `only ${uploads} uploads were seen in ${SECONDS} s of typing`)
    assert.deepEqual(sameAgain, [], 'a file went up again without a change')
    assert.equal(unseen, 0, `${unseen} uploads more than the sync state shows: a file went up twice in one cycle`)
    // An upload cycle starts when no save came for LOCAL_DEBOUNCE_MS (engine.ts, 2.5 s), and the next one needs a new save and the same
    // rest again. The one more is the regular round of every minute (AUTO_INTERVAL_MS).
    const mostUploads = Math.floor(SECONDS / 2.5) + 1
    assert.ok(uploads <= mostUploads, `${uploads} uploads in ${SECONDS} s, the timers allow ${mostUploads}`)
    // The note was saved between the listing of the vault and the reading of the file: the next cycle finds the text it has sent
    // already and corrects size and time only. At most once per upload.
    assert.ok(corrections <= uploads, `${corrections} corrections of the sync state for ${uploads} uploads`)
    // Without any change of a file: the key for the upload records before the first upload, and the time of the last sync every 5 minutes.
    assert.ok(others <= 2, `the sync state was written ${others} times although no file had changed`)
  }
  assert.ok(written('history note snapshot') <= 2, `${written('history note snapshot')} note history snapshots in ${SECONDS} s`)
  assert.ok(written('history snapshot') <= 1, `${written('history snapshot')} history snapshots in ${SECONDS} s`)
  assert.ok(written('tree-cache-v1') <= Math.ceil(SECONDS / 60) + 1, `the tree cache was written ${written('tree-cache-v1')} times`)
  assert.ok(written('page-stats') <= Math.ceil(SECONDS / 10) + 2, `the page statistics were written ${written('page-stats')} times`)
  assert.ok(result.mainLoopMaxMs <= MAX_LOOP_MS, `main event-loop delay of ${result.mainLoopMaxMs} ms while typing (limit ${MAX_LOOP_MS} ms)`)
  console.log('autosave main stalls: ok')
}
process.exit(0)
