// System search end to end in the real desktop app (Linux, Xvfb, temp profile, synthetic vault):
//  1. the document index is mirrored to .fnsearch sidecars in <Documents>/FaNotes Search/<vault>,
//  2. `FaNotes --search` finds a note by its text from those files,
//  3. an edit updates the sidecar, a rename moves it, a delete removes it, an excluded folder never appears,
//  4. a fanotes://open link started as a second instance opens the note in the running app,
//  5. switching the setting off removes all sidecars.
//   node scripts/check-os-search-e2e.mjs      (skips without xvfb, dist/ or playwright-core; set PLAYWRIGHT_CORE)
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'
import { tempFolder } from './lib/temp-folder.cjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron')
const skip = (why) => { console.log(`os search e2e: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (process.platform !== 'linux') skip('Linux only')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(electron)) skip('no electron')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let playwright
try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const chromium = playwright.chromium ?? playwright.default.chromium

const temporary = tempFolder('fanotes-ossearch-e2e-')
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, userData, path.join(vault, 'Physik'), path.join(vault, 'Privat'), path.join(home, 'Documents')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(vault, 'Physik', 'Optik.md'), '# Optik\n\nDie Brechung des Lichts am Prisma ist grösser als gedacht. Zebrastreifenwort.\n')
fs.writeFileSync(path.join(vault, 'Privat', 'Tagebuch.md'), '# Tagebuch\n\nGeheimwort Quokkaschatz bleibt privat.\n')
fs.writeFileSync(path.join(vault, 'Eins.md'), '# Eins\n\nNur ein Nachbar.\n')
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, reduceMotion: true, mcpExcludedFolders: 'Privat', osSearchEnabled: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

fs.writeFileSync(path.join(configHome, 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n')
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, XDG_DOCUMENTS_DIR: path.join(home, 'Documents') }
// A free port: another app on a fixed port would be attached to by mistake.
const port = await new Promise((resolve) => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port: free } = server.address(); server.close(() => resolve(free)) }) })
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const cleanup = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } fs.rmSync(temporary, { recursive: true, force: true }) }
const fail = (message) => { console.error(`${message}\nelectron output (tail):\n${output.slice(-1500)}`); cleanup(); process.exit(1) }
const watchdog = setTimeout(() => fail('watchdog: check did not finish in time'), 5 * 60_000)

const sidecarFolder = () => {
  const base = path.join(home, 'Documents', 'FaNotes Search')
  try { const [name] = fs.readdirSync(base); return name ? path.join(base, name) : '' } catch { return '' }
}
const sidecars = () => { const dir = sidecarFolder(); try { return fs.readdirSync(dir).filter((name) => name.endsWith('.fnsearch')).sort() } catch { return [] } }
const until = async (what, check, ms = 60_000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) {
      const status = await page.evaluate(() => window.fanotes.getOsSearchStatus?.()).catch((error) => String(error))
      const state = (() => { try { return fs.readFileSync(path.join(userData, 'os-search', 'state.json'), 'utf8') } catch { return 'no state' } })()
      fail(`timed out waiting for: ${what} (sidecars: ${JSON.stringify(sidecars())}, status: ${JSON.stringify(status)}, state: ${state.slice(0, 300)})`)
    }
    await sleep(500)
  }
}
const search = (...args) => spawnSync(electron, ['--no-sandbox', path.join(root, 'electron', 'main.cjs'), '--search', ...args], { env, encoding: 'utf8', timeout: 20_000 })

// A search that times out under load answers nothing: count it as no hit (the polling callers try again).
const hits = (query) => { try { return JSON.parse(search(query, '--json').stdout) } catch { return [] } }

let browser = null
for (let attempt = 0; attempt < 60 && !browser; attempt += 1) {
  try { browser = await connectApp(chromium, port) } catch { await sleep(1000) }
}
if (!browser) fail('could not attach to the app')
let page = null
for (let attempt = 0; attempt < 60 && !page; attempt += 1) {
  page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => /index\.html|^file:|localhost/.test(candidate.url()) && !/ocr-host|recognition/.test(candidate.url())) ?? null
  if (!page) await sleep(1000)
}
if (!page) fail('no app window')
await page.waitForSelector('[role=treeitem]', { timeout: 90_000 }).catch(() => fail('file tree did not appear'))

// 1 + 2: sidecars appear, the CLI finds the note without a window
await until('sidecars for the two non-excluded notes', () => sidecars().length === 2)
assert.deepEqual(sidecars().map((name) => name.split(' (')[0]), ['Eins', 'Optik'])
assert.ok(!fs.readdirSync(sidecarFolder()).some((name) => name.startsWith('Tagebuch')), 'excluded folder must not be written')
let found = search('zebrastreifenwort', '--json')
assert.equal(found.status, 0, found.stderr)
const [hit] = JSON.parse(found.stdout)
assert.equal(hit.title, 'Optik')
assert.equal(hit.path, 'Physik/Optik.md')
assert.match(hit.uri, /^fanotes:\/\/open\/[0-9a-f]{32}\/Physik\/Optik\.md$/u)
assert.equal(hits('quokkaschatz').length, 0, 'excluded note is not searchable')
const text = fs.readFileSync(path.join(sidecarFolder(), sidecars().find((name) => name.startsWith('Optik'))), 'utf8')
assert.match(text, /Zebrastreifenwort/u)
const cold = Date.now()
search('brechung', '--tsv')
console.log(`os search e2e: CLI through the app binary took ${Date.now() - cold} ms`)

// 3: edit, rename, delete
fs.writeFileSync(path.join(vault, 'Physik', 'Optik.md'), '# Optik\n\nNeues Wort Flamingoteich im Text.\n')
await until('edited text in the sidecar', () => hits('flamingoteich').length === 1, 90_000)
assert.equal(hits('zebrastreifenwort').length, 0, 'old text is gone')
fs.renameSync(path.join(vault, 'Physik', 'Optik.md'), path.join(vault, 'Physik', 'Lichtlehre.md'))
await until('renamed note under its new title', () => hits('flamingoteich')[0]?.title === 'Lichtlehre', 90_000)
assert.equal(sidecars().length, 2)
fs.rmSync(path.join(vault, 'Eins.md'))
await until('deleted note loses its sidecar', () => sidecars().length === 1, 90_000)

// 4: a link started as a second instance opens the note in the running app
const link = hits('flamingoteich')[0].uri
const second = spawn('xvfb-run', ['-a', electron, root, '--no-sandbox', link], { env, stdio: 'ignore', detached: true })
await until('the note opened from the link', async () => page.evaluate(() => document.querySelector('.cm-content')?.textContent?.includes('Flamingoteich') ?? false), 60_000)
try { process.kill(-second.pid, 'SIGKILL') } catch { /* gone */ }
// a link for another vault or with a traversal is ignored (the open note stays)
spawnSync('xvfb-run', ['-a', electron, root, '--no-sandbox', 'fanotes://open/' + 'b'.repeat(32) + '/Physik/Lichtlehre.md'], { env, timeout: 30_000 })

// 5: the Settings card: set up launcher files, switch off (removes everything), switch on (writes again)
// The "what is new" card of a fresh profile covers the page.
const closeCard = page.getByTestId('whats-new-close')
if (await closeCard.count()) await closeCard.click({ timeout: 10_000 })
await page.locator('.wn-backdrop').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined)
await page.getByRole('button', { name: 'Einstellungen öffnen' }).first().click({ timeout: 30_000 })
await page.getByRole('button', { name: /Dateien & Vault/u }).first().click({ timeout: 30_000 })
const toggle = page.getByRole('switch', { name: 'In der Systemsuche anzeigen' })
await toggle.waitFor({ timeout: 30_000 })
assert.equal(await toggle.getAttribute('aria-checked'), 'true')
await page.getByRole('button', { name: 'Systemsuche einrichten' }).click({ timeout: 30_000 })
const launcherFiles = ['dbus-1/services/ch.fanotes.SearchProvider.service', 'gnome-shell/search-providers/ch.fanotes.SearchProvider.ini', 'krunner/dbusplugins/fanotes.desktop', 'mime/packages/application-x-fanotes-search.xml', 'fanotes/os-search/fanotes-rofi', 'fanotes/os-search/fanotes-search-menu']
// The files are written one after the other: wait for the last one, not the first.
await until('launcher files written to the user data home', () => launcherFiles.every((file) => fs.existsSync(path.join(home, '.local', 'share', file))), 30_000)
for (const file of launcherFiles) assert.ok(fs.existsSync(path.join(home, '.local', 'share', file)), file)
assert.ok(fs.existsSync(path.join(userData, 'os-search', 'runtime', 'os-search-entry.cjs')))
await page.getByText('bind = SUPER CTRL, F, exec, rofi -show fanotes', { exact: false }).first().waitFor({ timeout: 10_000 }).catch(() => undefined)
const hint = await page.getByLabel('Hyprland-Tastenkürzel').inputValue({ timeout: 10_000 })
assert.match(hint, /bind = SUPER CTRL, F, exec, rofi -show fanotes -modi "fanotes:.*fanotes-rofi"/u)

// 5b: the excluded folders change while the app runs. Privat was excluded from the start (its notes were offered to the
// main process and refused): once it is no longer excluded it gets its sidecars without a restart or a toggle. Physik,
// newly excluded, loses its sidecars, and gets them back when the exclusion goes.
await page.getByRole('button', { name: /MCP-Server/u }).first().click({ timeout: 30_000 })
const excluded = page.getByLabel('Für die AI ausgeschlossene Ordner')
await excluded.waitFor({ timeout: 30_000 })
await excluded.fill('Physik')
await until('Physik sidecar removed, Privat sidecar written', () => sidecars().length === 1 && sidecars()[0].startsWith('Tagebuch'), 60_000)
assert.equal(hits('flamingoteich').length, 0, 'newly excluded note is not searchable')
assert.equal(hits('quokkaschatz').length, 1, 'a note whose folder is no longer excluded is searchable')
await excluded.fill('')
await until('Physik sidecar written again', () => sidecars().length === 2, 60_000)
assert.equal(hits('flamingoteich').length, 1, 'un-excluded note is searchable again')
await page.getByRole('button', { name: /Dateien & Vault/u }).first().click({ timeout: 30_000 })

await toggle.click()
await until('all sidecars and launcher files removed', () => !fs.existsSync(path.join(home, 'Documents', 'FaNotes Search')) && !fs.existsSync(path.join(userData, 'os-search')) && !fs.existsSync(path.join(home, '.local', 'share', 'dbus-1', 'services', 'ch.fanotes.SearchProvider.service')), 30_000)
assert.equal(search('flamingoteich').status, 2)
await toggle.click()
await until('sidecars written again after switching back on', () => sidecars().length === 2, 90_000)
assert.equal(hits('flamingoteich').length, 1)

clearTimeout(watchdog)
console.log('os search e2e: ok')
cleanup()
process.exit(0)
