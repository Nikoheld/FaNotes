import assert from 'node:assert/strict'
import test from 'node:test'
import { FEED_PATH, buildReleaseFeed } from './release-feed.mjs'
import { createReleaseCache } from './release-cache.mjs'

const github = [
  {
    tag_name: 'v2.17.0-beta.3',
    draft: false,
    prerelease: true,
    body: 'x'.repeat(100_000),
    html_url: 'https://github.com/Nikoheld/FaNotes/releases/tag/v2.17.0-beta.3',
    assets: [
      { name: 'FaNotes-update-linux-x64-beta.json', size: 4100, browser_download_url: 'https://evil.example/a.json', uploader: { login: 'x' } },
      { name: 'FaNotes-update-windows-x64-beta.json', size: 4200 },
      { name: 'FaNotes-2.17.0-beta.3-x86_64.AppImage', size: 99_000_000 },
      { name: 'FaNotes-update-../../x.json', size: 1 },
    ],
  },
  { tag_name: 'v2.16.0', draft: false, prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', size: 3900 }] },
  { tag_name: 'v2.18.0', draft: true, prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', size: 1 }] },
  { tag_name: 'weekly', prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', size: 1 }] },
  { tag_name: 'v2.15.0', prerelease: false, assets: [{ name: 'notes.txt', size: 1 }] },
]

test('the feed keeps only tag, prerelease flag and update manifests with canonical GitHub URLs', () => {
  assert.equal(FEED_PATH, '/api/v1/updates/releases')
  const feed = buildReleaseFeed(github)
  assert.deepEqual(feed, {
    schemaVersion: 1,
    releases: [
      {
        tag: 'v2.17.0-beta.3',
        prerelease: true,
        assets: [
          { name: 'FaNotes-update-linux-x64-beta.json', size: 4100, url: 'https://github.com/Nikoheld/FaNotes/releases/download/v2.17.0-beta.3/FaNotes-update-linux-x64-beta.json' },
          { name: 'FaNotes-update-windows-x64-beta.json', size: 4200, url: 'https://github.com/Nikoheld/FaNotes/releases/download/v2.17.0-beta.3/FaNotes-update-windows-x64-beta.json' },
        ],
      },
      {
        tag: 'v2.16.0',
        prerelease: false,
        assets: [{ name: 'FaNotes-update-linux-x64.json', size: 3900, url: 'https://github.com/Nikoheld/FaNotes/releases/download/v2.16.0/FaNotes-update-linux-x64.json' }],
      },
    ],
  })
  const text = JSON.stringify(feed)
  assert.ok(!text.includes('evil.example') && !text.includes('uploader') && !text.includes('html_url') && text.length < 2000)
})

test('the feed survives garbage input and caps the list', () => {
  assert.deepEqual(buildReleaseFeed(null), { schemaVersion: 1, releases: [] })
  assert.deepEqual(buildReleaseFeed([null, 5, 'x', { tag_name: 7 }, { tag_name: 'v1.0.0' }]).releases, [])
  const many = Array.from({ length: 150 }, (_, i) => ({ tag_name: `v3.0.${i}`, assets: [{ name: 'FaNotes-update-linux-x64.json', size: 1 }] }))
  assert.equal(buildReleaseFeed(many).releases.length, 101)
  // A Stable behind a full page of prereleases arrives only as the appended /latest entry and must survive.
  const page = Array.from({ length: 100 }, (_, i) => ({ tag_name: `v3.1.0-beta.${i + 1}`, prerelease: true, assets: [{ name: 'FaNotes-update-linux-x64-beta.json', size: 1 }] }))
  const withLatest = buildReleaseFeed([...page, { tag_name: 'v3.0.0', prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', size: 1 }] }])
  assert.equal(withLatest.releases.at(-1).tag, 'v3.0.0')
  const odd = buildReleaseFeed([{ tag_name: 'v1.0.0', assets: [{ name: 'FaNotes-update-linux-x64.json', size: 'big' }, { name: 'FaNotes-update-linux-x64.json', size: 2 }] }])
  assert.deepEqual(odd.releases[0].assets.map((a) => a.size), [0])
})

test('one GitHub lookup serves every request until the TTL ends, and a failure is remembered briefly', async () => {
  let clock = 0
  let calls = 0
  let down = false
  const cache = createReleaseCache(async () => {
    calls += 1
    if (down) throw new Error('rate limited')
    return buildReleaseFeed(github)
  }, 10_000, () => clock, { staleRetryMs: 5_000, failureTtlMs: 3_000, log: { warn() {} } })
  await Promise.all([cache.get('f'), cache.get('f'), cache.get('f')])
  await cache.get('f')
  assert.equal(calls, 1)
  // Outage with a snapshot: it stays served and a refresh is tried once per staleRetryMs, not per request.
  down = true
  clock = 10_000
  await cache.get('f')
  await new Promise((resolve) => setImmediate(resolve))
  const afterFirstFailure = calls
  assert.equal(afterFirstFailure, 2)
  clock = 12_000
  for (let i = 0; i < 5; i += 1) assert.equal((await cache.get('f')).releases.length, 2)
  assert.equal(calls, afterFirstFailure, 'inside the stale-retry window nobody refreshes')
  clock = 16_000
  await cache.get('f')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, afterFirstFailure + 1)
})
