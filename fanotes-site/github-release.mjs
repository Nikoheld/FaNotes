import { readFile } from 'node:fs/promises'
import { VERSION_PATTERN, compareSemanticVersions, releaseVisibleOnChannel } from './releaseVersion.mjs'

const GITHUB_API_RELEASES = 'https://api.github.com/repos/Nikoheld/FaNotes/releases'
const GITHUB_REPOSITORY = 'Nikoheld/FaNotes'
// The updater's release list comes from here, so a new release must show up soon. GitHub allows 60 anonymous
// requests per hour: the list every 2 minutes and /latest every 10 stay at 36.
const CACHE_MS = 2 * 60 * 1000
const LATEST_MS = 10 * 60 * 1000
// While GitHub fails, the last list is still good for this long.
const KEEP_MS = 10 * 60 * 1000
const FAILURE_MS = 60 * 1000
const FILE_NAME_PATTERN = /^[\w.+-]{1,180}$/u
const PACKAGE_FILE = Object.freeze({
  appimage: (version) => `FaNotes-${version}-x86_64.AppImage`,
  portable: (version) => `FaNotes-${version}-x86_64.tar.gz`,
  'windows-installer': (version) => `FaNotes-Setup-${version}-x64.exe`,
  'windows-portable': (version) => `FaNotes-Portable-${version}-x64.exe`,
  // The checksums of the same release the packages above come from.
  checksums: () => 'SHA256SUMS',
})

let cachedReleases = null
let cachedLatest = null
let lastFailure = null
// One lookup at a time: when the cache runs out, every download and feed request used to start its own two GitHub calls.
let inflight = null

const githubPackageUrl = (version, fileName) => {
  if (!VERSION_PATTERN.test(version) || !FILE_NAME_PATTERN.test(fileName)) return null
  return `https://github.com/${GITHUB_REPOSITORY}/releases/download/v${version}/${fileName}`
}

const normalizeReleaseList = (parsed) => {
  if (Array.isArray(parsed)) return parsed
  const releases = Array.isArray(parsed?.releases) ? parsed.releases.slice() : []
  if (parsed?.latest && typeof parsed.latest === 'object' && !Array.isArray(parsed.latest)) releases.push(parsed.latest)
  return releases
}

// The asset name only proves the file exists on that release. The redirect
// target is always the canonical GitHub URL, never browser_download_url.
export const pickGithubPackage = (releases, channel, kind) => {
  const fileNameFor = PACKAGE_FILE[kind]
  if (!fileNameFor || !Array.isArray(releases)) return null
  let best = null
  for (const item of releases) {
    if (!item || item.draft === true || !Array.isArray(item.assets)) continue
    const tagVersion = typeof item.tag_name === 'string' && item.tag_name.startsWith('v') ? item.tag_name.slice(1) : ''
    if (!VERSION_PATTERN.test(tagVersion) || !releaseVisibleOnChannel(tagVersion, channel)) continue
    const fileName = fileNameFor(tagVersion)
    const asset = item.assets.find((entry) => entry?.name === fileName)
    if (!asset) continue
    const url = githubPackageUrl(tagVersion, fileName)
    if (!url) continue
    if (!best || compareSemanticVersions(tagVersion, best.version) > 0) best = { version: tagVersion, fileName, url }
  }
  return best
}

/**
 * What the download page shows about the release its buttons lead to: version, sizes, SHA-256, date and notes. Null when
 * no release has every desktop package.
 */
export const describeGithubRelease = (releases, channel = 'stable') => {
  const version = pickGithubPackage(releases, channel, 'appimage')?.version
  const item = version && releases.find((entry) => entry?.tag_name === `v${version}` && entry.draft !== true && Array.isArray(entry.assets))
  if (!item) return null
  const packages = {}
  for (const kind of ['appimage', 'portable', 'windows-installer', 'windows-portable']) {
    const fileName = PACKAGE_FILE[kind](version)
    const asset = item.assets.find((entry) => entry?.name === fileName)
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size <= 0) return null
    packages[kind] = { fileName, sizeBytes: asset.size, sha256: /^sha256:([a-f0-9]{64})$/u.exec(asset.digest ?? '')?.[1] ?? null }
  }
  const publishedAt = new Date(item.published_at ?? '')
  return {
    version,
    releasedAt: Number.isNaN(publishedAt.getTime()) ? null : publishedAt.toISOString(),
    packages,
    changes: String(item.body ?? '').split(/\r?\n/u).map((line) => /^[-*]\s+(.+)$/u.exec(line.trim())?.[1]).filter(Boolean).slice(0, 10),
  }
}

export const loadGithubReleases = async () => {
  const fixture = process.env.FANOTES_GITHUB_RELEASES_FILE
  if (fixture) return normalizeReleaseList(JSON.parse(await readFile(fixture, 'utf8')))
  const now = Date.now()
  if (cachedReleases && now - cachedReleases.at < CACHE_MS) return cachedReleases.releases
  // After a failed lookup, fail fast for a minute so downloads use the NAS fallback instead of waiting up to 12 s each.
  if (lastFailure && now - lastFailure.at < FAILURE_MS) return lastGood(now, lastFailure.error)
  inflight ??= fetchGithubReleases(now).finally(() => { inflight = null })
  return inflight
}

const lastGood = (now, error) => {
  if (cachedReleases && now - cachedReleases.at < KEEP_MS) return cachedReleases.releases
  throw error
}

const fetchGithubReleases = async (now) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'FaNotes-Website',
      'X-GitHub-Api-Version': '2022-11-28',
    }
    const listResponse = await fetch(`${GITHUB_API_RELEASES}?per_page=100`, { headers, signal: controller.signal })
    if (!listResponse.ok) throw new Error(`GitHub antwortet mit HTTP ${listResponse.status}.`)
    const listed = await listResponse.json()
    const releases = Array.isArray(listed) ? listed.slice() : []
    if (!cachedLatest || now - cachedLatest.at >= LATEST_MS) {
      try {
        const latestResponse = await fetch(`${GITHUB_API_RELEASES}/latest`, { headers, signal: controller.signal })
        if (latestResponse.ok) {
          const latest = await latestResponse.json()
          if (latest && typeof latest === 'object' && !Array.isArray(latest)) cachedLatest = { at: now, latest }
        }
      } catch {
        // The first page still contains Stable when few prereleases were published.
      }
    }
    if (cachedLatest) releases.push(cachedLatest.latest)
    cachedReleases = { at: now, releases }
    lastFailure = null
    return releases
  } catch (error) {
    lastFailure = { at: now, error }
    return lastGood(now, error)
  } finally {
    clearTimeout(timer)
  }
}
