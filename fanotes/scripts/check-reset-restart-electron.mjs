// Real Electron: "Reset app data" in an AppImage closes FaNotes and opens it again, with the notes kept.
// An AppImage runs from a temporary mount that is gone once the app has ended. The stand-in below does the same: it runs
// a hard-linked Electron from a folder it removes afterwards, ends Electron's own restart helper (it runs from
// the mount and died with it in a real AppImage), and names itself in APPIMAGE. Needs `vite build`, xvfb-run
// and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const skipReason = process.platform !== 'linux' ? 'Linux only'
  : process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
    : !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
      : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
        : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`reset restart: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('reset restart: skipped (no playwright-core)'); process.exit(77) }

const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const profile = createProfile('reset-restart-', { theme: 'dark' })
fs.writeFileSync(path.join(profile.vault, 'Erste.md'), '# Erste\n')
fs.mkdirSync(path.join(profile.userData, 'sync'), { recursive: true })
fs.writeFileSync(path.join(profile.userData, 'sync', 'kept.json'), '{}\n')

// Hard links are quick; on another file system the folder is copied.
const appImage = path.join(profile.temporary, 'FaNotes.AppImage')
const starts = path.join(profile.temporary, 'starts.log')
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`
fs.writeFileSync(appImage, `#!/bin/bash
mount=$(mktemp -d ${quote(path.join(profile.temporary, 'mount-XXXXXX'))})
cp -al ${quote(path.dirname(fs.realpathSync(electronBinary)))} "$mount/app" 2>/dev/null || cp -a ${quote(path.dirname(fs.realpathSync(electronBinary)))} "$mount/app"
export APPIMAGE=${quote(appImage)}
echo "$*" >> ${quote(starts)}
"$mount/app/electron" ${quote(root)} --no-sandbox "$@" &
main=$!
# Electron's restart helper is a child from the same mount and does not outlive it.
while kill -0 "$main" 2>/dev/null; do
  for child in $(cat /proc/"$main"/task/*/children 2>/dev/null); do
    case "$(tr '\\0' ' ' < "/proc/$child/cmdline" 2>/dev/null)" in *--type=relauncher*) kill -KILL "$child" 2>/dev/null ;; esac
  done
  sleep 0.02
done
wait "$main"
code=$?
mv "$mount/app" "$mount/gone"
exit $code
`, { mode: 0o755 })
const startLines = () => { try { return fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean) } catch { return [] } }
const instance = () => {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(profile.userData, 'updates', 'app-instance.json'), 'utf8'))
    process.kill(value.pid, 0)
    return value.pid
  } catch { return null }
}

const app = launch(profile, [], { command: [appImage, '--remote-debugging-port=0', '--use-gl=angle'], keepDisplay: true })
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const first = instance()
  check('FaNotes runs from the stand-in mount', first !== null && fs.readlinkSync(`/proc/${first}/exe`).includes('/mount-'))
  app.ending = true
  await connected.page.evaluate(() => { void window.fanotes.resetAppData() })
  let second = null
  for (const end = Date.now() + 40_000; Date.now() < end && !second; await sleep(200)) {
    const pid = instance()
    if (pid && pid !== first) second = pid
  }
  check('FaNotes comes back by itself after the reset', second !== null, `starts: ${JSON.stringify(startLines())}`)
  await sleep(3000)
  check('and stays open', second !== null && instance() === second)
  check('with the switches it was started with', startLines().length === 2 && startLines()[1].includes('--use-gl=angle') && !startLines()[1].includes('remote-debugging'), JSON.stringify(startLines()))
  check('the reset was carried out', !fs.existsSync(path.join(path.dirname(profile.userData), '.fanotes-reset-pending.json')))
  const config = path.join(profile.userData, 'config.json')
  check('the settings are gone', !fs.existsSync(config) || JSON.parse(fs.readFileSync(config, 'utf8')).settings?.theme !== 'dark')
  check('the notes and the sync account are kept', fs.readFileSync(path.join(profile.vault, 'Erste.md'), 'utf8') === '# Erste\n' && fs.existsSync(path.join(profile.userData, 'sync', 'kept.json')))
} finally {
  await stop(app, browser)
  // The restarted app has a session of its own (it was started detached).
  const pid = instance()
  if (pid) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  await sleep(500)
  profile.dispose()
}
console.log(`reset restart: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
