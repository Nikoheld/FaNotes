// Shared harness for the text-box checks that drive the real desktop app (Electron under Xvfb) over CDP with a synthetic vault:
// handwriting notes (.famd) with text boxes, restart, stored boxes read back from disk. Needs a built renderer (`vite build`),
// xvfb-run and playwright-core (PLAYWRIGHT_CORE). Returns null (with a message) when one of them is missing.
import './test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { endWithCheck } from './end-with-check.mjs'
import { connectApp } from './connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../../electron/famd.cjs')

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const at = '2026-11-01T00:00:00.000Z'

export const paragraph = (n) => `Absatz ${n}: Der schnelle braune Fuchs springt über den faulen Hund.`

/** `notes`: { Name: { body, boxes, paperStyle? } } written as Name.famd; `md`: { 'Name.md': text } written as plain notes. */
export async function startTextBoxApp({ label, notes, md = {}, settings = {} }) {
  const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
  let playwright = null
  if (process.env.FANOTES_SKIP_BROWSER !== '1') {
    try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
  }
  const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
    : !xvfb ? 'no xvfb-run'
      : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
        : !fs.existsSync(executable) ? 'no electron'
          : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
  if (missing) { console.log(`${label}: skipped (${missing})`); return null }

  const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tb-'))
  const home = path.join(temporary, 'home')
  const configHome = path.join(temporary, 'config')
  const runtime = path.join(temporary, 'runtime')
  const vault = path.join(home, 'Notizen')
  const userData = path.join(configHome, 'FaNotes')
  for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(vault, 'Anfang.md'), '# Anfang\n\nDie Notiz, die beim Start offen ist.\n')
  for (const [name, text] of Object.entries(md)) fs.writeFileSync(path.join(vault, name), text)
  for (const [name, note] of Object.entries(notes)) {
    fs.writeFileSync(path.join(vault, `${name}.famd`), serializeFamd(note.body, { ...emptyFamdPayload(at), paperStyle: note.paperStyle ?? 'lines', textFields: note.boxes ?? [] }))
  }
  fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, ...settings },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })

  const app = { page: null, browser: null, child: null, output: '', pageErrors: [], vault, temporary, sleep, playwright }
  app.launch = async () => {
    const port = 19_300 + Math.floor(Math.random() * 600)
    app.output = ''
    app.inspectPort = port + 1000
    app.child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x900x24', executable, `--inspect=127.0.0.1:${port + 1000}`, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    endWithCheck(app.child)
    app.child.stdout.on('data', (chunk) => { app.output += chunk })
    app.child.stderr.on('data', (chunk) => { app.output += chunk })
    app.browser = null
    for (let tries = 0; tries < 240 && !app.browser; tries += 1) {
      try { app.browser = await connectApp(playwright.chromium, port) } catch { await sleep(250) }
      if (app.child.exitCode !== null) throw new Error(`Electron exited (${app.child.exitCode}): ${app.output.slice(-600)}`)
    }
    assert.ok(app.browser, 'Electron did not open a debugging port')
    app.page = null
    for (let tries = 0; tries < 120 && !app.page; tries += 1) {
      app.page = app.browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
      if (!app.page) await sleep(250)
    }
    assert.ok(app.page, 'no renderer page')
    app.page.on('pageerror', (error) => app.pageErrors.push(String(error)))
    if (process.env.FANOTES_TEST_CONSOLE) app.page.on('console', (message) => console.log('[page]', message.text()))
    await app.page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    await sleep(1200)
    await app.page.locator('button', { hasText: /^OK$/ }).first().click({ timeout: 2000 }).catch(() => {})
  }
  /** Resolves once the app has ended by itself. */
  app.ended = async (ms = 30_000) => {
    for (let waited = 0; waited < ms; waited += 200) { if (app.child.exitCode !== null || app.child.signalCode !== null) return true; await sleep(200) }
    return false
  }
  /** Runs `call` on Electron's module in the main process. */
  const inMain = async (call) => {
    const [target] = await (await fetch(`http://127.0.0.1:${app.inspectPort}/json/list`)).json()
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
    const answered = new Promise((resolve) => { socket.onmessage = (event) => resolve(JSON.parse(event.data)); socket.onclose = () => resolve(null) })
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron').${call}`, includeCommandLineAPI: true } }))
    const answer = await answered
    socket.close()
    if (answer?.result?.exceptionDetails) throw new Error(`${call}: ${answer.result.exceptionDetails.exception?.description ?? 'failed'}`)
  }
  /** Puts text (and HTML) on the clipboard, as another program does; paste with Ctrl+V. */
  app.copy = (text, html) => inMain(`clipboard.write(${JSON.stringify(html ? { text, html } : { text })})`)
  /** From now on the main process answers `channel` only after `ms` (0: at once again), as with a big file or a slow drive. */
  app.answerLate = (channel, ms) => inMain(`ipcMain._invokeHandlers.forEach((handler, name, all) => {
    if (name !== ${JSON.stringify(channel)}) return
    const real = handler.real ?? handler
    const late = async (...given) => { await new Promise((resolve) => setTimeout(resolve, ${ms})); return real(...given) }
    late.real = real
    all.set(name, late)
  })`)
  /** The quit of the app menu (its `quit` role calls the same). */
  app.quitFromMenu = () => inMain('app.quit()')
  /** The X of the window: Electron raises the same `close` for it. */
  app.closeWindow = () => inMain('BrowserWindow.getAllWindows().find((win) => win.isVisible()).close()')
  app.quit = async () => {
    try { await app.browser?.close() } catch { /* already gone */ }
    try { process.kill(-app.child.pid, 'SIGTERM') } catch { /* already gone */ }
    await sleep(1500)
  }
  app.cleanup = () => fs.rmSync(temporary, { recursive: true, force: true })
  /** The boxes stored in `Name.famd` right now. */
  app.storedFields = (name) => parseFamd(fs.readFileSync(path.join(vault, `${name}.famd`), 'utf8')).payload?.textFields ?? []
  /** Opens `Name.famd` and waits for `count` laid-out boxes. */
  app.openNote = async (name, count) => {
    await app.page.locator(`.file-tree__entry-button[data-path="${name}.famd"]`).first().click()
    await app.page.locator('.cm-content').first().waitFor({ timeout: 30_000 })
    if (count) {
      await app.page.waitForFunction((want) => document.querySelectorAll('.note-text-field').length >= want && [...document.querySelectorAll('.note-text-field')].every((f) => getComputedStyle(f).opacity !== '0'), count, { timeout: 60_000 })
    }
    await sleep(800)
  }
  await app.launch()
  return app
}
