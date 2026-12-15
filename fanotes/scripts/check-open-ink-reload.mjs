// An open handwritten note of 120k points and another device that keeps changing it: the window's long tasks (50 ms and more)
// at the open and per applied change, and the ink after 50 changes against the file, point by point. Real Electron under
// Xvfb, temp profile, signed in to fanotes-site/server.mjs on a local port; the other device is the sync engine in this
// process. The pen is on, so a change that arrives while a stroke is drawn is tried as well, and so is one that removes a stroke
// (the board is loaded again then).
//   OPEN_INK_CHANGES=50   changes by the other device      OPEN_INK_POINTS=120000   size of the note
//   OPEN_INK_PROFILE=<dir> one .cpuprofile per phase       OPEN_INK_OUT=<file>      result as JSON
//   OPEN_INK_BASELINE=1   report only (no limits)           OPEN_INK_MAX_MS=100      limit of the longest task
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE); heavy.sh, one at a time.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`open ink reload: skipped (${skip})`); process.exit(0) }

const CHANGES = Number(process.env.OPEN_INK_CHANGES || 50)
const POINTS = Number(process.env.OPEN_INK_POINTS || 120_000)
const PROFILE = process.env.OPEN_INK_PROFILE || ''
const baseline = process.env.OPEN_INK_BASELINE === '1'
const MAX_TASK_MS = Number(process.env.OPEN_INK_MAX_MS || 100)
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

const bytesOf = (item, at = new Date().toISOString()) => (item.markdown
  ? packed('markdown', item.model.title, { 'note.md': enc(item.model.text) }, at)
  : packed('famd', item.model.title, { 'note.famd': inkFamd(item.model, at) }, at))
const percentile = (values, p) => { if (!values.length) return 0; const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] }
const NOTE = 'Handschrift/Heft gross.fanote'
const OTHER = 'Handschrift/Andere Notiz.fanote'
const files = new Map([[OTHER, { markdown: true, model: { title: 'Andere Notiz', text: '# Andere Notiz\n\nNur Text' } }], [NOTE, { model: { title: 'Heft gross', text: '# Heft gross\n\nZeile eins', strokes: strokes(Math.round(POINTS / POINTS_PER_STROKE), 'basis') } }]])
const rows = []
const problems = []
const result = { rows, top: {} }
const profile = createProfile('open-ink-', { syncAutomatic: true, experimentalFanoteFormat: true, syncDeviceName: 'Laptop' })
const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
const user = `openink.${Date.now().toString(36)}`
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
const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); assert.equal(state.status, 'idle', `tablet: ${state.error}`) }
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
const app = launch(profile, front.args)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => {
    window.__beautifyTest = true
    window.__inkExternalTrace = []
    window.__tasks = []
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__tasks.push(Math.round(entry.duration)) }).observe({ type: 'longtask' })
  })
  if (PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }) }
  const topFunctions = (data, limit = 8) => {
    const nodes = new Map(data.nodes.map((node) => [node.id, node]))
    const self = new Map()
    data.samples.forEach((id, index) => { const f = nodes.get(id).callFrame; const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-1)[0]}:${f.lineNumber}`; self.set(key, (self.get(key) ?? 0) + (data.timeDeltas[index] ?? 0) / 1000) })
    return [...self.entries()].filter(([key]) => !/^\(idle\)|^\(program\)/u.test(key)).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key, ms]) => `${Math.round(ms)} ms ${key}`)
  }
  /** Runs `work`; the long tasks of the window while it runs and `settle` ms after. */
  const measure = async (name, work, settle = 1500) => {
    await page.evaluate(() => { window.__tasks.splice(0) })
    if (PROFILE) await cdp.send('Profiler.start')
    const started = Date.now()
    await work()
    await sleep(settle)
    const tasks = await page.evaluate(() => window.__tasks.splice(0))
    if (PROFILE) {
      const captured = (await cdp.send('Profiler.stop')).profile
      fs.mkdirSync(PROFILE, { recursive: true })
      fs.writeFileSync(path.join(PROFILE, `${name.replace(/\W+/gu, '-')}.cpuprofile`), JSON.stringify(captured))
      result.top[name] = topFunctions(captured)
    }
    return { name, seconds: Math.round((Date.now() - started) / 100) / 10, tasks }
  }
  const check = (label, pass, detail = '') => { console.log(`${pass ? 'PASS' : 'FAIL'}: ${label}${detail ? ` (${detail})` : ''}`); if (!pass) problems.push(`${label} ${detail}`) }
  const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  const arrived = () => fs.existsSync(onDisk(NOTE)) && fs.statSync(onDisk(NOTE)).mtimeMs >= (tabletFiles.get(NOTE)?.mtimeMs ?? 0) - 2000

  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav').first().waitFor({ timeout: 15_000 })
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(user)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').count()) > 0, 'desktop signed in', 90_000)
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await page.keyboard.press('Escape')
  await until(arrived, 'download', 240_000, 500)
  await sleep(4000)

  // ── The model of the board, as plain numbers; the same of the file on disk ──
  const boardStrokes = () => page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map((stroke) => ({ id: stroke.id, color: stroke.color, n: stroke.points.length, p: stroke.points.map((point) => [point.x, point.y, point.pressure, point.t, point.tiltX, point.tiltY]) })))
  const diskStrokes = async () => {
    const { archive } = await store.readFanoteFile(onDisk(NOTE))
    const parsed = famd.parseFamd(Buffer.from(await archive.read('note.famd')).toString('utf8'))
    return (parsed.payload?.ink?.strokes ?? []).map((stroke) => ({ id: stroke.id, color: stroke.color, n: stroke.points.length, p: stroke.points.map((point) => [point.x, point.y, point.pressure ?? 0.5, point.t ?? 0, point.tiltX ?? 0, point.tiltY ?? 0]) }))
  }
  const sameInk = (left, right) => {
    if (left.length !== right.length) return `${left.length} strokes against ${right.length}`
    for (let i = 0; i < left.length; i += 1) {
      if (left[i].id !== right[i].id || left[i].color !== right[i].color || left[i].n !== right[i].n) return `stroke ${i} (${left[i].id}/${right[i].id}) differs`
      for (let k = 0; k < left[i].n; k += 1) for (let c = 0; c < 6; c += 1) if (Math.abs(left[i].p[k][c] - right[i].p[k][c]) > 1e-9) return `stroke ${i} point ${k} field ${c}: ${left[i].p[k][c]} against ${right[i].p[k][c]}`
    }
    return ''
  }
  const wait = (check, what, timeout = 60_000) => until(check, what, timeout, 100)
  /** The window syncs when it is focused: nudge it now and then, a wait must not depend on the next automatic cycle. */
  let lastKick = 0
  const waitSynced = (check, what, timeout = 60_000) => until(async () => { if (Date.now() - lastKick > 5000) { lastKick = Date.now(); await kick() } return check() }, what, timeout, 100)

  // ── Open the note, pen on ──
  const opened = await measure('open', async () => {
    await openFile(page, 'Heft gross', 'Handschrift')
    await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 60_000 })
    await wait(async () => (await page.evaluate(() => window.__beautifyStrokes?.().length ?? 0)) === files.get(NOTE).model.strokes.length, 'the page is on the board', 120_000).catch(() => undefined)
  }, 2500)
  rows.push({ phase: 'open', ...summary(opened.tasks) })
  console.log(JSON.stringify(rows.at(-1)))
  await wait(async () => (await boardStrokes()).length === files.get(NOTE).model.strokes.length, 'the page on the board', 60_000)
  await sleep(6000)
  const opening = await boardStrokes()

  // ── The other device adds strokes, one change after the other ──
  const all = []
  for (let change = 1; change <= CHANGES; change += 1) {
    const model = files.get(NOTE).model
    model.strokes.push(makeStroke('tablet'))
    if (change % 5 === 0) model.strokes.push(makeStroke('tablet'))
    await tabletWrite(NOTE)
    const expected = model.strokes.length
    const done = await measure(`change ${change}`, async () => {
      await tabletSync()
      await kick()
      await waitSynced(async () => (await page.evaluate(() => window.__beautifyStrokes?.().length ?? 0)) === expected, `change ${change} on the board`, 60_000).catch(async (error) => {
        const onBoardNow = await page.evaluate(() => window.__beautifyStrokes?.().length ?? 0)
        const onDiskNow = (await diskStrokes().catch(() => [])).length
        console.log(`vault: ${JSON.stringify(fs.readdirSync(path.join(profile.vault, 'Handschrift')).map((name) => [name, fs.statSync(path.join(profile.vault, 'Handschrift', name)).size]))}; tablet: ${JSON.stringify(tablet.getState()).slice(0, 200)}; site: ${site.output().split('\n').slice(-3).join(' | ').slice(0, 400)}`)
        console.log(`trace: ${JSON.stringify(await page.evaluate(() => window.__inkExternalTrace.slice(-12)))}`)
        console.log(`change ${change} did not arrive: board ${onBoardNow}, disk ${onDiskNow}, expected ${expected}, pen on: ${await page.locator('.lw-drawing-board.is-input-active').count()}, notice: ${await page.locator('.lw-draw-notice').allInnerTexts().catch(() => '')}`)
        throw error
      })
    }, 800)
    all.push(...done.tasks)
    rows.push({ phase: `change ${change}`, ...summary(done.tasks) })
  }
  const total = { phase: `all ${CHANGES} changes`, ...summary(all) }
  rows.push(total)
  console.log(JSON.stringify(total))
  const onBoard = await boardStrokes()
  const model = files.get(NOTE).model
  const handled = await page.evaluate(() => window.__inkExternalTrace.slice())
  console.log(`how the changes were taken: ${JSON.stringify(handled.reduce((counts, event) => ({ ...counts, [event.split(' ').slice(0, 2).join(' ')]: (counts[event.split(' ').slice(0, 2).join(' ')] ?? 0) + 1 }), {}))}`)
  check('every change joined the open board (it was never loaded again)', handled.filter((event) => event.startsWith('added')).length === CHANGES && !handled.some((event) => event.startsWith('refused')), JSON.stringify(handled.filter((event) => !event.startsWith('added')).slice(0, 6)))
  check('the strokes that were there are untouched, point by point', sameInk(onBoard.slice(0, opening.length), opening) === '', sameInk(onBoard.slice(0, opening.length), opening))
  check('the other device\'s strokes are all there, in order', onBoard.slice(opening.length).map((stroke) => stroke.id).join() === model.strokes.slice(opening.length).map((stroke) => stroke.id).join(), `${onBoard.length} strokes`)
  check('no stroke twice', new Set(onBoard.map((stroke) => stroke.id)).size === onBoard.length)
  // What a board loaded from the file shows (the note is closed and opened again) is the same, point by point.
  await openFile(page, 'Andere Notiz', 'Handschrift')
  await sleep(1500)
  await openFile(page, 'Heft gross', 'Handschrift')
  await wait(async () => (await boardStrokes()).length === model.strokes.length, 'the reloaded page', 120_000)
  await sleep(2500)
  const reloaded = await boardStrokes()
  check('the board is what a fresh load of the file shows, point by point', sameInk(onBoard, reloaded) === '', sameInk(onBoard, reloaded))

  // ── A change arrives while a stroke is being drawn ──
  if (!(await page.locator('.lw-drawing-board.is-input-active').count())) { await page.locator('button[aria-label="Stift"]').first().click(); await sleep(800) }
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && type !== 'mouseReleased' ? 'left' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4, tangentialPressure: 0, tiltX: 0, tiltY: 0 })
  // The sheet is taller than the window: draw inside what is on screen.
  const startX = box.x + box.width / 2 - 100
  const startY = 520
  await page.evaluate(() => { window.__inkDropTrace = [] })
  await pen('mousePressed', startX, startY)
  console.log(`pen down at ${Math.round(startX)},${Math.round(startY)} on ${await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return `${el?.tagName}.${el?.className}`.slice(0, 120) }, [startX, startY])}; drop trace: ${JSON.stringify(await page.evaluate(() => window.__inkDropTrace))}`)
  for (let i = 1; i <= 12; i += 1) { await pen('mouseMoved', startX + i * 9, startY + Math.sin(i / 2) * 12); await sleep(16) }
  model.strokes.push(makeStroke('tablet'))
  await tabletWrite(NOTE)
  await tabletSync()
  await kick()
  // The file with the other device's stroke is on disk while the pen is still down.
  // The pen keeps moving (a pen held still ends its stroke after a while) until the file is on disk.
  let wobble = 0
  const mover = (async () => { for (; wobble >= 0; wobble += 1) { await pen('mouseMoved', startX + 12 * 9 + (wobble % 8), startY + 12 + (wobble % 5)); await sleep(80) } })()
  await waitSynced(async () => (await diskStrokes().catch(() => [])).length >= onBoard.length + 1, 'the other device\'s stroke on disk', 25_000).catch(() => console.log('the file did not reach the disk while the pen was down (sync waits for unsaved ink)'))
  await sleep(1500)
  const midStroke = (await page.evaluate(() => window.__beautifyStrokes?.().length ?? 0))
  const waitedFor = await page.evaluate(() => window.__inkExternalTrace.slice(-3))
  check('the board says it waits for the stroke', waitedFor.some((event) => event.startsWith('waits') && event.includes('stroke')), JSON.stringify(waitedFor))
  check('the stroke being drawn is untouched while the change waits', midStroke === onBoard.length, `${midStroke} against ${onBoard.length}`)
  wobble = -1
  await mover
  for (let i = 13; i <= 20; i += 1) { await pen('mouseMoved', startX + i * 9, startY + Math.sin(i / 2) * 12); await sleep(16) }
  await pen('mouseReleased', startX + 20 * 9, startY)
  await wait(async () => (await page.evaluate(() => window.__beautifyStrokes?.().length ?? 0)) >= onBoard.length + 2, 'my stroke and the tablet\'s stroke', 60_000).catch(() => undefined)
  await sleep(3000)
  console.log(`after the pen: board ${(await boardStrokes()).length} strokes (was ${onBoard.length}), disk ${(await diskStrokes()).length}, pen on: ${await page.locator('.lw-drawing-board.is-input-active').count()}, box ${JSON.stringify(box)}`)
  const afterPen = await boardStrokes()
  console.log(`last strokes on the board: ${afterPen.slice(-4).map((stroke) => stroke.id).join(', ')}; trace: ${JSON.stringify(await page.evaluate(() => window.__inkExternalTrace.slice(-4)))}`)
  const tabletIds = model.strokes.map((stroke) => stroke.id)
  check('my stroke and the other device\'s are both on the board, once', afterPen.length === onBoard.length + 2 && tabletIds.every((id) => afterPen.filter((stroke) => stroke.id === id).length === 1), `${afterPen.length} strokes`)
  // Undo takes back my stroke only.
  await page.keyboard.press('Control+z')
  await sleep(800)
  const afterUndo = await boardStrokes()
  check('undo takes back my stroke and nothing of the other device', afterUndo.length === afterPen.length - 1 && tabletIds.every((id) => afterUndo.some((stroke) => stroke.id === id)), `${afterUndo.length} strokes`)
  await page.keyboard.press('Control+y')
  await sleep(500)

  // ── A stroke removed by the other device: the board is loaded again, with the same result as a reload ──
  await sleep(5000)
  const known = (await boardStrokes()).map((stroke) => stroke.id)
  const victim = model.strokes[10].id
  model.strokes.splice(10, 1)
  await tabletWrite(NOTE)
  await tabletSync()
  await kick()
  await waitSynced(async () => !(await page.evaluate((id) => (window.__beautifyStrokes?.() ?? []).some((stroke) => stroke.id === id), victim)), 'the removed stroke is gone', 90_000).catch(() => undefined)
  const afterRemoval = await boardStrokes()
  check('a removed stroke is gone, the rest is there', !afterRemoval.some((stroke) => stroke.id === victim) && known.filter((id) => id !== victim).every((id) => afterRemoval.some((stroke) => stroke.id === id)), `${afterRemoval.length} strokes`)
  if (PROFILE) fs.writeFileSync(path.join(PROFILE, 'summary.json'), JSON.stringify(result.top, null, 1))
} finally {
  await stop(app, browser)
  await front.stop()
  await site.stop()
  profile.dispose()
  await vite.close()
}
console.table(rows.filter((row) => !/^change \d+$/u.test(row.phase)))
if (process.env.OPEN_INK_OUT) fs.writeFileSync(process.env.OPEN_INK_OUT, JSON.stringify(result, null, 1))
assert.deepEqual(problems, [], 'the ink stays whole')
if (!baseline) {
  for (const row of rows) assert.ok(row.longest <= MAX_TASK_MS, `${row.phase}: the window was blocked for ${row.longest} ms (limit ${MAX_TASK_MS} ms)`)
  console.log('open ink reload: ok')
}
process.exit(0)

function summary(tasks) {
  return { tasks: tasks.length, over100: tasks.filter((ms) => ms >= 100).length, p95: percentile(tasks, 0.95), longest: Math.max(0, ...tasks), blocked: tasks.reduce((sum, ms) => sum + ms, 0) }
}
