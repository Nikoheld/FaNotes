#!/usr/bin/env node

// Plans the real update e2e (.github/workflows/real-update-e2e.yml) for a published release:
//   - which build to install first: --given, else the newest published build below the expected version that a user
//     of this channel could have (beta: the previous beta or stable, stable: the previous stable) and that has both
//     desktop packages. Never older than 2026.11.5, the first stable whose Windows updater works;
//   - which platforms to test: a beta that reused a platform's unchanged packages offers no update there;
//   - with --wait <minutes>: waits until the update feed the app reads lists the release.
// Prints `from_version=` and `platforms=` lines (append them to $GITHUB_OUTPUT). Read-only.
//
//   node scripts/release/e2e-plan.mjs --expect 2026.12.1-beta.11 --channel beta [--given 2026.11.6] [--wait 20]

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { ghApi } from './checks.mjs'

const require = createRequire(import.meta.url)
const { VERSION_PATTERN, compareSemanticVersions, versionChannel } = require('../../fanotes/electron/releaseVersion.cjs')

export const OLDEST_WORKING_UPDATER = '2026.11.5'
export const FEED_URL = 'https://fanotes.fasrv.ch/api/v1/updates/releases'
const PLATFORMS = ['linux', 'windows']
const packagesOf = (version) => [`FaNotes-${version}-x86_64.AppImage`, `FaNotes-Setup-${version}-x64.exe`]
const manifestName = (platform, channel) => `FaNotes-update-${platform}-x64${channel === 'stable' ? '' : `-${channel}`}.json`
const names = (release) => new Set((release?.assets ?? []).map((asset) => asset?.name))
const versionOf = (release) => {
  const version = typeof release?.tag_name === 'string' && release.tag_name.startsWith('v') ? release.tag_name.slice(1) : ''
  return VERSION_PATTERN.test(version) ? version : null
}

export const e2ePlan = ({ expect, channel, releases, given = '' }) => {
  if (!VERSION_PATTERN.test(expect)) throw new Error(`Invalid expected version: ${expect}`)
  if (given && !VERSION_PATTERN.test(given)) throw new Error(`Invalid from_version: ${given}`)
  const published = releases.filter((release) => release && release.draft !== true && versionOf(release))
  const target = published.find((release) => versionOf(release) === expect)
  if (!target) throw new Error(`v${expect} is not published.`)
  const platforms = PLATFORMS.filter((platform) => names(target).has(manifestName(platform, channel)))
  let from = given
  if (!from) {
    for (const release of published) {
      const version = versionOf(release)
      const kind = versionChannel(version)
      if (kind !== 'stable' && (channel !== 'beta' || kind !== 'beta')) continue
      if (compareSemanticVersions(version, expect) >= 0 || compareSemanticVersions(version, OLDEST_WORKING_UPDATER) < 0) continue
      if (!packagesOf(version).every((name) => names(release).has(name))) continue
      if (!from || compareSemanticVersions(version, from) > 0) from = version
    }
  }
  return { from: from || OLDEST_WORKING_UPDATER, platforms }
}

/** True when the updater's feed lists the release with the manifests of these platforms. */
export const feedLists = (feed, { expect, channel, platforms }) => {
  const entry = Array.isArray(feed?.releases) ? feed.releases.find((item) => item?.tag === `v${expect}`) : null
  return Boolean(entry) && platforms.every((platform) => names(entry).has(manifestName(platform, channel)))
}

export const waitForFeed = async (plan, { minutes, fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, log = console.error }) => {
  const started = now()
  let last = ''
  for (;;) {
    try {
      const response = await fetchImpl(FEED_URL, { headers: { Accept: 'application/json', 'User-Agent': 'FaNotes-release' }, signal: AbortSignal.timeout(20_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      if (feedLists(await response.json(), plan)) {
        log(`The update feed lists v${plan.expect} (after ${Math.round((now() - started) / 1000)} s).`)
        return
      }
      last = 'not listed yet'
    } catch (error) {
      last = error.message
    }
    if (now() - started >= minutes * 60_000) throw new Error(`The update feed does not list v${plan.expect} after ${minutes} minutes (${last}): ${FEED_URL}`)
    await sleep(15_000)
  }
}

export const listReleases = (repository, api = ghApi) => {
  const all = []
  for (let page = 1; page <= 10; page += 1) {
    const rows = api(`repos/${repository}/releases?per_page=100&page=${page}`)
    all.push(...rows)
    if (rows.length < 100) break
  }
  return all
}

const main = async () => {
  const argument = (name, fallback = '') => {
    const index = process.argv.indexOf(name)
    return index === -1 ? fallback : process.argv[index + 1] ?? fallback
  }
  const expect = argument('--expect').replace(/^v/u, '')
  const channel = argument('--channel', 'beta')
  const plan = e2ePlan({ expect, channel, given: argument('--given').replace(/^v/u, ''), releases: listReleases(argument('--repo', 'Nikoheld/FaNotes')) })
  if (plan.platforms.length && argument('--wait')) await waitForFeed({ expect, channel, platforms: plan.platforms }, { minutes: Number(argument('--wait')) })
  console.log(`from_version=${plan.from}`)
  console.log(`platforms=${plan.platforms.join(' ')}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  })
}
