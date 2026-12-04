'use strict'

/**
 * The updater reads the Beta/Nightly release list from our own server first and from the GitHub API only
 * as a fallback. The server side is the real buildReleaseFeed (fanotes-site/release-feed.mjs) fed with a
 * synthetic GitHub list, so both ends of the contract are exercised. Nothing here touches the network.
 */

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createUpdateManager, githubReleaseAssetUrl, parseReleaseFeed, RELEASE_FEED_URL, stableStringify } = require('../electron/updater.cjs')

const BASE = '2.16.0'
const BETA = '2.17.0-beta.3'
const MANIFEST = 'FaNotes-update-linux-x64-beta.json'
const LIST_URL = 'https://api.github.com/repos/Nikoheld/FaNotes/releases?per_page=100'
const LATEST_URL = 'https://api.github.com/repos/Nikoheld/FaNotes/releases/latest'

async function main() {
  const { buildReleaseFeed } = await import('../../fanotes-site/release-feed.mjs')
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const keyId = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)
  const pkg = (fileName, sha) => ({ fileName, url: githubReleaseAssetUrl(BETA, fileName), sizeBytes: 11 * 1024 * 1024, sha256: sha.repeat(64) })
  const payload = {
    schemaVersion: 1, product: 'FaNotes', channel: 'beta', platform: 'linux', arch: 'x64', latestVersion: BETA, mandatory: false,
    publishedAt: '2026-11-30T10:00:00.000Z', releaseNotes: ['Note'],
    packages: { appimage: pkg(`FaNotes-${BETA}-x86_64.AppImage`, 'a'), portable: pkg(`FaNotes-${BETA}-x86_64.tar.gz`, 'b') },
    websiteUrl: 'https://fanotes.fasrv.ch/',
  }
  const manifest = { ...payload, signature: { algorithm: 'ed25519', keyId, value: crypto.sign(null, Buffer.from(stableStringify(payload)), privateKey).toString('base64') } }
  const manifestUrl = githubReleaseAssetUrl(BETA, MANIFEST)
  const githubList = [{ tag_name: `v${BETA}`, draft: false, prerelease: true, assets: [{ name: MANIFEST, size: 4000, browser_download_url: manifestUrl }, { name: 'other.bin', size: 1 }] }]
  const goodFeed = buildReleaseFeed(githubList)
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'fanotes-update-feed-'))
  let counter = 0
  const run = async (feedAnswer, { githubDown = false } = {}) => {
    const calls = []
    const fetchImpl = async (input, options = {}) => {
      const url = String(input)
      calls.push(url)
      if (url === RELEASE_FEED_URL) {
        assert.equal(options.redirect, 'manual', 'the feed request must not follow redirects')
        return feedAnswer()
      }
      if (url === manifestUrl) return json(manifest)
      if (githubDown) throw new Error('network down')
      if (url === LIST_URL) return json(githubList)
      if (url === LATEST_URL) return new Response('none', { status: 404 })
      return new Response('not found', { status: 404 })
    }
    counter += 1
    const manager = createUpdateManager({
      app: { getVersion: () => BASE, getPath: () => path.join(root, `p${counter}`), isPackaged: true },
      getWindow: () => null,
      getSettings: () => ({ experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, installUpdatesOnQuit: true, updateChannel: 'beta' }),
      forceSupported: true,
      platform: 'linux',
      appImagePath: path.join(root, 'FaNotes.AppImage'),
      fetchImpl,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: () => undefined },
    })
    const state = await manager.check({ manual: true })
    manager.stop()
    return { state, calls }
  }

  try {
    // The server answer exposes only the manifest asset, with a canonical URL.
    assert.deepEqual(goodFeed, { schemaVersion: 1, releases: [{ tag: `v${BETA}`, prerelease: true, assets: [{ name: MANIFEST, size: 4000, url: manifestUrl }] }] })
    assert.equal(parseReleaseFeed(goodFeed).length, 1)

    // 1. Server answers: no GitHub API request at all, the signed manifest is still verified.
    const served = await run(() => json(goodFeed))
    assert.equal(served.state.status, 'available')
    assert.equal(served.state.latestVersion, BETA)
    assert.ok(!served.calls.some((url) => url.startsWith('https://api.github.com/')), 'no GitHub API call while the server answers')

    // 2. Server unreachable, 5xx, redirected, HTML or malformed: GitHub is the fallback.
    const failures = {
      unreachable: () => { throw new Error('ECONNREFUSED') },
      http503: () => new Response('down', { status: 503 }),
      redirect: () => new Response('', { status: 302, headers: { location: 'https://evil.example/feed' } }),
      html: () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      garbage: () => new Response('{nope', { status: 200 }),
      wrongShape: () => json({ schemaVersion: 2, releases: [] }),
    }
    for (const [name, answer] of Object.entries(failures)) {
      const fallback = await run(answer)
      assert.equal(fallback.state.status, 'available', `fallback after: ${name}`)
      assert.ok(fallback.calls.includes(LIST_URL), `GitHub list requested after: ${name}`)
      assert.ok(!fallback.calls.includes('https://evil.example/feed'))
    }

    // 2b. D-14: an empty or stale (older than installed) feed falls back to GitHub instead of freezing updates.
    for (const [name, feed] of Object.entries({ empty: { schemaVersion: 1, releases: [] }, stale: buildReleaseFeed([{ tag_name: 'v2.0.0', draft: false, prerelease: false, assets: [{ name: MANIFEST, size: 10, browser_download_url: githubReleaseAssetUrl('2.0.0', MANIFEST) }] }]) })) {
      const fallback = await run(() => json(feed))
      assert.equal(fallback.state.status, 'available', `fallback after ${name} feed`)
      assert.ok(fallback.calls.includes(LIST_URL), `GitHub list requested after ${name} feed`)
    }
    // GitHub failing after an empty feed is the same "no release" answer as before, not a crash.
    assert.equal((await run(() => json({ schemaVersion: 1, releases: [] }), { githubDown: true })).state.status, 'error')

    // 3. Both sources down: a clear error, no update.
    const bothDown = await run(failures.unreachable, { githubDown: true })
    assert.equal(bothDown.state.status, 'error')

    // 4. A hostile or inconsistent feed is refused exactly like a hostile GitHub list.
    const clone = () => structuredClone(goodFeed)
    const mutate = (fn) => { const feed = clone(); fn(feed); return feed }
    const bad = {
      otherHost: mutate((f) => { f.releases[0].assets[0].url = 'https://evil.example/Nikoheld/FaNotes/releases/download/v2.17.0-beta.3/' + MANIFEST }),
      otherRepo: mutate((f) => { f.releases[0].assets[0].url = githubReleaseAssetUrl('2.17.0-beta.3', MANIFEST).replace('Nikoheld/FaNotes', 'evil/FaNotes') }),
      otherTag: mutate((f) => { f.releases[0].assets[0].url = githubReleaseAssetUrl('2.99.0', MANIFEST) }),
      query: mutate((f) => { f.releases[0].assets[0].url += '?x=1' }),
      badName: mutate((f) => { f.releases[0].assets[0].name = '../FaNotes-update-linux-x64.json' }),
      notManifest: mutate((f) => { f.releases[0].assets[0].name = 'FaNotes-2.17.0-beta.3-x86_64.AppImage' }),
      badTag: mutate((f) => { f.releases[0].tag = 'v2.17' }),
      noPrerelease: mutate((f) => { delete f.releases[0].prerelease }),
      badSize: mutate((f) => { f.releases[0].assets[0].size = -1 }),
      hugeSize: mutate((f) => { f.releases[0].assets[0].size = 600 * 1024 }),
      duplicateTag: mutate((f) => { f.releases.push(f.releases[0]) }),
      tooMany: mutate((f) => { f.releases = Array.from({ length: 102 }, (_, i) => ({ tag: `v1.0.${i}`, prerelease: false, assets: [] })) }),
      notArray: { schemaVersion: 1, releases: {} },
    }
    for (const [name, feed] of Object.entries(bad)) {
      assert.throws(() => parseReleaseFeed(feed), /ungültig/u, `parseReleaseFeed refuses: ${name}`)
      const result = await run(() => json(feed), { githubDown: true })
      assert.equal(result.state.status, 'error', `check fails closed for: ${name}`)
      assert.ok(!result.calls.some((url) => url.includes('evil')), `never fetched: ${name}`)
    }

    // 5. The server never advertises a draft, an unknown asset or a non-release tag.
    const projected = buildReleaseFeed([
      { tag_name: 'v2.0.0', draft: true, assets: [{ name: 'FaNotes-update-linux-x64.json' }] },
      { tag_name: 'nightly', assets: [{ name: 'FaNotes-update-linux-x64.json' }] },
      { tag_name: 'v2.0.1', assets: [{ name: 'evil.sh', browser_download_url: 'https://evil.example/x' }] },
    ])
    assert.deepEqual(projected.releases, [])

    console.log('Update-Feed-Prüfung erfolgreich: Server-Liste ohne GitHub-API-Aufruf, Rückfall auf GitHub bei Ausfall, strikte Validierung und Ablehnung manipulierter Listen.')
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
