'use strict'

require('./lib/test-run.cjs')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { pipeline } = require('node:stream/promises')
const { applyDeltaPatch } = require('../electron/delta.cjs')
const { createDeltaPatch } = require('./create-delta.cjs')
const { EventEmitter } = require('node:events')
const { collectRelaunchArgs, compareVersions, createUpdateManager, diagnoseUpdateFailure, githubReleaseAssetUrl, INSTALL_HELPER, isPrivateAddress, pickUpdateRelease, shouldReplaceManagedDesktopFile, stableStringify, verifyManifest, waitForChildSpawn } = require('../electron/updater.cjs')
const {
  EMPTY_NIGHTLY_CHANGELOG,
  DELTA_ROUTE_PATTERN,
  LINUX_PACKAGE_PATTERN,
  WINDOWS_PACKAGE_PATTERN,
  channelForPackagedVersion,
  nightlyVersion,
  releaseVisibleOnChannel,
} = require('../electron/releaseVersion.cjs')

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  await pipeline(fs.createReadStream(filePath), hash)
  return hash.digest('hex')
}

const waitForProcess = (child) => new Promise((resolve, reject) => {
  child.once('error', reject)
  child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`Update-Helfer endete mit ${code ?? signal}.`)))
})

async function main() {
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'fanotes-updater-test-'))
  try {
    const baseVersion = '2.16.0'
    const targetVersion = '2.17.0'
    assert.equal(isPrivateAddress('10.0.0.1'), true)
    assert.equal(isPrivateAddress('192.168.0.1'), true)
    assert.equal(isPrivateAddress('8.8.8.8'), false)
    assert.equal(shouldReplaceManagedDesktopFile(''), true)
    assert.equal(shouldReplaceManagedDesktopFile('[Desktop Entry]\nX-FaNotes-Managed=true\n'), true)
    assert.equal(shouldReplaceManagedDesktopFile('[Desktop Entry]\nExec=custom-fanotes\n'), false)
    const spawned = new EventEmitter()
    const started = waitForChildSpawn(spawned)
    spawned.emit('spawn')
    await started
    const failedSpawn = new EventEmitter()
    const spawnError = waitForChildSpawn(failedSpawn)
    failedSpawn.emit('error', Object.assign(new Error('spawn failed'), { code: 'ENOENT' }))
    await assert.rejects(spawnError, { code: 'ENOENT' })
    assert.equal(isPrivateAddress('::ffff:10.8.0.1'), true)
    assert.equal(isPrivateAddress('::ffff:8.8.8.8'), false)
    assert.equal(isPrivateAddress('::ffff:7f00:1'), true)
    assert.equal(isPrivateAddress('::1'), true)
    assert.equal(isPrivateAddress('[fe80::1]'), true)
    assert.equal(isPrivateAddress('2001:4860:4860::8888'), false)
    assert.equal(isPrivateAddress('169.254.169.254'), true)
    const diskFull = diagnoseUpdateFailure({
      phase: 'download',
      url: 'https://github.com/Nikoheld/FaNotes/releases/download/v1/x',
      error: Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }),
      offline: true,
    })
    assert.equal(diskFull.kind, 'disk-full', 'A full disk is not blamed on the network')
    assert.match(diskFull.message, /Speicherplatz/u)
    const mappedHijack = diagnoseUpdateFailure({
      phase: 'download',
      url: 'https://fanotes.fasrv.ch/download/appimage',
      error: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      resolvedAddress: '::ffff:10.8.0.1',
    })
    assert.equal(mappedHijack.kind, 'dns-hijack')
    const redirected = diagnoseUpdateFailure({
      phase: 'download',
      url: 'https://fanotes.fasrv.ch/download/appimage',
      response: new Response('<html><title>WLAN-Anmeldung</title></html>', {
        status: 302,
        headers: { location: 'http://login.schule.local/start', 'content-type': 'text/html' },
      }),
      bodyText: '<html><title>WLAN-Anmeldung</title></html>',
    })
    assert.equal(redirected.kind, 'redirect')
    assert.equal(redirected.locationHost, 'login.schule.local')
    assert.equal(redirected.pageTitle, 'WLAN-Anmeldung')
    assert.match(redirected.message, /Schul-WLAN|Anmeldeseite/u)
    const filtered = diagnoseUpdateFailure({
      phase: 'download',
      url: 'https://fanotes.fasrv.ch/download/appimage',
      response: new Response('<html><title>Zugriff verweigert</title></html>', {
        status: 403,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
      bodyText: '<html><title>Zugriff verweigert</title></html>',
    })
    assert.equal(filtered.kind, 'http-filter')
    assert.equal(filtered.status, 403)
    const limited = diagnoseUpdateFailure({
      phase: 'check',
      url: 'https://api.github.com/repos/Nikoheld/FaNotes/releases',
      response: new Response('{"message":"API rate limit exceeded for 1.2.3.4."}', {
        status: 403,
        headers: { 'content-type': 'application/json; charset=utf-8', 'x-ratelimit-remaining': '0' },
      }),
      bodyText: '{"message":"API rate limit exceeded for 1.2.3.4."}',
    })
    assert.equal(limited.kind, 'rate-limit')
    assert.equal(limited.message, 'GitHub hat zu viele Anfragen gemeldet. FaNotes versucht es später erneut.')
    assert.doesNotMatch(limited.message, /Filter|fasrv/u)
    const blockPage = diagnoseUpdateFailure({
      phase: 'check',
      url: 'https://api.github.com/repos/Nikoheld/FaNotes/releases',
      response: new Response('<html><title>Gesperrt</title></html>', { status: 403, headers: { 'content-type': 'text/html' } }),
      bodyText: '<html><title>Gesperrt</title></html>',
    })
    assert.equal(blockPage.kind, 'http-filter')
    assert.match(blockPage.message, /Netzfilter blockiert api\.github\.com\.$/u)
    const plain403 = diagnoseUpdateFailure({
      phase: 'download',
      url: 'https://fanotes.fasrv.ch/download/appimage',
      response: new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } }),
      bodyText: 'Forbidden',
    })
    assert.equal(plain403.kind, 'http')
    assert.equal(plain403.message, 'Der Update-Download von fanotes.fasrv.ch wurde mit HTTP 403 abgewiesen.')
    const tls = diagnoseUpdateFailure({
      phase: 'check',
      url: 'https://fanotes.fasrv.ch/api/v1/updates/linux-x64',
      error: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
    })
    assert.equal(tls.kind, 'tls-intercept')
    const hijack = diagnoseUpdateFailure({
      phase: 'download',
      url: 'https://fanotes.fasrv.ch/download/appimage',
      error: Object.assign(new Error('getaddrinfo ENOTFOUND fanotes.fasrv.ch'), { code: 'ENOTFOUND' }),
      resolvedAddress: '10.8.0.1',
    })
    assert.equal(hijack.kind, 'dns-hijack')
    assert.equal(
      fs.readFileSync(path.join(__dirname, '../electron/releaseVersion.cjs'), 'utf8'),
      fs.readFileSync(path.join(__dirname, '../../fanotes-site/releaseVersion.cjs'), 'utf8'),
      'Die Website muss dieselbe Versionsordnung wie die App ausliefern.',
    )
    assert.ok(compareVersions('2026.7.1-beta.2', '2026.7.1-beta.1') > 0)
    assert.ok(compareVersions('2026.7.1', '2026.7.1-beta.99') > 0)
    assert.ok(compareVersions('2026.7.2-beta.1', '2026.7.1') > 0)
    const nightlySample = '2026.10.2-nightly.20261011120000.abcdef0'
    assert.ok(compareVersions(nightlySample, '2026.10.2') > 0)
    assert.ok(compareVersions('2026.10.2', '2026.10.2-beta.9') > 0)
    assert.ok(compareVersions('2026.10.3', nightlySample) > 0)
    assert.ok(compareVersions('2026.10.2-nightly.20261011120001.aaaaaaa', '2026.10.2-nightly.20261011120000.fffffff') > 0)
    assert.ok(compareVersions('2026.10.2-nightly.20261011120000.bbbbbbb', '2026.10.2-nightly.20261011120000.aaaaaaa') > 0)
    assert.equal(releaseVisibleOnChannel(nightlySample, 'stable'), false)
    assert.equal(releaseVisibleOnChannel(nightlySample, 'beta'), false)
    assert.equal(releaseVisibleOnChannel(nightlySample, 'nightly'), true)
    assert.equal(releaseVisibleOnChannel('2026.10.2', 'nightly'), true)
    assert.equal(releaseVisibleOnChannel('2026.10.2-beta.1', 'nightly'), false)
    assert.equal(releaseVisibleOnChannel('2026.10.2-beta.1', 'beta'), true)
    assert.equal(releaseVisibleOnChannel('2026.10.2', 'stable'), true)
    assert.equal(nightlyVersion('2026.10.2-beta.3', '2026-10-11T12:00:00.000Z', 'ABCDEF0'), nightlySample)
    assert.equal(channelForPackagedVersion(nightlySample), 'nightly')
    assert.equal(channelForPackagedVersion('2026.10.2-beta.1'), 'beta')
    assert.equal(channelForPackagedVersion('2026.10.2'), 'stable')
    assert.equal(channelForPackagedVersion('nope'), 'stable')
    const manifestAsset = (version, channel) => {
      const name = channel === 'stable' ? 'FaNotes-update-linux-x64.json' : `FaNotes-update-linux-x64-${channel}.json`
      return { name, browser_download_url: githubReleaseAssetUrl(version, name) }
    }
    const releaseRow = (version, channel, extras = {}) => ({
      tag_name: `v${version}`,
      draft: false,
      assets: [manifestAsset(version, channel)],
      ...extras,
    })
    const stableRow = releaseRow(targetVersion, 'stable')
    const olderBetaRow = releaseRow(`${targetVersion}-beta.2`, 'beta')
    const newerBetaRow = releaseRow('2.18.0-beta.1', 'beta')
    const nightlyRow = releaseRow(`${targetVersion}-nightly.20261011120000.abcdef0`, 'nightly')
    assert.equal(pickUpdateRelease([olderBetaRow, stableRow], 'beta', 'linux').tagVersion, targetVersion)
    assert.equal(pickUpdateRelease([olderBetaRow, stableRow], 'beta', 'linux').kind, 'stable')
    assert.equal(pickUpdateRelease([stableRow, newerBetaRow], 'beta', 'linux').tagVersion, '2.18.0-beta.1')
    assert.equal(pickUpdateRelease([olderBetaRow, stableRow], 'stable', 'linux').tagVersion, targetVersion)
    assert.equal(pickUpdateRelease([olderBetaRow, nightlyRow, stableRow], 'nightly', 'linux').tagVersion, nightlyRow.tag_name.slice(1))
    assert.equal(pickUpdateRelease([olderBetaRow], 'nightly', 'linux'), null)
    assert.equal(pickUpdateRelease([olderBetaRow], 'stable', 'linux'), null)
    assert.equal(pickUpdateRelease([{ ...stableRow, draft: true }, olderBetaRow], 'beta', 'linux').tagVersion, `${targetVersion}-beta.2`)
    assert.equal(LINUX_PACKAGE_PATTERN.test('FaNotes-2026.10.2-x86_64.AppImage'), true)
    assert.equal(LINUX_PACKAGE_PATTERN.test('FaNotes-2026.10.2-x86_64.tar.gz'), true)
    assert.equal(LINUX_PACKAGE_PATTERN.test(`FaNotes-${nightlySample}-x86_64.AppImage`), true)
    assert.equal(LINUX_PACKAGE_PATTERN.test('FaNotes-2026.10.2-nightly.1.abcdef0-x86_64.AppImage'), false)
    assert.equal(WINDOWS_PACKAGE_PATTERN.test('FaNotes-Setup-2026.10.2-x64.exe'), true)
    assert.equal(WINDOWS_PACKAGE_PATTERN.test('FaNotes-Portable-2026.10.2-x64.exe'), true)
    assert.equal(WINDOWS_PACKAGE_PATTERN.test(`FaNotes-Setup-${nightlySample}-x64.exe`), true)
    assert.equal(DELTA_ROUTE_PATTERN.test('/download/delta/linux-x64/2026.10.1'), true)
    assert.equal(DELTA_ROUTE_PATTERN.test(`/download/delta/windows-x64/nightly/${nightlySample}`), true)
    assert.equal(EMPTY_NIGHTLY_CHANGELOG.includes('Nightly'), true)
    const sourcePath = path.join(temporary, 'FaNotes-2.16.0-x86_64.AppImage')
    const targetPath = path.join(temporary, 'FaNotes-2.17.0-x86_64.AppImage')
    const patchName = `FaNotes-Delta-linux-x64-${baseVersion}-to-${targetVersion}.fndelta`
    const patchPath = path.join(temporary, patchName)
    const sourceBytes = Buffer.alloc(12 * 1024 * 1024, 0x31)
    crypto.randomFillSync(sourceBytes, 3 * 1024 * 1024, 128 * 1024)
    const targetBytes = Buffer.from(sourceBytes)
    crypto.randomFillSync(targetBytes, 7 * 1024 * 1024, 96 * 1024)
    Buffer.from('FaNotes delta updater 2.17.0').copy(targetBytes, 128)
    await Promise.all([fsp.writeFile(sourcePath, sourceBytes), fsp.writeFile(targetPath, targetBytes)])
    const delta = await createDeltaPatch({
      platform: 'linux',
      baseVersion,
      targetVersion,
      sourcePath,
      targetPath,
      outputPath: patchPath,
      targetKind: 'appimage',
      targetFileName: path.basename(targetPath),
    })
    assert.ok(delta.patchSizeBytes < targetBytes.length / 8, 'Das Delta-Paket muss deutlich kleiner als die Zieldatei sein.')
    await assert.rejects(
      createDeltaPatch({
        platform: 'windows',
        baseVersion,
        targetVersion,
        sourcePath,
        targetPath,
        outputPath: path.join(temporary, 'invalid-windows.fndelta'),
        targetKind: 'app-asar',
        targetFileName: `app-${targetVersion}-windows.asar`,
      }),
      /app\.asar/u,
      'Windows-Deltas mit einem nicht installierbaren Zielnamen müssen vor dem Build scheitern.',
    )

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
    const keyId = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)
    const payload = {
      schemaVersion: 1,
      product: 'FaNotes',
      channel: 'stable',
      platform: 'linux',
      arch: 'x64',
      currentVersion: baseVersion,
      latestVersion: targetVersion,
      updateAvailable: true,
      mandatory: false,
      publishedAt: '2026-07-14T22:30:00.000Z',
      releaseNotes: ['Differentieller Updater'],
      packages: {
        appimage: {
          fileName: path.basename(targetPath),
          url: githubReleaseAssetUrl(targetVersion, path.basename(targetPath)),
          sizeBytes: targetBytes.length,
          sha256: delta.target.sha256,
        },
        portable: {
          fileName: `FaNotes-${targetVersion}-x86_64.tar.gz`,
          url: githubReleaseAssetUrl(targetVersion, `FaNotes-${targetVersion}-x86_64.tar.gz`),
          sizeBytes: 11 * 1024 * 1024,
          sha256: 'b'.repeat(64),
        },
      },
      delta: {
        format: delta.format,
        fileName: patchName,
        url: githubReleaseAssetUrl(targetVersion, patchName),
        sizeBytes: delta.patchSizeBytes,
        sha256: delta.patchSha256,
        source: delta.source,
        target: delta.target,
      },
      websiteUrl: 'https://fanotes.fasrv.ch/',
    }
    const signedManifest = {
      ...payload,
      signature: {
        algorithm: 'ed25519',
        keyId,
        value: crypto.sign(null, Buffer.from(stableStringify(payload)), privateKey).toString('base64'),
      },
    }
    const verified = verifyManifest(signedManifest, baseVersion, publicPem, 'linux', keyId)
    assert.equal(verified.packages.appimage.url, githubReleaseAssetUrl(targetVersion, path.basename(targetPath)))
    const serverPayload = structuredClone(payload)
    serverPayload.packages.appimage.url = 'https://fanotes.fasrv.ch/download/appimage'
    const signedServerPayload = {
      ...serverPayload,
      signature: {
        algorithm: 'ed25519',
        keyId,
        value: crypto.sign(null, Buffer.from(stableStringify(serverPayload)), privateKey).toString('base64'),
      },
    }
    assert.throws(() => verifyManifest(signedServerPayload, baseVersion, publicPem, 'linux', keyId), /vertrauenswürdig/u)
    assert.equal(verified.delta.sizeBytes, delta.patchSizeBytes)
    assert.equal(verified.delta.target.sha256, delta.target.sha256)
    const tampered = structuredClone(signedManifest)
    tampered.delta.sizeBytes += 1
    assert.throws(() => verifyManifest(tampered, baseVersion, publicPem, 'linux', keyId), /Signatur/u)

    const betaPayload = structuredClone(payload)
    betaPayload.channel = 'beta'
    betaPayload.packages.appimage.url = githubReleaseAssetUrl(targetVersion, path.basename(targetPath))
    betaPayload.packages.portable.url = githubReleaseAssetUrl(targetVersion, `FaNotes-${targetVersion}-x86_64.tar.gz`)
    betaPayload.delta.url = githubReleaseAssetUrl(targetVersion, patchName)
    const signedBetaManifest = {
      ...betaPayload,
      signature: {
        algorithm: 'ed25519',
        keyId,
        value: crypto.sign(null, Buffer.from(stableStringify(betaPayload)), privateKey).toString('base64'),
      },
    }
    // The channel is bound to the kind of latestVersion: a beta manifest offering a stable version is refused.
    assert.throws(() => verifyManifest(signedBetaManifest, baseVersion, publicPem, 'linux', keyId, 'beta'), /Kanal des Update-Manifests/u)
    assert.throws(() => verifyManifest(signedBetaManifest, baseVersion, publicPem, 'linux', keyId, 'stable'), /FaNotes-Ausgabe/u)
    // latestVersion is bound to the picked release tag: an older signed manifest under a newer tag is refused.
    assert.equal(verifyManifest(signedManifest, baseVersion, publicPem, 'linux', keyId, 'stable', targetVersion).latestVersion, targetVersion)
    assert.throws(() => verifyManifest(signedManifest, baseVersion, publicPem, 'linux', keyId, 'stable', '2099.1.1'), /anderen Release/u)
    assert.throws(() => verifyManifest(signedManifest, baseVersion, publicPem, 'linux', keyId, 'nightly'), /FaNotes-Ausgabe/u)

    const nightlyLatest = `${targetVersion}-nightly.20261011120000.abcdef0`
    const nightlyPayload = structuredClone(payload)
    nightlyPayload.channel = 'nightly'
    nightlyPayload.latestVersion = nightlyLatest
    nightlyPayload.packages.appimage.fileName = `FaNotes-${nightlyLatest}-x86_64.AppImage`
    nightlyPayload.packages.appimage.url = githubReleaseAssetUrl(nightlyLatest, `FaNotes-${nightlyLatest}-x86_64.AppImage`)
    nightlyPayload.packages.portable.fileName = `FaNotes-${nightlyLatest}-x86_64.tar.gz`
    nightlyPayload.packages.portable.url = githubReleaseAssetUrl(nightlyLatest, `FaNotes-${nightlyLatest}-x86_64.tar.gz`)
    nightlyPayload.delta = null
    const signedNightlyManifest = {
      ...nightlyPayload,
      signature: {
        algorithm: 'ed25519',
        keyId,
        value: crypto.sign(null, Buffer.from(stableStringify(nightlyPayload)), privateKey).toString('base64'),
      },
    }
    assert.equal(verifyManifest(signedNightlyManifest, baseVersion, publicPem, 'linux', keyId, 'nightly').channel, 'nightly')
    assert.equal(verifyManifest(signedNightlyManifest, baseVersion, publicPem, 'linux', keyId, 'nightly').latestVersion, nightlyLatest)
    assert.throws(() => verifyManifest(signedNightlyManifest, baseVersion, publicPem, 'linux', keyId, 'stable'), /FaNotes-Ausgabe/u)
    assert.throws(() => verifyManifest(signedNightlyManifest, baseVersion, publicPem, 'linux', keyId, 'beta'), /FaNotes-Ausgabe/u)

    const nightlyStablePayload = structuredClone(payload)
    nightlyStablePayload.channel = 'nightly'
    nightlyStablePayload.packages.appimage.url = githubReleaseAssetUrl(targetVersion, path.basename(targetPath))
    nightlyStablePayload.packages.portable.url = githubReleaseAssetUrl(targetVersion, `FaNotes-${targetVersion}-x86_64.tar.gz`)
    nightlyStablePayload.delta.url = githubReleaseAssetUrl(targetVersion, patchName)
    const signedNightlyStableManifest = {
      ...nightlyStablePayload,
      signature: {
        algorithm: 'ed25519',
        keyId,
        value: crypto.sign(null, Buffer.from(stableStringify(nightlyStablePayload)), privateKey).toString('base64'),
      },
    }
    // A nightly manifest that offers a stable version is refused: the picked release kind and the manifest channel always match.
    assert.throws(() => verifyManifest(signedNightlyStableManifest, baseVersion, publicPem, 'linux', keyId, 'nightly'), /Kanal des Update-Manifests/u)

    const patchBytes = await fsp.readFile(patchPath)
    const releaseListUrl = 'https://api.github.com/repos/Nikoheld/FaNotes/releases/latest'
    const betaReleaseListUrl = 'https://api.github.com/repos/Nikoheld/FaNotes/releases?per_page=100'
    const olderBetaVersion = `${targetVersion}-beta.2`
    const manifestAssetUrl = githubReleaseAssetUrl(targetVersion, 'FaNotes-update-linux-x64.json')
    const betaManifestAssetUrl = githubReleaseAssetUrl(olderBetaVersion, 'FaNotes-update-linux-x64-beta.json')
    const patchUrl = payload.delta.url
    const betaPatchUrl = betaPayload.delta.url
    let dropNextPatch = false
    let patchFetches = 0
    const fullPackageUrl = payload.packages.appimage.url
    const jsonResponse = (body) => {
      const text = JSON.stringify(body)
      return new Response(text, { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) } })
    }
    const fetchImpl = async (input, options = {}) => {
      const url = String(input)
      if (url === releaseListUrl) {
        return jsonResponse({
          tag_name: `v${targetVersion}`,
          draft: false,
          prerelease: false,
          assets: [{ name: 'FaNotes-update-linux-x64.json', browser_download_url: manifestAssetUrl }],
        })
      }
      if (url === betaReleaseListUrl) {
        return jsonResponse([{
          tag_name: `v${olderBetaVersion}`,
          draft: false,
          prerelease: true,
          assets: [{ name: 'FaNotes-update-linux-x64-beta.json', browser_download_url: betaManifestAssetUrl }],
          // Larger than the manifest cap. The release index must still be accepted.
          body: 'x'.repeat(600 * 1024),
        }])
      }
      if (url === manifestAssetUrl) return jsonResponse(signedManifest)
      if (url === betaManifestAssetUrl) return new Response('missing beta manifest', { status: 404 })
      if (url === fullPackageUrl) return new Response(targetBytes, { status: 200, headers: { 'content-length': String(targetBytes.length) } })
      if (url !== patchUrl && url !== betaPatchUrl) return new Response('not found', { status: 404 })
      patchFetches += 1
      const range = /^bytes=(\d+)-$/u.exec(options.headers?.Range || '')
      const offset = range ? Number(range[1]) : 0
      if (dropNextPatch) {
        dropNextPatch = false
        const chunk = patchBytes.subarray(offset, Math.min(patchBytes.length, offset + 1024))
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(chunk)
            controller.error(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
          },
        })
        return new Response(stream, {
          status: offset ? 206 : 200,
          headers: {
            'content-length': String(patchBytes.length - offset),
            ...(offset ? { 'content-range': `bytes ${offset}-${patchBytes.length - 1}/${patchBytes.length}` } : {}),
          },
        })
      }
      const body = patchBytes.subarray(offset)
      return new Response(body, {
        status: offset ? 206 : 200,
        headers: {
          'content-length': String(body.length),
          ...(offset ? { 'content-range': `bytes ${offset}-${patchBytes.length - 1}/${patchBytes.length}` } : {}),
        },
      })
    }
    const settings = { experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, installUpdatesOnQuit: true, updateChannel: 'stable' }
    const app = {
      getVersion: () => baseVersion,
      getPath: (name) => name === 'home' ? path.join(temporary, 'home') : path.join(temporary, 'user-data'),
      isPackaged: true,
    }
    const manager = createUpdateManager({
      app,
      getWindow: () => null,
      getSettings: () => settings,
      forceSupported: true,
      platform: 'linux',
      appImagePath: sourcePath,
      fetchImpl,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: () => undefined },
    })
    const checked = await manager.check({ manual: true })
    assert.equal(checked.status, 'available')
    assert.equal(checked.totalBytes, delta.patchSizeBytes)
    assert.equal(checked.installationKind, 'differential-appimage')

    const releaseDirectory = path.join(temporary, 'user-data', 'updates', targetVersion)
    const partPath = path.join(releaseDirectory, `${patchName}.part`)
    await fsp.mkdir(releaseDirectory, { recursive: true })
    await fsp.writeFile(partPath, patchBytes.subarray(0, Math.floor(patchBytes.length / 3)), { mode: 0o600 })
    const downloaded = await manager.download()
    assert.equal(downloaded.status, 'downloaded')
    assert.equal(downloaded.downloadedBytes, delta.patchSizeBytes)
    assert.equal(downloaded.totalBytes, delta.patchSizeBytes)
    const reconstructedPath = path.join(releaseDirectory, path.basename(targetPath))
    assert.equal(await sha256File(reconstructedPath), delta.target.sha256)
    assert.equal(await fsp.stat(path.join(releaseDirectory, patchName)).catch(() => null), null)

    // A finished background download must survive a restart and come back as
    // "downloaded" without another transfer, ready for seamless install.
    manager.stop()
    const relaunchManager = createUpdateManager({
      app,
      getWindow: () => null,
      getSettings: () => settings,
      forceSupported: true,
      platform: 'linux',
      appImagePath: sourcePath,
      fetchImpl,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: () => undefined },
    })
    await relaunchManager.start()
    const resumed = await relaunchManager.check({ manual: true })
    assert.equal(resumed.status, 'downloaded')
    assert.equal(resumed.latestVersion, targetVersion)
    assert.equal(resumed.progress, 1)
    assert.equal(relaunchManager.shouldInstallAutomatically(), true)
    relaunchManager.stop()

    settings.updateChannel = 'beta'
    const betaManager = createUpdateManager({
      app: {
        ...app,
        getPath: (name) => name === 'home' ? path.join(temporary, 'beta-home') : path.join(temporary, 'beta-user-data'),
      },
      getWindow: () => null,
      getSettings: () => settings,
      forceSupported: true,
      platform: 'linux',
      appImagePath: sourcePath,
      fetchImpl,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: () => undefined },
    })
    const betaChecked = await betaManager.check({ manual: true })
    assert.equal(betaChecked.status, 'available')
    assert.equal(betaChecked.updateChannel, 'beta')
    assert.equal(betaChecked.latestVersion, targetVersion)
    const betaDownloaded = await betaManager.download()
    assert.equal(betaDownloaded.status, 'downloaded')
    assert.equal(betaDownloaded.latestVersion, targetVersion)
    assert.equal(betaDownloaded.error, null)
    betaManager.stop()
    settings.updateChannel = 'stable'

    const incompatibleSourcePath = path.join(temporary, 'FaNotes-incompatible-base.AppImage')
    await fsp.writeFile(incompatibleSourcePath, sourceBytes.subarray(0, sourceBytes.length - 17))
    const fallbackWarnings = []
    const fallbackApp = {
      ...app,
      getPath: (name) => name === 'home' ? path.join(temporary, 'fallback-home') : path.join(temporary, 'fallback-user-data'),
    }
    const fallbackManager = createUpdateManager({
      app: fallbackApp,
      getWindow: () => null,
      getSettings: () => settings,
      forceSupported: true,
      platform: 'linux',
      appImagePath: incompatibleSourcePath,
      fetchImpl,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: (...messages) => fallbackWarnings.push(messages.join(' ')) },
    })
    const fallbackChecked = await fallbackManager.check({ manual: true })
    assert.equal(fallbackChecked.status, 'available')
    assert.equal(fallbackChecked.totalBytes, delta.patchSizeBytes)
    const fallbackDownloaded = await fallbackManager.download()
    assert.equal(fallbackDownloaded.status, 'downloaded')
    assert.equal(fallbackDownloaded.downloadedBytes, targetBytes.length)
    assert.equal(fallbackDownloaded.totalBytes, targetBytes.length)
    assert.equal(fallbackDownloaded.installationKind, 'appimage')
    const fallbackTarget = path.join(temporary, 'fallback-user-data', 'updates', targetVersion, path.basename(targetPath))
    assert.equal(await sha256File(fallbackTarget), delta.target.sha256)
    assert.ok(fallbackWarnings.some((message) => /signierte Vollpaket/u.test(message)), 'Eine inkompatible Delta-Basis muss transparent auf das signierte Vollpaket wechseln.')
    fallbackManager.stop()

    const blockedWarnings = []
    const blockedApp = {
      ...app,
      getPath: (name) => name === 'home' ? path.join(temporary, 'blocked-home') : path.join(temporary, 'blocked-user-data'),
    }
    const blockedHtml = '<!doctype html><html><head><title>Schulfilter</title></head><body>blocked</body></html>'
    const blockedFetch = async (input, options = {}) => {
      const url = String(input)
      if (url === manifestAssetUrl || url === releaseListUrl) return fetchImpl(input, options)
      if (url === patchUrl || url === fullPackageUrl) {
        return new Response(blockedHtml, { status: 302, headers: { location: 'http://captive.schule.local/login', 'content-type': 'text/html' } })
      }
      return new Response('not found', { status: 404 })
    }
    const blockedManager = createUpdateManager({
      app: blockedApp,
      getWindow: () => null,
      getSettings: () => settings,
      forceSupported: true,
      platform: 'linux',
      appImagePath: sourcePath,
      fetchImpl: blockedFetch,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: (...messages) => blockedWarnings.push(messages.join(' ')) },
    })
    const blockedChecked = await blockedManager.check({ manual: true })
    assert.equal(blockedChecked.status, 'available')
    const blockedDownloaded = await blockedManager.download()
    assert.equal(blockedDownloaded.status, 'error')
    assert.equal(blockedDownloaded.block?.kind, 'redirect')
    assert.equal(blockedDownloaded.block?.locationHost, 'captive.schule.local')
    assert.match(blockedDownloaded.error, /umgeleitet/u)
    const failureLog = await fsp.readFile(path.join(temporary, 'blocked-user-data', 'updates', 'download-failures.log'), 'utf8')
    assert.match(failureLog, /captive\.schule\.local/u)
    assert.ok(blockedWarnings.some((message) => /Updatedownload fehlgeschlagen/u.test(message)))
    blockedManager.stop()

    const corruptPatch = path.join(temporary, 'corrupt.fndelta')
    const corruptBytes = Buffer.from(patchBytes)
    corruptBytes[corruptBytes.length - 1] ^= 0xff
    await fsp.writeFile(corruptPatch, corruptBytes)
    await assert.rejects(
      applyDeltaPatch({ patchPath: corruptPatch, sourcePath, outputPath: path.join(temporary, 'corrupt-output'), expected: { platform: 'linux', baseVersion, targetVersion } }),
      /SHA-256/u,
    )

    const helperDirectory = path.join(temporary, 'helper')
    const helperPath = path.join(helperDirectory, 'install.sh')
    const helperTarget = path.join(helperDirectory, 'FaNotes.AppImage')
    const stagedPath = path.join(helperDirectory, 'FaNotes.next.AppImage')
    const resultPath = path.join(helperDirectory, 'install-result.json')
    const logPath = path.join(helperDirectory, 'install.log')
    const oldExecutable = '#!/bin/sh\nexit 0\n'
    // The helper starts the new file once with --fanotes-self-test; it reports its version.
    const nextExecutable = `#!/bin/sh\nif [ "$1" = --fanotes-self-test ]; then printf '{"ok":true,"version":"${targetVersion}"}' >"$FANOTES_SELF_TEST_FILE"; exit 0; fi\nsleep 12\n`
    await fsp.mkdir(helperDirectory, { recursive: true })
    await fsp.writeFile(helperPath, INSTALL_HELPER, { mode: 0o700 })
    await fsp.writeFile(helperTarget, oldExecutable, { mode: 0o700 })
    await fsp.writeFile(stagedPath, nextExecutable, { mode: 0o700 })
    await fsp.writeFile(path.join(helperDirectory, 'install.lock'), '{"pid":1}\n')
    const stagedSha = crypto.createHash('sha256').update(nextExecutable).digest('hex')
    await waitForProcess(spawn('/bin/sh', [helperPath, '99999999', helperTarget, stagedPath, stagedSha, baseVersion, targetVersion, logPath, resultPath, 'quiet']))
    assert.equal(await fsp.readFile(helperTarget, 'utf8'), nextExecutable)
    const installResult = JSON.parse(await fsp.readFile(resultPath, 'utf8'))
    assert.equal(installResult.version, targetVersion)
    assert.equal(installResult.ok, true)
    assert.equal(fs.existsSync(path.join(helperDirectory, 'install.lock')), false, 'Der Helfer gibt die Installationssperre frei.')

    // Relaunch keeps the user's Chromium switches (quoted safely) and drops one-shot arguments.
    {
      const relaunchDirectory = path.join(temporary, 'relaunch-helper')
      const relaunchTarget = path.join(relaunchDirectory, 'FaNotes.AppImage')
      const relaunchStaged = path.join(relaunchDirectory, 'FaNotes.next.AppImage')
      const argsFile = path.join(relaunchDirectory, 'args.txt')
      const switches = collectRelaunchArgs(['/opt/FaNotes', '--use-gl=angle', '--use-angle=gl', '--force-device-scale-factor=2', '--disable-features=Vulkan,DefaultANGLEVulkan', '--ozone-platform=x11', '--fanotes-updated-from=1.0.0', '--remote-debugging-port=9222', '/home/u/note.md', 'fanotes://open', '--window-title=a b $(touch pwned) "q"'])
      assert.deepEqual(switches, ['--use-gl=angle', '--use-angle=gl', '--force-device-scale-factor=2', '--disable-features=Vulkan,DefaultANGLEVulkan', '--ozone-platform=x11', '--window-title=a b $(touch pwned) "q"'])
      assert.deepEqual(collectRelaunchArgs(undefined), [])
      const relaunchExecutable = `#!/bin/sh\nif [ "$1" = --fanotes-self-test ]; then printf '{"ok":true,"version":"${targetVersion}"}' >"$FANOTES_SELF_TEST_FILE"; exit 0; fi\nfor a in "$@"; do printf '%s\\n' "$a" >>"${argsFile}"; done\nsleep 12\n`
      await fsp.mkdir(relaunchDirectory, { recursive: true })
      await fsp.writeFile(helperPath, INSTALL_HELPER, { mode: 0o700 })
      await fsp.writeFile(relaunchTarget, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
      await fsp.writeFile(relaunchStaged, relaunchExecutable, { mode: 0o700 })
      const relaunchSha = crypto.createHash('sha256').update(relaunchExecutable).digest('hex')
      const relaunchChild = spawn('/bin/sh', [helperPath, '99999999', relaunchTarget, relaunchStaged, relaunchSha, baseVersion, targetVersion, path.join(relaunchDirectory, 'install.log'), path.join(relaunchDirectory, 'install-result.json'), 'relaunch', ...switches], { stdio: 'ignore' })
      await waitForProcess(relaunchChild)
      const recorded = (await fsp.readFile(argsFile, 'utf8')).split('\n').filter(Boolean)
      assert.deepEqual(recorded, [...switches, `--fanotes-updated-from=${baseVersion}`])
      assert.equal(fs.existsSync(path.join(temporary, 'pwned')) || fs.existsSync(path.join(process.cwd(), 'pwned')), false)
    }

    // N1-UP1/UP4: /releases/latest pointing at an older stable (or failing) never blocks an upgrade.
    {
      const staleLatestRow = { tag_name: 'v1.0.0', draft: false, prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', browser_download_url: githubReleaseAssetUrl('1.0.0', 'FaNotes-update-linux-x64.json') }] }
      const listWithTarget = [{ tag_name: `v${targetVersion}`, draft: false, prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', browser_download_url: manifestAssetUrl }] }]
      const makeStable = (name, impl) => createUpdateManager({
        app: { ...app, getPath: (key) => key === 'home' ? path.join(temporary, `${name}-home`) : path.join(temporary, `${name}-user-data`) },
        getWindow: () => null,
        getSettings: () => ({ ...settings, updateChannel: 'stable' }),
        forceSupported: true,
        platform: 'linux',
        appImagePath: sourcePath,
        fetchImpl: impl,
        publicKeyPemOverride: publicPem,
        expectedKeyId: keyId,
        logger: { warn: () => undefined },
      })
      const staleLatest = makeStable('stale-latest', async (input, options) => {
        const url = String(input)
        if (url === releaseListUrl) return jsonResponse(staleLatestRow)
        if (url === betaReleaseListUrl) return jsonResponse(listWithTarget)
        return fetchImpl(input, options)
      })
      const staleChecked = await staleLatest.check({ manual: true })
      assert.equal(staleChecked.status, 'available', 'Ein veraltetes /releases/latest darf das Update nicht verbergen.')
      assert.equal(staleChecked.latestVersion, targetVersion)
      staleLatest.stop()
      const listDown = makeStable('list-down', async (input, options) => {
        const url = String(input)
        if (url === betaReleaseListUrl) return new Response('boom', { status: 500 })
        return fetchImpl(input, options)
      })
      assert.equal((await listDown.check({ manual: true })).status, 'available', 'Fällt nur die Liste aus, genügt /releases/latest.')
      listDown.stop()
      const latestDown = makeStable('latest-down', async (input, options) => {
        const url = String(input)
        if (url === releaseListUrl) return new Response('boom', { status: 500 })
        if (url === betaReleaseListUrl) return jsonResponse(listWithTarget)
        return fetchImpl(input, options)
      })
      assert.equal((await latestDown.check({ manual: true })).status, 'available', 'Fällt nur /releases/latest aus, genügt die Liste.')
      latestDown.stop()
      const bothDown = makeStable('both-down', async (input) => {
        const url = String(input)
        if (url === releaseListUrl || url === betaReleaseListUrl) return new Response('boom', { status: 500 })
        return new Response('not found', { status: 404 })
      })
      assert.equal((await bothDown.check({ manual: true })).status, 'error', 'Fallen beide Abfragen aus, bleibt es ein Fehler.')
      bothDown.stop()
    }

    // N1-UP2: switching the channel during a running check abandons it and checks the new channel.
    {
      const requested = []
      let hung = false
      let hungAborted = false
      const switchBetaManifestUrl = githubReleaseAssetUrl('99.0.0-beta.1', 'FaNotes-update-linux-x64-beta.json')
      const channelSettings = { ...settings, updateChannel: 'stable', experimentalFanoteFormat: false, autoCheckUpdates: false }
      const bothRows = [
        { tag_name: `v${targetVersion}`, draft: false, prerelease: false, assets: [{ name: 'FaNotes-update-linux-x64.json', browser_download_url: manifestAssetUrl }] },
        { tag_name: 'v99.0.0-beta.1', draft: false, prerelease: true, assets: [{ name: 'FaNotes-update-linux-x64-beta.json', browser_download_url: switchBetaManifestUrl }] },
      ]
      const switching = createUpdateManager({
        app: { ...app, getPath: (key) => key === 'home' ? path.join(temporary, 'switch-home') : path.join(temporary, 'switch-user-data') },
        getWindow: () => null,
        getSettings: () => channelSettings,
        forceSupported: true,
        platform: 'linux',
        appImagePath: sourcePath,
        publicKeyPemOverride: publicPem,
        expectedKeyId: keyId,
        logger: { warn: () => undefined },
        fetchImpl: async (input, options = {}) => {
          const url = String(input)
          requested.push(url)
          if (url === betaReleaseListUrl && !hung) {
            hung = true
            await new Promise((resolve) => options.signal?.addEventListener('abort', () => { hungAborted = true; resolve() }))
            throw Object.assign(new Error('aborted'), { name: 'AbortError' })
          }
          if (url === betaReleaseListUrl) return jsonResponse(bothRows)
          if (url === releaseListUrl) return jsonResponse(bothRows[0])
          if (url === switchBetaManifestUrl) return new Response('missing beta manifest', { status: 404 })
          return fetchImpl(input, options)
        },
      })
      const first = switching.check()
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(hung, true)
      channelSettings.updateChannel = 'beta'
      const second = await switching.check()
      await first
      assert.equal(hungAborted, true, 'Die laufende Prüfung des alten Kanals wird abgebrochen.')
      assert.ok(requested.includes(switchBetaManifestUrl), 'Nach dem Kanalwechsel wird das Manifest des neuen Kanals geprüft.')
      assert.ok(!requested.includes(manifestAssetUrl), 'Das Ergebnis des alten Kanals wird nicht mehr geholt.')
      assert.equal(second.updateChannel, 'beta')
      switching.stop()
    }

    const patchFetchesBeforeResume = patchFetches
    const resumeDropManager = createUpdateManager({
      app: {
        ...app,
        getPath: (name) => name === 'home' ? path.join(temporary, 'resume-home') : path.join(temporary, 'resume-user-data'),
      },
      getWindow: () => null,
      getSettings: () => settings,
      forceSupported: true,
      platform: 'linux',
      appImagePath: sourcePath,
      fetchImpl,
      publicKeyPemOverride: publicPem,
      expectedKeyId: keyId,
      logger: { warn: () => undefined },
    })
    const resumeChecked = await resumeDropManager.check({ manual: true })
    assert.equal(resumeChecked.status, 'available')
    dropNextPatch = true
    const resumeDownloaded = await resumeDropManager.download()
    assert.equal(resumeDownloaded.status, 'downloaded')
    assert.equal(resumeDownloaded.error, null)
    assert.ok(patchFetches >= patchFetchesBeforeResume + 2, `Unterbrochene GitHub-Downloads müssen von selbst weiterlaufen (${patchFetches} nach ${patchFetchesBeforeResume}).`)
    resumeDropManager.stop()

    console.log(`Updaterprüfung erfolgreich: signiertes ${DELTA_LABEL(delta.patchSizeBytes, targetBytes.length)}, Range-Fortsetzung, Beta übernimmt neuere Stable-Releases, automatische Fortsetzung nach Verbindungsabbruch, automatische Vollpaket-Ausweichroute, lokale Rekonstruktion, persistierter Seamless-Download, SHA-256, atomarer Rollback-Pfad und Diagnose blockierter Schul-WLAN-Downloads.`)
  } finally {
    await fsp.rm(temporary, { recursive: true, force: true })
  }
}

const DELTA_LABEL = (patchBytes, targetBytes) => `Delta-Update (${(patchBytes / targetBytes * 100).toFixed(1)} % der Vollgröße)`

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
