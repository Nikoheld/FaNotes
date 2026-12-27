// "Notiz einfügen" on one device while the other one edits the same note: the real desktop app (Electron under Xvfb, temp
// profile, synthetic vault) and a second device (the app's sync engine) against the real fanotes-site/server.mjs on a spare
// local port with temp data. Both the inserted note and the other device's text and ink are in the note on both sides, in
// either order, without a conflict copy; taking the insertion back afterwards leaves the other device's part alone.
// Needs a built renderer (`vite build`), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'
import { startTlsFront } from './lib/tls-front.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`note insert sync: skipped (${skip})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('note insert sync: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }

const { ok, failed, count } = createReporter()
const USER = `insert.${Date.now().toString(36)}`
const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-12-01T10:00:00.000Z'
const line = (color, y) => ({ color, baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_u, k) => ({ x: 0.1 + k * 0.01, y: y / 1273, t: k * 8, pressure: 0.5 })) })
const inkOf = (strokes) => ({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes })
const companion = (body, ink, updatedAt = AT) => famd.serializeFamd(body, { ...famd.emptyFamdPayload(updatedAt), ink: ink ? { ...ink, updatedAt } : null, updatedAt }, 'v1')

const profile = createProfile('note-insert-sync-', { syncAutomatic: true })
const disk = (name) => path.join(profile.vault, name)
const put = (name, body, strokes) => {
  fs.writeFileSync(disk(`${name}.md`), body)
  fs.writeFileSync(disk(`${name}.famd`), companion(body, inkOf(strokes)))
}
put('Ziel', '# Ziel\n\nErste Zeile.\n\n<!-- fanotes-ink:ziel-ink -->\n', [line('#111827', 400)])
put('Quelle', '# Quelle\n\nAus der Quelle.\n\n<!-- fanotes-ink:quelle-ink -->\n', [line('#c0392b', 178), line('#16a34a', 300)])
const sourceNow = () => ['Quelle.md', 'Quelle.famd'].map((name) => fs.readFileSync(disk(name), 'utf8'))
const written = sourceNow()

const site = await startSite(profile.temporary)
const front = await startTlsFront(profile.temporary, site.origin)

const secondDevice = async () => {
  globalThis.window = Object.assign(Object.create(null), {
    setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined,
    fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
  })
  const { createServer } = await import('vite')
  const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const files = new Map()
  const state = new Map()
  const secrets = new Map()
  const engine = new SyncEngine(new SyncApi(site.origin))
  engine.attach({
    async vaultId() { return 'vault-insert-second' },
    async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    async readState(id) { return state.get(id) ?? null },
    async writeState(id, json) { if (json === null) state.delete(id); else state.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => 'Zweitgerät', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await engine.start()
  return {
    login: async () => { await engine.login(USER, PASSWORD); await engine.syncNow('manual') },
    sync: () => engine.syncNow('manual'),
    names: () => [...files.keys()],
    text: (file) => (files.has(file) ? Buffer.from(files.get(file).bytes).toString('utf8') : ''),
    /** Types a line under the first one and draws a stroke, like the app of that device would save it. */
    edit: (file, sentence, stroke) => {
      const body = Buffer.from(files.get(`${file}.md`).bytes).toString('utf8').replace('Erste Zeile.', `Erste Zeile.\n\n${sentence}`)
      const { payload } = famd.parseFamd(Buffer.from(files.get(`${file}.famd`).bytes).toString('utf8'))
      const now = new Date().toISOString()
      const height = payload.ink.sourceHeight
      const moved = { ...stroke, points: stroke.points.map((point) => ({ ...point, y: point.y * 1273 / height })) }
      files.set(`${file}.md`, { bytes: Buffer.from(body), mtimeMs: Date.now() })
      files.set(`${file}.famd`, { bytes: Buffer.from(famd.serializeFamd(body, { ...payload, updatedAt: now, ink: { ...payload.ink, updatedAt: now, strokes: [...payload.ink.strokes, moved] } }, 'v1')), mtimeMs: Date.now() })
    },
    stop: () => { engine.dispose(); void vite.close() },
  }
}
const colours = (source) => (famd.parseFamd(source).payload?.ink?.strokes ?? []).map((stroke) => stroke.color).sort()
const here = (name) => fs.readFileSync(disk(name), 'utf8')

const app = launch(profile, front.args)
let browser = null
let other = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"], .settings-nav button[aria-label="Sync"]').first().click()
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(USER)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await cloud.waitFor({ timeout: 60_000 })
  await until(async () => { if (await cloud.getAttribute('aria-checked') === 'true') return true; await cloud.click(); return false }, 'cloud sync on', 20_000, 1500)
  await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'))
  await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 10_000 })

  other = await secondDevice()
  await other.login()
  await until(async () => { await other.sync(); return other.names().includes('Ziel.md') && other.names().includes('Ziel.famd') && other.names().includes('Quelle.famd') }, 'the second device has the notes', 60_000, 1000)
  await openFile(page, 'Ziel')
  await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().waitFor({ state: 'visible' })
  await sleep(800)

  const insert = async () => {
    await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('.editor-more-menu button', { hasText: 'Notiz einfügen' }).click()
    await page.locator('.insert-note-dialog input[type="search"]').fill('quelle')
    await page.keyboard.press('Enter')
    await until(async () => {
      const error = await page.locator('.insert-note-status.is-error').innerText().catch(() => '')
      if (error) throw new Error(`insertion refused: ${error}`)
      return await page.locator('.insert-note-dialog').count() === 0
    }, 'insertion done', 60_000)
  }
  /** Both devices sync until they hold the same note with everything in it. */
  const settled = async (label, texts, inks) => {
    const complete = (markdown, ink) => texts.every((part) => markdown.includes(part)) && colours(ink).join() === [...inks].sort().join()
    const done = await until(async () => {
      await other.sync()
      return complete(here('Ziel.md'), here('Ziel.famd')) && complete(other.text('Ziel.md'), other.text('Ziel.famd')) && here('Ziel.md').trimEnd() === other.text('Ziel.md').trimEnd()
    }, label, 60_000, 700).then(() => true, () => false)
    ok(label, done, done ? '' : JSON.stringify({ here: [here('Ziel.md'), colours(here('Ziel.famd'))], there: [other.text('Ziel.md'), colours(other.text('Ziel.famd'))] }))
  }
  const ownInk = ['#111827']
  const quelleInk = ['#c0392b', '#16a34a']

  // What the sync does with its own first upload is not the insertion's doing: the source is compared from here on.
  const quelle = sourceNow()
  quelle.forEach((value, index) => {
    if (value === written[index]) return
    const at = [...value].findIndex((char, position) => char !== written[index][position])
    console.log(`  the first sync rewrote the source itself (file ${index}) from: ${written[index].slice(Math.max(0, at - 60), at + 120)} to: ${value.slice(Math.max(0, at - 60), at + 120)}`)
  })

  // 1. The other device's edit is sent in the moment the insertion runs.
  other.edit('Ziel', 'Vom Zweitgerät.', line('#7c3aed', 500))
  await Promise.all([other.sync(), insert()])
  await settled('an edit that arrives during the insertion: both sides are in the note on both devices', ['Erste Zeile.', 'Vom Zweitgerät.', 'Aus der Quelle.'], [...ownInk, ...quelleInk, '#7c3aed'])

  // 2. The other device was offline: it edits the old version and sends it after the insertion reached the server.
  await until(() => page.locator('.cm-content').first().innerText().then((value) => value.includes('Vom Zweitgerät.')), 'the open note shows the other text', 20_000)
  other.edit('Ziel', 'Offline geschrieben.', line('#0891b2', 560))
  await insert()
  await sleep(2500)
  await settled('an offline edit sent after the insertion: nothing of either side is lost', ['Vom Zweitgerät.', 'Offline geschrieben.', 'Aus der Quelle.'], [...ownInk, ...quelleInk, ...quelleInk, '#7c3aed', '#0891b2'])
  ok('the source was inserted twice, once for each insertion', (here('Ziel.md').match(/# Quelle/gu) ?? []).length === 2)

  // 3. Taking the last insertion back leaves what the other device wrote.
  await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().click()
  await page.keyboard.press('Control+z')
  await sleep(1500)
  console.log(`  after Ctrl+Z the app says: ${JSON.stringify(await page.locator('.toast > span').allInnerTexts())}`)
  await settled('undo takes out only the insertion, on both devices', ['Vom Zweitgerät.', 'Offline geschrieben.', 'Aus der Quelle.'], [...ownInk, ...quelleInk, '#7c3aed', '#0891b2'])
  ok('one copy is left', (here('Ziel.md').match(/# Quelle/gu) ?? []).length === 1)

  const names = [...fs.readdirSync(profile.vault), ...other.names()].filter((name) => !name.startsWith('.'))
  ok('no conflict copy on either device', names.every((name) => /^(?:Ziel|Quelle)\.(?:md|famd)$/u.test(name) || !/Ziel|Quelle/u.test(name)), [...new Set(names)].join(', '))
  const touched = ['Quelle.md', 'Quelle.famd'].filter((name, index) => here(name) !== quelle[index])
  ok('the source is byte for byte as before', touched.length === 0, touched.join(', '))
} catch (error) {
  ok('the flow ran to its end', false, error?.stack ?? error)
  if (browser && process.env.FANOTES_SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.FANOTES_SHOTS, 'sync-failure.png') }).catch(() => {})
} finally {
  other?.stop()
  await stop(app, browser)
  front.stop?.()
  await site.stop?.()
  profile.dispose()
}
console.log(`note insert sync: ${count() - failed()} of ${count()} passed`)
process.exit(failed() ? 1 : 0)
