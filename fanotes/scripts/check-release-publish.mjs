// Checks of the release publishing gates (N1-UP1, N1-UP6) with synthetic data only:
//  - release-latest-flag.mjs: `--latest` only for the highest published stable;
//  - verify-published-release.mjs: signature, size, picker and /releases/latest checks against a fake GitHub.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decideLatestFlag } from './release-latest-flag.mjs'
import { previousStable } from './previous-stable.mjs'
import { highestPublishedStable, verifyPublishedRelease } from './verify-published-release.mjs'

const require = createRequire(import.meta.url)
const { githubReleaseAssetUrl, stableStringify } = require('../electron/updater.cjs')
const here = path.dirname(fileURLToPath(import.meta.url))

// ---- release flag
const row = (version, extra = {}) => ({ tag_name: `v${version}`, draft: false, prerelease: /-beta\./u.test(version), ...extra })
const published = [row('2026.11.5'), row('2026.12.1'), row('2026.12.2-beta.1'), row('2026.11.9')]
assert.equal(decideLatestFlag('v2026.12.1', published), '--latest', 'The highest stable keeps the badge.')
assert.equal(decideLatestFlag('v2026.12.2', published), '--latest', 'A new highest stable takes the badge.')
assert.equal(decideLatestFlag('v2026.11.9', published), '--latest=false', 'A re-published older stable must not take the badge.')
assert.equal(decideLatestFlag('v2026.12.3-beta.1', published), '--latest=false', 'Betas never take the badge.')
assert.equal(decideLatestFlag('v2026.12.1', [...published, row('2027.1.1', { draft: true })]), '--latest', 'Drafts do not count.')
assert.equal(decideLatestFlag('v2026.12.1', []), '--latest')
assert.equal(decideLatestFlag('garbage', published), '--latest=false')
const cliOutput = (tag, rows) => execFileSync('node', [path.join(here, 'release-latest-flag.mjs'), '--tag', tag], { input: rows.map((item) => JSON.stringify(item)).join('\n'), encoding: 'utf8' }).trim()
assert.equal(cliOutput('v2026.11.9', published), '--latest=false')
assert.equal(cliOutput('v2026.12.2', published), '--latest')
assert.equal(highestPublishedStable(published), '2026.12.1')

// ---- real update e2e: default `from` is the previous stable
assert.equal(previousStable('2026.12.2', published), '2026.12.1')
assert.equal(previousStable('2026.12.2-beta.1', published), '2026.12.1', 'A beta starts from the previous stable.')
assert.equal(previousStable('2026.12.1', published), '2026.11.9')
assert.equal(previousStable('2026.11.6', [row('2026.11.4')]), '2026.11.5', 'Never older than the first stable with a working updater.')
assert.equal(execFileSync('node', [path.join(here, 'previous-stable.mjs'), '--expect', '2026.12.2', '--given', 'v2026.11.5'], { encoding: 'utf8' }).trim(), '2026.11.5', 'An explicit from_version wins.')

// ---- post-publish gate
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' })
const keyId = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)
const SIZE = 12 * 1024 * 1024
const sign = (payload) => ({ ...payload, signature: { algorithm: 'ed25519', keyId, value: crypto.sign(null, Buffer.from(stableStringify(payload)), privateKey).toString('base64') } })
const entry = (version, fileName, size = SIZE) => ({ fileName, url: githubReleaseAssetUrl(version, fileName), sizeBytes: size, sha256: 'a'.repeat(64) })
const manifestFor = (version, platform) => sign({
  schemaVersion: 1,
  product: 'FaNotes',
  channel: /-beta\./u.test(version) ? 'beta' : 'stable',
  platform,
  arch: 'x64',
  latestVersion: version,
  mandatory: false,
  publishedAt: '2026-12-01T00:00:00.000Z',
  releaseNotes: ['x'],
  packages: platform === 'linux'
    ? { appimage: entry(version, `FaNotes-${version}-x86_64.AppImage`), portable: entry(version, `FaNotes-${version}-x86_64.tar.gz`) }
    : { installer: entry(version, `FaNotes-Setup-${version}-x64.exe`), portable: entry(version, `FaNotes-Portable-${version}-x64.exe`) },
  delta: null,
  websiteUrl: 'https://fanotes.fasrv.ch/',
})
const manifestName = (version, platform) => `FaNotes-update-${platform}-x64${/-beta\./u.test(version) ? '-beta' : ''}.json`

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const makeWorld = ({ versions, latestTag, tamper = {} }) => {
  const files = new Map()
  const releases = versions.map((version) => {
    const assets = ['linux', 'windows'].map((platform) => {
      const name = manifestName(version, platform)
      const url = githubReleaseAssetUrl(version, name)
      let manifest = manifestFor(version, platform)
      if (tamper.badSignature === version && platform === 'windows') manifest = { ...manifest, latestVersion: `${version}0` }
      files.set(url, JSON.stringify(manifest))
      for (const file of Object.values(manifest.packages)) files.set(file.url, tamper.shortFile === file.fileName ? SIZE - 1 : SIZE)
      return { name, browser_download_url: url }
    })
    // Android: the sideload APK and the Play bundle, from this release or reused from an older beta.
    const androidVersion = tamper.androidFrom?.[version] ?? version
    const sums = []
    for (const name of [`FaNotes-${androidVersion}-android.apk`, `FaNotes-${androidVersion}-android.aab`]) {
      if (tamper.dropAsset === name) continue
      const bytes = Buffer.from(`${name} bytes`)
      const url = githubReleaseAssetUrl(version, name)
      files.set(url, tamper.corrupt === name ? Buffer.from(`${name} other bytes`) : bytes)
      if (tamper.unlisted !== name) sums.push(`${sha256(bytes)}  ${name}`)
      assets.push({ name, browser_download_url: url })
    }
    const sumsUrl = githubReleaseAssetUrl(version, 'SHA256SUMS')
    files.set(sumsUrl, `${sums.join('\n')}\n`)
    assets.push({ name: 'SHA256SUMS', browser_download_url: sumsUrl })
    return { tag_name: `v${version}`, draft: false, prerelease: /-beta\./u.test(version), assets }
  })
  const fetchImpl = async (input, options = {}) => {
    const url = String(input)
    if (url.endsWith('/releases?per_page=100')) return Response.json([...releases].reverse())
    if (url.endsWith('/releases/latest')) return latestTag ? Response.json({ tag_name: latestTag }) : new Response('{}', { status: 404 })
    const file = files.get(url)
    if (file === undefined) return new Response('missing', { status: 404 })
    if (typeof file === 'string' || Buffer.isBuffer(file)) return new Response(file)
    return new Response(new Uint8Array(1), { status: 206, headers: { 'content-range': `bytes 0-0/${file}` } })
  }
  return fetchImpl
}
const verify = (version, world) => verifyPublishedRelease({ version, fetchImpl: world, publicKeyPem, keyId })

assert.deepEqual(await verify('2026.12.1', makeWorld({ versions: ['2026.11.5', '2026.12.1'], latestTag: 'v2026.12.1' })), [])
assert.deepEqual(await verify('2026.12.2-beta.1', makeWorld({ versions: ['2026.12.1', '2026.12.2-beta.1'], latestTag: 'v2026.12.1' })), [], 'A beta leaves the stable badge alone.')
const stalePointer = await verify('2026.12.1', makeWorld({ versions: ['2026.11.5', '2026.12.1'], latestTag: 'v2026.11.5' }))
assert.ok(stalePointer.some((line) => /releases\/latest is v2026\.11\.5/u.test(line)), 'A stale Latest badge fails the gate.')
const badSignature = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { badSignature: '2026.12.1' } }))
assert.ok(badSignature.some((line) => /win32/u.test(line) && /Signatur/u.test(line)), 'A manifest that does not verify fails the gate.')
const shortFile = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { shortFile: 'FaNotes-Setup-2026.12.1-x64.exe' } }))
assert.ok(shortFile.some((line) => /Setup-2026\.12\.1-x64\.exe/u.test(line) && /signed manifest says/u.test(line)), 'A size mismatch fails the gate.')
const missing = await verify('2026.12.9', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1' }))
assert.ok(missing.some((line) => /not in the public release list/u.test(line)))
const noLatest = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: null }))
assert.ok(noLatest.some((line) => /releases\/latest/u.test(line)), 'A missing /releases/latest fails the gate.')
// A re-published older stable that is not the highest: it is fine only while Latest stays on the highest.
assert.deepEqual(await verify('2026.11.9', makeWorld({ versions: ['2026.11.9', '2026.12.1'], latestTag: 'v2026.12.1' })).then((lines) => lines.filter((line) => !/would not pick/u.test(line))), [])
// The Android App Bundle sits next to the APK and matches SHA256SUMS; a reused beta build carries the older names.
const androidOk = makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1' })
assert.deepEqual(await verify('2026.12.1', androidOk), [])
assert.deepEqual(await verify('2026.12.2-beta.2', makeWorld({ versions: ['2026.12.1', '2026.12.2-beta.2'], latestTag: 'v2026.12.1', tamper: { androidFrom: { '2026.12.2-beta.2': '2026.12.2-beta.1' } } })), [], 'A reused Android build is checked under its own names.')
const noBundle = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { dropAsset: 'FaNotes-2026.12.1-android.aab' } }))
assert.ok(noBundle.some((line) => /App Bundle FaNotes-2026\.12\.1-android\.aab is missing/u.test(line)), 'A missing .aab fails the gate.')
const badBundle = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { corrupt: 'FaNotes-2026.12.1-android.aab' } }))
assert.ok(badBundle.some((line) => /android\.aab on GitHub has SHA-256/u.test(line)), 'An .aab that does not match SHA256SUMS fails the gate.')
const unlistedBundle = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { unlisted: 'FaNotes-2026.12.1-android.aab' } }))
assert.ok(unlistedBundle.some((line) => /android\.aab is not listed in SHA256SUMS/u.test(line)), 'An .aab missing from SHA256SUMS fails the gate.')
const badApk = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { corrupt: 'FaNotes-2026.12.1-android.apk' } }))
assert.ok(badApk.some((line) => /android\.apk on GitHub has SHA-256/u.test(line)), 'An APK that does not match SHA256SUMS fails the gate.')
const noApk = await verify('2026.12.1', makeWorld({ versions: ['2026.12.1'], latestTag: 'v2026.12.1', tamper: { dropAsset: 'FaNotes-2026.12.1-android.apk' } }))
assert.ok(noApk.some((line) => /no FaNotes Android APK/u.test(line)), 'A release without the Android build fails the gate.')

console.log('Release publishing gates ok: Latest flag only for the highest stable; post-publish gate checks release state, signatures, sizes, picker, /releases/latest and the Android APK + App Bundle checksums.')
