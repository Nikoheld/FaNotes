// The profiling switch (electron/cpu-profile.cjs): `--fanotes-profile=N` (also FANOTES_INSPECT=1 and SIGUSR2) makes the
// real app write a main-process and a window .cpuprofile plus the event-loop delay summary into its logs folder, with
// no inspector port open. Real Electron under Xvfb with a temp profile.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !xvfb ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`cpu profile: skipped (${skip})`); process.exit(77) }

const profile = createProfile('cpu-profile-')
const app = launch(profile, ['--fanotes-profile=5'])
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const logs = path.join(profile.userData, 'logs')
  const files = () => (fs.existsSync(logs) ? fs.readdirSync(logs) : [])
  await until(() => files().some((name) => /^fanotes-profile-.*\.json$/u.test(name)), 'profile written', 60_000, 500)
  const names = files()
  const main = names.find((name) => /^fanotes-main-.*\.cpuprofile$/u.test(name))
  const renderer = names.find((name) => /^fanotes-renderer-.*\.cpuprofile$/u.test(name))
  assert.ok(main, `a main-process profile in ${names.join(', ')}`)
  assert.ok(renderer, `a window profile in ${names.join(', ')}`)
  for (const name of [main, renderer]) {
    const parsed = JSON.parse(fs.readFileSync(path.join(logs, name), 'utf8'))
    assert.ok(Array.isArray(parsed.nodes) && parsed.nodes.length > 5 && Array.isArray(parsed.samples) && parsed.samples.length > 10, `${name} is a cpuprofile`)
  }
  const summary = JSON.parse(fs.readFileSync(path.join(logs, names.find((name) => /^fanotes-profile-.*\.json$/u.test(name))), 'utf8'))
  assert.ok(summary.mainLoopDelayMs && Number.isFinite(summary.mainLoopDelayMs.max), 'the loop delay summary')
  // No inspector port: nothing listens on the default one.
  const inspector = await fetch('http://127.0.0.1:9229/json/list').then(() => true, () => false)
  assert.equal(inspector, false, 'no inspector port is open')
  console.log('cpu profile: ok', JSON.stringify({ files: names.length, loopMaxMs: Math.round(summary.mainLoopDelayMs.max) }))
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(0)
