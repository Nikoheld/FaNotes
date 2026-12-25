// The journal on this device (electron/audit) in the real app: a session with typing, pen, renames, errors and a killed
// window leaves the events and none of the planted names, texts and secrets; the switch in Settings stops it, "Löschen"
// empties it, both survive a restart; a folder that cannot be written disturbs nothing.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   FANOTES_AUDIT_SHOTS=<dir> saves pictures of the settings card (light, dark, narrow, English).
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`audit journal app: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('audit journal app: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const { createPseudonyms, loadKey } = require('../electron/audit/pseudonyms.cjs')
const { ok, failed } = createReporter()
setTimeout(() => { console.error('audit journal app: timed out'); process.exit(1) }, 280_000).unref()

// Put together here, so that no scanner takes them for real ones.
const API_KEY = `sk-${'proj-Ab3De6Gh9Jk2Mn5Pq8Rs'}`
const PLANTED = ['Geheimplan', 'Zürich', 'Lena', 'Privatordner', 'Tagebuch', 'Krankheit', API_KEY, 'Zz9Yy8Xx7Ww6', 'Notizen', 'QwertzTest', 'audit-journal-']
const TYPED = 'QwertzTest Krankheit'
const at = '2026-12-14T00:00:00.000Z'
const shareRecent = JSON.stringify({ shares: [{ id: 'a'.repeat(32), link: `https://x.example/share/${'a'.repeat(32)}#k=Zz9Yy8Xx7Ww6`, title: 'Geheimplan', rootPath: 'Privatordner Lena/Geheimplan Zürich.md', mode: 'copy', kind: 'note', createdAt: at, stopped: true }] })
const shots = process.env.FANOTES_AUDIT_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const profile = createProfile('audit-journal-', { shareRecent, openAiApiKey: API_KEY, theme: 'light' })
const folder = path.join(profile.vault, 'Privatordner Lena')
fs.mkdirSync(folder)
fs.writeFileSync(path.join(folder, 'Geheimplan Zürich.md'), '# Geheimplan\n\nMein Tagebuch.\n')
fs.writeFileSync(path.join(folder, 'Neu.md'), '# leer\n')
fs.writeFileSync(path.join(folder, 'Tagebuch.famd'), serializeFamd('# Tagebuch\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Tagebuch', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
  paperStyle: 'plain',
  textFields: [],
}))

const journalDir = path.join(profile.userData, '.audit', 'journal')
const names = () => { try { return fs.readdirSync(journalDir).sort() } catch { return [] } }
const raw = () => names().map((name) => fs.readFileSync(path.join(journalDir, name), 'utf8')).join('')
const lines = () => names().filter((name) => !name.startsWith('metrics')).flatMap((name) => fs.readFileSync(path.join(journalDir, name), 'utf8').split('\n').flatMap((line) => { try { return line ? [JSON.parse(line)] : [] } catch { return [] } }))
const has = (area, event, more = () => true) => lines().some((line) => line.a === area && line.e === event && more(line))
const wait = (area, event, more) => until(() => has(area, event, more), `${area}.${event}`, 12_000).then(() => true, () => false)

const openCard = async (page) => {
  await page.locator(`button[aria-label="Einstellungen öffnen"], button[aria-label="Open Settings"]`).first().click()
  await page.locator('.settings-nav button', { hasText: /Daten senden|Send data/u }).first().click()
  const card = page.locator('#settings-audit-journal')
  await card.waitFor({ timeout: 10_000 })
  await card.scrollIntoViewIfNeeded()
  return card
}

let app = launch(profile)
let browser = null
try {
  let connected = await connect(app)
  browser = connected.browser
  let page = connected.page
  await dismissNotices(page)
  await openFile(page, 'Geheimplan Zürich', 'Privatordner Lena')
  const key = () => createPseudonyms(loadKey(profile.userData))
  const text = 'Privatordner Lena/Geheimplan Zürich.md'
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(TYPED, { delay: 20 })
  ok('typing: the save is in the journal, with size and time', await wait('save', 'text', (line) => line.b > 20 && line.ms >= 0))
  const id = key().note(text)
  ok('the note is its pseudonym, for opening and saving alike', has('open', 'note', (line) => line.n === id) && has('save', 'text', (line) => line.n === id))
  ok('start with version and phases', has('app', 'start', (line) => Boolean(line.d.version)) && has('app', 'start-phase', (line) => line.d.phase === 'window' && line.ms > 0))

  await openFile(page, 'Tagebuch', 'Privatordner Lena')
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(1500)
  const active = () => page.evaluate(() => { const canvas = document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'); if (!canvas) return null; const box = canvas.getBoundingClientRect(); return { x: box.x, y: Math.max(box.y, 0), w: box.width } })
  if (!await active()) { await page.keyboard.press('Control+d'); await until(active, 'pen input', 15_000) }
  const canvas = await active()
  const cdp = await page.context().newCDPSession(page)
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: 0.5 })
  for (let stroke = 0; stroke < 3; stroke += 1) {
    await pen('mousePressed', canvas.x + 200, canvas.y + 200 + stroke * 40)
    for (let step = 1; step < 40; step += 1) await pen('mouseMoved', canvas.x + 200 + step * 5, canvas.y + 200 + stroke * 40 + (step % 5))
    await pen('mouseReleased', canvas.x + 400, canvas.y + 200 + stroke * 40)
  }
  ok('pen: one line for the save, none per stroke', await wait('save', 'ink', (line) => line.n === key().note('Privatordner Lena/Tagebuch.famd')))

  await page.evaluate(async ({ text: from, secret }) => {
    setTimeout(() => { throw new TypeError(`Geheimplan ${secret} kaputt`) }, 0)
    void Promise.reject(new Error(`„Tagebuch“ von Lena: ${secret}`))
    await window.fanotes.readAssetBytes('Privatordner Lena/gibt es nicht.png').catch(() => {})
    await window.fanotes.renameEntry(from, 'ungültig/Geheimplan').catch(() => {})
    await window.fanotes.createFolder('', 'Krankheit')
    await window.fanotes.renameEntry('Krankheit', 'Krankheit Lena')
    await window.fanotes.trashEntry('Krankheit Lena')
    await window.fanotes.search('Geheimplan').catch(() => {})
  }, { text, secret: API_KEY })
  ok('errors of the window arrive', await wait('window', 'exception', (line) => line.d.type === 'TypeError') && await wait('window', 'exception', (line) => line.d.type === 'Error'))
  ok('a refused rename, a new folder, a rename with both pseudonyms, the trash', await wait('vault', 'failed') && await wait('vault', 'renamed', (line) => line.n === key().note('Krankheit') && line.d.to === key().note('Krankheit Lena')) && await wait('trash', 'put-in'))

  // Kill the window's process: the app reloads it, and the loss is on the disk at once.
  const rendererOf = () => spawnSync('ps', ['-ww', '-eo', 'pid=,args='], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.includes('--type=renderer') && line.includes(profile.userData)).map((line) => Number(line.trim().split(' ')[0]))
  const pids = rendererOf()
  if (pids.length) for (const pid of pids) process.kill(pid, 'SIGKILL')
  ok('a killed window is in the journal', pids.length > 0 && await wait('window', 'gone', (line) => line.d.reason === 'killed' || line.d.reason === 'crashed'), pids.length)
  ok('and what was counted until then', names().some((name) => name.startsWith('metrics')))
  await browser.close().catch(() => {})
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await dismissNotices(page)

  const card = await openCard(page)
  const toggle = card.locator('[role="switch"]')
  ok('the switch is on without anybody touching it', await toggle.getAttribute('aria-checked') === 'true')
  ok('the card shows size and day', /\d (?:KB|MB) seit \d/u.test(await card.innerText()), (await card.innerText()).slice(-160))
  await toggle.click()
  await until(async () => await toggle.getAttribute('aria-checked') === 'false', 'switch off')
  const before = raw()
  ok('switching off closes the journal with a last line', lines().at(-1).e === 'journal-off' || has('audit', 'journal-off'))
  await page.evaluate(async () => {
    await window.fanotes.createFolder('', 'Nach dem Ausschalten')
    void Promise.reject(new Error('after'))
    await window.fanotes.writeFile('Privatordner Lena/Neu.md', '# x\n')
  })
  await sleep(4000)
  ok('switched off, nothing more is written', raw() === before)
  await quit(app, page)
  await stop(app, browser)

  app = launch(profile)
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await sleep(4000)
  ok('and it stays off after a restart', raw() === before)

  for (const bad of PLANTED) ok(`not in the journal: ${bad.slice(0, 14)}`, !before.includes(bad) && !before.toLowerCase().includes(bad.toLowerCase()) && !before.includes(encodeURIComponent(bad)))
  ok('only pseudonyms, words and numbers', lines().length > 20 && !/\.md|\.famd|\/home\/|https?:/u.test(before), `${lines().length} lines, ${before.length} bytes`)

  const again = await openCard(page)
  await again.locator('button', { hasText: 'Löschen' }).click()
  await until(async () => /Protokoll gelöscht/u.test(await again.innerText()), 'deleted')
  ok('"Löschen" leaves no file and no key', names().length === 0 && !fs.existsSync(path.join(profile.userData, '.audit', 'key')), names().join())
  ok('the card says so', /Noch leer/u.test(await again.innerText()))
  await sleep(3000)
  ok('and nothing comes back while it is off', names().length === 0)
  await again.locator('[role="switch"]').click()
  ok('switched on, it starts again', await wait('audit', 'journal-on'))
  await quit(app, page)
  ok('the end of the app is its last line', await wait('app', 'quit'))
  await stop(app, browser)

  // A folder that cannot be written: the app must not notice.
  fs.rmSync(journalDir, { recursive: true, force: true })
  fs.writeFileSync(journalDir, 'in the way')
  app = launch(profile)
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  const saved = await page.evaluate(async () => { await window.fanotes.writeFile('Privatordner Lena/Neu.md', '# trotzdem gespeichert\n'); return window.fanotes.readFile('Privatordner Lena/Neu.md') })
  await sleep(3000)
  ok('without a place for the journal, saving works as before', saved.trimEnd() === '# trotzdem gespeichert' && fs.readFileSync(path.join(folder, 'Neu.md'), 'utf8') === '# trotzdem gespeichert\n', JSON.stringify([saved, fs.readFileSync(path.join(folder, 'Neu.md'), 'utf8')]))
  const blocked = await openCard(page)
  ok('and the card says that nothing can be stored', /kann nichts gespeichert werden/u.test(await blocked.innerText()))
  ok('no message in the way', !/journal|Protokoll/iu.test(app.output().split('\n').filter((line) => /error|FaNotes/iu.test(line)).join('\n')))
  if (shots) {
    await quit(app, page)
    await stop(app, browser)
    fs.unlinkSync(journalDir)
    const configPath = path.join(profile.userData, 'config.json')
    for (const [name, settings] of [['light', {}], ['dark', { theme: 'dark' }], ['english', { theme: 'light', uiLanguage: 'en' }]]) {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      fs.writeFileSync(configPath, JSON.stringify({ ...config, settings: { ...config.settings, ...settings } }))
      app = launch(profile)
      connected = await connect(app)
      browser = connected.browser
      page = connected.page
      await sleep(3000)
      await openCard(page)
      for (const [suffix, width, height] of [['', 0, 0], ['-narrow', 420, 900]]) {
        await cdpResize(page, width, height)
        await page.locator('#settings-audit-journal').scrollIntoViewIfNeeded()
        await sleep(500)
        await page.screenshot({ path: path.join(shots, `${name}${suffix}.png`) })
      }
      await cdpResize(page, 0, 0)
      await quit(app, page)
      await stop(app, browser)
    }
  }
} catch (error) {
  ok('ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `audit journal app: ${failed()} failed` : 'audit journal app ok')
process.exit(failed() ? 1 : 0)

async function cdpResize(page, width, height) {
  const cdp = await page.context().newCDPSession(page)
  if (width) await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  else await cdp.send('Emulation.clearDeviceMetricsOverride')
  await sleep(500)
}
