#!/usr/bin/env node

// Read-only post-publish gate for a GitHub release. It checks what an update
// client will see right after the release workflow finished, and fails loudly
// when a user could not update to this release:
//   - the release is published (not a draft) and its prerelease flag matches the version;
//   - the updater's own release picker finds it for its channel on Linux and Windows;
//   - each platform manifest downloads and verifies with the baked-in public key
//     (the same verifyManifest the app runs: signature, channel, version, URLs);
//   - every package named in a manifest exists on GitHub with the signed size;
//   - the Android sideload APK and the Play App Bundle (.aab) are both published and
//     match their SHA256SUMS lines byte for byte;
//   - /releases/latest is the highest published stable (stable clients read it).
// Nothing is built, signed or written. Usage:
//   node verify-published-release.mjs --version 2026.12.1 [--repo Nikoheld/FaNotes] [--attempts 3]
// GH_TOKEN (optional) only raises the API rate limit.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const { EXPECTED_KEY_ID, pickUpdateRelease, reduceReleaseList, verifyManifest } = require('../electron/updater.cjs')
const { VERSION_PATTERN, compareSemanticVersions, versionChannel } = require('../electron/releaseVersion.cjs')

const PLATFORMS = Object.freeze([
  Object.freeze({ platform: 'linux', manifestPlatform: 'linux' }),
  Object.freeze({ platform: 'win32', manifestPlatform: 'windows' }),
])

export const highestPublishedStable = (releases) => {
  let best = null
  for (const release of releases) {
    if (!release || release.draft === true || release.prerelease === true) continue
    const version = typeof release.tag_name === 'string' && release.tag_name.startsWith('v') ? release.tag_name.slice(1) : ''
    if (!VERSION_PATTERN.test(version) || versionChannel(version) !== 'stable') continue
    if (!best || compareSemanticVersions(version, best) > 0) best = version
  }
  return best
}

const headersFor = (token) => ({
  Accept: 'application/vnd.github+json',
  'User-Agent': 'FaNotes-release-verify',
  'X-GitHub-Api-Version': '2022-11-28',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
})

const fetchJson = async (fetchImpl, url, headers) => {
  const response = await fetchImpl(url, { headers })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

/** Size of a published file without downloading it: a one-byte range request reads the total. */
const remoteSize = async (fetchImpl, url) => {
  const response = await fetchImpl(url, { headers: { Range: 'bytes=0-0', 'User-Agent': 'FaNotes-release-verify' }, redirect: 'follow' })
  try {
    if (response.status === 206) {
      const total = /\/(\d+)$/u.exec(response.headers.get('content-range') || '')
      return total ? Number(total[1]) : null
    }
    if (response.status === 200) {
      const length = Number(response.headers.get('content-length'))
      return Number.isFinite(length) && length > 0 ? length : null
    }
    throw new Error(`${url} answered ${response.status}`)
  } finally {
    await response.body?.cancel?.().catch(() => {})
  }
}

/** SHA-256 of a published file, streamed. */
const remoteSha256 = async (fetchImpl, url) => {
  const response = await fetchImpl(url, { headers: { 'User-Agent': 'FaNotes-release-verify' }, redirect: 'follow' })
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {})
    throw new Error(`${url} answered ${response.status}`)
  }
  const hash = crypto.createHash('sha256')
  for await (const chunk of response.body) hash.update(chunk)
  return hash.digest('hex')
}

const ANDROID_APK = /^FaNotes-(\d{4}\.\d{1,2}\.\d+(?:-beta\.\d+)?)-android\.apk$/u

/**
 * The FaNotes Android build of a release: the sideload APK and the Play App Bundle built with it.
 * A beta that reused an unchanged Android build carries the older beta's two files, so their version
 * is read from the APK name. Both must be listed in SHA256SUMS and GitHub must serve exactly those bytes.
 */
export const verifyAndroidAssets = async ({ row, version, fetchImpl = fetch, log = () => {} }) => {
  const tag = `v${version}`
  const assets = Array.isArray(row?.assets) ? row.assets : []
  const byName = new Map(assets.map((asset) => [asset?.name, asset]))
  const own = `FaNotes-${version}-android.apk`
  const apk = byName.has(own) ? own : assets.map((asset) => asset?.name).find((name) => ANDROID_APK.test(name ?? ''))
  if (!apk) return [`${tag}: no FaNotes Android APK is published.`]
  const androidVersion = ANDROID_APK.exec(apk)[1]
  const aab = `FaNotes-${androidVersion}-android.aab`
  const problems = []
  if (!byName.has(aab)) problems.push(`${tag}: the Android App Bundle ${aab} is missing next to ${apk}.`)
  const sumsAsset = byName.get('SHA256SUMS')
  if (!sumsAsset) return [...problems, `${tag}: SHA256SUMS is missing.`]
  let sums = ''
  try {
    const response = await fetchImpl(sumsAsset.browser_download_url, { headers: { 'User-Agent': 'FaNotes-release-verify' }, redirect: 'follow' })
    if (!response.ok) throw new Error(`answered ${response.status}`)
    sums = await response.text()
  } catch (error) {
    return [...problems, `${tag}: SHA256SUMS could not be read (${error.message}).`]
  }
  for (const name of [apk, aab]) {
    const asset = byName.get(name)
    if (!asset) continue
    const expected = sums.split(/\r?\n/u).find((line) => line.endsWith(`  ${name}`))?.slice(0, 64)
    if (!expected || !/^[0-9a-f]{64}$/u.test(expected)) {
      problems.push(`${tag}: ${name} is not listed in SHA256SUMS.`)
      continue
    }
    try {
      const actual = await remoteSha256(fetchImpl, asset.browser_download_url)
      if (actual !== expected) problems.push(`${tag}: ${name} on GitHub has SHA-256 ${actual}, SHA256SUMS says ${expected}.`)
      else log(`${tag} android: ${name} ok (sha256 ${actual.slice(0, 12)}…)`)
    } catch (error) {
      problems.push(`${tag}: ${name}: ${error.message}`)
    }
  }
  return problems
}

/** Returns the list of problems (empty when the release is fine). */
export const verifyPublishedRelease = async ({
  version,
  repository = 'Nikoheld/FaNotes',
  fetchImpl = fetch,
  publicKeyPem,
  keyId = EXPECTED_KEY_ID,
  token = '',
  log = () => {},
}) => {
  const problems = []
  if (!VERSION_PATTERN.test(version)) return [`Invalid version: ${version}`]
  const kind = versionChannel(version)
  const tag = `v${version}`
  const api = `https://api.github.com/repos/${repository}/releases`
  const headers = headersFor(token)
  const list = await fetchJson(fetchImpl, `${api}?per_page=100`, headers)
  const row = list.find((item) => item?.tag_name === tag)
  if (!row) return [`${tag} is not in the public release list.`]
  if (row.draft === true) problems.push(`${tag} is still a draft.`)
  if ((row.prerelease === true) !== (kind !== 'stable')) problems.push(`${tag} has the wrong prerelease flag (kind ${kind}).`)

  const visible = list.filter((item) => item?.draft !== true)
  for (const { platform, manifestPlatform } of PLATFORMS) {
    const label = `${tag} ${platform}`
    const picked = pickUpdateRelease(reduceReleaseList([row]), kind, manifestPlatform)
    const found = pickUpdateRelease(reduceReleaseList(visible), kind, manifestPlatform)
    // A beta may reuse a platform's assets: the manifest then stays on the older
    // release, and that is the one the updater will actually read.
    const target = picked ?? found
    if (!target) {
      problems.push(`${label}: no ${kind} update manifest is published for this platform.`)
      continue
    }
    if (picked && (!found || compareSemanticVersions(found.tagVersion, version) < 0)) {
      problems.push(`${label}: the updater would not pick this release for the ${kind} channel (it sees ${found?.tagVersion ?? 'nothing'}).`)
    }
    if (!picked) log(`${label}: no manifest on ${tag} (reused platform); checking ${found.tagVersion}`)
    try {
      const manifestResponse = await fetchImpl(target.asset.browser_download_url, { headers: { Accept: 'application/json', 'User-Agent': 'FaNotes-release-verify' }, redirect: 'follow' })
      if (!manifestResponse.ok) throw new Error(`manifest download answered ${manifestResponse.status}`)
      const candidate = JSON.parse(await manifestResponse.text())
      const verified = verifyManifest(candidate, typeof candidate?.currentVersion === 'string' ? candidate.currentVersion : '0.0.0', publicKeyPem, platform, keyId, target.kind, target.tagVersion)
      if (verified.latestVersion !== target.tagVersion) throw new Error(`manifest names ${verified.latestVersion}`)
      const files = [...Object.values(verified.packages), ...(verified.delta ? [verified.delta] : [])]
      for (const file of files) {
        const size = await remoteSize(fetchImpl, file.url)
        if (size !== file.sizeBytes) problems.push(`${label}: ${file.fileName} is ${size ?? 'unreadable'} bytes on GitHub, the signed manifest says ${file.sizeBytes}.`)
        else log(`${label}: ${file.fileName} ok (${size} bytes)`)
      }
      log(`${label}: manifest verified`)
    } catch (error) {
      problems.push(`${label}: ${error.message}`)
    }
  }

  problems.push(...await verifyAndroidAssets({ row, version, fetchImpl, log }))

  const expectedLatest = highestPublishedStable(list)
  let latestTag = null
  try {
    latestTag = (await fetchJson(fetchImpl, `${api}/latest`, headers))?.tag_name ?? null
  } catch (error) {
    problems.push(`/releases/latest: ${error.message}`)
  }
  if (latestTag !== null && expectedLatest && latestTag !== `v${expectedLatest}`) {
    problems.push(`/releases/latest is ${latestTag}, but the highest published stable is v${expectedLatest}.`)
  } else if (latestTag !== null) {
    log(`/releases/latest is ${latestTag}`)
  }
  return problems
}

const main = async () => {
  const argument = (name, fallback = '') => {
    const index = process.argv.indexOf(name)
    return index === -1 ? fallback : process.argv[index + 1] ?? fallback
  }
  const version = argument('--version').replace(/^v/u, '')
  if (!version) throw new Error('--version fehlt.')
  const attempts = Math.max(1, Number(argument('--attempts', '3')) || 3)
  const publicKeyPem = fs.readFileSync(path.join(here, '../electron/update-public-key.pem'), 'utf8')
  let problems = []
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      problems = await verifyPublishedRelease({
        version,
        repository: argument('--repo', 'Nikoheld/FaNotes'),
        publicKeyPem,
        token: process.env.GH_TOKEN || '',
        log: (line) => console.log(line),
      })
    } catch (error) {
      problems = [error.message]
    }
    if (!problems.length) {
      console.log(`Release v${version} verified.`)
      return
    }
    if (attempt < attempts) {
      console.warn(`Verification attempt ${attempt}/${attempts} found problems (GitHub may still be propagating):\n- ${problems.join('\n- ')}`)
      await new Promise((resolve) => setTimeout(resolve, 30_000))
    }
  }
  for (const problem of problems) console.error(`::error::${problem}`)
  process.exitCode = 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  })
}
