import assert from 'node:assert/strict'
import test from 'node:test'

test('a failed GitHub release lookup is remembered briefly so downloads fall back at once', async () => {
  delete process.env.FANOTES_GITHUB_RELEASES_FILE
  const realFetch = globalThis.fetch
  const realNow = Date.now
  let clock = 1_000_000
  let calls = 0
  globalThis.fetch = async () => { calls += 1; throw new Error('network down') }
  Date.now = () => clock
  try {
    const { loadGithubReleases } = await import('./github-release.mjs?negative-cache')
    await assert.rejects(loadGithubReleases())
    const first = calls
    assert.ok(first >= 1)
    clock += 5_000
    await assert.rejects(loadGithubReleases())
    assert.equal(calls, first, 'no new request inside the failure window')
    clock += 120_000
    await assert.rejects(loadGithubReleases())
    assert.ok(calls > first, 'looks again after the window')
  } finally {
    globalThis.fetch = realFetch
    Date.now = realNow
  }
})

test('concurrent lookups share one GitHub request pair', async () => {
  delete process.env.FANOTES_GITHUB_RELEASES_FILE
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url) => {
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { ok: true, json: async () => (String(url).endsWith('/latest') ? {} : []) }
  }
  try {
    const { loadGithubReleases } = await import('./github-release.mjs?inflight')
    const results = await Promise.all(Array.from({ length: 8 }, () => loadGithubReleases()))
    assert.equal(calls, 2, 'one list call and one latest call for all eight')
    assert.ok(results.every((list) => list === results[0]))
  } finally {
    globalThis.fetch = realFetch
  }
})
