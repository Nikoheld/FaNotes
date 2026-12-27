// Real Electron (Xvfb) against a local fanotes-site on a free port with temp data: a large initial sync is stopped
// by "Abmelden" and, in a second run, by switching cloud sync off. The request log must show that nothing but the
// files in flight reach the server after the click, and nothing at all once the stop completed. Re-enabling uploads
// the remainder: every file of the vault exactly once (the notes and the app's own synced data, such as this device's
// `.fanotes/stats/` file). Synthetic data only; the production server is never contacted.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, startSite, stop, SYNC_HOST, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`sync stop desktop: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('sync stop desktop: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }

const { ok, failed, count } = createReporter()
const FILES = 300
const PASSWORD = 'correct horse battery staple'
const MAX_IN_FLIGHT = 6
const waitFor = (check, what, timeout = 20_000) => until(check, what, timeout, 100).catch(() => false)

/** Forwards the page's sync requests to the local site, logs each one, and slows file transfers down. */
const routeAndLog = async (page, site, log) => {
  await page.context().route((url) => url.hostname === SYNC_HOST, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const entry = { start: Date.now(), end: 0, method: request.method(), path: url.pathname }
    log.push(entry)
    try {
      if (/\/sync\/files\//u.test(url.pathname)) await sleep(150)
      const response = await fetch(`${site.origin}${url.pathname}${url.search}`, {
        method: request.method(),
        headers: Object.fromEntries(Object.entries(request.headers()).filter(([name]) => !['host', 'origin', 'referer', 'content-length'].includes(name.toLowerCase()) && !name.startsWith(':'))),
        body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postDataBuffer() ?? undefined,
      })
      const headers = Object.fromEntries(response.headers.entries())
      delete headers['content-encoding']
      delete headers['content-length']
      const body = Buffer.from(await response.arrayBuffer())
      entry.end = Date.now()
      await route.fulfill({ status: response.status, headers: { ...headers, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }, body })
    } catch {
      entry.end = Date.now()
      await route.abort('connectionrefused')
    }
  })
}

const openSync = async (page) => {
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
}
const register = async (page, name) => {
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(name)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
}
const signedInAs = (page) => page.locator('.sync-status-card strong').first().innerText().catch(() => null)
const toggle = (page) => page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
// The status card re-renders on every progress update; a DOM click does not wait for a stable element.
const domClick = (page, selector, text = null) => page.evaluate(([query, label]) => {
  const node = [...document.querySelectorAll(query)].find((candidate) => !label || candidate.textContent.includes(label))
  if (!node) throw new Error(`no ${query} ${label ?? ''}`)
  node.click()
}, [selector, text])
const clickToggle = async (page) => { await toggle(page).waitFor({ timeout: 30_000 }); await domClick(page, 'button[aria-label="Notizen in der Cloud synchronisieren"]') }
const fileOps = (log, from = 0) => log.filter((entry) => entry.start >= from && /\/sync\/files\//u.test(entry.path))
const putIds = (log) => fileOps(log).filter((entry) => entry.method === 'PUT').map((entry) => /\/sync\/files\/([0-9a-f]{64})$/u.exec(entry.path)?.[1] ?? entry.path)
/**
 * Vault path of each file id, from the app's own sync state (`sync/state-<vault>.json` in the user data): a file id is
 * an HMAC of the path, so the request log alone cannot tell which file a PUT was.
 */
const syncedPaths = (profile) => {
  const directory = path.join(profile.userData, 'sync')
  const paths = new Map()
  for (const name of fs.existsSync(directory) ? fs.readdirSync(directory) : []) {
    if (!/^state-[0-9a-f]+\.json$/u.test(name)) continue
    try {
      for (const [file, base] of Object.entries(JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')).files ?? {})) paths.set(base.id, file)
    } catch { /* being written: read again */ }
  }
  return paths
}
const noteName = (index) => `Note ${String(index).padStart(3, '0')}.md`
const ciphertextCount = (site) => {
  let total = 0
  const walk = (entry) => {
    const info = fs.lstatSync(entry)
    if (info.isDirectory()) { for (const name of fs.readdirSync(entry)) walk(path.join(entry, name)); return }
    total += 1
  }
  walk(path.join(site.data, 'sync'))
  return total
}

const fillVault = (profile) => {
  for (let index = 0; index < FILES; index += 1) fs.writeFileSync(path.join(profile.vault, noteName(index)), `# Note ${index}\n\n${'Inhalt der Notiz. '.repeat(40 + index)}\n`)
}

const run = async (name, scenario) => {
  const profile = createProfile(`sync-stop-${name}-`)
  fillVault(profile)
  const site = await startSite(profile.temporary)
  const log = []
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    await routeAndLog(connected.page, site, log)
    await dismissNotices(connected.page)
    await scenario(connected.page, site, log, profile)
  } finally {
    await stop(app, browser)
    await site.stop()
    profile.dispose()
  }
}

const only = process.env.FANOTES_STOP_ONLY
if (!only || only === 'logout') await run('logout', async (page, site, log) => {
  await openSync(page)
  await register(page, 'stop.logout')
  ok('account created', await waitFor(async () => (await toggle(page).count()) > 0, 'signed in', 90_000))
  await clickToggle(page)
  ok('the initial upload is running', await waitFor(() => fileOps(log).filter((entry) => entry.method === 'PUT').length >= 20, 'uploads running', 60_000))
  // The sign-out button is on the sub-page Konto & Sicherheit.
  await domClick(page, '.sync-page-row[data-sync-page="security"]')
  await page.locator('#settings-sync-logout button').waitFor({ timeout: 10_000 })
  const clickedAt = Date.now()
  await page.evaluate(() => {
    window.__signedOutAt = 0
    const watch = () => { if (document.querySelector('.sync-mode-switch') && !window.__signedOutAt) window.__signedOutAt = Date.now(); else if (!window.__signedOutAt) setTimeout(watch, 20) }
    setTimeout(watch, 0)
  })
  await domClick(page, '#settings-sync-logout button', 'Abmelden')
  const label = await page.locator('.sync-status-card').innerText().catch(() => '')
  ok('signed out', await waitFor(async () => (await page.locator('.sync-mode-switch').count()) === 1 && (await toggle(page).count()) === 0, 'signed out', 30_000))
  const signedOutAt = await page.evaluate(() => window.__signedOutAt)
  if (process.env.FANOTES_STOP_DEBUG) console.log(log.filter((entry) => entry.start >= clickedAt - 500).map((entry) => `${entry.start - clickedAt}..${entry.end - clickedAt} ${entry.method} ${entry.path.slice(0, 30)}`).join('\n'), `signedOut +${signedOutAt - clickedAt}`)
  const after = fileOps(log, clickedAt)
  ok(`only files in flight reach the server after the click (${after.length})`, after.length <= MAX_IN_FLIGHT, JSON.stringify(after.map((entry) => entry.method)))
  ok('the whole cycle was not waited for', signedOutAt - clickedAt < 5000, `${signedOutAt - clickedAt} ms`)
  const logoutAt = log.findLast((entry) => /\/sync\/logout$/u.test(entry.path))
  ok('the logout request was sent once, after the files in flight', Boolean(logoutAt) && log.filter((entry) => /\/sync\/logout$/u.test(entry.path)).length === 1 && fileOps(log, clickedAt).every((entry) => entry.end <= logoutAt.end))
  const mark = log.length
  await sleep(4000)
  ok('nothing reaches the server after the logout', log.length === mark, JSON.stringify(log.slice(mark)))
  ok('less than the whole vault was uploaded', fileOps(log).filter((entry) => entry.method === 'PUT').length < FILES)
  void label
})

if (!only || only === 'disable') await run('disable', async (page, site, log, profile) => {
  await openSync(page)
  await register(page, 'stop.disable')
  ok('account created', await waitFor(async () => (await toggle(page).count()) > 0, 'signed in', 90_000))
  await clickToggle(page)
  ok('the initial upload is running', await waitFor(() => fileOps(log).filter((entry) => entry.method === 'PUT').length >= 20, 'uploads running', 60_000))
  if (process.env.FANOTES_STOP_DEBUG) console.log('PAGE', (await page.locator('body').innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 600))
  const clickedAt = Date.now()
  await clickToggle(page)
  ok('the toggle is off', (await toggle(page).getAttribute('aria-checked')) === 'false')
  await sleep(2500)
  const after = fileOps(log, clickedAt)
  ok(`only files in flight reach the server after switching off (${after.length})`, after.length <= MAX_IN_FLIGHT, JSON.stringify(after.map((entry) => entry.method)))
  const mark = log.length
  await sleep(4000)
  ok('nothing reaches the server once the stop completed', log.length === mark, JSON.stringify(log.slice(mark)))
  const uploaded = fileOps(log).filter((entry) => entry.method === 'PUT').length
  ok('less than the whole vault was uploaded', uploaded < FILES, String(uploaded))
  ok('the status shows cloud sync off', /Cloud-Sync ist aus/u.test(await page.locator('.sync-status-card').innerText().catch(() => '')))
  // Resume: switching on again uploads the remainder, no file twice. Besides the notes the vault holds files the app
  // writes itself and syncs (this device's `.fanotes/stats/` file since #1674): those count as files too, once each.
  await clickToggle(page)
  const notes = new Set(Array.from({ length: FILES }, (_, index) => noteName(index)))
  const resumed = await waitFor(() => {
    const paths = syncedPaths(profile)
    const sent = new Set(putIds(log).map((id) => paths.get(id)))
    return [...notes].every((note) => sent.has(note)) && putIds(log).every((id) => paths.has(id))
  }, 'resume complete', 120_000)
  await sleep(3000)
  const paths = syncedPaths(profile)
  const times = new Map()
  for (const id of putIds(log)) {
    const file = paths.get(id) ?? `unknown id ${id.slice(0, 12)}`
    times.set(file, (times.get(file) ?? 0) + 1)
  }
  const twice = [...times].filter(([, count]) => count > 1).map(([file, count]) => `${file} ×${count}`)
  const missing = [...notes].filter((note) => !times.has(note))
  const others = [...times.keys()].filter((file) => !notes.has(file))
  ok('every note is uploaded exactly once after switching on again', resumed && missing.length === 0 && [...notes].every((note) => times.get(note) === 1), `${putIds(log).length} uploads, missing ${JSON.stringify(missing.slice(0, 5))}, twice ${JSON.stringify(twice.slice(0, 5))}`)
  ok('every other upload is a file of the vault the app syncs, once', others.every((file) => times.get(file) === 1 && fs.existsSync(path.join(profile.vault, file))), JSON.stringify(others.map((file) => `${file} ×${times.get(file)}`)))
  if (process.env.FANOTES_STOP_DEBUG) console.log((await page.locator('.sync-status-card').innerText().catch(() => '')).replace(/\n+/gu, ' | '), '\n', log.filter((entry) => !/\/sync\/files\//u.test(entry.path)).slice(-8).map((entry) => `${entry.method} ${entry.path}`).join('\n'))
  ok('the server holds one blob per file', ciphertextCount(site) >= FILES)
})

console.log(`sync stop desktop: ${count()} checks, ${failed()} failed`)
process.exit(failed() ? 1 : 0)
