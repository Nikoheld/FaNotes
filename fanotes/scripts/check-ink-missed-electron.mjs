// A stroke of another device that is in the file but not on the open page, and then the page is saved: the stroke stays in the note, on
// both devices, and no conflict copy is made. Before it, a stroke of ours was saved (the page is then one this app wrote).
//   undo   our own stroke is undone      erase  it is rubbed out      draw  another one is drawn
//   quit   another one is drawn and the app is closed at once, then started again
// And a page that grows here, while the other device still writes on the smaller one it has: a copy may be made, but the note and
// the copies together have every stroke, on both devices.
//   grown      our stroke is saved and sent, the other device had not seen it when it wrote
//   growheld   the other device sent its stroke before ours was sent: with the pen on, both wait, and they meet when the pen is put away
//   growing    its stroke is in the file and missed by the page, and our save is the one that makes the page grow
// What was undone or rubbed out does not come back. Real Electron under Xvfb, temp profile, signed in to fanotes-site/server.mjs on a
// local port; the other device is the sync engine in this process, and it keeps the page box as a real one does.
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).   MISSED_ONLY=undo,quit  only these
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`ink missed electron: skipped (${skip})`); process.exit(77) }
const { ok, failed, count } = createReporter()
const only = new Set((process.env.MISSED_ONLY || '').split(',').filter(Boolean))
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

const packed = async (kind, title, entries, at = new Date().toISOString()) => {
  const listed = Object.fromEntries(Object.entries(entries).map(([name, bytes]) => [name, { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength }]))
  const source = await store.core.fanoteContentHash(listed)
  return new Uint8Array((await store.core.writeFanote({ kind, title, created: AT, modified: at, generator: GENERATOR, entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source } })).bytes)
}
const enc = (text) => new TextEncoder().encode(text)
const line = (id, y, color) => ({ id, color, baseWidth: 5, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 30 }, (_, k) => ({ x: 0.1 + 0.02 * k, y: y + 0.002 * Math.sin(k / 3), t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) })
const FLOWS = [['undo', 'Heft U'], ['erase', 'Heft R'], ['draw', 'Heft D'], ['grown', 'Heft G'], ['growheld', 'Heft H'], ['growing', 'Heft W'], ['quit', 'Heft Q']].filter(([flow]) => !only.size || only.has(flow))
const fileOf = (name) => `Handschrift/${name}.fanote`
const profile = createProfile('ink-missed-', { syncAutomatic: true, experimentalFanoteFormat: true, shapeSnapSensitivity: 0, syncDeviceName: 'Laptop' })
const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
const user = `inkmissed.${Date.now().toString(36)}`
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
const scratch = path.join(profile.temporary, 'read.fanote')
/** The page in an archive: its entries and the parsed `.famd`. */
const pageOf = async (file) => {
  const { archive } = await store.readFanoteFile(file)
  const entries = Object.fromEntries(await archive.readAll())
  delete entries['preview.pdf']
  return { entries, famd: famd.parseFamd(Buffer.from(entries['note.famd']).toString('utf8')) }
}
const tabletPage = async (name) => { fs.writeFileSync(scratch, tabletFiles.get(fileOf(name)).bytes); return pageOf(scratch) }
/** Strokes by name: those of the two devices have an id, one drawn in the app is known by the time of its last point. */
const named = (strokes) => strokes.map((stroke) => (/^(?:basis|tablet)-/u.test(stroke.id ?? '') ? stroke.id : `own-${Math.round(stroke.points.at(-1).t)}-${stroke.points.length}`)).sort()
const idsOf = async (page) => named((await page).famd.payload?.ink?.strokes ?? [])
for (const [flow, name] of FLOWS) {
  const text = `# ${name}\n\nZeile eins`
  const bytes = enc(famd.serializeFamd(text, { schema: 'fanotes-famd-v1', updatedAt: AT, ink: { schemaVersion: 1, title: name, paperStyle: 'lines', sourceWidth: 900, sourceHeight: flow.startsWith('grow') ? 420 : 1273, createdAt: AT, updatedAt: AT, strokes: Array.from({ length: 12 }, (_, k) => line(`basis-${k}`, 0.55 + k * 0.03, '#1d3557')) }, worksheets: [], paperStyle: 'lines' }, 'v2'))
  tabletFiles.set(fileOf(name), { bytes: await packed('famd', name, { 'note.famd': bytes }), mtimeMs: Date.now() })
}
tabletFiles.set('Handschrift/Andere Notiz.fanote', { bytes: await packed('markdown', 'Andere Notiz', { 'note.md': enc('# Andere Notiz\n\nNur Text') }), mtimeMs: Date.now() })
await tabletSync()
/** The other device writes one stroke more into the page it has, and sends it. */
const tabletDraws = async (name, id, y, before = null) => {
  const { entries, famd: page } = before ?? await tabletPage(name)
  const now = new Date().toISOString()
  const next = famd.serializeFamd(page.markdown, { ...page.payload, updatedAt: now, ink: { ...page.payload.ink, updatedAt: now, strokes: [...page.payload.ink.strokes, line(id, y, '#16a34a')] } }, 'v2')
  tabletFiles.set(fileOf(name), { bytes: await packed('famd', name, { ...entries, 'note.famd': enc(next) }), mtimeMs: Date.now() })
  await tabletSync()
}

const onDisk = (file) => path.join(profile.vault, file)
const inspectPort = 21_000 + Math.floor(Math.random() * 90)
let app = launch(profile, [...front.args, `--inspect=${inspectPort}`])
let browser = null
/** The page of `note` arrives and the window misses it: its text cannot be read once, its handwriting not until `misses(null)`. */
const inMain = async (expression) => {
  const targets = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  const socket = new WebSocket(targets[0].webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const answer = await new Promise((resolve) => { socket.onmessage = (message) => resolve(JSON.parse(message.data)); socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })) })
  socket.close()
  if (answer.result?.exceptionDetails) throw new Error(JSON.stringify(answer.result.exceptionDetails).slice(0, 300))
  return answer.result?.result?.value
}
const misses = (note) => inMain(`(() => {
  const handlers = process.mainModule.require('electron').ipcMain._invokeHandlers
  globalThis.missed = ${JSON.stringify(note)}
  globalThis.textsMissed = 0
  if (globalThis.missPlanted) return true
  globalThis.missPlanted = true
  for (const channel of ['fanotes:read-file', 'fanotes:read-famd-ink', 'fanotes:read-note-companion']) {
    const plain = handlers.get(channel)
    handlers.set(channel, async (event, ...args) => {
      if (globalThis.missed && String(args[0]).includes(globalThis.missed + '.') && (channel !== 'fanotes:read-file' || globalThis.textsMissed++ === 0)) throw new Error('EBUSY: resource busy or locked')
      return plain(event, ...args)
    })
  }
  return true
})()`)
setTimeout(async () => { console.error('ink missed electron: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 520_000).unref()
let broken = null
try {
  let page = null
  const attach = async () => {
    const connected = await connect(app)
    browser = connected.browser
    page = connected.page
    await dismissNotices(page)
    await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
  }
  await attach()
  const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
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
  await until(() => FLOWS.every(([, name]) => fs.existsSync(onDisk(fileOf(name)))), 'the notes are here', 120_000, 500)
  await sleep(4000)

  const board = async () => named(await page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map((stroke) => ({ id: stroke.id, points: { length: stroke.points.length, last: stroke.points.at(-1).t } }))).then((list) => list.map((stroke) => ({ id: stroke.id, points: Object.assign([], { length: stroke.points.length, [stroke.points.length - 1]: { t: stroke.points.last } }) }))))
  const disk = (name) => idsOf(pageOf(onDisk(fileOf(name)))).catch(() => [])
  const synced = async (check, what, timeout = 45_000) => { let last = 0; return until(async () => { if (Date.now() - last > 4000) { last = Date.now(); await kick() } return check() }, what, timeout, 200) }
  const copiesOf = (note) => fs.readdirSync(onDisk('Handschrift')).filter((name) => name.startsWith(note) && name.includes('Konflikt'))
  const penOn = async () => {
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector('.lw-drawing-board.is-input-active')
    await sleep(800)
  }
  const place = async (row) => { const view = await page.locator('.unified-note-view').first().boundingBox(); return [view.x + 200, view.y + 190 + row * 50] }
  const drag = async (points) => { await page.mouse.move(...points[0]); await page.mouse.down(); for (const point of points.slice(1)) { await page.mouse.move(...point); await sleep(12) } await page.mouse.up() }
  const draw = async (row) => { await page.locator('button[data-ink-tool="write"]').first().click(); const [x, y] = await place(row); await drag(Array.from({ length: 14 }, (_, k) => [x + k * 12, y + (k % 3) * 4])) }

  for (const [flow, name] of FLOWS) {
    const copies = () => copiesOf(name)
    try {
      await openFile(page, name, 'Handschrift')
      await until(async () => (await board()).length === 12, `${flow}: the page on the board`, 60_000)
      await sleep(1500)
      await tabletDraws(name, 'tablet-1', 0.93)
      await synced(async () => (await board()).includes('tablet-1'), `${flow}: the first stroke of the other device`)
      if (flow.startsWith('grow')) {
        const height = async () => (await pageOf(onDisk(fileOf(name)))).famd.payload.ink.sourceHeight
        const small = await height()
        const before = await tabletPage(name)
        if (flow === 'growing') {
          await misses(name)
          await tabletDraws(name, 'tablet-2', 0.96, before)
          await synced(async () => (await disk(name)).includes('tablet-2'), 'growing: the second stroke in the file')
          await sleep(2000)
        }
        await penOn()
        if (flow === 'growheld') await tabletDraws(name, 'tablet-2', 0.96, before)
        await draw(0)
        await until(async () => (await disk(name)).some((id) => id.startsWith('own-')), `${flow}: our stroke is saved`, 20_000)
        const tall = await height()
        ok(`${flow}: (our save made the page grow)`, tall > small + 1, `${small}, then ${tall}`)
        const own = (await disk(name)).find((id) => id.startsWith('own-'))
        if (flow === 'grown') await tabletDraws(name, 'tablet-2', 0.96, before)
        if (flow === 'growing') await misses(null)
        if (flow === 'growheld') {
          for (let look = 0; look < 3; look += 1) { await kick(); await sleep(2000) }
          ok('growheld: (with the pen on, the stroke of the other device waits)', !(await disk(name)).includes('tablet-2') && !copies().length)
        }
        // While the pen is on, the sync leaves the file of the open page alone. Whether ours was sent before the other device wrote is
        // a matter of a second, so the pen is put away in every one of these flows.
        if (flow !== 'growing') await page.locator('button[aria-label="Tastatur"]').first().click()
        const wanted = ['tablet-1', 'tablet-2', own, ...Array.from({ length: 12 }, (_, k) => `basis-${k}`)]
        const here = async () => new Set((await Promise.all(fs.readdirSync(onDisk('Handschrift')).filter((file) => file.startsWith(name) && file.endsWith('.fanote')).map((file) => idsOf(pageOf(onDisk(`Handschrift/${file}`)))))).flat())
        const there = async () => { const all = new Set(); for (const file of [...tabletFiles.keys()].filter((one) => one.startsWith(`Handschrift/${name}`))) for (const id of await idsOf(tabletPage(path.basename(file, '.fanote')))) all.add(id); return all }
        const whole = (ids) => wanted.every((id) => ids.has(id))
        const [mine, theirs] = [await synced(async () => { await tabletSync(); return whole(await here()) }, 'here', 40_000).then(() => true, () => false), await synced(async () => { await tabletSync(); return whole(await there()) }, 'there', 40_000).then(() => true, () => false)]
        const lacks = (ids) => wanted.filter((id) => !ids.has(id))
        ok(`${flow}: the note and its copies have every stroke, here and on the other device`, mine && theirs, `lacks here ${lacks(await here())}, there ${lacks(await there())}`)
        console.log(`  ${flow}: ${copies().length ? `${copies().length} copy, the note has ${(await disk(name)).length} of ${wanted.length}` : 'put together, no copy'}`)
        continue
      }
      await penOn()
      await draw(0)
      await until(async () => (await disk(name)).length === 14, `${flow}: our stroke is saved`, 20_000)
      const own = (await disk(name)).find((id) => id.startsWith('own-'))
      await synced(async () => { await tabletSync(); return (await idsOf(tabletPage(name))).includes(own) }, `${flow}: our stroke at the other device`)
      await page.locator('button[aria-label="Tastatur"]').first().click()
      await sleep(1500)
      await misses(name)
      await tabletDraws(name, 'tablet-2', 0.96)
      await synced(async () => (await disk(name)).includes('tablet-2'), `${flow}: the second stroke in the file`)
      await sleep(2000)
      ok(`${flow}: (the page does not show it yet)`, !(await board()).includes('tablet-2'))
      await penOn()
      if (flow === 'undo') {
        // The hook of the checks switches the tidying of strokes on, and that is an undo step of its own: the first undo may only give
        // the stroke back as it was drawn. An undo that changes nothing is a failure.
        const shape = () => page.evaluate(() => JSON.stringify((window.__beautifyStrokes?.() ?? []).filter((stroke) => !/^(?:basis|tablet)-/u.test(stroke.id ?? '')).map((stroke) => stroke.points.map((point) => [point.x, point.y, point.pressure]))))
        for (let step = 1; step <= 2 && (await board()).includes(own); step += 1) {
          const before = await shape()
          await page.keyboard.press('Control+z')
          await sleep(400)
          ok(`undo: step ${step} changes our stroke`, await shape() !== before, (await board()).includes(own) ? 'the stroke as it was drawn' : 'the stroke is gone')
        }
      }
      if (flow === 'erase') {
        await page.locator('.lw-draw-toolbar button[aria-label="Radierer"]').first().click()
        await sleep(500)
        const whole = page.locator('.lw-eraser-modes button').first()
        if (await whole.isVisible().catch(() => false)) await whole.click()
        await sleep(300)
        const [x, y] = await place(0)
        await drag(Array.from({ length: 12 }, (_, k) => [x + 70, y - 20 + k * 4]))
      }
      if (flow === 'draw' || flow === 'quit') await draw(1)
      if (flow === 'undo' || flow === 'erase') ok(`${flow}: our stroke is gone from the page`, !(await board()).includes(own), JSON.stringify(await board()))
      if (flow === 'quit') {
        await quit(app, page)
        await stop(app, browser)
      } else await sleep(6000)
      const wanted = 14 + (flow === 'undo' || flow === 'erase' ? 0 : 2)
      const good = (ids) => ids.length === wanted && ids.includes('tablet-1') && ids.includes('tablet-2') && ids.includes(own) === (wanted === 16) && ids.filter((id) => id.startsWith('basis-')).length === 12
      // The save can take longer on a busy machine. What is there then must stay.
      if (flow !== 'quit' && !good(await disk(name)) && await until(async () => good(await disk(name)), 'the save', 20_000).then(() => true, () => false)) await sleep(3000)
      const stored = await disk(name)
      ok(`${flow}: the note keeps the stroke of the other device, and only what was taken away is gone`, good(stored), JSON.stringify(stored.filter((id) => !id.startsWith('basis-'))))
      ok(`${flow}: no conflict copy`, copies().length === 0, JSON.stringify(copies()))
      for (const copy of copies()) {
        const ids = await idsOf(pageOf(onDisk(`Handschrift/${copy}`)))
        const all = new Set([...ids, ...stored])
        console.log(`  copy: ${ids.length} strokes; with the note ${all.size}; ${JSON.stringify([...all].filter((id) => !id.startsWith('basis-')))}`)
      }
      if (flow === 'quit') { app = launch(profile, [...front.args, `--inspect=${inspectPort}`]); await attach(); await openFile(page, name, 'Handschrift') } else await misses(null)
      ok(`${flow}: the page shows it as soon as it can be read`, await until(async () => good(await board()), 'the board', 15_000).then(() => true, () => false), JSON.stringify((await board()).filter((id) => !id.startsWith('basis-'))))
      const both = await synced(async () => { await tabletSync(); return good(await idsOf(tabletPage(name))) }, 'the other device', 25_000).then(() => true, () => false)
      ok(`${flow}: and the other device has the same page`, both && ![...tabletFiles.keys()].some((file) => file.startsWith(`Handschrift/${name}`) && file.includes('Konflikt')), JSON.stringify((await idsOf(tabletPage(name))).filter((id) => !id.startsWith('basis-'))))
    } catch (error) {
      ok(`${flow}: ${String(error?.message ?? error).split('\n')[0]}`, false, JSON.stringify(await page.evaluate(() => window.__inkExternalTrace?.slice(-6)).catch(() => null)))
      await misses(null).catch(() => undefined)
    }
    for (const said of app.output().split('\n').filter((text) => /put together/u.test(text)).slice(-2)) console.log(`  ${said.slice(0, 260)}`)
  }
} catch (error) {
  broken = error
} finally {
  await stop(app, browser)
  await front.stop()
  await site.stop()
  profile.dispose()
  await vite.close()
}
if (broken) { console.error(broken); process.exit(1) }
console.log(`ink missed electron: ${count() - failed()} of ${count()} ok`)
process.exit(failed() ? 1 : 0)
