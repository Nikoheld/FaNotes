// QoL: "close all notes" (tab bar button, Ctrl+Shift+W, palette entry, tab menu entry).
// Part 1 is static and always runs. Part 2 drives the real desktop app under Xvfb and needs `vite build`, xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); it runs only with FANOTES_QOL_CLOSE_ALL_DESKTOP=1. Everything is synthetic, in a temp dir.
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
  const app = read('src/App.tsx')
  assert.match(app, /className="tabs-menu tabs-close-all"/u, 'button in the tab bar')
  assert.match(app, /Alle Notizen schließen \(Strg\+Umschalt\+W\)/u, 'tooltip with shortcut')
  assert.match(app, /id: 'close-all-tabs'[^\n]*shortcut: 'Strg\+Umschalt\+W'/u, 'palette entry')
  assert.match(app, /onCloseAll=\{/u, 'tab menu entry')
  const en = JSON.parse(read('resources/i18n/en.json'))
  for (const key of ['Alle Notizen schließen', 'Alle schließen']) assert.ok(en[key], `en.json: ${key}`)
  console.log('qol close-all: static wiring checks passed')
}

const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_QOL_CLOSE_ALL_DESKTOP === '1' && fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) {
  console.log('qol close-all: desktop part skipped (set FANOTES_QOL_CLOSE_ALL_DESKTOP=1, run vite build, and provide xvfb-run + PLAYWRIGHT_CORE)')
  process.exit(process.env.FANOTES_QOL_CLOSE_ALL_DESKTOP === '1' ? 77 : 0) // asked for and not run: skipped
}

const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-qol-close-all-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
const v = (name) => path.join(vault, name)
for (const name of ['Alpha', 'Beta', 'Gamma']) fs.writeFileSync(v(`${name}.md`), `# ${name}\n`)
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const results = []
const ok = (name, pass, detail = '') => {
  results.push(Boolean(pass))
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 1300)}` : ''}`)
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
  page.on('pageerror', (error) => console.log('pageerror', String(error).slice(0, 200)))
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const diagnostics = page.getByRole('button', { name: 'OK', exact: true })
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click({ timeout: 3000 }).catch(() => {})
  const skip = page.getByRole('button', { name: 'Überspringen', exact: true })
  if (await skip.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) await skip.click({ timeout: 3000 }).catch(() => {})
  await pause(500)

  const tabCount = () => page.locator('.note-tab').count()
  const row = (name) => page.locator('.file-tree__row', { has: page.locator('.file-tree__name', { hasText: new RegExp(`^${name}(\\.md)?$`, 'u') }) }).first()
  const button = page.locator('.tabs-close-all')

  await row('Alpha').dblclick()
  await page.waitForSelector('.cm-content')
  ok('no button with a single tab', await button.count() === 0)
  // Double clicks: a single one opens the preview tab, which the next note replaces.
  await row('Beta').dblclick()
  // The last choice wins: Gamma chosen while Beta is still being read would leave Beta without a tab.
  await page.locator('.note-tab', { hasText: 'Beta' }).waitFor({ timeout: 20_000 })
  await row('Gamma').dblclick()
  await page.locator('.note-tab', { hasText: 'Gamma' }).waitFor({ timeout: 20_000 })
  await pause(500)
  ok('three tabs are open', await tabCount() === 3, await tabCount())
  ok('the button appears with 2+ tabs', await button.count() === 1)
  ok('the button has a tooltip and aria-label', /Alle Notizen schließen/u.test(await button.getAttribute('title') ?? '') && /Alle Notizen schließen/u.test(await button.getAttribute('aria-label') ?? ''))
  const box = await button.boundingBox()
  const plus = await page.locator('.tabs-menu[aria-label="Neue Notiz"]').boundingBox()
  ok('the button sits left next to "+" with the same size', box && plus && Math.abs(box.width - plus.width) < 1 && Math.abs(box.height - plus.height) < 1 && Math.abs(box.x + box.width - plus.x) < 2, JSON.stringify({ box, plus }))
  const shotDir = process.env.FANOTES_QA_SHOT_DIR
  if (shotDir) {
    fs.mkdirSync(shotDir, { recursive: true })
    const bar = await button.evaluateHandle((element) => element.parentElement)
    await bar.asElement().screenshot({ path: path.join(shotDir, 'tab-bar.png') })
  }

  // Clean tabs (nothing typed): closing them in one go must not leave the active note on a tab that is already closed.
  await button.click()
  await pause(1500)
  ok('clean tabs: every tab is closed', await tabCount() === 0, await tabCount())
  ok('clean tabs: no note is still active in the tree or the editor', await page.locator('.file-tree__item.is-active').count() === 0 && await page.locator('.cm-content').count() === 0, `${await page.locator('.file-tree__item.is-active').count()} active, ${await page.locator('.cm-content').count()} editors`)
  await page.keyboard.press('Control+Shift+T')
  await pause(1200)
  ok('clean tabs: Ctrl+Shift+T restores all three', await tabCount() === 3, await tabCount())
  await row('Gamma').click()
  await pause(400)

  await page.locator('.cm-content').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' getippt vor dem Schließen')
  await button.click()
  await pause(1500)
  ok('every tab is closed', await tabCount() === 0, await tabCount())
  ok('the button is gone again', await button.count() === 0)
  ok('the typed text was saved to disk', fs.readFileSync(v('Gamma.md'), 'utf8').includes('getippt vor dem Schließen'), fs.readFileSync(v('Gamma.md'), 'utf8'))
  ok('the window is still there (empty state)', !page.isClosed() && await page.locator('.file-tree__row').count() > 0)

  await page.keyboard.press('Control+Shift+T')
  await pause(1200)
  ok('Ctrl+Shift+T restores all three tabs at once', await tabCount() === 3, await tabCount())
  const titles = await page.locator('.note-tab-main').allInnerTexts()
  ok('in the old order', titles.map((t) => t.trim()).join('|').replace(/\.md/gu, '') === 'Alpha|Beta|Gamma', titles.join('|'))

  await page.keyboard.press('Control+Shift+W')
  await pause(1500)
  ok('Ctrl+Shift+W closes all tabs without closing the window', await tabCount() === 0 && !page.isClosed() && child.exitCode === null)
  await page.keyboard.press('Control+Shift+T')
  await pause(1200)
  ok('and they restore again', await tabCount() === 3)

  await page.locator('.note-tab-main').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Alle schließen' }).click()
  await pause(1500)
  ok('the tab menu entry "Alle schließen" closes all', await tabCount() === 0)

  await page.keyboard.press('Control+P')
  await pause(400)
  await page.keyboard.type('Alle Notizen')
  await pause(400)
  const palette = await page.locator('[role="dialog"], [role="listbox"]').allInnerTexts()
  ok('the command palette lists the entry with its shortcut', /Alle Notizen schließen/u.test(palette.join(' ')) && /W/u.test(palette.join(' ')), palette.join(' | '))
  await page.keyboard.press('Escape')
} catch (error) {
  ok('desktop app flow', false, String(error?.stack ?? error).replace(/\x1b\[\d+m/gu, '').slice(0, 1200))
} finally {
  await browser?.close().catch(() => {})
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
}
const failed = results.filter((pass) => !pass).length
console.log(`qol close-all: ${results.length - failed}/${results.length} desktop checks passed`)
process.exit(failed ? 1 : 0)
