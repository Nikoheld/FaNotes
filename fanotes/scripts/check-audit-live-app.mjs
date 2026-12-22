// The connection between the audit tools and the running app (docs/AUDIT.md), in the real app: nothing listens while the
// access is off, no port is opened while it is on, the five tools answer, and one click ends it in the middle of a call.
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
if (skipReason) { console.log(`audit live app: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('audit live app: skipped (no playwright-core)'); process.exit(0) }
const { ok, failed } = createReporter()
setTimeout(() => { console.error('audit live app: timed out'); process.exit(1) }, 200_000).unref()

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
const start = async () => { app = launch(profile, []); ({ browser, page } = await connect(app)); await dismissNotices(page) }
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

  await switchOn()
  const on = open()
  ok('on: one socket, and no port that was not there before', on.sockets === 1 && JSON.stringify(on.ports) === JSON.stringify(before.ports), JSON.stringify([before, on]))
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
  ok('and nothing listens or lies there any more', after.sockets === 0 && left().length === 0 && !fs.existsSync(place) && JSON.stringify(after.ports) === JSON.stringify(before.ports), JSON.stringify([after, left()]))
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
  await start()
  await barShown(true)
  await until(() => fs.existsSync(path.join(folder, 'live.json')) && fs.readFileSync(path.join(folder, 'live.json'), 'utf8') !== old, 'the app listens again')
  ok('the next start listens again, with another key', (await say('live-state', '--json')).data?.window.answers === true && open().sockets === 1)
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
