// Automated runs never send diagnostics to the real server:
// 1. every script that starts Electron or a packaged build sets FANOTES_TEST_RUN (scripts/lib/test-run.cjs, also part
//    of scripts/lib/desktop-flow.mjs) and passes its environment on;
// 2. the app recognises a test run from the flag and from signs no user's install shows, and a normal install is none;
// 3. a service in a test run collects but never sends, not even with every switch on.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const scripts = path.dirname(fileURLToPath(import.meta.url))
const { createDiagnosticsService, isTestRun, TEST_RUN_ENV } = require('../electron/diagnostics.cjs')

const ELECTRON = /electronBinary|electron\/dist|dist\/electron|'electron', 'dist'|\.bin\/electron|'\.bin', 'electron'|linux-unpacked|win-unpacked|_electron\b|require\('electron'\)|from 'electron'|AppImage|FANOTES_(?:APP|BINARY|EXECUTABLE)\b/u
const STARTS = /\bspawn(?:Sync)?\(|\bexecFile(?:Sync)?\(|\.launch\(/u
const FLAG = /(?:import|require\()\s*['"][./a-z-]*\/(?:test-run\.cjs|desktop-flow\.mjs)['"]|from\s+['"][./a-z-]*\/desktop-flow\.mjs['"]/u
/** Build tools: they pack or inspect files and never start the app. */
const NEVER_START = new Set(['beta-platform-assets.mjs', 'harden-appimage.cjs', 'pack-linux-portable.cjs', 'check-build-scripts.mjs', 'check-release-publish.mjs', 'check-test-run-flag.mjs'])

const files = fs.readdirSync(scripts, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.[mc]js$/u.test(entry.name))
  .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
const launches = (source) => ELECTRON.test(source) && STARTS.test(source)
const problemOf = (source) => {
  if (!launches(source) && !FLAG.test(source)) return ''
  if (!FLAG.test(source)) return "starts Electron without the test flag: load './lib/test-run.cjs' first"
  // An environment built from scratch would drop the flag.
  if (/spawn(?:Sync)?\([^;]{0,400}?\benv: ?\{(?![^}]*\.\.\.)[^}]*\}/u.test(source) && !source.includes(TEST_RUN_ENV)) return `starts a process with an environment of its own and without ${TEST_RUN_ENV}`
  return ''
}

// The rule itself: it must see the two mistakes it is here for.
assert.match(problemOf("const bin = 'node_modules/electron/dist/electron'\nspawn(bin, ['.'])"), /without the test flag/u)
assert.match(problemOf("import './lib/test-run.cjs'\nspawn('node_modules/electron/dist/electron', ['.'], { env: { HOME: home } })"), /environment of its own/u)
assert.equal(problemOf("import './lib/test-run.cjs'\nspawn('node_modules/electron/dist/electron', ['.'], { env: { ...process.env, HOME: home } })"), '')

let covered = 0
const problems = []
for (const file of files) {
  const name = path.relative(scripts, file)
  if (NEVER_START.has(name)) continue
  const source = fs.readFileSync(file, 'utf8')
  const problem = problemOf(source)
  if (problem) problems.push(`scripts/${name}: ${problem}`)
  else if (FLAG.test(source)) covered += 1
}
assert.deepEqual(problems, [], problems.join('\n'))
assert.ok(covered > 100, `the scan found the launching scripts (${covered})`)

const user = { env: { HOME: '/home/someone', DISPLAY: ':0', CI: 'true', APPIMAGE: '/home/someone/FaNotes.AppImage', FANOTES_OZONE: 'x11' }, argv: ['/opt/FaNotes/fanotes', '--ozone-platform=wayland', '--user-data-dir=/home/someone/.config/other', 'note.fanote'], packaged: true }
assert.equal(isTestRun(user), false, 'a normal install is no test run (a CI variable or an own profile folder alone proves nothing)')
for (const [why, change] of [
  ['the flag', { env: { ...user.env, [TEST_RUN_ENV]: '1' } }],
  ['a test harness variable', { env: { ...user.env, FANOTES_TEST_DIALOGS: '/tmp/x' } }],
  ['a GitHub runner', { env: { ...user.env, GITHUB_ACTIONS: 'true' } }],
  ['remote control', { argv: [...user.argv, '--remote-debugging-port=0'] }],
  ['remote control over a pipe', { argv: [...user.argv, '--remote-debugging-pipe'] }],
  ['a source checkout', { packaged: false }],
]) assert.equal(isTestRun({ ...user, ...change }), true, `${why} marks a test run`)

const runOnce = async (testRun) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-testrun-'))
  let posts = 0
  let deletes = 0
  const service = createDiagnosticsService({
    dir,
    testRun,
    getSettings: () => ({ diagnosticsEnabled: true, diagnosticsCrashes: true, diagnosticsLogs: true, diagnosticsPerf: true, diagnosticsUsage: true, diagnosticsSettingsVersion: 1, diagnosticsNoticeSeen: true }),
    appInfo: () => ({ version: '2026.12.1', platform: 'linux', arch: 'x64', language: 'de' }),
    isOnline: () => true,
    isIdle: () => true,
    post: async () => { posts += 1; return { status: 202 } },
  })
  service.recordStartup(900)
  assert.ok(service.preview().perf.startup, 'the run still collects, so the checks can look at it')
  await service.send({ ignoreIdle: true })
  await service.deleteRemote(async () => { deletes += 1; return { status: 200 } })
  service.stop?.()
  fs.rmSync(dir, { recursive: true, force: true })
  return posts + deletes
}
assert.equal(await runOnce(true), 0, 'a test run never reaches the server')
assert.ok(await runOnce(false) > 0, 'the same run without the flag does')

console.log(`test-run flag ok: ${covered} scripts`)
