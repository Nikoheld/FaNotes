#!/usr/bin/env node

// Which release checks already passed for a commit on main?
//
// The checks below run by themselves on every push to main (the newest commit wins). A release does not have to run
// them again: it asks this script. A check counts as green for commit X when its newest finished run on main tested X,
// or an ancestor of X with no difference in the files the check depends on (PATHS, the same list as the workflow's
// push filter; a version bump is no difference). Read-only.
//
//   node scripts/release/checks.mjs [--sha origin/main] [--only core,app] [--json] [--wait <minutes>] [--no-red]
//
// Exit code: 0 every check is green, 1 a check is red or missing, 3 a check is still running. With --no-red: 1 only
// when a check is red, else 0. Needs `gh` and a clone with history.

import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The desktop checks build the app and drive it, partly against the local sync server.
const desktop = [
  'fanotes/**',
  '!fanotes/docs/**',
  '!fanotes/*.md',
  'src/**',
  'package.json',
  'package-lock.json',
  'fanotes-site/*.mjs',
  '!fanotes-site/*.test.mjs',
]

const gradle = ['android/*.kts', 'android/*.properties', 'android/gradle/**', 'android/gradlew', '!android/*.md']
const core = ['android/core/**', ...gradle]
// The core tests read desktop sources, fixtures and the sync server; the Kanti+ server tests read a few desktop files.
const server = [
  'fanotes-site/**',
  'scripts/request-worker/**',
  'fanotes/src/lib/sync/**',
  'fanotes/public/share/**',
  'fanotes/resources/i18n/**',
  'fanotes/scripts/android-version-code.mjs',
  '!fanotes-site/**/*.md',
]

/** jobs: every one must have succeeded in the run (a skipped job is not a pass). */
export const CHECKS = Object.freeze({
  flows: { workflow: 'desktop-flows.yml', jobs: Array.from({ length: 11 }, (_, index) => `flows (${index + 1})`), paths: desktop },
  updater: { workflow: 'desktop-updater.yml', jobs: ['linux', 'windows'], paths: desktop },
  windows: { workflow: 'desktop-windows.yml', jobs: ['windows'], paths: desktop },
  core: { workflow: 'android-app.yml', jobs: ['Core tests (lists)', 'Core tests (sync)', 'Core tests (vault)', 'Core tests (rest)', 'Core and sync tests (both apps)'], paths: [...desktop, ...core] },
  app: {
    workflow: 'android-app.yml',
    jobs: ['versionCode and release asset checks', 'Test and build both flavors', 'App tests (1)', 'App tests (2)', 'App tests (3)', 'App tests (4)', 'Every app test class ran'],
    paths: ['android/app/**', ...core, 'fanotes/scripts/android-version-code.mjs', 'fanotes/scripts/check-android-play-bundle.mjs'],
  },
  kanti: { workflow: 'android-companion.yml', jobs: ['Test and build'], paths: ['android/companion/**', ...core] },
  site: { workflow: 'android-companion.yml', jobs: ['Site and Kanti+ web'], paths: server },
})

const toRegExp = (glob) => new RegExp(`^${glob.split(/(\*\*|\*)/u).map((part) => (
  part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')
)).join('')}$`, 'u')

/** GitHub's `paths` rule: the last matching pattern decides, `!` excludes. The check's own workflow file always counts. */
export const affects = (check, file) => {
  let hit = file === `.github/workflows/${check.workflow}`
  for (const pattern of check.paths) {
    const exclude = pattern.startsWith('!')
    if (toRegExp(exclude ? pattern.slice(1) : pattern).test(file)) hit = !exclude
  }
  return hit
}

const VERSION = String.raw`\d{4}\.\d{1,2}\.\d+(?:-beta\.\d+)?`
/** The file's text without the app version set-version.mjs writes into it; null when the file holds no version. */
export const withoutVersion = (file, text) => {
  if (file === 'fanotes/package.json' || file === 'fanotes/package-lock.json') {
    const value = JSON.parse(text)
    delete value.version
    if (value.packages?.['']) delete value.packages[''].version
    return JSON.stringify(value)
  }
  if (/^android\/(?:app|companion)\/build\.gradle\.kts$/u.test(file)) {
    return text.replace(new RegExp(String.raw`orElse\("${VERSION}"\)`, 'u'), 'orElse("VERSION")')
      .replace(/versionCode = \d+/u, 'versionCode = CODE')
  }
  return null
}

/** True when `base` is `sha` or an ancestor of it and nothing the check depends on changed in between. */
export const sameForCheck = (check, base, sha, git) => {
  if (base === sha) return true
  if (!git.isAncestor(base, sha)) return false
  return git.changedFiles(base, sha).every((file) => {
    if (!affects(check, file)) return true
    const before = git.show(base, file)
    const after = git.show(sha, file)
    if (before === null || after === null) return false
    const plain = withoutVersion(file, before)
    return plain !== null && plain === withoutVersion(file, after)
  })
}

const jobState = (check, jobs) => {
  const states = check.jobs.map((name) => jobs.find((job) => job.name === name))
  if (states.some((job) => job && job.status === 'completed' && !['success', 'cancelled', 'skipped'].includes(job.conclusion))) return 'red'
  if (states.every((job) => job?.conclusion === 'success')) return 'green'
  return 'none'
}

/**
 * The state of one check for `sha`: { state: 'green' | 'red' | 'running' | 'missing', run }.
 * runs: newest first. Only runs of this repository's own main count: a fork's pull request from a branch called
 * "main" is listed for branch=main as well and must never vouch for a release.
 */
export const checkState = async (check, sha, { runs, jobsOf, git, repository }) => {
  let running = null
  for (const run of runs) {
    if (!['push', 'workflow_dispatch'].includes(run.event) || run.head_branch !== 'main' || run.head_repository?.full_name !== repository) continue
    if (!sameForCheck(check, run.head_sha, sha, git)) continue
    if (run.status !== 'completed') { running ??= run; continue }
    const state = jobState(check, await jobsOf(run))
    if (state === 'green') return { state, run }
    // A finished red run is the newest verdict for these files: an older green one must not hide it. A newer run
    // that is still going (a rerun) may clear it.
    if (state === 'red') return running ? { state: 'running', run: running } : { state, run }
  }
  return running ? { state: 'running', run: running } : { state: 'missing', run: null }
}

const localGit = {
  isAncestor: (a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' }).status === 0,
  changedFiles: (a, b) => execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', a, b, '--'], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean),
  show: (rev, file) => {
    const result = spawnSync('git', ['show', `${rev}:${file}`], { encoding: 'utf8', maxBuffer: 64 << 20 })
    return result.status === 0 ? result.stdout : null
  },
}

export const ghApi = (path) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] }))
    } catch (error) {
      if (attempt === 4) throw new Error(`gh api ${path}: ${String(error.stderr || error.message).trim().slice(0, 300)}`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 2000)
    }
  }
}

/** Every check's state for `sha` (a full commit id). */
export const releaseChecks = async (sha, { repository = 'Nikoheld/FaNotes', api = ghApi, git = localGit, names = Object.keys(CHECKS) } = {}) => {
  const result = {}
  for (const name of names) {
    const check = CHECKS[name]
    const runs = api(`repos/${repository}/actions/workflows/${check.workflow}/runs?branch=main&per_page=50`).workflow_runs
    const jobsOf = (run) => api(`repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`).jobs
    const { state, run } = await checkState(check, sha, { runs, jobsOf, git, repository })
    result[name] = { state, workflow: check.workflow, url: run?.html_url ?? null, testedSha: run?.head_sha ?? null }
  }
  return result
}

export const exitCode = (result) => {
  const states = Object.values(result).map((entry) => entry.state)
  if (states.every((state) => state === 'green')) return 0
  return states.some((state) => state === 'red' || state === 'missing') ? 1 : 3
}

const main = async () => {
  const argument = (name, fallback = '') => {
    const index = process.argv.indexOf(name)
    return index === -1 ? fallback : process.argv[index + 1] ?? fallback
  }
  const repository = argument('--repo', 'Nikoheld/FaNotes')
  const sha = execFileSync('git', ['rev-parse', '--verify', `${argument('--sha', 'origin/main')}^{commit}`], { encoding: 'utf8' }).trim()
  const names = argument('--only') ? argument('--only').split(',') : Object.keys(CHECKS)
  if (!names.every((name) => Object.hasOwn(CHECKS, name))) throw new Error(`--only takes ${Object.keys(CHECKS).join(', ')}`)
  const deadline = Date.now() + Number(argument('--wait', '0')) * 60_000
  for (;;) {
    const result = await releaseChecks(sha, { repository, names })
    const code = process.argv.includes('--no-red') ? Number(Object.values(result).some((entry) => entry.state === 'red')) : exitCode(result)
    if (code === 3 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20_000))
      continue
    }
    if (process.argv.includes('--json')) console.log(JSON.stringify({ sha, checks: result }))
    else {
      console.log(`Release checks for ${sha.slice(0, 9)}:`)
      for (const [name, entry] of Object.entries(result)) {
        console.log(`  ${entry.state.padEnd(8)}${name.padEnd(10)}${entry.testedSha ? `tested ${entry.testedSha.slice(0, 9)} ` : ''}${entry.url ?? ''}`)
      }
    }
    process.exitCode = code
    return
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 2
  })
}
