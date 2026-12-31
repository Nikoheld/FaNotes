// A PDF with its own ink is open and somebody draws on it while the sync is bringing a note of its name (docs/FANOTE_FORMAT.md 11.6).
// Whose the ink is, nobody can say until the note is here, so nothing is written meanwhile. The strokes stay on the page and are saved by
// themselves after that, into the ink of the PDF, each once.
//   kommt      the note is written after a while
//   tinte      the same, and the other device had drawn on the PDF as well
//   fehler     the sync ends with an error instead
//   offen      the PDF is only opened meanwhile: it shows no ink, and then its own by itself
//   zu         the app is closed meanwhile, and started again
// Real Electron under Xvfb, local site server behind a gate, a second sync client as the other device; made-up account and files.
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, quit, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`famd-owner-arriving: skipped (${skip})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('famd-owner-arriving: skipped (no playwright-core)'); process.exit(77) }

const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const AT = '2026-11-01T08:00:00.000Z'
const stroke = (y) => ({ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.2 + k * 0.008, y, t: k * 8, pressure: 0.5 })) })
const famdOf = (id, ys = [0.7, 0.75, 0.8]) => serializeFamd(`<!-- fanotes-ink:${id} -->\n`, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id, title: id, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: ys.map(stroke), pdfLayout: { column: 700, top: 24, gap: 18, bottom: 24, pages: [{ width: 595, height: 842 }], pageWidth: 900, pageHeights: [1273] } } })
const SCENES = ['kommt', 'tinte', 'fehler', 'offen', 'zu'].filter((name) => !process.env.FAMD_SCENE || process.env.FAMD_SCENE.split(',').includes(name))
/** The same handwriting with one more stroke, as another device writes it. */
const oneMore = (data) => {
  const text = data.toString('utf8'), { payload } = parseFamd(text), [first] = payload.ink.strokes
  const strokes = [...payload.ink.strokes, { ...first, ...(first.id ? { id: 'from-the-tablet' } : {}), points: first.points.map((point) => ({ ...point, y: point.y + 0.21 })) }]
  return serializeFamd(stripFamdPayload(text), { ...payload, updatedAt: new Date().toISOString(), ink: { ...payload.ink, updatedAt: new Date().toISOString(), strokes } })
}
const words = (name) => `# ${name}\n\nDie Zelle hat einen Kern.\n`

const profile = createProfile('famd-arriving-', { syncVaultEnabled: true, syncAutomatic: true, syncDeviceName: 'Laptop' })
const at = (name) => path.join(profile.vault, name)
const disk = (name) => { try { return fs.readFileSync(at(name)) } catch { return null } }
for (const name of [...SCENES, 'muster']) { fs.writeFileSync(at(`${name}.pdf`), makePdf(['[0 0 595 842]'])); fs.writeFileSync(at(`${name}.famd`), famdOf(`ink-${name}`)) }
fs.writeFileSync(at('Andere.md'), '# Andere\n')

const site = await startSite(profile.temporary)
/** The download of this entry waits, or the connection breaks. */
const gate = { id: '', hits: 0, broken: false, open: () => undefined }
const target = new URL(site.origin)
const proxy = http.createServer(async (request, response) => {
  const held = gate.id && request.method === 'GET' && request.url.includes(`/files/${gate.id}`)
  if (held) {
    gate.hits += 1
    if (!gate.broken) await new Promise((resolve) => { const before = gate.open; gate.open = () => { before(); resolve() } })
    if (gate.broken) { request.socket.destroy(); return }
  }
  const upstream = http.request({ host: target.hostname, port: target.port, method: request.method, path: request.url, headers: request.headers }, (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); answer.on('error', () => response.destroy()) })
  upstream.on('error', () => response.destroy())
  response.on('close', () => upstream.destroy())
  request.pipe(upstream)
})
await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
const front = await startSyncFront({ ...site, origin: `http://127.0.0.1:${proxy.address().port}` }, profile.temporary)

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const files = new Map(), states = new Map(), secrets = new Map()
const user = `famd.${Date.now().toString(36)}`, PASSWORD = 'korrektes pferd batterie'
const tablet = new SyncEngine(new SyncApi(site.origin))
const put = (file, text) => files.set(file, { bytes: new TextEncoder().encode(text), mtimeMs: Date.now() })
tablet.attach({
  async vaultId() { return 'vault-tablet' },
  async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
  async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
  async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
  async remove(file) { files.delete(file) },
  async readState(id) { return states.get(id) ?? null }, async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
  async readSecrets(slot = 'account') { return secrets.get(slot) ?? null }, async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
}, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.2', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
await tablet.start()
await tablet.createAccount({ username: user, password: PASSWORD })
tablet.vaultSyncChanged()
const there = (name) => (files.has(name) ? Buffer.from(files.get(name).bytes) : null)
/** Where each stroke begins, from top to bottom. */
const strokesIn = (data) => { try { return data ? parseFamd(data.toString('utf8')).payload?.ink?.strokes?.map((item) => Math.round(item.points[0].y * 1000) / 1000).sort() ?? [] : [] } catch { return ['?'] } }

let app = null, browser = null, page = null, cdp = null
setTimeout(async () => { console.error('famd-owner-arriving: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 400_000).unref()
const start = async () => {
  app = launch(profile, front.args)
  ;({ browser, page } = await connect(app, '.file-tree'))
  await dismissNotices(page)
  cdp = await page.context().newCDPSession(page)
}
const open = async (name) => {
  await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first().dblclick()
  await page.locator('.note-tab.active', { hasText: name.replace(/\.\w+$/u, '') }).first().waitFor({ timeout: 20_000 })
  if (name.endsWith('.pdf')) await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page="1"] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 30_000 })
  await sleep(1500)
}
const penOn = async () => {
  if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 20_000 })
  await page.locator('button[data-ink-tool="write"]').first().click()
  await sleep(1000)
}
const pen = (kind, x, y) => cdp.send('Input.dispatchMouseEvent', { type: kind, x, y, button: 'left', buttons: kind === 'mouseReleased' ? 0 : 1, clickCount: kind === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4 })
const draw = async (line) => {
  const view = await page.locator('.unified-note-view').first().boundingBox()
  const [x, y] = [view.x + view.width / 2 - 60, view.y + 220 + line * 70]
  await pen('mousePressed', x, y)
  for (let k = 1; k <= 20; k += 1) { await pen('mouseMoved', x + k * 6, y + Math.sin(k) * 6); await sleep(12) }
  await pen('mouseReleased', x + 120, y)
}
/** Pixels of the pen's colour on the page. */
const blue = () => page.evaluate(() => [...document.querySelectorAll('.lw-drawing-board canvas')].reduce((sum, canvas) => {
  if (!canvas.width || !canvas.height) return sum
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
  for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 128 && data[at + 2] > 150 && data[at] < 90) sum += 1
  return sum
}, 0))
const others = (name) => fs.readdirSync(profile.vault).filter((file) => file.startsWith(name) && ![`${name}.pdf`, `${name}.md`, `${name}.famd`].includes(file))
const toasts = () => page.locator('.toast').allInnerTexts()
/** Nobody touches the window from here on. */
const comes = (done, what, ms = 40_000) => until(done, what, ms, 200).then(() => true, () => false)

try {
  await start()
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
  await until(async () => { await tablet.syncNow('manual'); return SCENES.every((name) => files.has(`${name}.famd`) && files.has(`${name}.pdf`)) }, 'first sync', 60_000, 700)

  for (const name of SCENES) {
    // One stroke first: from then on the file has the places of the strokes as the app writes them.
    // `offen.pdf` itself is not opened yet: the app must not know its ink. It gets the page drawn on another PDF of the same size.
    const first = name === 'offen' ? 'muster' : name
    await open(`${first}.pdf`); await penOn(); await draw(3)
    await until(() => strokesIn(disk(`${first}.famd`)).length === 4, 'the first stroke', 20_000)
    await sleep(1500)
    if (first !== name) { await open('Andere.md'); fs.writeFileSync(at(`${name}.famd`), disk(`${first}.famd`).toString().replaceAll(`ink-${first}`, `ink-${name}`)) }
    const own = strokesIn(disk(`${name}.famd`)), more = name === 'tinte' ? 1 : 0
    await until(async () => { await tablet.syncNow('manual'); return strokesIn(there(`${name}.famd`)).join() === own.join() }, 'the other device has it', 40_000, 700)
    put(`${name}.md`, words(name))
    if (more) put(`${name}.famd`, oneMore(there(`${name}.famd`)))
    Object.assign(gate, { id: 'none', hits: 0, broken: false, open: () => undefined })
    // The id of the note is known once it is on its way up, and the app hears of it only after that.
    const upload = tablet.syncNow('manual')
    await until(() => tablet.state.files[`${name}.md`]?.id || null, 'the note is sent', 20_000, 5)
    gate.id = tablet.state.files[`${name}.md`].id
    await upload
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    await until(() => gate.hits > 0, 'the app fetches the note', 30_000, 20)
    ok(`${name}: the note is on its way`, !disk(`${name}.md`))
    if (name === 'offen') {
      await open('offen.pdf'); await penOn()
      ok('offen: no ink is shown while nobody can say whose it is', await blue() === 0, await blue())
      await draw(0); await sleep(1500)
      ok('offen: and no stroke is begun', await blue() === 0, await blue())
      gate.id = ''; gate.open()
      ok('offen: then its own ink is there by itself', await comes(async () => await blue() > 200, 'its ink'), await blue())
      await sleep(1000); await draw(1)
      ok('offen: a stroke goes to the others', await comes(() => strokesIn(disk('offen.famd')).length === own.length + 1, 'the stroke') && own.every((y) => strokesIn(disk('offen.famd')).includes(y)), strokesIn(disk('offen.famd')).join())
      ok('offen: no other file', others('offen').length === 0, others('offen').join())
      await open('Andere.md')
      continue
    }
    await draw(0); await sleep(6500); await draw(1); await sleep(1500); await draw(2); await sleep(2500)
    const waiting = strokesIn(disk(`${name}.famd`)).length
    ok(`${name}: nothing is written while the note is on its way`, waiting === own.length, waiting)
    const said = (await toasts()).filter((text) => /eigenen Namen/u.test(text))
    ok(`${name}: nobody is asked to rename the PDF for that`, said.length === 0, said.join(' | '))
    const wanted = own.length + 3
    if (name === 'zu') {
      const asked = page.locator('[role="dialog"], [role="alertdialog"]').getByRole('button', { name: 'Ohne Speichern beenden', exact: true })
      const told = asked.waitFor({ timeout: 14_000 }).then(() => asked.click()).then(() => true, () => false)
      await quit(app, page)
      ok('zu: the app says that something is not saved', await told)
      ok('zu: closed', app.exit !== null, JSON.stringify(app.exit))
      ok('zu: nothing went into a note', !disk('zu.md') || disk('zu.md').toString() === words('zu'))
      // The note is still on its way at the next start.
      gate.open()
      Object.assign(gate, { hits: 0, open: () => undefined })
      await start()
      await until(() => gate.hits > 0, 'the app fetches the note again', 30_000, 20)
      const back = page.getByRole('button', { name: 'Wiederherstellen', exact: true })
      ok('zu: the next start offers the strokes', await back.waitFor({ timeout: 20_000 }).then(() => true, () => false))
      await back.click()
      await sleep(4000)
      ok('zu: they wait for the note, and nothing is made beside it', others('zu').length === 0 && strokesIn(disk('zu.famd')).join() === own.join(), others('zu').join())
      gate.id = ''; gate.open()
    } else if (name === 'fehler') { gate.broken = true; gate.open() } else { gate.id = ''; gate.open() }
    const saved = await comes(() => strokesIn(disk(`${name}.famd`)).length === wanted, 'the strokes')
    ok(`${name}: all strokes are saved by themselves`, saved, `${strokesIn(disk(`${name}.famd`)).join()} | ${(await toasts()).join(' | ')}`)
    if (name === 'fehler') { ok('fehler: the note is still missing', !disk('fehler.md')); Object.assign(gate, { id: '', broken: false }); await page.evaluate(() => { window.dispatchEvent(new Event('focus')) }) }
    ok(`${name}: the note comes as it was sent`, await comes(() => disk(`${name}.md`)?.toString() === words(name), 'the note', 90_000), disk(`${name}.md`)?.toString().slice(0, 80))
    await sleep(6000)
    const now = strokesIn(disk(`${name}.famd`))
    ok(`${name}: each stroke once, and those from before`, now.length === wanted && new Set(now).size === wanted && own.every((y) => now.includes(y)), now.join())
    if (more) {
      // The page was open and in use: what the other device drew comes when it is left.
      await open('Andere.md')
      ok(`${name}: the stroke of the other device as well`, await comes(async () => { await tablet.syncNow('manual'); return strokesIn(disk(`${name}.famd`)).length === wanted + 1 }, 'both') && now.every((y) => strokesIn(disk(`${name}.famd`)).includes(y)), strokesIn(disk(`${name}.famd`)).join())
    }
    ok(`${name}: no other file`, others(name).length === 0, others(name).join())
    ok(`${name}: the other device has them`, await comes(async () => { await tablet.syncNow('manual'); return strokesIn(there(`${name}.famd`)).join() === strokesIn(disk(`${name}.famd`)).join() && there(`${name}.md`)?.toString() === words(name) }, 'there', 30_000), strokesIn(there(`${name}.famd`)).join())
    if (process.env.FAMD_SHOTS) await page.screenshot({ path: path.join(process.env.FAMD_SHOTS, `arriving-${name}.png`) })
    await open('Andere.md')
  }
} catch (error) {
  if (process.env.FAMD_SHOTS) await page?.screenshot({ path: path.join(process.env.FAMD_SHOTS, 'arriving-error.png') }).catch(() => undefined)
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  await front.stop?.()
  proxy.closeAllConnections(); proxy.close()
  await site.stop()
  await vite.close()
  profile.dispose()
}
console.log(failed() ? `famd-owner-arriving: ${failed()} failed` : 'famd-owner-arriving: ok')
process.exit(failed() ? 1 : 0)
