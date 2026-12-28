// Runs the checks listed in scripts/ci-fast-checks.txt and reports all failures at the end.
//
// These are the checks that need neither a browser, nor Electron, nor a built site, nor the network and finish in a few
// seconds each (source-contract guards, vite `ssrLoadModule` logic checks, pure node checks). They used to run only by
// hand, and by hand they rotted: a refactor renamed a symbol, nobody ran the check, and the next person found a red
// script that guarded nothing. CI runs this runner on every change to the app (see .github/workflows/ink-stable.yml).
//
// A check that could not run (no browser, a missing tool) exits with 77. Such a check guarded nothing, so it counts as a
// failure here: either the list is the wrong place for it or the runner misses something.
//
// On GitHub (CI) every check runs, one after the other. On a computer with the job queue (`heavy`, `heavy-cache`) only the
// checks run whose files changed since they last passed: `heavy-cache tests` records which files each check opens, looks
// for or lists, so no list has to be kept. Checks that failed, say that they skipped something or read the git history
// always run. `--all` runs every check there too: use it before a release.
//
// Usage: node scripts/run-fast-checks.mjs [name-filter] [--all]
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const appRoot = join(here, '..')
const all = process.argv.includes('--all') || Boolean(process.env.CI)
const filter = process.argv.slice(2).find((word) => !word.startsWith('--')) ?? ''
const checks = readFileSync(join(here, 'ci-fast-checks.txt'), 'utf8')
  .split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#') && line.includes(filter))
const NODE_FLAGS = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON']
const LIMIT_SECONDS = 120

if (!all && spawnSync('sh', ['-c', 'command -v heavy && command -v heavy-cache'], { stdio: 'ignore' }).status === 0) {
  console.log(`Only the checks whose files changed since they last passed (of ${checks.length}). All of them: --all`)
  // The environment counts too. `npm run` adds these three, and they mean nothing to a check.
  const { NODE, COLOR, INIT_CWD, ...environment } = process.env
  const folder = mkdtempSync(join(tmpdir(), 'fanotes-fast-checks-'))
  let result
  try {
    writeFileSync(join(folder, 'list.txt'), `${checks.join('\n')}\n`)
    result = spawnSync('heavy', ['--pool', 'medium', '--label', 'fanotes fast checks', 'heavy-cache', 'tests',
      '--list', join(folder, 'list.txt'), '--limit', String(LIMIT_SECONDS), '--jobs', '2', '--',
      process.execPath, ...NODE_FLAGS, 'scripts/{}'], { cwd: appRoot, stdio: 'inherit', env: { ...environment, TZ: 'Europe/Zurich' } })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const failures = []
const started = Date.now()
for (const entry of checks) {
  // A line may start with `KEY=value` words (`VITE_FANOTES_VIEWPORT_RASTER=1 check-ink-stroke.mjs`): the same check under a flag.
  const words = entry.split(/\s+/)
  const name = words.pop()
  const flags = Object.fromEntries(words.map((word) => word.split('=')))
  const begin = Date.now()
  const result = spawnSync(process.execPath, [
    ...NODE_FLAGS, join(here, name),
  ], { cwd: appRoot, encoding: 'utf8', timeout: LIMIT_SECONDS * 1000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TZ: 'Europe/Zurich', ...flags } })
  const seconds = ((Date.now() - begin) / 1000).toFixed(1)
  if (result.status === 0) {
    console.log(`ok    ${entry} (${seconds}s)`)
    continue
  }
  const skipped = result.status === 77
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').filter((line) => line.trim()).slice(-25).join('\n')
  console.log(`${skipped ? 'SKIP ' : 'FAIL '} ${entry} (${seconds}s)${result.error ? ` ${result.error.message}` : ''}\n${output}\n`)
  failures.push(skipped ? `${entry} (skipped, nothing was checked)` : entry)
}
console.log(`\n${checks.length - failures.length}/${checks.length} checks passed in ${((Date.now() - started) / 1000).toFixed(0)}s`)
if (failures.length) {
  console.log(`failed: ${failures.join(', ')}`)
  process.exit(1)
}
