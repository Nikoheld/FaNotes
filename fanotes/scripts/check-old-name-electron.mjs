// The real desktop app (Electron under Xvfb, temp profile, made-up vault) against fanotes-site run locally: a note and a PDF
// are renamed in the sidebar, others of the old names are made before the next sync, then "sync now". The other device
// (the sync engine in this process) must get the renamed ones and the new ones, and nothing of the old ones under the old name.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`old name (desktop): skipped (${skip})`); process.exit(77) }

const { ok, failed } = createReporter()
const USER = `oldname.${Date.now().toString(36)}`
const PASSWORD = 'korrektes pferd batterie'
const profile = createProfile('old-name-', { syncAutomatic: false, syncVaultEnabled: true })
const inVault = (name) => path.join(profile.vault, name)
const site = await startSite(profile.temporary)
const OLD = `# Alt\n\n${Array.from({ length: 900 }, (_, line) => `Alte Zeile ${line} ${(line * 7919).toString(36)}`).join('\n')}\n`
const SENTENCE = 'Ganz neu geschrieben.'
/** The new note, whole. Its heading may still carry the first name: the app corrects it in its own time. */
const isNew = (text) => /^# [^\n]+$/u.test(text.trim().replace(SENTENCE, '').trim()) && text.split(SENTENCE).length === 2
const oldPdf = Buffer.from(makePdf(undefined, 'Alt'))
const newPdf = Buffer.from(makePdf(['[0 0 595 842]'], 'Neu'))
const ink = JSON.stringify({ schema: 'fanotes-famd-v1', updatedAt: '2026-11-01T10:00:00.000Z', ink: { strokes: [{ tool: 'pen', color: '#1b1b1b', width: 2, points: [{ x: 0.2, y: 0.25, t: 0, p: 0.5 }, { x: 0.3, y: 0.3, t: 8, p: 0.5 }] }], sourceWidth: 1000, sourceHeight: 1400, updatedAt: '2026-11-01T10:00:00.000Z' }, worksheets: [] })
const page1 = `<!-- fanotes-famd:v1 chars=${ink.length} -->\n${ink}\n`
fs.writeFileSync(inVault('Heft.md'), OLD)
fs.writeFileSync(inVault('Blatt.pdf'), oldPdf)
fs.writeFileSync(inVault('Blatt.famd'), page1)

/** The other device: the desktop's own engine over files in memory. */
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const files = new Map()
const kept = { state: new Map(), account: new Map() }
const put = (map, key, value) => { if (value === null) map.delete(key); else map.set(key, value) }
const other = new SyncEngine(new SyncApi(site.origin))
other.attach({
  async vaultId() { return 'vault-old-name-other' },
  async scan() { return [...files].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
  async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
  async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
  async remove(file) { files.delete(file) },
  async readState(id) { return kept.state.get(id) ?? null },
  async writeState(id, json) { put(kept.state, id, json) },
  async readSecrets(slot = 'account') { return kept.account.get(slot) ?? null },
  async writeSecrets(json, slot = 'account') { put(kept.account, slot, json) },
}, { platform: 'windows', deviceName: () => 'Tower', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
const there = (file) => { const item = files.get(file); return item ? Buffer.from(item.bytes) : null }
const notes = (list) => [...list].filter((name) => !name.startsWith('.')).sort()

const app = launch(profile)
let browser = null
setTimeout(async () => { console.error('old name (desktop): timed out'); await stop(app, browser).catch(() => undefined); await site.stop().catch(() => undefined); process.exit(1) }, 240_000).unref()
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await routeSyncTo(page, site)
  await dismissNotices(page)
  const settings = async () => {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  }
  const syncNow = async () => {
    const button = page.locator('button', { hasText: 'Jetzt synchronisieren' }).first()
    await button.waitFor({ timeout: 15_000 })
    await until(() => button.isEnabled(), 'sync can start')
    await button.click()
    await sleep(1500)
    await until(() => button.isEnabled(), 'the sync ended', 60_000)
  }
  const closeSettings = async () => {
    await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'))
    await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 10_000 })
  }
  await settings()
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(USER)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await cloud.waitFor({ timeout: 60_000 })
  if ((await cloud.getAttribute('aria-checked')) !== 'true') { await cloud.click(); await sleep(800) }
  await syncNow()
  await closeSettings()
  await other.start()
  await other.login(USER, PASSWORD)
  await other.syncNow('manual')
  ok('the other device has the notes', there('Heft.md')?.toString() === OLD && there('Blatt.pdf')?.equals(oldPdf) && there('Blatt.famd') !== null, notes(files.keys()).join(', '))

  const rename = async (from, to) => {
    await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(from)}]`).first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
    const field = page.locator('.file-tree__rename-input')
    await field.fill(to.replace(/\.[^.]+$/u, ''))
    await field.press('Enter')
    await until(() => fs.existsSync(inVault(to)) && !fs.existsSync(inVault(from)), `${from} is ${to}`, 10_000)
  }
  await rename('Heft.md', 'Altes Heft.md')
  // Only once the window is through with the first rename: the next answer that is held is the one for the PDF.
  await until(async () => (await page.locator('.file-tree__rename-input').count()) === 0, 'the first rename is through', 10_000)
  // A sync comes right between the move of the PDF with its ink and the moment the window knows which files went.
  fs.writeFileSync(`${profile.dialogs}.hold-gone`, '1')
  await rename('Blatt.pdf', 'Altes Blatt.pdf')
  await until(() => fs.existsSync(`${profile.dialogs}.held-gone`), 'the rename is held', 10_000)
  await page.keyboard.press('Control+p')
  await page.locator('.command-palette input').first().fill('Jetzt synchronisieren')
  await page.locator('.command-palette').getByText('Jetzt synchronisieren', { exact: true }).first().click()
  await until(async () => { await other.syncNow('manual'); return files.has('Altes Blatt.pdf') && files.has('Altes Blatt.famd') }, 'the sync in the middle of the rename', 30_000)
  await until(async () => !(await page.locator('.sync-status-item').first().getAttribute('class'))?.includes('is-syncing'), 'that sync ended', 30_000)
  ok('a sync in the middle of the rename puts nothing back', !fs.existsSync(inVault('Blatt.pdf')) && !fs.existsSync(inVault('Blatt.famd')), notes(fs.readdirSync(profile.vault)).join(', '))
  fs.rmSync(`${profile.dialogs}.held-gone`)
  // The companion follows a moment after the PDF.
  await until(() => fs.existsSync(inVault('Altes Blatt.famd')), 'the ink of the PDF', 10_000).catch(() => undefined)
  ok('the ink went along with the PDF', fs.existsSync(inVault('Altes Blatt.famd')) && !fs.existsSync(inVault('Blatt.famd')))
  // A new note in the app, then its name.
  const before = new Set(fs.readdirSync(profile.vault))
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
  await page.keyboard.press('Control+n')
  const made = await until(() => fs.readdirSync(profile.vault).find((name) => !before.has(name) && /\.md$/u.test(name)), 'the new note', 10_000)
  await page.locator('.file-tree__rename-input').press('Escape', { timeout: 1000 }).catch(() => undefined)
  await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(made)}]`).first().waitFor({ timeout: 10_000 })
  const stem = made.replace(/\.md$/u, '')
  await page.locator('.note-tab.active').filter({ hasText: stem }).first().waitFor({ timeout: 10_000 })
  await until(async () => (await page.locator('.cm-content').first().textContent().catch(() => ''))?.includes(`# ${stem}`), 'the new note is open', 10_000)
  await rename(made, 'Heft.md')
  // The rename ends with the focus on the new row; then a sentence is typed, as after a click into the note.
  // On a slow computer the list is drawn anew meanwhile and the row does not get it: then the rename is through all the same.
  await until(async () => (await page.locator('.file-tree__rename-input').count()) === 0, 'the rename is through', 10_000)
  await until(() => page.evaluate(() => document.activeElement?.dataset?.path === 'Heft.md'), 'the focus on the renamed row', 3000).catch(() => undefined)
  await page.locator('.cm-content').first().click()
  await until(() => page.evaluate(() => Boolean(document.activeElement?.closest('.cm-content'))), 'the focus in the note', 10_000)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(SENTENCE, { delay: 20 })
  await until(() => fs.readFileSync(inVault('Heft.md'), 'utf8').includes(SENTENCE), 'the typed sentence', 10_000)
  fs.writeFileSync(inVault('Blatt.pdf'), newPdf)
  await settings()
  await syncNow()
  await syncNow()
  await other.syncNow('manual')
  await syncNow()
  /** What the app's own sync log says, oldest entry first; shown when something is wrong. */
  const syncLog = (await page.locator('#settings-sync-log li').allTextContents().catch(() => [])).reverse()
  await closeSettings()

  const here = notes(fs.readdirSync(profile.vault).filter((name) => !fs.statSync(inVault(name)).isDirectory()))
  const list = here.join(', ')
  ok('this computer: the new note is still the new one', isNew(fs.readFileSync(inVault('Heft.md'), 'utf8')), JSON.stringify(fs.readFileSync(inVault('Heft.md'), 'utf8').slice(0, 120)))
  ok('this computer: the new PDF is still the new one', fs.readFileSync(inVault('Blatt.pdf')).equals(newPdf))
  const back = fs.existsSync(inVault('Blatt.famd')) ? fs.readFileSync(inVault('Blatt.famd'), 'utf8') : null
  ok('this computer: no old ink on the new PDF', back === null, `${list}${back === null ? '' : `; Blatt.famd holds ${back === page1 ? 'the old ink, byte for byte' : back.slice(0, 300)}`}`)
  ok('this computer: the renamed ones are whole', fs.readFileSync(inVault('Altes Heft.md'), 'utf8') === OLD && fs.readFileSync(inVault('Altes Blatt.pdf')).equals(oldPdf) && fs.existsSync(inVault('Altes Blatt.famd')), list)
  ok('the other device: the new note, the new PDF, no old ink', there('Heft.md')?.toString() === fs.readFileSync(inVault('Heft.md'), 'utf8') && there('Blatt.pdf')?.equals(newPdf) && !there('Blatt.famd'), notes(files.keys()).join(', '))
  ok('the other device: the renamed ones are whole', there('Altes Heft.md')?.toString() === OLD && there('Altes Blatt.pdf')?.equals(oldPdf) && there('Altes Blatt.famd') !== null, notes(files.keys()).join(', '))
  ok('no conflict copy', ![...here, ...files.keys()].some((name) => name.includes('(Konflikt')), list)
  if (failed()) console.log(['the sync log of this computer:', ...syncLog, 'the sync log of the other device:', ...other.getState().log.map((entry) => entry.text)].join('\n  '))
} catch (error) {
  ok('the case ran to its end', false, String(error?.stack ?? error).slice(0, 600))
} finally {
  other.dispose()
  await vite.close()
  await stop(app, browser)
  await site.stop()
  profile.dispose()
}
console.log(failed() ? 'old name (desktop): failed' : 'old name (desktop): ok')
process.exit(failed() ? 1 : 0)
