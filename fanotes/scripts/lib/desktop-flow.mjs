// Shared harness for desktop flow checks: Electron under Xvfb with a temp profile, a synthetic vault,
// playwright-core over CDP, and scripts/electron-test-stub.cjs standing in for the native dialogs.
import './test-run.cjs'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { endWithCheck } from './end-with-check.mjs'
import { connectApp } from './connect-app.mjs'
import noLiveHost from './no-live-host.cjs'
import { removeFolder, tempFolder } from './temp-folder.cjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const electronBinary = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const loadPlaywright = async () => {
  const module = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
  return (module.chromium ?? module.default.chromium)
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const until = async (check, what, timeout = 15_000, step = 150) => {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await sleep(step)
  }
}
/** Waits until what `look` answers is the same for `rest` ms, at most `most` ms in all; answers whether it came to rest. */
export const still = async (look, rest, most, step = 50) => {
  const began = Date.now()
  let [last, since] = [await look(), Date.now()]
  while (Date.now() - since < rest) {
    if (Date.now() - began >= most) return false
    await sleep(step)
    const now = await look()
    if (now !== last) [last, since] = [now, Date.now()]
  }
  return true
}

/** A multi-page PDF: one text line per page, sizes like '[0 0 595 842]'. */
export const makePdf = (boxes = ['[0 0 595 842]', '[0 0 842 595]'], label = 'Seite') => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${boxes.map((_, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${boxes.length} >>`]
  boxes.forEach((box, index) => {
    const text = `BT /F1 24 Tf 40 60 Td (${label} ${index + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox ${box} /Contents ${4 + index * 2} 0 R /Resources << /Font << /F1 ${3 + boxes.length * 2} 0 R >> >> >>`)
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  })
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** A temp HOME/config/vault. `extraSettings` are merged into the app settings. */
export const createProfile = (prefix, extraSettings = {}) => {
  const temporary = tempFolder(prefix)
  const profile = {
    temporary,
    home: path.join(temporary, 'home'),
    configHome: path.join(temporary, 'config'),
    runtime: path.join(temporary, 'runtime'),
    vault: path.join(temporary, 'home', 'Notizen'),
    userData: path.join(temporary, 'config', 'FaNotes'),
    downloads: path.join(temporary, 'downloads'),
    dialogs: path.join(temporary, 'dialogs.json'),
    external: path.join(temporary, 'external-links.txt'),
  }
  for (const directory of [profile.home, profile.configHome, profile.runtime, profile.vault, profile.userData, profile.downloads]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(profile.userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: profile.vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, reduceMotion: true, whatsNewSeenVersion: '9999.0.0', ...extraSettings },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })
  profile.answerDialogs = (answers) => fs.writeFileSync(profile.dialogs, JSON.stringify(answers))
  profile.dispose = () => removeFolder(temporary)
  return profile
}

/**
 * `extraArgs` go after the app's own (e.g. a fanotes://share/<id> link, as the desktop entry passes it).
 * Electron picks a free debugging port itself (--remote-debugging-port=0) and prints it ("DevTools listening on
 * ws://127.0.0.1:<port>/..."); `app.port` is that port once printed, else null. A port guessed from a fixed range could
 * be held by an app still shutting down from the previous check (CI 2026-12-11: "Electron did not open a debugging port").
 * `command`: another program than Electron itself; `keepDisplay`: the X server stays until stop(), for an app that starts itself again.
 */
/** The live host is blocked, unless the check maps it itself (startSyncFront) or asks for it with `liveHost: true`. */
export const launch = (profile, extraArgs = [], { command, keepDisplay = false, liveHost = false } = {}) => {
  const program = command ?? [electronBinary, '-r', path.join(root, 'scripts', 'electron-test-stub.cjs'), root, '--remote-debugging-port=0', '--no-sandbox']
  const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', ...(keepDisplay ? ['sh', '-c', '"$@"; exec sleep 600', 'sh'] : []), ...program, ...noLiveHost.withLiveHostBlocked(extraArgs, liveHost)], {
    env: { ...process.env, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime, FANOTES_TEST_DIALOGS: profile.dialogs, FANOTES_TEST_EXTERNAL: profile.external, FANOTES_TEST_DIAG: '1', ...(liveHost ? { FANOTES_TEST_LIVE_HOST: '1' } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  endWithCheck(child)
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const app = {
    child,
    get port() { return Number(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u.exec(output)?.[1]) || null },
    output: () => output,
    exit: null,
    startedAt: Date.now(),
    // Set by quit()/stop(): the page closing after that is the planned end, not something to report.
    ending: false,
  }
  child.on('exit', (code, signal) => { app.exit = { code, signal, afterMs: Date.now() - app.startedAt } })
  return app
}

/** One line with what is known about a dead or dying app: exit code/signal and the tail of its output. */
export const describeApp = (app) => {
  const state = app.exit ? `exited code=${app.exit.code} signal=${app.exit.signal} after ${Math.round(app.exit.afterMs / 1000)}s` : 'still running'
  const tail = app.output().split('\n').filter((line) => line.trim() !== '' && !/dbus|Fontconfig|ALSA/u.test(line)).slice(-12).join(' | ')
  return `app ${state}; output tail: ${tail.slice(-1200)}`
}

/** `ready`: what is on the screen once the app can be used; another one for the first-run page, which has no list of notes. */
export const connect = async (app, ready = '.file-tree__row') => {
  const chromium = await loadPlaywright()
  let browser = null
  const deadline = Date.now() + 90_000
  while (!browser && Date.now() < deadline) {
    const port = app.port
    if (port) { try { browser = await connectApp(chromium, port) } catch { await sleep(300) } } else await sleep(100)
    if (app.child.exitCode !== null) throw new Error(`Electron exited: ${app.output().slice(-400)}`)
  }
  if (!browser) throw new Error(`Electron did not open a debugging port: ${describeApp(app)}`)
  // The app opens hidden helper windows next to the main one (the OCR host while PDFs are indexed, the PDF export
  // window). They are visible over CDP and close again on their own, so only the main window counts: the page
  // that loaded the app shell (index.html with the preload API), never the first page in the list.
  const isHelperPage = (candidate) => /#note-popout=|ocr-host|recognition\.html|writing\.html|fanotes-note-export|^devtools|^about:blank$/u.test(candidate.url())
  let page = null
  const deadlinePage = Date.now() + 90_000
  while (!page && Date.now() < deadlinePage) {
    for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
      if (candidate.isClosed() || isHelperPage(candidate)) continue
      const isMain = await candidate.evaluate(() => Boolean(window.fanotes)).catch(() => false)
      if (isMain) { page = candidate; break }
    }
    if (!page) {
      if (app.child.exitCode !== null) throw new Error(`Electron exited: ${app.output().slice(-400)}`)
      await sleep(250)
    }
  }
  if (!page) throw new Error('no renderer page')
  page.on('pageerror', (error) => console.log('pageerror', String(error).slice(0, 200)))
  // Only a close outside quit()/stop() is news (a crash, or a kill the check does on purpose). They close the page on
  // every run, with Chromium's GPU-channel teardown (kTransientFailure) in the output tail; printing that each time put
  // ~30 such lines in a job and buried the real ones next to every failure.
  page.on('close', () => { if (!app.ending) console.log(`diagnostics: main page closed outside quit/stop (${page.url().slice(0, 80)}) ${describeApp(app)}`) })
  await page.waitForFunction((selector) => Boolean(window.fanotes && document.querySelector(selector)), ready, { timeout: 90_000 })
  return { browser, page }
}

/** Quits the way a user does (so debounced settings and session writes are flushed), then makes sure the process is gone. */
export const quit = async (app, page) => {
  app.ending = true
  await page?.evaluate(() => { void window.fanotes.requestClose?.() }).catch(() => {})
  for (let tries = 0; tries < 60 && app.child.exitCode === null; tries += 1) await sleep(250)
}

export const stop = async (app, browser) => {
  app.ending = true
  await browser?.close().catch(() => {})
  try { process.kill(-app.child.pid, 'SIGTERM') } catch { /* gone */ }
  await sleep(800)
}

export const createReporter = () => {
  const results = []
  const ok = (name, pass, detail = '') => {
    results.push(Boolean(pass))
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 300)}` : ''}`)
    return Boolean(pass)
  }
  return { ok, failed: () => results.filter((value) => !value).length, count: () => results.length }
}

/** Runs `trigger` (which starts a renderer download) and saves the file playwright captured into profile.downloads. */
export const captureDownload = async (page, profile, trigger) => {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), trigger()])
  const target = path.join(profile.downloads, download.suggestedFilename())
  await download.saveAs(target)
  return target
}

/** In a window of at most 720 px (also a normal one at device scale 2) the sidebar is folded away; its button brings it back. */
export const showSidebar = async (page) => {
  if (!await page.evaluate(() => Boolean(document.querySelector('.app-body > .sidebar.is-hidden')) && window.matchMedia('(max-width: 720px)').matches)) return
  await page.locator('button[aria-label="Seitenleiste einblenden"], button[aria-label="Show sidebar"]').first().click({ timeout: 10_000 })
  await page.waitForFunction(() => !document.querySelector('.app-body > .sidebar.is-hidden'), null, { timeout: 5000 })
}

/** Clicks the row of the file shown as exactly `name` in the tree ("Text" never opens "ArchivText"), expanding `folder` first when it is hidden. */
export const openFile = async (page, name, folder = null) => {
  await showSidebar(page)
  const row = page.locator('.file-tree__row:not([data-kind="folder"])', { has: page.getByText(name, { exact: true }).and(page.locator('.file-tree__name')) }).first()
  // Give a tree that is re-rendering a moment before treating the row as hidden: a click on an expanded folder would collapse it.
  let shown = await row.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)
  for (let attempt = 0; attempt < 2 && folder && !shown; attempt += 1) {
    await page.locator('.file-tree__row[data-kind="folder"]', { hasText: folder }).first().click()
    shown = await row.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false)
  }
  // Twice: one click opens the preview tab, which the next note replaces; the checks work with tabs that stay.
  await row.dblclick({ timeout: 10_000 })
}

/**
 * `openFile`, and its tab is there. The last choice wins in the app: a note chosen while this one is still being read leaves
 * it without a tab. Needed wherever the next step opens another note and this one's tab counts later.
 */
export const openFileTab = async (page, name, folder = null) => {
  await openFile(page, name, folder)
  await page.locator('.note-tab-main').filter({ has: page.getByText(name, { exact: true }) }).first().waitFor({ timeout: 30_000 })
}

export const waitPdfRendered = (page, pageNumber = 1) => page.waitForFunction((number) => [...document.querySelectorAll(`[data-pdf-page="${number}"] canvas`)].some((canvas) => canvas.width > 0), pageNumber, { timeout: 60_000 })

/** Dismisses the first-run diagnostics notice so it never covers a click target. */
export const dismissNotices = async (page) => {
  await page.locator('button:has-text("Ausschalten")').first().click({ timeout: 2500 }).catch(() => {})
}

export const SYNC_HOST = noLiveHost.LIVE_HOST

/**
 * The real fanotes-site/server.mjs on a spare local port with temp data directories. The desktop renderer
 * only knows the public sync origin, so `routeSyncTo` forwards those requests (playwright route) to the local server.
 * Never touches the production server.
 */
const freePort = (start) => new Promise((resolve) => {
  const tryPort = async (port) => {
    const { createServer } = await import('node:net')
    const probe = createServer()
    probe.once('error', () => tryPort(port + 1))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(port)))
  }
  void tryPort(start)
})

export const startSite = async (profileBase, preferredPort = Number(process.env.FANOTES_FLOW_SITE_PORT) || 18_996) => {
  const port = await freePort(preferredPort)
  const { spawn: spawnChild } = await import('node:child_process')
  const data = tempFolder('site-', profileBase)
  const dirs = Object.fromEntries(['sync', 'mcp', 'shares', 'backups', 'analytics', 'profiles'].map((name) => [name, path.join(data, name)]))
  Object.values(dirs).forEach((directory) => fs.mkdirSync(directory, { recursive: true }))
  const enrollment = path.join(data, 'enrollment-token')
  fs.writeFileSync(enrollment, randomBytes(36).toString('base64url'), { mode: 0o600 })
  const origin = `http://127.0.0.1:${port}`
  const child = spawnChild(process.execPath, [path.join(root, '..', 'fanotes-site', 'server.mjs')], {
    cwd: path.join(root, '..', 'fanotes-site'),
    env: {
      ...process.env,
      FANOTES_HOST: '127.0.0.1',
      FANOTES_PORT: String(port),
      FANOTES_PUBLIC_ORIGIN: origin,
      FANOTES_SYNC_DIR: dirs.sync,
      FANOTES_MCP_DIR: dirs.mcp,
      FANOTES_SHARE_DIR: dirs.shares,
      FANOTES_BACKUP_DIR: dirs.backups,
      FANOTES_BACKUP_ENROLLMENT_TOKEN_PATH: enrollment,
      FANOTES_ANALYTICS_DIR: dirs.analytics,
      FANOTES_PROFILE_DIR: dirs.profiles,
      FANOTES_SYNC_REGISTER_PER_HOUR: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  await until(() => { if (child.exitCode !== null) throw new Error(`site exited: ${output.slice(-400)}`); return output.includes('listening') }, 'site server start', 30_000)
  return {
    origin,
    data,
    output: () => output,
    stop: async () => { child.kill('SIGTERM'); await sleep(300); removeFolder(data) },
  }
}

/**
 * What launch() passes by default, for checks that put their arguments together: the real sync host does not resolve. routeSyncTo starts
 * only once the window is there, and an app that is already signed in asks before that; the real server would end the
 * synthetic session (401). Unreachable means offline, which the app retries.
 */
export const NO_REAL_SYNC_HOST = noLiveHost.LIVE_HOST_BLOCK

/** Sends every request the page makes to https://fanotes.fasrv.ch to the local site instead. */
export const routeSyncTo = async (page, site) => {
  await page.context().route((url) => url.hostname === SYNC_HOST, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    try {
      const response = await fetch(`${site.origin}${url.pathname}${url.search}`, {
        method: request.method(),
        headers: Object.fromEntries(Object.entries(request.headers()).filter(([name]) => !['host', 'origin', 'referer', 'content-length'].includes(name.toLowerCase()) && !name.startsWith(':'))),
        body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postDataBuffer() ?? undefined,
      })
      const headers = Object.fromEntries(response.headers.entries())
      delete headers['content-encoding']
      delete headers['content-length']
      await route.fulfill({ status: response.status, headers: { ...headers, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }, body: Buffer.from(await response.arrayBuffer()) })
    } catch (error) {
      await route.abort('connectionrefused')
    }
  })
}

/**
 * The same redirect at network level: a local TLS front stands in for the sync host, so responses stream and the app's
 * push channel (GET /events) works as in production. routeSyncTo cannot do that: it answers a request only once its body
 * is complete, which an event stream never is, so behind it the app polls every 90 s. Use one front per app; pass
 * `front.args` to launch(). `setOnline(false)` cuts the app's connections and refuses new ones until it is switched on.
 * `refuseLarger(bytes)` breaks off uploads above that size, as a line too slow for them would; 0 lets all through.
 * `uploads` lists what the app sent of files (whole, or the chunks of a big one): when its answer came, the status and
 * the size; `id` names the file, `file` is true for the request that completes it.
 */
export const startSyncFront = async (site, directory) => {
  const key = path.join(directory, 'sync-front.key')
  const cert = path.join(directory, 'sync-front.crt')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${SYNC_HOST}`, '-addext', `subjectAltName=DNS:${SYNC_HOST}`, '-keyout', key, '-out', cert], { encoding: 'utf8' })
  if (made.status !== 0) throw new Error(`openssl made no certificate: ${made.error?.message ?? made.stderr}`)
  const target = new URL(site.origin)
  const sockets = new Set()
  const uploads = []
  let online = true
  let largest = 0
  // An artificial delay for the live-note requests (joining a shared note), so a test hits that moment every time.
  let liveDelayMs = 0
  // The same for the request a join starts with (its room), which no timeout of the join cuts short: the note stays locked.
  let roomDelayMs = 0
  const server = createTlsServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
    if (liveDelayMs > 0 && /\/shares\/[^/]+\/live\/[^/?]+/u.test(request.url)) { const wait = liveDelayMs; setTimeout(() => forward(request, response), wait); return }
    if (roomDelayMs > 0 && /\/shares\/[^/]+\/live-room\b/u.test(request.url)) { setTimeout(() => forward(request, response), roomDelayMs); return }
    forward(request, response)
  })
  const forward = (request, response) => {
    if (largest > 0 && Number(request.headers['content-length']) > largest) { request.socket.destroy(); return }
    const upstream = httpRequest({ host: target.hostname, port: target.port, method: request.method, path: request.url, headers: request.headers }, (answer) => {
      if (['PUT', 'PATCH', 'POST'].includes(request.method) && /\/files\//u.test(request.url)) uploads.push({ at: Date.now(), status: answer.statusCode, bytes: Number(request.headers['content-length']) || 0, id: /\/files\/([^/?]+)/u.exec(request.url)[1], file: request.method === 'PUT' || request.url.endsWith('/complete') })
      response.writeHead(answer.statusCode, answer.headers)
      answer.pipe(response)
      answer.on('error', () => response.destroy())
    })
    upstream.on('error', () => response.destroy())
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
  }
  server.on('connection', (socket) => {
    if (!online) { socket.destroy(); return }
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
  })
  server.on('tlsClientError', () => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    args: [`--host-resolver-rules=MAP ${SYNC_HOST} 127.0.0.1:${server.address().port}`, '--ignore-certificate-errors'],
    uploads,
    setLiveDelay: (ms) => { liveDelayMs = ms },
    refuseLarger: (bytes) => { largest = bytes },
    setRoomDelay: (ms) => { roomDelayMs = ms },
    setOnline: (value) => { online = value; if (!value) for (const socket of [...sockets]) socket.destroy() },
    stop: () => new Promise((resolve) => { online = false; for (const socket of [...sockets]) socket.destroy(); server.close(resolve) }),
  }
}
