#!/usr/bin/env node

// Unit test of the FaNotes tablet app's versionCode (android/README.md, "Version codes"). The formula is
// androidVersionCode in android-version-code.mjs; the release build passes its result to Gradle as
// -Pfanotes.versionCode, and set-version.mjs commits it into android/app/build.gradle.kts.
//   - 51100051 (2026.12.1-beta.1) is the lowest code: sideloaded installs already have it.
//   - Every later beta or stable gets a higher code, a stable above all of its betas.
//   - A version the formula cannot order fails instead of reusing a code.
// Usage: node scripts/check-android-version-code.mjs

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { androidVersionCode } from './android-version-code.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const FLOOR = 51_100_051
const PLAY_MAX = 2_100_000_000

// Known codes, including the one the tablet app shipped before the formula was wired into its build.
assert.equal(androidVersionCode('2026.12.1-beta.1'), FLOOR)
assert.equal(androidVersionCode('2026.12.1-beta.2'), 51_100_052)
assert.equal(androidVersionCode('2026.12.1-beta.49'), 51_100_099)
assert.equal(androidVersionCode('2026.12.1'), 51_100_100)
assert.equal(androidVersionCode('2026.12.2-beta.1'), 51_100_151)
assert.equal(androidVersionCode('2026.12.2'), 51_100_200)
assert.equal(androidVersionCode('2027.1.1-beta.1'), 51_200_051)
assert.equal(androidVersionCode('2027.1.1'), 51_200_100)

// Release order from the floor on: the betas of a stable, that stable, the next stable's betas, later months
// and years. Every step must raise the code.
const order = []
for (let year = 2026; year <= 2030; year += 1) {
  for (let month = year === 2026 ? 12 : 1; month <= 12; month += 1) {
    for (const stable of [1, 2, 3, 9, 10, 11, 99, 100, 900]) {
      for (const beta of [1, 2, 9, 10, 11, 48, 49]) order.push(`${year}.${month}.${stable}-beta.${beta}`)
      order.push(`${year}.${month}.${stable}`)
    }
  }
}
let previous = 0
for (const version of order) {
  const code = androidVersionCode(version)
  assert.ok(Number.isInteger(code), `${version} has no integer code`)
  assert.ok(code >= FLOOR, `${version} (${code}) is below ${FLOOR}`)
  assert.ok(code <= PLAY_MAX, `${version} (${code}) is above the Play limit`)
  assert.ok(code > previous, `${version} (${code}) must be above the version before it (${previous})`)
  previous = code
}

// A stable is above every one of its betas, and its next stable's first beta is above the stable.
assert.ok(androidVersionCode('2026.12.1') > androidVersionCode('2026.12.1-beta.49'))
assert.ok(androidVersionCode('2026.12.2-beta.1') > androidVersionCode('2026.12.1'))
assert.ok(androidVersionCode('2027.1.1-beta.1') > androidVersionCode('2026.12.900'))

// Versions the formula cannot place fail loudly.
for (const bad of ['2026.12.1-beta.50', '2026.12.1-nightly.20261201000000.abcdef1', '2026.13.1', '2026.12.901', 'v2026.12.1', '']) {
  assert.throws(() => androidVersionCode(bad), undefined, `${bad} must be rejected`)
}

// The committed default of the tablet app: set-version.mjs writes the version and its code together.
const gradle = fs.readFileSync(path.join(here, '../../android/app/build.gradle.kts'), 'utf8')
const defaultVersion = /fanotes\.version"\)\.orElse\("([^"]+)"\)/u.exec(gradle)?.[1]
const committedCode = Number(/^\s*versionCode = (\d+)$/mu.exec(gradle)?.[1])
assert.ok(defaultVersion, 'android/app/build.gradle.kts has no default version')
assert.equal(committedCode, androidVersionCode(defaultVersion), `versionCode ${committedCode} does not belong to ${defaultVersion}`)
assert.equal(Number(/val minimumVersionCode = (\d+)/u.exec(gradle)?.[1]), FLOOR, 'the Gradle floor must stay at the first published code')
assert.match(gradle, /providers\.gradleProperty\("fanotes\.versionCode"\)/u, 'release builds pass the code as fanotes.versionCode')

console.log(`Android versionCode ok: ${order.length} versions from ${order[0]} in strict order, all >= ${FLOOR}; next beta 2026.12.1-beta.2 = ${androidVersionCode('2026.12.1-beta.2')}`)
