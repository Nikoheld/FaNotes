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

test('a new release is seen after two minutes, within GitHub\'s 60 anonymous requests per hour', async () => {
  delete process.env.FANOTES_GITHUB_RELEASES_FILE
  const realFetch = globalThis.fetch
  const realNow = Date.now
  let clock = 1_000_000
  let calls = 0
  let down = false
  let list = [{ tag_name: 'v1' }]
  globalThis.fetch = async (url) => {
    calls += 1
    if (down) throw new Error('network down')
    return { ok: true, json: async () => (String(url).endsWith('/latest') ? { tag_name: 'v0' } : list) }
  }
  Date.now = () => clock
  try {
    const { loadGithubReleases } = await import('./github-release.mjs?fresh')
    const tags = async () => (await loadGithubReleases()).map((item) => item.tag_name)
    assert.deepEqual(await tags(), ['v1', 'v0'])
    list = [{ tag_name: 'v2' }, { tag_name: 'v1' }]
    clock += 2 * 60_000
    assert.deepEqual(await tags(), ['v2', 'v1', 'v0'])
    down = true
    clock += 2 * 60_000
    assert.deepEqual(await tags(), ['v2', 'v1', 'v0'], 'a short GitHub outage keeps the last list')
    clock += 30_000
    assert.deepEqual(await tags(), ['v2', 'v1', 'v0'])
    clock += 10 * 60_000
    await assert.rejects(loadGithubReleases(), /network down/u, 'a long outage does not')
    down = false
    clock += 60_000
    const before = calls
    for (let second = 0; second < 3600; second += 10) { await loadGithubReleases(); clock += 10_000 }
    assert.ok(calls - before <= 40, `${calls - before} requests in an hour`)
  } finally {
    globalThis.fetch = realFetch
    Date.now = realNow
  }
})
