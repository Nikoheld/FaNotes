// The production 409 storm in the real desktop app: a note is open in pen mode on this computer (its .famd is
// "busy" for the sync engine) while another device of the same account draws on it. A cycle runs after every stroke;
// the old engine sent the same upload from the same stale base on every one of them and got 409 each time.
//
// Runs Electron under Xvfb (playwright-core over CDP, temp profile, synthetic vault) against fanotes-site/server.mjs
// on a spare local port with temp data; the second device is the same engine (src/lib/sync/engine.ts) in this
// process. The production server is never contacted. The refused uploads are counted from the local server's own
// request log (the same journal lines as in production, with the anonymised file key).
//   STORM_SECONDS=90  how long the note stays open
//   STORM_BASELINE=1  only report the counts (for a run against an older build), do not assert.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !xvfb ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) {
  console.log(`sync storm (desktop): skipped (${skip})`)
  process.exit(0)
}
const baseline = process.env.STORM_BASELINE === '1'
const OPEN_SECONDS = Number(process.env.STORM_SECONDS) || 90
const PASSWORD = 'korrektes pferd batterie'
const USER = `storm.${Date.now().toString(36)}`

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})

const profile = createProfile('sync-storm-', { syncAutomatic: true })
const site = await startSite(profile.temporary)
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const famd = await import('../electron/famd.cjs').then((module) => module.default ?? module)
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')

// ── The other device (a tablet), in this process ──
const tabletFiles = new Map()
const tabletStore = { state: new Map(), secrets: new Map() }
const tablet = new SyncEngine(new SyncApi(site.origin))
tablet.attach({
  async vaultId() { return 'vault-storm-tablet' },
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
// A new account starts with cloud sync off; the tablet turns it on.
tablet.vaultSyncChanged()
await tablet.syncNow('manual')
const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); assert.equal(state.status, 'idle', `tablet: ${state.error}`) }

const famdPath = path.join(profile.vault, 'Heft.famd')
const strokesOf = () => (fs.existsSync(famdPath) ? famd.parseFamd(fs.readFileSync(famdPath, 'utf8')).payload?.ink?.strokes ?? [] : [])
const serverLines = () => site.output().split('\n').filter((line) => line.startsWith('{"time"')).map((line) => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
const refusedUploads = (from = 0) => serverLines().slice(from).filter((line) => line.msg === 'sync' && line.method === 'PUT' && line.route === '/files/:id' && line.status === 409)
fs.writeFileSync(path.join(profile.vault, 'Heft.md'), '# Heft\n\nMitschrift\n')

const app = launch(profile)
let browser = null
const report = {}
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  // Every request of the renderer to the public sync host goes to the local site.
  await page.context().route((url) => url.hostname === 'fanotes.fasrv.ch', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    try {
      const response = await fetch(`${site.origin}${url.pathname}${url.search}`, {
        method: request.method(),
        headers: Object.fromEntries(Object.entries(request.headers()).filter(([name]) => !['host', 'origin', 'referer', 'content-length'].includes(name.toLowerCase()) && !name.startsWith(':'))),
        body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postDataBuffer() ?? undefined,
      })
      const headers = Object.fromEntries(response.headers.entries())
      delete headers['content-encoding']
      delete headers['content-length']
      await route.fulfill({ status: response.status, headers: { ...headers, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }, body: Buffer.from(await response.arrayBuffer()) })
    } catch {
      await route.abort('connectionrefused')
    }
  })
  await dismissNotices(page)

  // Sign in on the desktop (a second device turns cloud sync on).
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
  await until(async () => (await page.locator('.sync-status-card strong').first().innerText().catch(() => '')) === USER, 'desktop signed in', 90_000)
  if ((await page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').getAttribute('aria-checked')) !== 'true') await page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').click()
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click().catch(() => {})
  await page.keyboard.press('Escape')
  await sleep(800)

  // Open the note in pen mode and draw the first stroke: the .famd companion now exists and syncs.
  await openFile(page, 'Heft')
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  await sleep(800)
  let strokeIndex = 0
  const draw = async () => {
    // The board is larger than the window; draw in the visible part of the note, below its text, in one band:
    // drawing further down grows the drawing's frame, which rescales every stroke (then ink is not merged).
    const y = 600 + (strokeIndex % 3) * 6
    const x = 420 + (strokeIndex % 24) * 30
    strokeIndex += 1
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) await page.mouse.move(x + step * 2, y + (step % 2) * 3)
    await page.mouse.up()
  }
  await draw()
  await draw()
  const saved = await until(() => strokesOf().length >= 1, 'first stroke saved', 30_000).then(() => true, () => false)
  if (!saved) {
    if (process.env.STORM_SHOTS) await page.screenshot({ path: path.join(process.env.STORM_SHOTS, 'no-stroke.png') })
    throw new Error(`no stroke saved; vault: ${fs.readdirSync(profile.vault).join(', ')}`)
  }
  // The tablet gets the note with the desktop's ink, and draws on it.
  await until(async () => { await tabletSync(); return tabletFiles.has('Heft.famd') }, 'the note with ink reaches the tablet', 90_000).catch(async (error) => {
    const counts = {}
    for (const line of serverLines()) if (line.msg === 'sync') counts[`${line.method} ${line.route} ${line.status}`] = (counts[`${line.method} ${line.route} ${line.status}`] ?? 0) + 1
    if (process.env.STORM_SHOTS) await page.screenshot({ path: path.join(process.env.STORM_SHOTS, 'no-upload.png') })
    throw new Error(`${error.message}; tablet has ${[...tabletFiles.keys()].join(', ')}; vault ${fs.readdirSync(profile.vault).join(', ')}; server ${JSON.stringify(counts)}`)
  })
  const tabletText = new TextDecoder().decode(tabletFiles.get('Heft.famd').bytes)
  const parsed = famd.parseFamd(tabletText)
  const tabletStroke = { ...(parsed.payload.ink.strokes[0]), points: (parsed.payload.ink.strokes[0].points ?? []).map((point) => ({ ...point, y: (point.y ?? 0) + 0.1 })), color: '#d03030' }
  const tabletInk = { ...parsed.payload.ink, strokes: [...parsed.payload.ink.strokes, tabletStroke] }
  tabletFiles.set('Heft.famd', { bytes: new TextEncoder().encode(famd.serializeFamd(parsed.markdown, { ...parsed.payload, ink: tabletInk, updatedAt: new Date().toISOString() })), mtimeMs: Date.now() })
  await tabletSync()
  if (process.env.STORM_SHOTS) {
    fs.writeFileSync(path.join(process.env.STORM_SHOTS, 'base.famd'), tabletText)
    fs.writeFileSync(path.join(process.env.STORM_SHOTS, 'remote.famd'), tabletFiles.get('Heft.famd').bytes)
  }

  // The desktop keeps drawing with the note open. An ink save does not start a cycle by itself any more (the next one is
  // the 60 s round); the window getting the focus does, so that many cycles meet the open note.
  const mark = serverLines().length
  const started = Date.now()
  while (Date.now() - started < OPEN_SECONDS * 1000) {
    await draw()
    await sleep(2500)
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    await sleep(2500)
  }
  await sleep(4000)
  const refusedWhileOpen = refusedUploads(mark)
  report.refusedWhileOpen = refusedWhileOpen.length
  report.distinctFiles = new Set(refusedWhileOpen.map((line) => line.fileKey)).size
  // The storm's signature: the same file refused again and again from the same base revision.
  report.refusedPerBase = Object.fromEntries([...new Set(refusedWhileOpen.map((line) => `${line.fileKey}@${line.base}`))].map((key) => [key, refusedWhileOpen.filter((line) => `${line.fileKey}@${line.base}` === key).length]))
  report.cyclesWhileOpen = serverLines().slice(mark).filter((line) => line.msg === 'sync' && line.route === '/changes' && line.method === 'GET').length
  report.desktopStrokes = strokeIndex
  report.strokesSavedWhileOpen = strokesOf().length

  // Pen mode off and another note opened: the desktop settles the clash once.
  await page.locator('button[aria-label="Stift"]').first().click().catch(() => {})
  fs.writeFileSync(path.join(profile.vault, 'Andere.md'), '# Andere\n')
  await sleep(1500)
  await openFile(page, 'Andere').catch(() => {})
  const settleMark = serverLines().length
  await sleep(6000)
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click().catch(() => {})
  await sleep(8000)
  await tabletSync()
  report.refusedAfterClose = refusedUploads(settleMark).length
  const vaultFiles = fs.readdirSync(profile.vault)
  if (process.env.STORM_SHOTS) for (const name of vaultFiles) if (name.endsWith('.famd')) fs.copyFileSync(path.join(profile.vault, name), path.join(process.env.STORM_SHOTS, `vault-${name}`))
  report.conflictCopies = vaultFiles.filter((name) => name.includes('(Konflikt')).length
  const finalStrokes = strokesOf()
  report.strokesOnDesktop = finalStrokes.length
  report.tabletStrokeOnDesktop = finalStrokes.some((stroke) => stroke.color === '#d03030')
  const tabletFinal = famd.parseFamd(new TextDecoder().decode(tabletFiles.get('Heft.famd').bytes)).payload?.ink?.strokes ?? []
  report.strokesOnTablet = tabletFinal.length
  console.log(`sync storm (desktop): ${JSON.stringify(report)}`)
  if (!baseline) {
    assert.ok(report.cyclesWhileOpen >= Math.floor(OPEN_SECONDS / 10), `cycles ran while the note was open (got ${report.cyclesWhileOpen})`)
    assert.ok(report.refusedWhileOpen <= 1, `at most one refused upload while the note is open (got ${report.refusedWhileOpen})`)
    assert.ok(report.refusedAfterClose <= 1, `at most one refused upload when it is closed (got ${report.refusedAfterClose})`)
    assert.ok(report.tabletStrokeOnDesktop, 'the tablet stroke reaches the desktop')
    assert.equal(report.strokesOnTablet, report.strokesOnDesktop, 'both devices end with the same strokes')
    assert.equal(report.conflictCopies, 0, 'merged without a conflict copy')
    console.log('sync storm (desktop): ok')
  }
} finally {
  await stop(app, browser)
  await vite.close()
  await site.stop()
  profile.dispose()
}
process.exit(0)
