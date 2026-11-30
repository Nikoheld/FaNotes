#!/usr/bin/env node

// Decides the `gh release create/edit` flag that controls GitHub's "Latest"
// badge. /releases/latest feeds every stable client's update check, so a
// re-published older stable must never take the badge from the newest one.
//
//   gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
//     --jq '.[] | {tag_name,draft,prerelease}' | node release-latest-flag.mjs --tag v2026.12.1
//
// stdin: one JSON object per line (or one JSON array). stdout: `--latest` when
// the tag is the highest published stable (this tag included), else
// `--latest=false`. Prereleases always get `--latest=false`.

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { VERSION_PATTERN, compareSemanticVersions, versionChannel } = require('../electron/releaseVersion.cjs')

const stableVersionOf = (tag) => {
  const version = typeof tag === 'string' && tag.startsWith('v') ? tag.slice(1) : ''
  return VERSION_PATTERN.test(version) && versionChannel(version) === 'stable' ? version : null
}

export const decideLatestFlag = (tag, releases) => {
  const version = stableVersionOf(tag)
  if (!version) return '--latest=false'
  for (const release of Array.isArray(releases) ? releases : []) {
    if (!release || release.draft === true || release.prerelease === true) continue
    const other = stableVersionOf(release.tag_name)
    if (other && compareSemanticVersions(other, version) > 0) return '--latest=false'
  }
  return '--latest'
}

export const parseReleaseRows = (text) => {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) return JSON.parse(trimmed)
  return trimmed.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line))
}

const main = async () => {
  const index = process.argv.indexOf('--tag')
  const tag = index === -1 ? '' : process.argv[index + 1]
  if (!tag) throw new Error('--tag fehlt.')
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  process.stdout.write(`${decideLatestFlag(tag, parseReleaseRows(Buffer.concat(chunks).toString('utf8')))}\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
