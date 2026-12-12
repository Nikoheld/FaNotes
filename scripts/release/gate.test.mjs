import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { GROUPS, planChecks, verdict } from './gate.mjs'

const workflow = (name) => fs.readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')
const groups = Object.keys(GROUPS)
const beta = '2026.12.1-beta.11'
const ready = ({ check = 'green', outputs = {}, ...jobs } = {}) => ({
  plan: { result: 'success', outputs: { linux: '', windows: '', android: '', companion: '', ...Object.fromEntries(groups.map((name) => [`check_${name}`, check])), ...outputs } },
  ...Object.fromEntries(['linux', 'windows', 'android', 'android-companion'].map((name) => [name, { result: 'success' }])),
  ...Object.fromEntries(groups.map((name) => [name, { result: check === 'run' ? 'success' : 'skipped' }])),
  ...jobs,
})
const problems = (needs, version = beta, dryRun = false) => verdict({ needs, version, dryRun })

test('a beta is ready with green checks, checks that ran, and reused packages', () => {
  assert.deepEqual(problems(ready()), [])
  assert.deepEqual(problems(ready({ check: 'run' })), [])
  assert.deepEqual(problems(ready({ outputs: { android: 'v2026.12.1-beta.10' }, android: { result: 'skipped' } })), [])
})

test('every red, cancelled, skipped or missing job blocks', () => {
  for (const job of ['linux', 'windows', 'android', 'android-companion', ...groups]) {
    for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
      const needs = ready({ check: 'run', [job]: result ? { result } : undefined })
      assert.equal(problems(needs).length, 1, `${job} ${result}`)
    }
  }
  assert.equal(problems({ ...ready(), plan: { result: 'failure', outputs: {} } }).length, 1)
  assert.equal(problems({}).length, 1)
  assert.equal(problems(ready({ outputs: { check_flows: '' } })).length, 1, 'no state is not green')
})

test('a stable release needs every check on its own commit and never reuses packages', () => {
  const stable = '2026.12.1'
  assert.deepEqual(problems(ready({ check: 'run' }), stable), [])
  assert.equal(problems(ready(), stable).length, groups.length)
  assert.equal(problems(ready({ check: 'run', outputs: { linux: 'v2026.12.1-beta.10' }, linux: { result: 'skipped' } }), stable).length, 1)
  assert.equal(problems(ready({ outputs: { linux: 'v2026.12.1' }, linux: { result: 'skipped' } })).length, 1, 'only betas are reused')
})

test('checks can only be left out in a dry run', () => {
  assert.equal(problems(ready({ check: 'skip' })).length, groups.length)
  assert.deepEqual(problems(ready({ check: 'skip' }), beta, true), [])
})

test('the plan repeats everything that is not green', () => {
  const states = Object.fromEntries(Object.values(GROUPS).flat().map((name) => [name, { state: 'green' }]))
  assert.ok(Object.values(planChecks('auto', states)).every((state) => state === 'green'))
  assert.equal(planChecks('auto', { ...states, core: { state: 'running' } }).android_checks, 'run')
  assert.ok(Object.values(planChecks('auto', {})).every((state) => state === 'run'), 'unknown is not green')
  assert.ok(Object.values(planChecks('all', states)).every((state) => state === 'run'))
  assert.ok(Object.values(planChecks('none', states)).every((state) => state === 'skip'))
})

test('the workflows keep the rules', () => {
  const build = workflow('release-build.yml')
  const release = workflow('release.yml')
  const dry = workflow('release-dry-run.yml')
  const last = build.slice(build.indexOf('\n  ready:\n'))
  for (const job of ['plan', 'linux', 'windows', 'android', 'android-companion', ...groups]) {
    assert.match(build, new RegExp(`\\n  ${job}:\\n`, 'u'))
    assert.match(/needs: \[(.*)\]/u.exec(last)[1], new RegExp(`(?:^|, )${job}(?:,|$)`, 'u'))
  }
  for (const name of groups) assert.ok(build.includes(`needs.plan.outputs.check_${name} == 'run'`) && build.includes(`check_${name}: \${{ steps.checks.outputs.check_${name} }}`), name)
  assert.ok(release.includes("if: needs.build.result == 'success' && needs.build.outputs.ready == 'true'"), 'publishing needs the verdict')
  // Nothing before publishing may write, and the dry run gets neither a key nor a way to publish.
  for (const text of [build, dry]) {
    assert.doesNotMatch(text, /contents: write|gh release|git push|git tag/u)
    assert.match(text, /\npermissions:\n {2}contents: read\n/u)
  }
  assert.doesNotMatch(dry, /secrets/u)
  // Artifacts of the check workflows (a Kanti+ debug APK) must not reach the release.
  for (const text of [release, dry]) assert.match(text, /pattern: release-\*/u)
  assert.equal([...build.matchAll(/ {10}name: (\S+)/gu)].every(([, name]) => name.startsWith('release-')), true)
})
