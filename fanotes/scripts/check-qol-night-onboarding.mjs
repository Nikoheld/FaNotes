// QoL night: empty states (empty vault, empty folder, search without results, palette, study, statistics).
// Part 1 is static. Part 2 drives the real desktop app under Xvfb (FANOTES_QOL_ONBOARDING_DESKTOP=1, needs `vite build`,
// xvfb-run and PLAYWRIGHT_CORE). Everything is synthetic, in a temp dir.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

{
  const tree = read('src/components/FileTree.tsx')
  assert.match(tree, /createInFolder\(entry, 'note', event\)[\s\S]{0,120}\+ Notiz/u, 'empty folder offers a note')
  assert.match(tree, /Ordner anlegen/u, 'empty vault offers a folder')
  assert.match(tree, /file-tree__empty-hint/u, 'empty vault shows shortcut hints')
  const search = read('src/components/SearchPanel.tsx')
  assert.match(search, /Suche leeren/u, 'no-result search can be cleared')
  assert.match(search, /Pfeil nach unten springt/u, 'search keyboard hint')
  assert.match(read('src/components/CalendarView.tsx'), /cal-empty-action/u, 'empty calendar range offers a new event')
  assert.match(read('src/components/CommandPalette.tsx'), /kürzeres Stichwort/u, 'palette empty hint')
  const en = JSON.parse(read('resources/i18n/en.json'))
  for (const key of ['+ Notiz', '+ Ordner', 'Ordner anlegen', 'Suche leeren', 'Strg+N neue Notiz · Strg+P Befehle · Dateien hierher ziehen',
    'Pfeil nach unten springt zu den Treffern, Esc schließt die Suche.', 'Probiere ein kürzeres Stichwort oder suche nach dem Notiznamen.']) assert.ok(en[key], `en.json: ${key}`)
  console.log('qol onboarding: static checks passed')
}

const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_QOL_ONBOARDING_DESKTOP === '1' && fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) {
  console.log('qol onboarding: desktop part skipped (set FANOTES_QOL_ONBOARDING_DESKTOP=1, run vite build, provide xvfb-run + PLAYWRIGHT_CORE)')
  process.exit(process.env.FANOTES_QOL_ONBOARDING_DESKTOP === '1' ? 77 : 0) // asked for and not run: skipped
}

const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-qol-onboarding-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData, path.join(vault, 'Leer')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const results = []
const ok = (name, pass, detail = '') => {
  results.push(Boolean(pass))
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 600)}` : ''}`)
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_900 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let browser = null
try {
  const deadline = Date.now() + 60_000
  while (!browser && Date.now() < deadline) {
    try { browser = await connectApp(chromium, port) } catch { await pause(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited: ${output.slice(-400)}`)
  }
  assert.ok(browser, 'no debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await pause(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const diagnostics = page.getByRole('button', { name: 'OK', exact: true })
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click({ timeout: 3000 }).catch(() => {})
  const skip = page.getByRole('button', { name: 'Überspringen', exact: true })
  if (await skip.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) await skip.click({ timeout: 3000 }).catch(() => {})
  await pause(500)
  const shotDir = process.env.FANOTES_QA_SHOT_DIR
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true })
  const shot = async (name) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, name) }) }

  // Empty folder: expand it, both actions are offered.
  await page.locator('.file-tree__row', { hasText: 'Leer' }).first().click()
  await page.waitForSelector('.file-tree__folder-empty')
  const labels = await page.locator('.file-tree__folder-empty button').allInnerTexts()
  ok('empty folder offers subfolder and note', labels.join('|') === '+ Ordner|+ Notiz', labels.join('|'))
  await shot('empty-folder.png')
  await page.locator('.file-tree__folder-empty button', { hasText: '+ Notiz' }).click()
  await pause(800)
  ok('"+ Notiz" creates a note in the folder', fs.readdirSync(path.join(vault, 'Leer')).some((name) => /\.md$/u.test(name)), fs.readdirSync(path.join(vault, 'Leer')).join(','))

  // Search without results.
  await page.keyboard.press('Control+Shift+F')
  await page.waitForSelector('.search-panel input')
  ok('search start state shows the keyboard hint', /Esc schließt/u.test(await page.locator('.search-panel .empty-mini').innerText()))
  await shot('search-start.png')
  await page.locator('.search-panel input').fill('zzzqqqxx')
  await page.waitForSelector('.empty-mini-action', { timeout: 10_000 })
  ok('no results: hint and clear button', /Schreibweise/u.test(await page.locator('.search-panel .empty-mini').innerText()))
  await shot('search-empty.png')
  await page.locator('.empty-mini-action').click()
  ok('clear button empties the query and keeps focus', await page.locator('.search-panel input').inputValue() === '' && await page.evaluate(() => document.activeElement?.tagName === 'INPUT'))
} catch (error) {
  ok('check ran without exception', false, error?.stack ?? error)
} finally {
  try { await browser?.close() } catch { /* ignore */ }
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* ignore */ }
}
console.log(output.length ? '' : '')
process.exit(results.every(Boolean) && results.length ? 0 : 1)
