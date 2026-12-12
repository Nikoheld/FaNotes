import assert from 'node:assert/strict'
import test from 'node:test'
import { e2ePlan, feedLists, waitForFeed } from './e2e-plan.mjs'

const release = (version, { platforms = ['linux', 'windows'], ...extra } = {}) => {
  const suffix = version.includes('-beta') ? '-beta' : ''
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: Boolean(suffix),
    assets: platforms.flatMap((platform) => [
      { name: platform === 'linux' ? `FaNotes-${version}-x86_64.AppImage` : `FaNotes-Setup-${version}-x64.exe` },
      { name: `FaNotes-update-${platform}-x64${suffix}.json` },
    ]),
    ...extra,
  }
}
const releases = [release('2026.12.1-beta.11'), release('2026.12.1-beta.10'), release('2026.12.1-beta.9'), release('2026.11.6'), release('2026.11.4')]

test('a beta starts from the previous beta, a stable from the previous stable', () => {
  assert.deepEqual(e2ePlan({ expect: '2026.12.1-beta.11', channel: 'beta', releases }), { from: '2026.12.1-beta.10', platforms: ['linux', 'windows'] })
  const stable = [release('2026.12.1'), ...releases]
  assert.equal(e2ePlan({ expect: '2026.12.1', channel: 'stable', releases: stable }).from, '2026.11.6')
  assert.equal(e2ePlan({ expect: '2026.12.2-beta.1', channel: 'beta', releases: [release('2026.12.2-beta.1'), ...stable] }).from, '2026.12.1')
  assert.equal(e2ePlan({ expect: '2026.11.6', channel: 'stable', releases }).from, '2026.11.5', 'never older than the first working updater')
  assert.equal(e2ePlan({ expect: '2026.12.1-beta.11', channel: 'beta', releases, given: '2026.11.6' }).from, '2026.11.6')
})

test('only builds with both desktop packages are installed first, drafts never', () => {
  const list = [releases[0], release('2026.12.1-beta.10', { platforms: ['linux'] }), release('2026.12.1-beta.9', { draft: true }), release('2026.12.1-beta.8')]
  assert.equal(e2ePlan({ expect: '2026.12.1-beta.11', channel: 'beta', releases: list }).from, '2026.12.1-beta.8')
})

test('a platform with reused packages is not tested', () => {
  const list = [release('2026.12.1-beta.11', { platforms: ['windows'] }), ...releases.slice(1)]
  assert.deepEqual(e2ePlan({ expect: '2026.12.1-beta.11', channel: 'beta', releases: list }).platforms, ['windows'])
})

test('unpublished and invalid versions stop', () => {
  assert.throws(() => e2ePlan({ expect: '2026.12.1-beta.12', channel: 'beta', releases }), /not published/u)
  assert.throws(() => e2ePlan({ expect: '2026.12.1-beta.11', channel: 'beta', releases, given: '$(x)' }), /Invalid/u)
  assert.throws(() => e2ePlan({ expect: 'x', channel: 'beta', releases }), /Invalid/u)
})

test('waits until the feed lists the release with the manifests of every tested platform', async () => {
  const plan = { expect: '2026.12.1-beta.11', channel: 'beta', platforms: ['linux', 'windows'] }
  const entry = (platforms) => ({ releases: [{ tag: 'v2026.12.1-beta.11', assets: platforms.map((name) => ({ name: `FaNotes-update-${name}-x64-beta.json` })) }] })
  assert.equal(feedLists({ releases: [] }, plan), false)
  assert.equal(feedLists(entry(['linux']), plan), false)
  assert.equal(feedLists(entry(['linux', 'windows']), plan), true)
  const answers = [{ releases: [] }, 'down', entry(['linux']), entry(['linux', 'windows'])]
  let clock = 0
  const options = { minutes: 20, now: () => clock, sleep: async (ms) => { clock += ms }, log: () => {}, fetchImpl: async () => { const body = answers.shift(); return body === 'down' ? { ok: false, status: 503 } : { ok: true, json: async () => body } } }
  await waitForFeed(plan, options)
  assert.equal(clock, 45_000)
  await assert.rejects(waitForFeed(plan, { ...options, minutes: 1, fetchImpl: async () => ({ ok: true, json: async () => ({ releases: [] }) }) }), /does not list v2026\.12\.1-beta\.11 after 1 minutes \(not listed yet\)/u)
})
