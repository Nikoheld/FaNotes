// Lassoed ink is painted or moved here while another device changes the same note, with sync on: afterwards both devices
// hold the same page, every stroke once, none lost.
//   colour-add   painted here (colour of the bar), the other device added a stroke
//   move-add     dragged here, the other device added a stroke
//   move-erase   dragged here, the other device erased a stroke that was not selected
//   both-add     the other device's version is already waiting (it comes in once the note is left), then painted and dragged here
//   undo-add     dragged here, the other device added a stroke, one Ctrl+Z here: the ink is back in its place, the new stroke is there
//   grown-add    the page also grew here for the first time: moved ink on another page size is not united, both versions are kept
// Real Electron under Xvfb, local site server, a second sync client as the other device; made-up account and vault.
// For three of them the app is cut off from the server, so both changes start from the same page and are united.
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).   LASSO_SYNC_CASES=colour-add,... for some.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`lasso-two-devices-electron: skipped (${skip})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('lasso-two-devices-electron: skipped (no playwright-core)'); process.exit(77) }

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()

const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-11-01T08:00:00.000Z'
const CASES = ['colour-add', 'move-add', 'move-erase', 'both-add', 'undo-add', 'grown-add'].filter((name) => !process.env.LASSO_SYNC_CASES || process.env.LASSO_SYNC_CASES.split(',').includes(name))
/** A stroke is known by the rhythm of its samples, which neither a move, a colour nor another device changes. */
const bar = (color, x, y, beat) => ({ color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: x + k * 0.008, y, t: k * beat, pressure: 0.5 })) })
const NAMES = { 5: 'A', 6: 'B', 7: 'C', 8: 'D', 9: 'T' }
const nameOf = (stroke) => (stroke.points.length === 20 && NAMES[Math.round(stroke.points[1].t - stroke.points[0].t)]) || 'E'
const fresh = () => [bar('#ff00ff', 0.12, 0.08, 5), bar('#ff00ff', 0.12, 0.14, 6), bar('#00aa00', 0.6, 0.08, 7), bar('#00aa00', 0.6, 0.14, 8)]
const FROM_TABLET = bar('#0050c0', 0.6, 0.2, 9)
const note = (name, strokes, at = new Date().toISOString()) => new TextEncoder().encode(serializeFamd(`# ${name}\n\n`, {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: name, paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: at, strokes },
  paperStyle: 'grid', textFields: [],
}))
const read = (bytes) => parseFamd(Buffer.from(bytes).toString('utf8')).payload?.ink

const profile = createProfile('lasso-two-', { syncAutomatic: true, syncDeviceName: 'Laptop', shapeSnapSensitivity: 0 })
const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
const user = `lasso.${Date.now().toString(36)}`
const files = new Map()
const states = new Map()
const secrets = new Map()
const tablet = new SyncEngine(new SyncApi(site.origin))
tablet.attach({
  async vaultId() { return 'vault-tablet' },
  async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
  async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
  async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
  async remove(file) { files.delete(file) },
  async readState(id) { return states.get(id) ?? null },
  async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
  async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
  async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
}, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
await tablet.start()
await tablet.createAccount({ username: user, password: PASSWORD })
tablet.vaultSyncChanged()
const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); if (state.status !== 'idle') throw new Error(`tablet: ${state.error}`) }
for (const name of CASES) files.set(`${name}.famd`, { bytes: note(name, fresh()), mtimeMs: Date.now() })
files.set('Andere.md', { bytes: new TextEncoder().encode('# Andere\n'), mtimeMs: Date.now() })
await tabletSync()

const app = launch(profile, front.args)
let browser = null
try {
  const connected = await connect(app, '.file-tree')
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => { window.__beautifyTest = true })
  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(user)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').count()) > 0, 'signed in', 90_000)
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await page.keyboard.press('Escape')
  const onDisk = (name) => path.join(profile.vault, `${name}.famd`)
  await until(() => CASES.every((name) => fs.existsSync(onDisk(name))), 'the notes are here', 120_000)
  await sleep(1500)

  const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  const inFile = (name) => read(fs.readFileSync(onDisk(name)))
  const onTablet = (name) => read(files.get(`${name}.famd`).bytes)
  const letters = (strokes) => strokes.map(nameOf).sort().join('')
  const board = () => page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map(({ color, points }) => ({ color, points: points.map(({ x, y, t }) => ({ x, y, t })) })))
  const place = (ink, letter) => { const stroke = ink.strokes.find((entry) => nameOf(entry) === letter); return { x: stroke.points[0].x * ink.sourceWidth, y: stroke.points[0].y * ink.sourceHeight, color: stroke.color } }
  const pen = async (points) => {
    const sheet = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top } })
    // Of the page as it was made, 900 x 1273; the sheet on the screen has grown since.
    const on = points.map(([x, y]) => ({ x: sheet.x + x * 900, y: sheet.y + y * 1273 }))
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...on[0], pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...on[0], buttons: 1, clickCount: 1, ...base })
    for (let i = 1; i < on.length; i += 1) for (let k = 1; k <= 8; k += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: on[i - 1].x + (on[i].x - on[i - 1].x) * k / 8, y: on[i - 1].y + (on[i].y - on[i - 1].y) * k / 8, buttons: 1, ...base }); await sleep(12) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...on.at(-1), buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const lasso = async () => {
    await page.locator('button[data-ink-tool="lasso"]').click()
    await sleep(200)
    await pen([[0.08, 0.05], [0.35, 0.05], [0.35, 0.17], [0.08, 0.17], [0.08, 0.05]])
    if (await page.locator('.lw-selection-actions').count() !== 1) throw new Error('the lasso holds nothing')
  }
  const paint = async () => { await page.locator('.lw-draw-toolbar .lw-colors button').nth(3).click(); await sleep(300) }
  const drag = () => pen([[0.17, 0.11], [0.27, 0.21]])
  /** The other device changes the strokes of its copy, on the page as it is there, and sends it. */
  const change = async (name, edit) => {
    const text = Buffer.from(files.get(`${name}.famd`).bytes).toString('utf8')
    const { payload } = parseFamd(text)
    const at = new Date().toISOString()
    const next = serializeFamd(text.slice(0, text.indexOf('<!-- fanotes-famd')), { ...payload, updatedAt: at, ink: { ...payload.ink, updatedAt: at, strokes: edit(payload.ink.strokes) } })
    files.set(`${name}.famd`, { bytes: new TextEncoder().encode(next), mtimeMs: Date.now() })
    await tabletSync()
  }
  const ADD = (strokes) => [...strokes, FROM_TABLET]
  const REMOTE = { 'move-erase': (strokes) => strokes.filter((stroke) => nameOf(stroke) !== 'C') }

  const enter = async (name, strokes) => {
    await openFile(page, name)
    await page.waitForFunction((count) => (window.__beautifyStrokes?.() ?? []).length === count, strokes, { timeout: 60_000 })
    await sleep(800)
    await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 20_000 })
    await sleep(600)
    await page.evaluate(() => { const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed'); const box = canvas.getBoundingClientRect(); canvas.closest('.paper-view').scrollTop += box.top + 200 - 450 })
    await sleep(300)
  }
  const leave = async () => { await openFile(page, 'Andere'); await sleep(800) }
  /** Both devices, until they hold the same strokes. */
  const settled = async (name, wanted) => {
    let state = ''
    await until(async () => {
      await kick(); await sleep(1000); await tabletSync()
      state = `${letters(inFile(name).strokes)} ${letters(onTablet(name).strokes)}`
      return state === `${wanted} ${wanted}`
    }, 'both the same', 60_000, 500).catch(() => undefined)
    // And they stay the same.
    await sleep(2000); await kick(); await sleep(1500); await tabletSync()
    return state
  }

  for (const name of CASES) {
    const remote = REMOTE[name] ?? ADD
    const grown = name === 'grown-add'
    const apart = name !== 'both-add' && name !== 'undo-add'
    if (!grown) {
      // One stroke of this device first: the note then has the page size of this window on both devices.
      await enter(name, 4)
      await page.locator('button[aria-label="Schreiben"]').first().click()
      await pen([[0.6, 0.27], [0.68, 0.29], [0.76, 0.26]])
      await leave()
      await settled(name, 'ABCDE')
    }
    await enter(name, grown ? 4 : 5)
    const start = inFile(name)
    const counts = [letters(start.strokes)]
    if (apart) { front.setOnline(false); await sleep(300) }
    await lasso()
    if (name === 'both-add') { await change(name, remote); await kick(); await sleep(2500) }
    if (name === 'colour-add' || name === 'both-add') await paint()
    if (name !== 'colour-add') await drag()
    counts.push(letters(await board()))
    if (process.env.QOL_SHOTS) await page.screenshot({ path: path.join(process.env.QOL_SHOTS, `two-${name}.png`) })
    if (name !== 'both-add') {
      await until(() => { const now = place(inFile(name), 'A'); const was = place(start, 'A'); return now.color !== was.color || Math.abs(now.x - was.x) > 20 }, `${name}: my change is in the file`, 40_000)
      await change(name, remote)
    }
    if (name === 'undo-add') { await kick(); await sleep(2500); await page.keyboard.press('Control+z'); await sleep(400) }
    if (apart) { front.setOnline(true); await page.evaluate(() => { window.dispatchEvent(new Event('online')) }) }
    await leave()
    const wanted = name === 'move-erase' ? 'ABDE' : grown ? 'ABCDT' : 'ABCDET'
    const state = await settled(name, wanted)
    const copies = [...new Set([...fs.readdirSync(profile.vault), ...files.keys()])].filter((entry) => entry.includes(name) && entry.endsWith('.famd') && entry !== `${name}.famd`)
    if (grown) {
      const kept = copies.length === 1 ? read(fs.readFileSync(path.join(profile.vault, copies[0]))) : null
      const [was, moved] = [place(start, 'A'), kept && place(kept, 'A')]
      ok(`${name}: the other device's version is the note, the moved ink is whole in one copy`, letters(inFile(name).strokes) === wanted && kept !== null && letters(kept.strokes) === 'ABCD' && moved.x - was.x > 80, `note ${letters(inFile(name).strokes)}, copies ${copies.join() || 'none'}: ${kept ? letters(kept.strokes) : ''}`)
      continue
    }
    ok(`${name}: no conflict copy`, copies.length === 0, copies.join())
    await openFile(page, name)
    await page.waitForFunction((count) => (window.__beautifyStrokes?.() ?? []).length === count, wanted.length, { timeout: 15_000 }).catch(() => undefined)
    await sleep(800)
    const [mine, theirs, shown] = [inFile(name), onTablet(name), await board()]
    ok(`${name}: every stroke once in the note opened again, in the file and on the other device`, [shown, mine.strokes, theirs.strokes].every((list) => letters(list) === wanted), `before ${counts[0]}, after the change here ${counts[1]}, in the end ${letters(shown)} / ${letters(mine.strokes)} / ${letters(theirs.strokes)}, wanted ${wanted}; ${state}`)
    const [was, now, there] = [place(start, 'A'), place(mine, 'A'), place(theirs, 'A')]
    const [painted, moved] = [name === 'colour-add' || name === 'both-add', name === 'move-add' || name === 'move-erase' || name === 'both-add']
    ok(`${name}: the selected ink is ${[painted && 'painted', moved && 'moved'].filter(Boolean).join(' and ') || 'back in its place'}, on both devices`, [now, there].every((at) => (at.color !== was.color) === painted && (moved ? Math.abs(at.x - was.x - 90) < 8 && at.y - was.y > 80 : Math.abs(at.x - was.x) < 1 && Math.abs(at.y - was.y) < 1)), JSON.stringify([was, now, there]))
    ok(`${name}: the ink that was not selected stays`, ['D', 'E', ...(wanted.includes('C') ? ['C'] : [])].every((letter) => [mine, theirs].every((ink) => { const [a, b] = [place(start, letter), place(ink, letter)]; return a.color === b.color && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 })))
    await leave()
  }
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  await front.stop()
  await site.stop()
  profile.dispose()
  await vite.close()
}
console.log(failed() ? `lasso-two-devices-electron: ${failed()} failed` : 'lasso-two-devices-electron: ok')
process.exit(failed() ? 1 : 0)
