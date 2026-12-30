import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { CHECKS, affects, checkState, exitCode, releaseChecks, sameForCheck, withoutVersion } from './checks.mjs'

const repository = 'Nikoheld/FaNotes'
const workflow = (name) => fs.readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')

// A linear main: a -> b -> c -> d. changes[x] = files the commit x changed, files[x] = contents after it.
const history = (changes, files = {}) => {
  const order = Object.keys(changes)
  return {
    isAncestor: (a, b) => order.includes(a) && order.indexOf(a) <= order.indexOf(b),
    changedFiles: (a, b) => [...new Set(order.slice(order.indexOf(a) + 1, order.indexOf(b) + 1).flatMap((id) => changes[id]))],
    show: (rev, file) => files[rev]?.[file] ?? null,
  }
}
const run = (sha, extra = {}) => ({ id: sha, head_sha: sha, event: 'push', head_branch: 'main', head_repository: { full_name: repository }, status: 'completed', ...extra })
const jobs = (check, conclusion = 'success', over = {}) => check.jobs.map((name) => ({ name, status: 'completed', conclusion: over[name] ?? conclusion }))
const flows = CHECKS.flows

for (const file of new Set(Object.values(CHECKS).map((check) => check.workflow))) {
  test(`${file}: the push filter and the jobs match this list`, () => {
    const checks = Object.values(CHECKS).filter((check) => check.workflow === file)
    const text = workflow(file)
    const push = /\n {2}push:\n {4}branches: \[main\]\n( {4}paths:\n((?: {6}- .*\n)+))?/u.exec(text)
    assert.ok(push, 'runs on every push to main')
    if (push[1]) {
      const listed = [...push[2].matchAll(/- '([^']+)'/gu)].map((match) => match[1])
      assert.ok(listed.includes(`.github/workflows/${file}`))
      const filter = { workflow: file, paths: listed }
      // Whatever a check depends on must start the workflow.
      for (const check of checks) for (const path of check.paths) assert.ok(listed.includes(path), path)
      for (const sample of ['fanotes/src/App.tsx', 'src/lib/handGestures.ts', 'android/app/src/main/A.kt', 'android/core/src/main/B.kt', 'android/build.gradle.kts', 'android/gradle/wrapper/gradle-wrapper.properties', 'fanotes-site/server.mjs', 'fanotes/scripts/android-version-code.mjs', 'package-lock.json']) {
        if (checks.some((check) => affects(check, sample))) assert.equal(affects(filter, sample), true, sample)
      }
    }
    const section = text.slice(text.indexOf('\njobs:\n'))
    const jobs = [...section.matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n|\n| {2}#.*\n)*)/gmu)].flatMap(([, id, body]) => {
      const name = /^ {4}name: (.+)$/mu.exec(body)?.[1] ?? id
      const shards = /^ {8}shard: \[(.*)\]$/mu.exec(body)?.[1].split(', ')
      return shards ? shards.map((shard) => `${name} (${shard})`) : [name]
    })
    const helpers = jobs.filter((name) => / paths$/u.test(name))
    assert.deepEqual(jobs.filter((name) => !helpers.includes(name)).sort(), checks.flatMap((check) => check.jobs).sort())
    // A release calls it for its own commit: never cancelled by a push to main, and never checking out main instead.
    assert.match(text, /\n {2}workflow_call:\n {4}inputs:\n {6}sha:/u)
    assert.match(text, /\n {2}group: [\w-]+-\$\{\{ inputs\.sha && format\('release-\{0\}', github\.run_id\)/u)
    const checkouts = [...section.matchAll(/uses: actions\/checkout@v5\n(.*)\n(.*)\n/gu)]
    assert.ok(checkouts.every(([, first, second]) => second.includes('ref: ${{ inputs.sha || github.sha }}') || first.includes("github.event_name == 'push' && !inputs.sha")))
  })
}

test('desktop flows: every check runs in exactly one shard', async () => {
  const { CHECKS: list, divide, runChecks } = await import('../../fanotes/scripts/run-desktop-flows.mjs')
  for (const count of [1, 5, 8, 11, 200]) assert.deepEqual(divide(list, count).flatMap((shard) => shard.checks.map((check) => check.name)).sort(), list.map((check) => check.name).sort())
  const times = divide(list, 11).map((shard) => shard.seconds)
  assert.ok(Math.max(...times) - Math.min(...times) < 60, times.join())
  assert.equal(new Set(list.map((check) => check.name)).size, list.length)
  assert.ok(list.every((check) => check.run && check.seconds > 0))
  const scripts = JSON.parse(fs.readFileSync(new URL('../../fanotes/package.json', import.meta.url), 'utf8')).scripts
  for (const check of list) for (const [, name] of check.run.matchAll(/npm run ([\w:-]+)/gu)) assert.ok(scripts[name], name)
  const results = runChecks(list.slice(0, 3), { start: (check) => [1, 77, 0][list.indexOf(check)], log: () => {} })
  assert.deepEqual(results.map((item) => item.ok), [false, false, true], 'a failed check does not stop the others')
  assert.deepEqual(results.map((item) => item.skipped), [false, true, false], 'a check that could not run (exit 77) did not pass')
})

test('path rules: docs and other apps do not matter, app and server code does', () => {
  for (const file of ['fanotes/src/App.tsx', 'fanotes/electron/main.cjs', 'src/lib/handGestures.ts', 'package-lock.json', 'fanotes-site/server.mjs', '.github/workflows/desktop-flows.yml']) assert.equal(affects(flows, file), true, file)
  for (const file of ['README.md', 'fanotes/CHANGELOG.md', 'fanotes/docs/a/b.png', 'android/app/build.gradle.kts', 'fanotes-site/mensa.test.mjs', 'fanotes-site/kanti-web/src/main.ts', '.github/workflows/alpha.yml']) assert.equal(affects(flows, file), false, file)
})

test('a version bump is no difference, a new dependency is', () => {
  const pkg = (version, dependencies = {}) => JSON.stringify({ name: 'fanotes', version, dependencies })
  const git = history({ a: [], b: ['fanotes/package.json', 'fanotes/CHANGELOG.md'], c: ['fanotes/package.json'] }, {
    a: { 'fanotes/package.json': pkg('2026.12.1-beta.10') },
    b: { 'fanotes/package.json': pkg('2026.12.1-beta.11') },
    c: { 'fanotes/package.json': pkg('2026.12.1-beta.11', { left: '1' }) },
  })
  assert.equal(sameForCheck(flows, 'a', 'b', git), true)
  assert.equal(sameForCheck(flows, 'a', 'c', git), false)
  assert.equal(sameForCheck(flows, 'b', 'a', git), false, 'a newer commit never vouches for an older one')
  assert.equal(withoutVersion('android/app/build.gradle.kts', 'orElse("2026.12.1-beta.10") versionCode = 5'), withoutVersion('android/app/build.gradle.kts', 'orElse("2026.12.1") versionCode = 6'))
  assert.equal(withoutVersion('fanotes/src/App.tsx', 'x'), null)
})

test('green, red, running and missing', async () => {
  const git = history({ a: ['fanotes/src/a.ts'], b: ['fanotes/src/b.ts'], c: ['README.md'] })
  const ask = (runs, byRun) => checkState(flows, 'c', { runs, jobsOf: async (entry) => byRun[entry.id] ?? [], git, repository }).then((value) => value.state)
  assert.equal(await ask([run('b')], { b: jobs(flows) }), 'green', 'docs after the tested commit')
  assert.equal(await ask([run('a')], { a: jobs(flows) }), 'missing', 'code changed since the tested commit')
  assert.equal(await ask([run('b')], { b: jobs(flows, 'success', { 'flows (3)': 'failure' }) }), 'red')
  assert.equal(await ask([run('b')], { b: jobs(flows, 'success', { 'flows (3)': 'timed_out' }) }), 'red')
  assert.equal(await ask([run('b')], { b: jobs(flows, 'success', { 'flows (3)': 'skipped' }) }), 'missing', 'a skipped shard is not a pass')
  assert.equal(await ask([run('b')], { b: jobs(flows).slice(1) }), 'missing', 'a shard that does not exist is not a pass')
  assert.equal(await ask([run('b', { status: 'in_progress' })], {}), 'running')
  const c = run('c', { id: 'c' })
  assert.equal(await ask([c, run('b')], { c: jobs(flows, 'failure'), b: jobs(flows) }), 'red', 'an older pass never hides a newer failure')
  assert.equal(await ask([c, run('b')], { c: jobs(flows, 'cancelled'), b: jobs(flows) }), 'green', 'a cancelled run says nothing')
  assert.equal(await ask([run('c', { status: 'queued' }), run('b')], { b: jobs(flows, 'failure') }), 'running')
  assert.equal(await ask([], {}), 'missing')
})

test('only runs of our own main count', async () => {
  const git = history({ a: [], b: [] })
  for (const extra of [{ event: 'pull_request' }, { head_repository: { full_name: 'someone/FaNotes' } }, { head_branch: 'main2' }]) {
    const { state } = await checkState(flows, 'b', { runs: [run('b', extra)], jobsOf: async () => jobs(flows), git, repository })
    assert.equal(state, 'missing', JSON.stringify(extra))
  }
})

test('the overall result is green only when every check is', async () => {
  const git = history({ a: [] })
  const api = (path) => (path.includes('/workflows/') ? { workflow_runs: path.includes('windows') ? [] : [run('a', { html_url: 'u' })] } : { jobs: [...jobs(CHECKS.flows), ...jobs(CHECKS.updater)] })
  const result = await releaseChecks('a', { repository, api, git, names: ['flows', 'updater', 'windows'] })
  assert.deepEqual(Object.fromEntries(Object.entries(result).map(([name, entry]) => [name, entry.state])), { flows: 'green', updater: 'green', windows: 'missing' })
  assert.equal(exitCode(result), 1)
  assert.equal(exitCode({ x: { state: 'green' }, y: { state: 'running' } }), 3)
  assert.equal(exitCode({ x: { state: 'green' } }), 0)
  assert.equal(exitCode({ x: { state: 'running' }, y: { state: 'red' } }), 1)
})

// The last one: what fails here also stands in the short end of the output that run-fast-checks.mjs shows.
test('the lists of checks are sorted by name', async () => {
  const { misplaced, sortedText } = await import('../../fanotes/scripts/run-desktop-flows.mjs')
  for (const file of ['desktop-flows.json', 'nightly-flows.json']) {
    const text = fs.readFileSync(new URL(`../../fanotes/scripts/${file}`, import.meta.url), 'utf8')
    const wrong = misplaced(JSON.parse(text))
    assert.ok(!wrong, `${file} is not sorted by name: "${wrong?.name}" is at the wrong place. Run: node fanotes/scripts/run-desktop-flows.mjs --sort${file === 'desktop-flows.json' ? '' : ` --file ${file}`}`)
    assert.equal(sortedText(text), text, `${file}: --sort changes nothing in a sorted list`)
  }
})
