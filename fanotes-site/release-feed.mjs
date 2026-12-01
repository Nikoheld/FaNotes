import { VERSION_PATTERN } from './releaseVersion.mjs'

/**
 * The release list the desktop updater reads for Beta and Nightly (and Stable) instead of calling the
 * GitHub API itself. It is a fixed projection of GitHub's list: only the tag, the prerelease flag and the
 * signed update manifests that the client looks for. No GitHub path is proxied and nothing from GitHub is
 * passed through unchecked. The client validates this answer exactly like GitHub's own.
 */
const GITHUB_REPOSITORY = 'Nikoheld/FaNotes'
const MANIFEST_NAME = /^FaNotes-update-(?:linux|windows)-x64(?:-beta|-nightly)?\.json$/u
// One GitHub page (100) plus /releases/latest, which loadGithubReleases appends: a Stable that sits behind
// a long run of prereleases is only in that last entry, so the cap must never cut it off.
const MAX_RELEASES = 101
const MAX_MANIFEST_BYTES = 512 * 1024

export const FEED_PATH = '/api/v1/updates/releases'

const assetUrl = (version, name) => `https://github.com/${GITHUB_REPOSITORY}/releases/download/v${version}/${name}`

export const buildReleaseFeed = (releases) => {
  const out = []
  for (const item of Array.isArray(releases) ? releases : []) {
    if (out.length >= MAX_RELEASES) break
    if (!item || typeof item !== 'object' || item.draft === true || !Array.isArray(item.assets)) continue
    const tag = item.tag_name
    const version = typeof tag === 'string' && tag.startsWith('v') ? tag.slice(1) : ''
    if (!VERSION_PATTERN.test(version) || out.some((entry) => entry.tag === tag)) continue
    const assets = []
    for (const asset of item.assets) {
      if (!asset || typeof asset.name !== 'string' || !MANIFEST_NAME.test(asset.name)) continue
      if (assets.some((entry) => entry.name === asset.name)) continue
      const size = Number.isSafeInteger(asset.size) && asset.size >= 0 && asset.size <= MAX_MANIFEST_BYTES ? asset.size : 0
      assets.push({ name: asset.name, size, url: assetUrl(version, asset.name) })
    }
    if (!assets.length) continue
    out.push({ tag, prerelease: item.prerelease === true, assets })
  }
  return { schemaVersion: 1, releases: out }
}
