#!/usr/bin/env node

// Picks the build the real update e2e installs first: the previous stable, that
// is the highest published stable strictly below the version under test, never
// older than 2026.11.5 (the first stable whose Windows updater works). An
// explicit --given version wins. stdin: release rows as in release-latest-flag.mjs.

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parseReleaseRows } from './release-latest-flag.mjs'

const require = createRequire(import.meta.url)
const { VERSION_PATTERN, compareSemanticVersions, versionChannel } = require('../electron/releaseVersion.cjs')

export const OLDEST_WORKING_UPDATER = '2026.11.5'

export const previousStable = (expectVersion, releases) => {
  let best = null
  for (const release of releases) {
    if (!release || release.draft === true || release.prerelease === true) continue
    const version = typeof release.tag_name === 'string' && release.tag_name.startsWith('v') ? release.tag_name.slice(1) : ''
    if (!VERSION_PATTERN.test(version) || versionChannel(version) !== 'stable') continue
    if (compareSemanticVersions(version, expectVersion) >= 0) continue
    if (compareSemanticVersions(version, OLDEST_WORKING_UPDATER) < 0) continue
    if (!best || compareSemanticVersions(version, best) > 0) best = version
  }
  return best ?? OLDEST_WORKING_UPDATER
}

const main = async () => {
  const argument = (name) => {
    const index = process.argv.indexOf(name)
    return index === -1 ? '' : process.argv[index + 1] ?? ''
  }
  const given = argument('--given').replace(/^v/u, '')
  if (given) {
    if (!VERSION_PATTERN.test(given)) throw new Error(`Invalid --given version: ${given}`)
    process.stdout.write(`${given}\n`)
    return
  }
  const expect = argument('--expect').replace(/^v/u, '')
  if (!VERSION_PATTERN.test(expect)) throw new Error('--expect fehlt oder ist ungültig.')
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  process.stdout.write(`${previousStable(expect, parseReleaseRows(Buffer.concat(chunks).toString('utf8')))}\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
