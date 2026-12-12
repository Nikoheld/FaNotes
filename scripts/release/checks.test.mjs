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

for (const [name, check] of Object.entries(CHECKS)) {
  test(`${name}: the workflow's push filter and jobs match this list`, () => {
    const text = workflow(check.workflow)
    const push = /\n {2}push:\n {4}branches: \[main\]\n {4}paths:\n((?: {6}- .*\n)+)/u.exec(text)
    assert.ok(push, 'push trigger on main with a path list')
    const listed = [...push[1].matchAll(/- '([^']+)'/gu)].map((match) => match[1])
    assert.deepEqual(listed, [...check.paths, `.github/workflows/${check.workflow}`])
    const section = text.slice(text.indexOf('\njobs:\n'))
    assert.deepEqual([...section.matchAll(/^ {2}([\w-]+):$/gmu)].map((match) => match[1]).sort(), [...check.jobs].sort())
  })
}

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
  assert.equal(await ask([run('b')], { b: jobs(flows, 'success', { 'flows-c': 'failure' }) }), 'red')
  assert.equal(await ask([run('b')], { b: jobs(flows, 'success', { 'flows-c': 'timed_out' }) }), 'red')
  assert.equal(await ask([run('b')], { b: jobs(flows, 'success', { 'flows-c': 'skipped' }) }), 'missing', 'a skipped shard is not a pass')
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
  const result = await releaseChecks('a', { repository, api, git })
  assert.deepEqual(Object.fromEntries(Object.entries(result).map(([name, entry]) => [name, entry.state])), { flows: 'green', updater: 'green', windows: 'missing' })
  assert.equal(exitCode(result), 1)
  assert.equal(exitCode({ x: { state: 'green' }, y: { state: 'running' } }), 3)
  assert.equal(exitCode({ x: { state: 'green' } }), 0)
  assert.equal(exitCode({ x: { state: 'running' }, y: { state: 'red' } }), 1)
})
