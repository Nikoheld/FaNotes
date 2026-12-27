// The connection between the audit tools and the running app (docs/AUDIT.md), in the real app: nothing listens while the
// access is off, no port is opened while it is on, the six tools answer, and one click ends it in the middle of a call. A
// picture of the window is refused while anything but notes is open, and gone when the access ends.
// FANOTES_AUDIT_SHOTS=<folder> keeps the picture.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only. Linux.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : process.platform !== 'linux' || !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`audit live app: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('audit live app: skipped (no playwright-core)'); process.exit(77) }
const { ok, failed } = createReporter()
setTimeout(() => { console.error('audit live app: timed out'); process.exit(1) }, 280_000).unref()

const profile = createProfile('audit-live-', { theme: 'light' })
fs.writeFileSync(path.join(profile.vault, 'Geheimplan.md'), '# Geheimplan\n\nMein Tagebuch.\n')
fs.writeFileSync(path.join(profile.vault, 'Zweite.md'), '# Zweite\n\nText.\n')
const folder = path.join(profile.userData, '.audit')
const questions = () => { try { return fs.readFileSync(`${profile.dialogs}.messages`, 'utf8').split('\n').filter(Boolean).length } catch { return 0 } }
const left = () => fs.readdirSync(folder).filter((name) => name.startsWith('live'))

let app
let browser
let page
/** The processes of this app, and what they hold open: ports, and sockets that listen under a name in the profile. */
const processes = () => spawnSync('ps', ['-eo', 'pid=,pgid='], { encoding: 'utf8' }).stdout.split('\n').map((line) => line.trim().split(/\s+/u).map(Number)).filter(([, group]) => group === app.child.pid).map(([pid]) => pid)
const open = () => {
  const inodes = new Set(processes().flatMap((pid) => { try { return fs.readdirSync(`/proc/${pid}/fd`).map((name) => { try { return /^socket:\[(\d+)\]$/u.exec(fs.readlinkSync(`/proc/${pid}/fd/${name}`))?.[1] } catch { return undefined } }) } catch { return [] } }).filter(Boolean))
  const rows = (name) => fs.readFileSync(`/proc/net/${name}`, 'utf8').split('\n').slice(1).map((line) => line.trim().split(/\s+/u))
  return {
    // Listening ones (state 0A) and every socket of UDP.
    ports: ['tcp', 'tcp6', 'udp', 'udp6'].flatMap((name) => rows(name).filter((row) => inodes.has(row[9]) && (name.startsWith('udp') || row[3] === '0A')).map((row) => `${name} ${row[1]}`)).sort(),
    // The profile can lie deep, so its path is only looked at from the end.
    sockets: rows('unix').filter((row) => inodes.has(row[6]) && /\.audit\/live\/|\/fanotes-audit-/u.test(row[7] ?? '')).length,
  }
}
const start = async (...more) => { app = launch(profile, more); ({ browser, page } = await connect(app)); await dismissNotices(page) }
const barShown = (shown) => until(async () => await page.evaluate(() => Boolean(document.querySelector('.audit-bar'))) === shown, shown ? 'the bar' : 'no bar')
const switchOn = async () => {
  profile.answerDialogs({ message: [...Array(questions()).fill(0), 1] })
  await page.evaluate(() => window.fanotes.audit.access.ask(15))
  await barShown(true)
  await until(() => fs.existsSync(path.join(folder, 'live.json')), 'the app listens')
}

try {
  await start()
  const { tool } = await page.evaluate(() => window.fanotes.audit.access.status())
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', XDG_CONFIG_HOME: profile.configHome, HOME: profile.home }
  /** As an agent starts it. Resolves to the answer, or to its lines with `{ code, ms }`. */
  const say = (...argv) => new Promise((resolve) => {
    const from = performance.now()
    const child = spawn(electronBinary, [tool.entryPath, ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
    let text = ''
    child.stdout.on('data', (part) => { text += part })
    child.on('close', () => { let answer; try { answer = JSON.parse(text) } catch { answer = { ok: false, text } } resolve(Object.assign(answer, { ms: performance.now() - from })) })
  })
  await sleep(500)
  const before = open()
  ok('off: nothing listens and nothing lies in the profile', before.sockets === 0 && left().length === 0 && (await say('live-state')).error?.code === 'audit-off', JSON.stringify([before, left()]))

  /** Chromium closes ports of its own meanwhile (a request over UDP that is done); a new one is never right. The one that stays is the DevTools port of this check. */
  const noNew = (ports) => ports.every((port) => before.ports.includes(port))

  await switchOn()
  const on = open()
  ok('on: one socket, and no port that was not there before', on.sockets === 1 && noNew(on.ports), JSON.stringify([before, on]))
  const { place } = JSON.parse(fs.readFileSync(path.join(folder, 'live.json'), 'utf8'))
  ok('only this user reaches it', (fs.statSync(path.dirname(place)).mode & 0o777) === 0o700 && (fs.statSync(place).mode & 0o777) === 0o600 && (fs.statSync(path.join(folder, 'live.json')).mode & 0o777) === 0o600)

  await openFile(page, 'Geheimplan')
  await sleep(600)
  const plain = await say('live-state', '--json')
  ok('live_state: window, processes, open note and sync, without a name', plain.ok && plain.source === 'app' && plain.data.window.answers && plain.data.window.bar && plain.data.windows[0]?.kind === 'main' && plain.data.processes.some((item) => item.kind === 'main' && item.megabytes > 20) && /^n-/u.test(plain.data.openNote?.note) && plain.data.sync?.signedIn === false && !/Geheimplan/u.test(JSON.stringify(plain)), JSON.stringify(plain).slice(0, 900))
  const named = await say('live-state', '--names', '--json')
  ok('and with it when it is asked for', Object.values(named.data?.userContent?.names ?? {}).includes('Geheimplan.md'), JSON.stringify(named).slice(0, 300))
  ok('check_sync says that nobody is signed in', (({ data }) => data?.compared === false && data.why === 'signed-out')(await say('check-sync', '--json')))

  // The journal as it happens, with every call between window and app.
  const detail = await say('log-level', '--minutes', '1', '--json')
  ok('log_level: more for a minute', detail.data?.level === 'debug' && Date.parse(detail.data.until) - Date.now() < 61_000, JSON.stringify(detail).slice(0, 300))
  const { next } = await say('log-follow', '--wait', '0', '--json')
  const follows = say('log-follow', '--after', next, '--areas', 'ipc', '--wait', '15', '--json')
  await sleep(900)
  await openFile(page, 'Zweite')
  const news = await follows
  ok('log_follow: what just happened comes at once', news.ok && news.data.entries.length > 0 && news.ms < 14_000 && news.data.entries.every((entry) => entry.area === 'ipc') && !/Zweite/u.test(JSON.stringify(news)), JSON.stringify(news).slice(0, 500))
  await say('log-level', '--level', 'info')

  const recording = say('performance-trace', '--seconds', '5', '--json')
  await sleep(1500)
  const from = performance.now()
  await openFile(page, 'Geheimplan')
  const took = performance.now() - from
  const trace = await recording
  ok('performance_trace: main process and window, only functions of the app by name', trace.ok && trace.data.main.hottest.length > 0 && trace.data.window?.hottest.length > 0 && trace.data.main.hottest.some((row) => /\.cjs$/u.test(row.file)) && !JSON.stringify(trace).includes(profile.vault), JSON.stringify(trace).slice(0, 700))
  ok('the app goes on meanwhile', took < 5000, `${Math.round(took)} ms`)

  // The window. Its words first, then a picture.
  const kept = path.join(folder, 'kept')
  const pictures = () => { try { return fs.readdirSync(kept).filter((name) => name.endsWith('.png')) } catch { return [] } }
  const tree = await say('window-snapshot', '--limit', '500', '--json')
  const seen = JSON.stringify(tree)
  ok('window_snapshot: the parts with the words of the app, of the note only its length', tree.ok && tree.data.width > 300 && tree.data.parts.length > 20 && /Einstellungen/u.test(seen) && tree.data.parts.some((part) => part.role === 'note-text' && part.characters > 5) && !/Geheimplan|Zweite|Tagebuch/u.test(seen), seen.slice(0, 1500))
  const words = JSON.stringify(await say('window-snapshot', '--text', '--limit', '500', '--json'))
  ok('names only on request, the text of the note not even then', /Geheimplan/u.test(words) && /Zweite/u.test(words) && !/Tagebuch/u.test(words), words.slice(0, 600))
  // A message of the app is a layer too; they go by themselves.
  await until(async () => await page.locator('.toast').count() === 0, 'no message on the screen', 20_000).catch(() => {})
  ok('a picture only for who asks for text', (await say('window-snapshot', '--mode', 'picture', '--json')).error?.code === 'refused' && pictures().length === 0)
  // How long the main process is held up: one call after the other, each measured in the window.
  await page.evaluate(() => { window.slowest = 0; window.asking = true; void (async () => { while (window.asking) { const from = performance.now(); await window.fanotes.audit.access.state(); window.slowest = Math.max(window.slowest, performance.now() - from) } })() })
  const picture = await say('window-snapshot', '--mode', 'picture', '--text', '--json')
  const slowest = await page.evaluate(() => { window.asking = false; return window.slowest })
  const png = pictures().length === 1 ? fs.readFileSync(path.join(kept, pictures()[0])) : Buffer.alloc(24)
  ok('a picture of the window with a note open', picture.ok && png.length > 8000 && png.length === picture.data.bytes && png.readUInt32BE(16) === picture.data.width && picture.data.width <= 1600 && (fs.statSync(path.join(kept, pictures()[0])).mode & 0o777) === 0o600, JSON.stringify(picture).slice(0, 400))
  // Not empty and not black: many colours, and most of it as bright as the light theme.
  const look = await page.evaluate(async (base64) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))], { type: 'image/png' })).catch(() => null)
    if (!image) return { colours: 0, bright: 0 }
    const canvas = new OffscreenCanvas(image.width, image.height)
    const pen = canvas.getContext('2d')
    pen.drawImage(image, 0, 0)
    const { data } = pen.getImageData(0, 0, image.width, image.height)
    const colours = new Set()
    let bright = 0
    for (let at = 0; at < data.length; at += 4) { colours.add((data[at] << 16) | (data[at + 1] << 8) | data[at + 2]); if (data[at + 1] > 200) bright += 1 }
    return { colours: colours.size, bright: bright / (data.length / 4) }
  }, png.toString('base64'))
  ok('and the window is really in it', look.colours > 30 && look.bright > 0.5, JSON.stringify(look))
  console.log(`  the main process was held up for ${Math.round(slowest)} ms at most (${picture.data?.width}x${picture.data?.height}, ${Math.round(png.length / 1024)} KB)`)
  if (process.env.FANOTES_AUDIT_SHOTS) fs.writeFileSync(path.join(process.env.FANOTES_AUDIT_SHOTS, 'window-picture.png'), png)
  /** What a picture says while something else is open; the list says no word of it that is not the app's own. */
  const closedBy = async (name, why, open, close, secret) => {
    const count = pictures().length
    await open()
    await sleep(400)
    // One after the other: two at once is `busy`.
    const asked = await say('window-snapshot', '--mode', 'picture', '--text', '--json')
    const list = await say('window-snapshot', '--text', '--limit', '500', '--json')
    const right = { reason: asked.error?.code === 'refused' && why.test(asked.error.message), noFile: pictures().length === count, list: list.ok === true, nothingListed: !(secret && JSON.stringify(list).includes(secret)) }
    ok(`no picture: ${name}`, Object.values(right).every(Boolean), JSON.stringify([right, asked, list.error]).slice(0, 500))
    await close()
    await sleep(300)
  }
  const [OTHER, PEOPLE] = [/Something is open/u, /who a note is shared with/u]
  const escape = () => page.keyboard.press('Escape')
  await closedBy('the settings', OTHER, () => page.locator('button[aria-label="Einstellungen öffnen"]').first().click(), escape)
  // The row in the tree: the one under "Zuletzt geöffnet" above it has no menu.
  const menu = (target, options) => async () => { await page.locator(target).first().click(options); await page.locator('[role="menu"]').first().waitFor({ state: 'visible', timeout: 5000 }) }
  await closedBy('the menu of a note', OTHER, menu('.file-tree__entry-button[data-path="Zweite.md"]', { button: 'right' }), escape)
  await closedBy('the menu of a tab', OTHER, menu('.note-tab', { button: 'right' }), escape)
  await closedBy('the menu of the toolbar', OTHER, menu('button[aria-label="Weitere Notizaktionen"]'), escape)
  const put = (html, into) => page.evaluate(([html, into]) => { const box = document.createElement('div'); box.id = 'probe'; box.innerHTML = html; document.querySelector(into).append(box) }, [html, into])
  const away = () => page.evaluate(() => document.querySelector('#probe')?.remove())
  for (const [name, why, html, into] of [
    ['a password field', /password field/u, '<input type="password" value="Probewort">', '.sidebar'], ['another page in a frame', /page of its own/u, '<iframe srcdoc="Probewort" width="100" height="60"></iframe>', '.sidebar'], ['who shares with the owner', PEOPLE, '<ul class="shared-with-me__list"><li>Probewort</li></ul>', '.sidebar'],
    // As SharePresence.tsx, LivePeople.tsx, DrawingBoard.tsx, the cursors of y-codemirror.next and FileTree.tsx draw them.
    ['who edits a note', PEOPLE, '<div class="share-presence"><button type="button" class="share-presence-button" aria-label="Probewort bearbeitet gerade"><span class="share-avatar-slot"><span class="share-avatar">P</span></span></button></div>', '.tabs-bar'],
    ['who is in a note', PEOPLE, '<div class="live-people"><span class="live-avatar" title="Probewort ist gerade in dieser Notiz">P</span></div>', '.toolbar-end'],
    ['the pen of somebody', PEOPLE, '<div class="live-pen-layer" aria-hidden="true"><div class="live-pen" style="left:40%;top:40%"><span>Probewort</span></div></div>', '.editor-split'],
    ['the cursor of somebody', PEOPLE, '<span class="cm-ySelectionCaret"><div class="cm-ySelectionInfo">Probewort</div></span>', '.editor-split'],
    ['the folder of a share', PEOPLE, '<button type="button" data-path="Mit mir geteilt/Probewort"><span class="file-tree__name">Probewort</span></button>', '.sidebar'],
    ['that folder while it is renamed', PEOPLE, '<div data-renaming="Mit mir geteilt/Probewort"><input aria-label="Probewort umbenennen" value="Probewort"></div>', '.sidebar'],
    ['a note of a share in the overview', PEOPLE, '<button type="button" data-path="Mit mir geteilt/Probewort/Blatt.md"><strong>Blatt</strong> <span>Mit mir geteilt / Probewort</span></button>', '.sidebar'],
    ['words of a style sheet without a size', OTHER, '<style>#words::before { content: "Probewort" }</style><section id="words" style="height:0"></section>', '.app-body'],
    ['a dialog nobody knows', OTHER, '<div role="dialog">Probewort</div>', '.sidebar'], ['a layer nobody knows', OTHER, '<div style="position:fixed;top:90px;left:90px">Probewort</div>', 'body'], ['a part nobody knows', OTHER, '<section>Probewort</section>', '.app-body'], ['a part without a box', OTHER, '<section style="display:contents">Probewort</section>', '.app-body'], ['something that looks like a password', /looks like a password/u, '<p>Passwort: Sommer-2026-Haus</p>', '.sidebar'],
  ]) await closedBy(name, why, () => put(html, into), away, name === 'something that looks like a password' ? 'Sommer-2026-Haus' : 'Probewort')
  await closedBy('a window that changes all the time', /changes all the time/u, () => page.evaluate(() => { let step = 0; window.turning = setInterval(() => { document.querySelector('.app-shell').dataset.probe = String(step += 1) }, 4) }), () => page.evaluate(() => { clearInterval(window.turning); delete document.querySelector('.app-shell').dataset.probe }))
  // What is always there and empty refuses nothing, and a title is no word that can be read: the one of the cloud button holds an address.
  const again = async (name) => { const count = pictures().length; const asked = await say('window-snapshot', '--mode', 'picture', '--text', '--json'); ok(name, asked.ok === true && pictures().length === count + 1, JSON.stringify(asked).slice(0, 300)) }
  await put('<div style="position:fixed;inset:0"></div><div role="dialog"></div><div class="share-presence"><span class="sr-only">Probewort</span></div><button type="button" title="Sync · probe@example.org · Synchron" aria-label="probe@example.org"><svg width="12" height="12"></svg></button><img alt="probe@example.org" width="4" height="4">', '.sidebar')
  await again('a picture with empty layers, and one again after everything else is gone')
  const titles = JSON.stringify(await say('window-snapshot', '--text', '--limit', '500', '--json'))
  ok('no address out of a title or a label', titles.includes('"parts"') && !/probe@example|Probewort/u.test(titles), titles.slice(0, 300))
  await away()
  await page.keyboard.press('Control+d')
  await page.waitForSelector('.editor-toolbar.is-ink')
  await sleep(1500)
  // As laserPointer.ts puts them there while the laser is chosen.
  await page.evaluate(() => document.body.append(...[['canvas', 'lw-laser-layer'], ['div', 'lw-laser-dot']].map(([tag, name]) => Object.assign(document.createElement(tag), { className: name, textContent: '·' }))))
  await again('and one with the pen, and the laser')
  await page.evaluate(() => { for (const layer of document.querySelectorAll('body > .lw-laser-layer, body > .lw-laser-dot')) layer.remove() })

  // Closed in the moment of the look, on a page that takes long to draw: what `capturePage` gives first still shows it. The
  // layers are glass on glass, a few hundred milliseconds of work without a graphics card.
  const held = async (work) => { await page.evaluate(() => { window.slowest = 0; window.asking = true; void (async () => { while (window.asking) { const from = performance.now(); await window.fanotes.audit.access.state(); window.slowest = Math.max(window.slowest, performance.now() - from) } })() }); const done = await work(); return [done, await page.evaluate(() => { window.asking = false; return Math.round(window.slowest) })] }
  /** How much of a picture is red, in percent. */
  const redIn = async (asked) => (asked.ok ? page.evaluate(async (base64) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]))
    const pen = new OffscreenCanvas(image.width, image.height).getContext('2d')
    pen.drawImage(image, 0, 0)
    const { data } = pen.getImageData(0, 0, image.width, image.height)
    let count = 0
    for (let at = 0; at < data.length; at += 4) if (data[at] > 200 && data[at + 1] < 60 && data[at + 2] < 60) count += 1
    return Math.round(count / (data.length / 400))
  }, fs.readFileSync(path.join(kept, `${asked.data.file}.png`)).toString('base64')) : 0)
  const helpers = () => page.evaluate(() => {
    window.redLayer = () => {
      const layer = Object.assign(document.createElement('div'), { id: 'probe', textContent: 'Probewort' })
      layer.setAttribute('role', 'dialog')
      layer.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#f00'
      document.body.append(layer)
      return layer
    }
    window.glass = () => {
      const load = Object.assign(document.createElement('div'), { id: 'load' })
      load.innerHTML = Array.from({ length: 16 }, (_, index) => `<b style="position:absolute;left:${(index * 37) % 800}px;top:${(index * 53) % 500}px;width:300px;height:200px;filter:blur(${6 + index % 9}px);backdrop-filter:blur(9px);background:rgba(20,${index * 9},200,.2);mix-blend-mode:multiply"></b>`).join('')
      document.querySelector('.editor-split').append(load)
    }
    /** `work` in the moment the app asks the window `what`, once. */
    window.whenAsked = (what, work) => { const end = window.fanotes.audit.requests.onAsk((asked) => { if (asked.what === what) { end(); work() } }) }
  })
  const markGone = () => page.evaluate(() => document.querySelector('#audit-bar-root').childElementCount === 1)
  await helpers()
  const rounds = []
  for (let turn = 0; turn < 5; turn += 1) {
    await page.evaluate(() => { const layer = window.redLayer(); window.whenAsked('before-picture', () => { layer.remove(); window.glass() }) })
    await sleep(300)
    // Without this the check would pass also when the layer lies behind the app.
    const front = await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.id === 'probe')
    const [asked, slow] = await held(() => say('window-snapshot', '--mode', 'picture', '--text', '--json'))
    const red = await redIn(asked)
    rounds.push({ front, got: asked.ok ? 'a picture' : asked.error?.message, red, ms: Math.round(asked.ms), slow })
    await page.evaluate(() => document.querySelector('#load')?.remove())
    await sleep(300)
  }
  // On a machine that is slower than that there is none, and it says so.
  ok('what was closed just before is in no picture, also on a slow page', rounds.every(({ front, got, red }) => front && red < 5 && (got === 'a picture' || /still drawing/u.test(got ?? ''))), JSON.stringify(rounds))
  ok('and the mark is gone from the access bar', await markGone())
  // Opened after the look, at different moments, and closed again at once or not: in no picture either.
  const later = []
  for (const slow of [false, true]) for (const stays of [false, true]) for (const wait of [10, 40, 90]) {
    await page.evaluate(({ slow, stays, wait }) => { if (slow) window.glass(); window.whenAsked('before-picture', () => setTimeout(() => { const layer = window.redLayer(); window.shown = true; if (!stays) setTimeout(() => layer.remove(), 60) }, wait)) }, { slow, stays, wait })
    const asked = await say('window-snapshot', '--mode', 'picture', '--text', '--json')
    // Also when the picture was there first: the layer must not come into the next round.
    await until(() => page.evaluate(() => window.shown === true), 'the layer')
    later.push({ slow, stays, wait, got: asked.ok ? 'a picture' : asked.error?.message, red: await redIn(asked) })
    await page.evaluate(() => { window.shown = false; for (const one of document.querySelectorAll('#load, #probe')) one.remove() })
    await sleep(150)
  }
  ok('what is opened after the look is in no picture', later.every(({ got, red }) => red < 5 && (got === 'a picture' || /still drawing|Something is open|changes all the time/u.test(got ?? ''))) && later.some(({ got }) => got !== 'a picture'), JSON.stringify(later))
  // The second look fails: no picture, and the mark goes all the same.
  await page.evaluate(() => { const real = window.getComputedStyle; window.whenAsked('after-picture', () => { window.getComputedStyle = () => { window.getComputedStyle = real; throw new Error('probe') } }) })
  const broken = await say('window-snapshot', '--mode', 'picture', '--text', '--json')
  ok('a look that fails gives no picture and leaves no mark', broken.error?.code === 'timeout' && await markGone(), JSON.stringify(broken).slice(0, 300))

  // One click in the middle of a recording.
  const cut = say('performance-trace', '--seconds', '60', '--json')
  const waits = say('log-follow', '--wait', '20', '--level', 'error', '--json')
  await sleep(1500)
  const clicked = performance.now()
  await page.locator('.audit-bar button').click()
  const [first, second] = await Promise.all([cut, waits])
  const ended = performance.now() - clicked
  ok('one click ends calls that run', first.error?.code === 'stopped-by-owner' && second.error?.code === 'stopped-by-owner' && ended < 3000, JSON.stringify([first, second, Math.round(ended)]))
  await barShown(false)
  const after = open()
  ok('and nothing listens or lies there any more', after.sockets === 0 && left().length === 0 && !fs.existsSync(place) && noNew(after.ports), JSON.stringify([before, after, left()]))
  ok('the pictures are gone with the access', pictures().length === 0, pictures().join())
  const calls = fs.readdirSync(path.join(folder, 'access')).flatMap((name) => fs.readFileSync(path.join(folder, 'access', name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))).filter((line) => line.k === 'call')
  const count = (name) => calls.filter((line) => line.tool === name).length
  ok('every call stands in the log once', JSON.stringify(['live_state', 'check_sync', 'log_level', 'log_follow', 'performance_trace'].map(count)) === '[2,1,2,3,2]', JSON.stringify(calls.map((line) => [line.tool, line.ok])))

  // Killed: the next start goes on with the access, and listens again.
  await switchOn()
  const old = fs.readFileSync(path.join(folder, 'live.json'), 'utf8')
  app.ending = true
  process.kill(-app.child.pid, 'SIGKILL')
  await browser.close().catch(() => {})
  await sleep(300)
  ok('with the app killed, the tools that read files answer and the others say so', (await say('overview')).error === undefined && (await say('live-state')).error?.code === 'app-not-running')
  // And on another monitor: wide colours, two pixels for one.
  await start('--force-color-profile=display-p3-d65', '--force-device-scale-factor=2')
  await barShown(true)
  await until(() => fs.existsSync(path.join(folder, 'live.json')) && fs.readFileSync(path.join(folder, 'live.json'), 'utf8') !== old, 'the app listens again')
  ok('the next start listens again, with another key', (await say('live-state', '--json')).data?.window.answers === true && open().sockets === 1)
  await openFile(page, 'Geheimplan')
  await until(async () => await page.locator('.toast').count() === 0, 'no message on the screen', 20_000).catch(() => {})
  const sizes = []
  for (const [action, times] of [['reset', 1], ['out', 5], ['in', 3], ['reset', 1], ['in', 4], ['in', 4], ['reset', 1]]) {
    let zoom
    for (let time = 0; time < times; time += 1) zoom = await page.evaluate((action) => window.fanotes.uiZoom(action), action)
    await sleep(400)
    const asked = await say('window-snapshot', '--mode', 'picture', '--text', '--json')
    sizes.push({ zoom, ratio: await page.evaluate(() => devicePixelRatio), got: asked.ok ? 'a picture' : asked.error?.message, ms: Math.round(asked.ms), gone: await markGone() })
  }
  ok('a picture with wide colours, two pixels for one, and every zoom', sizes.every(({ got, gone }) => got === 'a picture' && gone) && new Set(sizes.map(({ zoom }) => zoom)).size > 3, JSON.stringify(sizes))
  await quit(app, page)
  await stop(app, browser)
  ok('closing FaNotes leaves nothing', left().length === 0, left().join(' '))
} catch (error) {
  ok('ran to the end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `audit live app: ${failed()} failed` : 'audit live app ok')
process.exit(failed() ? 1 : 0)
