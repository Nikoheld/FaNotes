// Real app, two devices (Electron under Xvfb, temp profiles, synthetic vault) against fanotes-site run locally:
// ink drawn on device A in its open note (still unpacked, in the working copy) while device B's stroke on the same note
// has already reached the server. A's sync pull must not replace the archive under the unpacked edit: the host packs the
// working copy first (electron/sync.cjs aroundArchiveWrite), the write's compare-and-swap refuses, and the engine merges
// both devices' strokes. Expected: no conflict copy on either device, all three strokes on disk on both, and the open
// note on A shows all three strokes after the reload (read back from the committed canvas).
// Runs nightly (nightly-flows.json; needs Xvfb, a vite build and playwright-core):
//   npx vite build && PLAYWRIGHT_CORE=…/playwright-core/index.js node scripts/check-sync-session-live-electron.mjs
// SYNC_LIVE_SHOTS=<dir> writes screenshots of device A before and after the merge.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { readNoteBytes } from './lib/fanote-fixture.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`sync session live (electron): skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('sync session live (electron): skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const { ok, failed } = createReporter()
const shots = process.env.SYNC_LIVE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const PASSWORD = 'correct horse battery staple'
const ACCOUNT = 'sync.live'
const at = '2026-11-01T00:00:00.000Z'

const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'sync-live-e2e-'))
// The account moves to the .fanote format through the app's own migration (claim, progress, done).
process.env.FANOTES_FANOTE_MIGRATION = '1'
const site = await startSite(base)
const profileA = createProfile('sync-live-a-', { experimentalFanoteFormat: true, syncVaultEnabled: true })
const profileB = createProfile('sync-live-b-', { experimentalFanoteFormat: true, syncVaultEnabled: true })
const apps = []
const browsers = []

// The note both devices start from: one teal stroke at the top of the page.
const line = (color, y) => ({
  color, baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.5 * k / 19, y, t: k * 8, pressure: 0.5 })),
})
fs.writeFileSync(path.join(profileA.vault, 'Skizze.famd'), serializeFamd('# Skizze\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Skizze', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [line('#2a9d8f', 0.12)] },
  paperStyle: 'plain',
  textFields: [],
}))

const syncedBytes = () => {
  let total = 0
  const walk = (directory) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) { const full = path.join(directory, entry.name); if (entry.isDirectory()) walk(full); else total += fs.statSync(full).size } }
  walk(path.join(site.data, 'sync'))
  return total
}
const signIn = async (page, mode) => {
  await page.locator('.sync-mode-switch button', { hasText: mode === 'register' ? 'Konto erstellen' : 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(ACCOUNT)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  if (mode === 'register') await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
}
const openSettings = async (page) => {
  if (!(await page.locator('.settings-nav').count())) {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  }
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(400)
}
const enableVaultSync = async (page) => {
  await openSettings(page)
  const toggle = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await toggle.waitFor({ timeout: 15_000 })
  if ((await toggle.getAttribute('aria-checked')) !== 'true') { await toggle.click(); await sleep(800) }
}
const closeSettings = async (page) => { await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => undefined); await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined); await sleep(300) }
const syncNow = async (page) => {
  await openSettings(page)
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click()
  await sleep(2500)
  await closeSettings(page)
}
const strokesOnDisk = async (profile) => {
  const bytes = await readNoteBytes(profile.vault, 'Skizze.famd')
  return bytes ? (parseFamd(bytes.toString('utf8')).payload?.ink?.strokes ?? []) : []
}
const listVault = (profile) => fs.readdirSync(profile.vault).filter((name) => !name.startsWith('.'))
const drawOn = async (page, yFraction) => {
  const cdp = await page.context().newCDPSession(page)
  const box = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const points = Array.from({ length: 24 }, (_, k) => ({ x: box.x + box.w * (0.1 + 0.5 * k / 23), y: box.y + box.h * yFraction }))
  const common = { button: 'left', pointerType: 'pen', force: 0.5 }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...common })
  for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...common }); await sleep(16) }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...common })
  await sleep(500)
}
const openNote = async (page) => {
  await page.locator('.file-tree__row', { hasText: 'Skizze' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
}
// Rows of the committed canvas that hold ink: the three strokes sit in separate bands (about 12%, 40% and 65% down).
const inkBands = (page) => page.evaluate(() => {
  const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
  const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data
  const rows = []
  for (let y = 0; y < canvas.height; y += 1) {
    let n = 0
    for (let x = 0; x < canvas.width; x += 1) if (data[(y * canvas.width + x) * 4 + 3] > 200) n += 1
    rows.push(n)
  }
  const bands = [[0.08, 0.17], [0.35, 0.45], [0.6, 0.7]].map(([from, to]) => rows.slice(Math.floor(from * canvas.height), Math.ceil(to * canvas.height)).reduce((sum, n) => sum + n, 0))
  return bands
})
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }

try {
  // ---- Device A registers and uploads the note --------------------------------------------------------------
  const appA = launch(profileA)
  apps.push(appA)
  const a = await connect(appA)
  browsers.push(a.browser)
  await routeSyncTo(a.page, site)
  await dismissNotices(a.page)
  await openSettings(a.page)
  await signIn(a.page, 'register')
  ok('device A is signed in', await until(async () => (await a.page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)) === ACCOUNT, 'account', 90_000).then(() => true, () => false))
  ok('the app converted the note to an archive', await until(() => fs.existsSync(path.join(profileA.vault, 'Skizze.fanote')), 'A converted', 120_000).then(() => true, () => false), listVault(profileA).join(','))
  await enableVaultSync(a.page)
  await syncNow(a.page)
  ok('the note reached the server', await until(() => syncedBytes() > 1000, 'upload', 60_000).then(() => true, () => false))

  // ---- Device B signs in and receives it ---------------------------------------------------------------------
  const appB = launch(profileB)
  apps.push(appB)
  const b = await connect(appB)
  browsers.push(b.browser)
  await routeSyncTo(b.page, site)
  await dismissNotices(b.page)
  await openSettings(b.page)
  await signIn(b.page, 'login')
  await until(async () => (await b.page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)) === ACCOUNT, 'account B', 90_000)
  await enableVaultSync(b.page)
  let received = false
  for (let attempt = 0; attempt < 4 && !received; attempt += 1) {
    await syncNow(a.page)
    await sleep(5000)
    await syncNow(b.page)
    received = await until(() => fs.readdirSync(profileB.vault).some((name) => name === 'Skizze.fanote'), 'B has the note', 15_000).then(() => true, () => false)
  }
  if (!received) { await openSettings(a.page); console.log('DEBUG A sync status:', (await a.page.locator('#settings-sync-status').innerText().catch(() => 'n/a')).replace(/\s+/g, ' ').slice(0, 1500)) }
  ok('device B received the note', received, listVault(profileB).join(',') + ' | A: ' + listVault(profileA).join(','))
  await closeSettings(b.page)

  // ---- B draws a second stroke and uploads it ----------------------------------------------------------------
  await openNote(b.page)
  await drawOn(b.page, 0.65)
  await sleep(13_000)
  const beforeB = syncedBytes()
  await syncNow(b.page)
  ok('B\'s stroke reached the server', await until(() => syncedBytes() !== beforeB, 'B upload', 60_000).then(() => true, () => false))
  ok('B has two strokes on disk', (await strokesOnDisk(profileB)).length === 2, String((await strokesOnDisk(profileB)).length))

  // ---- A draws (unpacked working copy) and pulls B's revision right away ---------------------------------------
  await openNote(a.page)
  await drawOn(a.page, 0.4)
  await shot(a.page, 'a-before-sync')
  await syncNow(a.page)
  const settled = await until(async () => (await strokesOnDisk(profileA)).length === 3, 'A merged on disk', 45_000).then(() => true, () => false)
  ok('A holds all three strokes on disk after the pull', settled, String((await strokesOnDisk(profileA)).length))
  ok('A has no conflict copy', listVault(profileA).length === 2 && !listVault(profileA).some((name) => /konflikt|conflict/iu.test(name)), listVault(profileA).join(','))
  await openNote(a.page).catch(() => undefined)
  const bands = await until(async () => (await inkBands(a.page)).every((n) => n > 40), 'A canvas shows three strokes', 30_000).then(() => true, () => false)
  ok('A\'s open note shows all three strokes after the reload', bands, JSON.stringify(await inkBands(a.page)))
  await shot(a.page, 'a-after-merge')

  // ---- B pulls the merge: the same three strokes, still one file ------------------------------------------------
  await sleep(13_000)
  await syncNow(a.page)
  await syncNow(b.page)
  ok('B converges on the same three strokes', await until(async () => (await strokesOnDisk(profileB)).length === 3, 'B merged', 60_000).then(() => true, () => false), String((await strokesOnDisk(profileB)).length))
  ok('B has no conflict copy', listVault(profileB).length === 2 && !listVault(profileB).some((name) => /konflikt|conflict/iu.test(name)), listVault(profileB).join(','))
} catch (error) {
  ok('the run finished without an exception', false, error instanceof Error ? error.stack : String(error))
} finally {
  for (const [index, app] of apps.entries()) await stop(app, browsers[index]).catch(() => undefined)
  await site.stop().catch(() => undefined)
  for (const profile of [profileA, profileB]) profile.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
if (failed()) { console.log(`sync session live (electron): ${failed()} check(s) failed`); process.exit(1) }
console.log('sync session live (electron): ok')
