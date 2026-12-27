// Real Electron check: a profile still on the old 325 % zoom limit moves to the 800 % default once; a chosen
// limit stays; a fresh profile starts at 800 %. The migrated value is written back to config.json.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`zoom-max-migration: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, quit } = flow

const cases = [
  ['old default 325 moves to 800', { viewZoomMax: 325 }, 800],
  ['a chosen 450 stays', { viewZoomMax: 450 }, 450],
  ['a fresh profile starts at 800', {}, 800],
]
for (const [label, settings, expected] of cases) {
  const profile = createProfile('zoom-max-migration-', settings)
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    await sleep(1500)
    await quit(app, connected.page)
    const saved = JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings
    assert.equal(saved.viewZoomMax ?? 800, expected, label)
    assert.equal(saved.viewZoomMaxMigrated, true, `${label}: marked as migrated`)
    console.log(`PASS ${label}`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}
