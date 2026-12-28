// Real Electron check for the AI providers (fake servers and fake CLIs, synthetic data, a temp profile):
//   1. keys persist: restart, an update-style config rewrite and "Standard wiederherstellen" keep the saved key
//      (no system keyring under Xvfb, so the private-file fallback is what runs); the key never sits in plain text
//   2. the AI card opens fully inside the window, even for a long answer, a small window and a bad remembered
//      position; it is draggable by its header and remembers where it was put
//   3. the provider list: default, order, remove; a failing default falls back to the next provider and says so quietly;
//      a content error does not fall back
//   4. subscription providers: detected CLI, "Anmelden" opens the CLI's own login in a terminal, state turns signed in
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Screenshots go to FANOTES_AI_SHOTS.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`AI providers e2e: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('AI providers e2e: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }

const shots = process.env.FANOTES_AI_SHOTS || fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-providers-shots-'))
fs.mkdirSync(shots, { recursive: true })
const { ok, failed, count } = createReporter()
const KEY = 'sk-test-synthetic-0123456789'

// ---- fake servers: LM Studio (primary, can fail) and Ollama (second provider) ---------------------------------
const requests = { lm: 0, ollama: 0 }
let lmMode = 'ok'
const LONG = Array.from({ length: 70 }, (_v, index) => `Zeile ${index + 1} der langen Erklärung.`).join('\n\n')
const textServer = (name) => http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', () => {
    const send = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
    if (request.url?.includes('/models')) return send(200, { data: [{ id: 'fake', type: 'llm', state: 'loaded' }], models: [{ type: 'llm', key: 'fake', display_name: 'fake', loaded_instances: [{}] }] })
    if (request.url === '/api/tags') return send(200, { models: [{ model: 'fake', name: 'fake', details: {} }] })
    const reply = name === 'lm' && lmMode === 'long' ? LONG : `${name === 'lm' ? 'LM' : 'OLLAMA'}-ANTWORT`
    if (request.url === '/api/chat') { requests.ollama += 1; return send(200, { message: { role: 'assistant', content: `<result>${reply}</result>` }, done: true, prompt_eval_count: 1, eval_count: 1 }) }
    if (request.url === '/v1/chat/completions') {
      requests.lm += 1
      if (name === 'lm' && lmMode === 'auth') return send(401, { error: { message: 'invalid token' } })
      if (name === 'lm' && lmMode === 'context') return send(400, { error: { message: 'maximum context length is exceeded, context length 4096' } })
      void body
      return send(200, { choices: [{ message: { content: `<result>${reply}</result>` }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } })
    }
    return send(404, {})
  })
})
const lmServer = textServer('lm')
const ollamaServer = textServer('ollama')
await Promise.all([lmServer, ollamaServer].map((server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))))
const lmUrl = `http://127.0.0.1:${lmServer.address().port}`
const ollamaUrl = `http://127.0.0.1:${ollamaServer.address().port}`

// ---- fake CLIs and a fake terminal ----------------------------------------------------------------------------
const workDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-providers-e2e-'))
const bin = path.join(workDir, 'bin')
const loginFile = path.join(workDir, 'claude-login')
fs.mkdirSync(bin)
fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"commonjs"}')
fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
if (argv[0] === 'auth' && argv[1] === 'login') { fs.writeFileSync(${JSON.stringify(loginFile)}, '1'); process.exit(0) }
if (argv[0] === 'auth' && argv[1] === 'status') { process.stdout.write(JSON.stringify({ loggedIn: fs.existsSync(${JSON.stringify(loginFile)}) })); process.exit(0) }
let input = ''; process.stdin.on('data', (chunk) => { input += chunk }); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '<result>CLAUDE-ANTWORT</result>' })))
`, { mode: 0o755 })
// The terminal runs the login command without a window (the script ends with "read", so stdin is closed).
fs.writeFileSync(path.join(bin, 'x-terminal-emulator'), '#!/bin/sh\nshift\nexec "$@" </dev/null\n', { mode: 0o755 })
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`

const NOTE = '# Bio\n\nDie Zelle ist klein.\n\nZweiter Absatz bleibt gleich.\n'
const baseSettings = { aiProvider: 'lmstudio', lmStudioBaseUrl: lmUrl, lmStudioModel: 'fake', ollamaBaseUrl: ollamaUrl, ollamaModel: 'fake' }
const profile = createProfile('ai-providers-e2e-', { ...baseSettings, openAiModel: 'gpt-test' })
fs.writeFileSync(path.join(profile.vault, 'Bio.md'), NOTE)
const configFile = path.join(profile.userData, 'config.json')
const readConfig = () => JSON.parse(fs.readFileSync(configFile, 'utf8'))

let app = null
let browser = null
const open = async () => {
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  await dismissNotices(connected.page)
  await sleep(1500)
  return connected.page
}
const close = async (page) => { await quit(app, page); await stop(app, browser); app = null; browser = null }
const saveFromRenderer = (page, changes, options) => page.evaluate(async ({ changes: next, options: extra }) => {
  const { settings } = await window.fanotes.bootstrap()
  return window.fanotes.saveSettings({ ...settings, ...next }, extra)
}, { changes, options })
const openAiPanel = async (page) => {
  await page.keyboard.press('Control+P')
  await sleep(900)
  await page.keyboard.type('AI-Anbieter und Modell')
  await sleep(500)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.ai-panel-settings', { timeout: 15_000 })
}
const secrets = (page) => page.evaluate(() => window.fanotes.loadSecureSettings())

try {
  // ================= 1. keys persist =================
  let page = await open()
  // The user types the key into the AI dialog (the renderer's own settings flow).
  await openAiPanel(page)
  await page.locator('.ai-provider-list button', { hasText: 'OpenAI' }).click()
  await page.locator('.ai-secret-field input').fill(KEY)
  await page.locator('.lm-studio-header h2').click()
  await sleep(1500)
  const rawConfig = () => fs.readFileSync(configFile, 'utf8')
  // FN-70: where no keyring encrypts the key, the panel says so; where one does, it does not.
  const readable = /"openAiApiKey": "fanotes-secret-file-v1:/u.test(rawConfig())
  ok('1a0 the panel tells the truth about how the key is stored', (await page.locator('[data-keys-readable]').count()) === (readable ? 1 : 0) && (await page.evaluate(() => window.fanotes.secretsEncrypted())) === !readable, `readable=${readable}`)
  ok('1a the key is stored, not in plain text', !rawConfig().includes(KEY) && /fanotes-secret(?:-file)?-v1:/u.test(rawConfig()), rawConfig().match(/fanotes-secret[a-z-]*v1:/u)?.[0])
  await close(page)

  page = await open()
  ok('1b after a restart the key is still there', (await secrets(page)).openAiApiKey === KEY)
  await saveFromRenderer(page, { theme: 'dark' })
  await sleep(500)
  await close(page)

  // An update replaces the app but keeps the profile: simulate the older config format (legacy plain-text key, version 2).
  const legacy = readConfig()
  legacy.version = 2
  legacy.settings.openAiApiKey = KEY
  fs.writeFileSync(configFile, JSON.stringify(legacy, null, 2))
  page = await open()
  ok('1c a legacy config from an older version keeps the key', (await secrets(page)).openAiApiKey === KEY)
  await sleep(1200)
  ok('1d the legacy plain-text key is re-protected on disk', !rawConfig().includes(KEY))
  await close(page)

  page = await open()
  // The settings reset ("Standard wiederherstellen") must not take the AI setup with it (the renderer copy is still blank here).
  await saveFromRenderer(page, { aiProvider: 'lmstudio', lmStudioModel: '', openAiApiKey: '', openAiModel: '' }, { clearProtectedSecrets: true })
  await sleep(500)
  await close(page)
  page = await open()
  const after = await secrets(page)
  const settingsAfter = (await page.evaluate(() => window.fanotes.bootstrap())).settings
  ok('1e "Standard wiederherstellen" keeps the saved key and model', after.openAiApiKey === KEY && settingsAfter.openAiModel === 'gpt-test', `key=${after.openAiApiKey ? 'present' : 'missing'} model=${settingsAfter.openAiModel} disk=${rawConfig().match(/"openAiApiKey": "([a-z-]+)/u)?.[1]}`)
  // The AI dialog shows the stored key in its field after a restart.
  await openAiPanel(page)
  await page.locator('.ai-provider-list button', { hasText: 'OpenAI' }).click()
  const field = await page.locator('.ai-secret-field input').inputValue()
  ok('1f the dialog field holds the stored key after a restart', field === KEY)
  await page.screenshot({ path: path.join(shots, '1-key-after-restart.png') })
  // Clean up through the dialog (the user removes the provider); the key is not part of the following parts.
  await page.locator('.ai-order-row[data-provider="openai"] button[aria-label="Anbieter entfernen"]').click()
  await page.locator('.ai-order-row[data-provider="openai"] button[aria-label="Wirklich entfernen"]').click()
  await sleep(1500)
  ok('1g removing the provider deletes its key from disk', !/openAiApiKey": "fanotes-secret/u.test(rawConfig()) && readConfig().settings.openAiModel === '', rawConfig().match(/"openAiApiKey": "([a-z-]*)/u)?.[1])
  await close(page)

  // ================= 2. the AI card stays inside the window =================
  const profileSettings = { ...readConfig().settings, ...baseSettings, aiProvider: 'lmstudio' }
  const config = readConfig(); config.settings = profileSettings; fs.writeFileSync(configFile, JSON.stringify(config, null, 2))
  lmMode = 'long'
  page = await open()
  const inside = (selector) => page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { ok: rect.top >= -0.5 && rect.left >= -0.5 && rect.bottom <= window.innerHeight + 0.5 && rect.right <= window.innerWidth + 0.5, left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height), vw: window.innerWidth, vh: window.innerHeight }
  })
  await page.locator('.file-tree__row', { hasText: 'Bio' }).first().click()
  await page.waitForSelector('.cm-content', { timeout: 30_000 })
  await sleep(1200)
  const explain = async () => {
    await page.locator('.cm-line', { hasText: 'Die Zelle' }).first().click()
    await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
    await page.keyboard.press('Control+Shift+A')
    await page.waitForSelector('.ai-actions-menu input', { timeout: 10_000 })
    await page.locator('[data-ai-front="explain"]').click()
    await page.waitForSelector('.ai-actions-card', { timeout: 20_000 })
    await until(async () => (await page.locator('.ai-actions-card .ai-actions-body').innerText()).includes('Zeile 70'), 'the long answer arrived', 20_000)
    await sleep(500)
  }
  await explain()
  let box = await inside('.ai-actions-card')
  ok('2a a long answer: the card is fully inside the window', box.ok, JSON.stringify(box))
  const scrolls = await page.locator('.ai-actions-card .ai-actions-body').evaluate((element) => element.scrollHeight > element.clientHeight)
  ok('2b the long answer scrolls inside the card', scrolls)
  await page.screenshot({ path: path.join(shots, '2-card-long.png') })
  // drag by the header
  const header = await page.locator('.ai-actions-card > header').boundingBox()
  const before = await inside('.ai-actions-card')
  await page.mouse.move(header.x + header.width / 2, header.y + 12)
  await page.mouse.down()
  await page.mouse.move(header.x + header.width / 2 - 260, header.y + 12 + 70, { steps: 8 })
  await page.mouse.up()
  const moved = await inside('.ai-actions-card')
  ok('2c the card moves when its header is dragged', Math.abs(moved.left - before.left) > 150 || Math.abs(moved.top - before.top) > 40, `${before.left},${before.top} -> ${moved.left},${moved.top}`)
  ok('2d the dragged card stays inside the window', moved.ok, JSON.stringify(moved))
  // dragging far outside is clamped
  const header2 = await page.locator('.ai-actions-card > header').boundingBox()
  await page.mouse.move(header2.x + 100, header2.y + 12)
  await page.mouse.down()
  await page.mouse.move(-400, -400, { steps: 6 })
  await page.mouse.up()
  box = await inside('.ai-actions-card')
  ok('2e dragging out of the window is clamped', box.ok && box.left >= 0 && box.top >= 0, JSON.stringify(box))
  await page.mouse.move(box.left + 100, box.top + 12)
  await page.mouse.down()
  await page.mouse.move(box.left + 360, box.top + 120, { steps: 6 })
  await page.mouse.up()
  const placed = await inside('.ai-actions-card')
  await page.keyboard.press('Escape')
  await sleep(300)
  await explain()
  const reopened = await inside('.ai-actions-card')
  ok('2f the card reopens where it was put', Math.abs(reopened.left - placed.left) <= 2 && Math.abs(reopened.top - placed.top) <= 2, `${placed.left},${placed.top} vs ${reopened.left},${reopened.top}`)
  await page.keyboard.press('Escape')
  // a remembered position that is outside (other monitor, smaller window, other scale) is clamped on the next open
  for (const [left, top] of [[5000, 5000], [-400, -300]]) {
    await page.evaluate(([x, y]) => localStorage.setItem('fanotes.aiCardPosition', JSON.stringify({ left: x, top: y })), [left, top])
    await explain()
    box = await inside('.ai-actions-card')
    ok(`2g a remembered position (${left}, ${top}) is clamped into the window`, box.ok, JSON.stringify(box))
    await page.keyboard.press('Escape')
    await sleep(200)
  }
  // smaller window while the card is open
  await explain()
  const cdp = await page.context().newCDPSession(page)
  // A smaller window at another display scale (what moving to a different monitor looks like to the renderer).
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 460, deviceScaleFactor: 1.5, mobile: false })
  await sleep(900)
  box = await inside('.ai-actions-card')
  ok('2h shrinking the window pulls the open card back inside', box.ok, JSON.stringify(box))
  await page.screenshot({ path: path.join(shots, '3-card-small-window.png') })
  await page.keyboard.press('Escape')
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await sleep(500)
  await page.evaluate(() => localStorage.removeItem('fanotes.aiCardPosition'))

  // ================= 3. provider list, default, fallback =================
  lmMode = 'auth'
  await openAiPanel(page)
  await page.waitForSelector('.ai-panel-settings .ai-order', { timeout: 15_000 })
  const order = async () => page.locator('.ai-order-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-provider')))
  ok('3a configured providers are listed in order (default first)', JSON.stringify(await order()) === JSON.stringify(['lmstudio', 'ollama']), JSON.stringify(await order()))
  await page.screenshot({ path: path.join(shots, '4-provider-order.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.ai-panel-settings', { state: 'detached', timeout: 5000 })
  // default LM Studio rejects the token -> Ollama answers, quietly named in the card
  requests.ollama = 0
  await page.locator('.cm-line', { hasText: 'Die Zelle' }).first().click()
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
  await page.keyboard.press('Control+Shift+A')
  await page.waitForSelector('.ai-actions-menu input', { timeout: 10_000 })
  await page.locator('[data-ai-front="explain"]').click()
  await page.waitForSelector('.ai-actions-card', { timeout: 20_000 })
  await until(async () => (await page.locator('.ai-actions-card .ai-actions-body').innerText()).includes('OLLAMA-ANTWORT'), 'the fallback provider answered', 20_000)
  const where = await page.locator('.ai-actions-card > header small').innerText()
  ok('3b a failing default falls back to the next provider and says so quietly', requests.ollama >= 1 && /Ollama/u.test(where), where)
  await page.screenshot({ path: path.join(shots, '5-fallback-answer.png') })
  await page.keyboard.press('Escape')
  // a content error does not fall back
  lmMode = 'context'; requests.ollama = 0
  await page.locator('.cm-line', { hasText: 'Die Zelle' }).first().click()
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
  await page.keyboard.press('Control+Shift+A')
  await page.waitForSelector('.ai-actions-menu input', { timeout: 10_000 })
  await page.locator('[data-ai-front="explain"]').click()
  await page.waitForSelector('.ai-actions-card', { timeout: 20_000 })
  await sleep(2500)
  ok('3c a content error (context too long) does not fall back', requests.ollama === 0, `ollama requests: ${requests.ollama}`)
  await page.keyboard.press('Escape')
  // make Ollama the default, then remove it
  await openAiPanel(page)
  await page.waitForSelector('.ai-order', { timeout: 15_000 })
  await page.locator('.ai-order-row[data-provider="ollama"] button[aria-label="Als Standard festlegen"]').click()
  await until(async () => (await order())[0] === 'ollama', 'ollama became the default')
  ok('3d "Als Standard festlegen" moves the provider to the top', JSON.stringify(await order()) === JSON.stringify(['ollama', 'lmstudio']), JSON.stringify(await order()))
  await page.locator('.ai-order-row[data-provider="ollama"] button[aria-label="Nach unten"]').click()
  await until(async () => (await order())[0] === 'lmstudio', 'order changed')
  ok('3e the order can be changed', JSON.stringify(await order()) === JSON.stringify(['lmstudio', 'ollama']))
  await page.locator('.ai-order-row[data-provider="ollama"] button[aria-label="Anbieter entfernen"]').click()
  await page.locator('.ai-order-row[data-provider="ollama"] button[aria-label="Wirklich entfernen"]').click()
  await until(async () => (await order()).length === 1, 'provider removed')
  await sleep(1500)
  const afterRemove = readConfig().settings
  ok('3f removing a provider clears its model and leaves the list', JSON.stringify(await order()) === JSON.stringify(['lmstudio']) && afterRemove.ollamaModel === '', afterRemove.ollamaModel)

  // ================= 4. subscription CLI =================
  await page.locator('.ai-provider-list button', { hasText: 'Claude (Abo)' }).click()
  await until(async () => /Installiert/u.test(await page.locator('.ai-status').innerText().catch(() => '')), 'the CLI is detected')
  ok('4a the installed CLI is detected and shown as signed out', /nicht angemeldet/u.test(await page.locator('.ai-status').innerText()))
  await page.screenshot({ path: path.join(shots, '6-cli-signed-out.png') })
  await page.locator('.ai-panel-settings button', { hasText: 'Anmelden' }).first().click()
  await until(async () => /angemeldet/u.test(await page.locator('.ai-status').innerText()) && !/nicht angemeldet/u.test(await page.locator('.ai-status').innerText()), 'the CLI login ran in the terminal and the state turned signed in', 25_000)
  ok('4b "Anmelden" runs the CLI login in a terminal and the state turns signed in', fs.existsSync(loginFile))
  await page.locator('.ai-panel-settings button', { hasText: 'Verwenden' }).click()
  await until(async () => (await order()).includes('claudecli'), 'the CLI joined the order')
  ok('4c the subscription provider takes part in the order', JSON.stringify(await order()) === JSON.stringify(['lmstudio', 'claudecli']), JSON.stringify(await order()))
  await sleep(1500)
  const stored = rawConfig()
  ok('4d only the choice is stored, no login data', !/oauth|refresh_token|access_token/iu.test(stored) && readConfig().settings.aiCliProviders === 'claudecli')
  await page.screenshot({ path: path.join(shots, '7-cli-signed-in.png') })
  await page.keyboard.press('Escape')
  // LM Studio still fails (context) -> not a fallback case. Switch it to a network failure: stop the server.
  await new Promise((resolve) => lmServer.close(resolve))
  await page.locator('.cm-line', { hasText: 'Die Zelle' }).first().click()
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
  await page.keyboard.press('Control+Shift+A')
  await page.waitForSelector('.ai-actions-menu input', { timeout: 10_000 })
  await page.locator('[data-ai-front="explain"]').click()
  await page.waitForSelector('.ai-actions-card', { timeout: 20_000 })
  await until(async () => (await page.locator('.ai-actions-card .ai-actions-body').innerText()).includes('CLAUDE-ANTWORT'), 'the subscription CLI answered after the network failure', 30_000)
  ok('4e a network failure falls back to the subscription CLI', /Claude/u.test(await page.locator('.ai-actions-card > header small').innerText()))
  await page.screenshot({ path: path.join(shots, '8-cli-fallback.png') })
  await close(page)
} catch (error) {
  ok(`flow completed (${String(error?.message ?? error).slice(0, 300)})`, false)
  if (app) console.log(app.output().slice(-800))
} finally {
  if (app) await stop(app, browser).catch(() => {})
  ollamaServer.close(); lmServer.close()
  profile.dispose()
  fs.rmSync(workDir, { recursive: true, force: true })
}
console.log(`AI providers e2e: ${count() - failed()}/${count()} passed; screenshots in ${shots}`)
process.exit(failed() === 0 ? 0 : 1)
