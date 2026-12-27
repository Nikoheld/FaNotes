import { createReadStream, promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { assertReleaseFileName, hashRegularFile, parseChecksumMap, verifyChecksumSignature } from './release-trust.mjs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { disableBackupService, handleBackupRequest, initializeBackupService } from './backup-service.mjs'
import { createShutdown } from './graceful-shutdown.mjs'
import { handleHomeworkRequest } from './homework-api.mjs'
import { flushShareLive, handleShareRequest, releaseShareLive } from './share-api.mjs'
import { publicFailure } from './public-error.mjs'
import { handleProfileRequest, removeAccountProfile, sweepOrphanProfiles } from './profile-api.mjs'
import { handleRemoteSupportRequest } from './remote-support-api.mjs'
import { handleBugReportRequest } from './bug-report-api.mjs'
import { handleSendDataRequest } from './send-data-api.mjs'
import { handleDiagnosticsRequest } from './diagnostics-api.mjs'
import { handleWorkRequestsRequest } from './work-requests-api.mjs'
import { handleSyncRequest, setAccountDeletedHook } from './sync-api.mjs'
import { credentialOr } from './credentials.mjs'
import { handleAiProxyRequest } from './ai-proxy.mjs'
import { createAddonStore } from './addon-store.mjs'
import { accountDeletionHook, createSchulnetzRuntime } from './schulnetz-api.mjs'
import { createMensa } from './mensa.mjs'
import { createClassTimetables } from './class-timetables.mjs'
import { createWebPush } from './web-push.mjs'
import { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } from './kanti-web-api.mjs'
import { languageForRequest, localizeExactText, localizeResponse } from './i18n.mjs'
import { createAnalyticsService } from './analytics.mjs'
import { describeGithubRelease, loadGithubReleases, pickGithubPackage } from './github-release.mjs'
import { startSystemdWatchdog } from './systemd-notify.mjs'
import { readBackupStatus } from './backup-status.mjs'
import { createReleaseCache, createReleaseListStore } from './release-cache.mjs'
import { FEED_PATH, buildReleaseFeed } from './release-feed.mjs'
import { readReleaseShare } from './release-list.mjs'
import { flushLiveRelay } from './live-relay.mjs'
import { FAVICON_TARGET, clientAddress, countsAsDownload, cleanPageFile, createPublicLimiter, publicCacheControl } from './public-http.mjs'
import {
  DELTA_ROUTE_PATTERN,
  DOWNLOAD_ROUTE_PATTERN,
  EMPTY_NIGHTLY_CHANGELOG,
  LINUX_PACKAGE_PATTERN,
  UPDATE_CHANNELS,
  VERSION_PATTERN,
  WINDOWS_PACKAGE_PATTERN,
  compareSemanticVersions,
  deltaPathname,
  packagePathname,
  releaseVisibleOnChannel,
  versionChannel,
} from './releaseVersion.mjs'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const PUBLIC_DIR = resolve(process.env.FANOTES_PUBLIC_DIR || join(ROOT, 'public'))
const RELEASE_DIR = resolve(process.env.FANOTES_RELEASE_DIR || '/mnt/truenas/Fabio/FaNotes-Arch-x86_64')
const HOST = process.env.FANOTES_HOST || '127.0.0.1'
const PORT = Number(process.env.FANOTES_PORT || 18185)
const INTERNAL_DOWNLOAD_PREFIX = process.env.FANOTES_INTERNAL_DOWNLOAD_PREFIX || '/_fanotes_release/'
const PUBLIC_ORIGIN = process.env.FANOTES_PUBLIC_ORIGIN || 'https://fanotes.fasrv.ch'
const UPDATE_SIGNING_KEY_PATH = process.env.FANOTES_UPDATE_SIGNING_KEY || credentialOr('update-signing-key', '/etc/fanotes/update-signing-private.pem')
const RELEASE_CHECKSUM_SIGNATURE_PATH = process.env.FANOTES_RELEASE_CHECKSUM_SIGNATURE || credentialOr('release-checksum-signature', '/etc/fanotes/SHA256SUMS.sig')
const ANALYTICS_DIR = resolve(process.env.FANOTES_ANALYTICS_DIR || '/var/lib/fanotes-analytics')
const MAX_STATIC_BYTES = 12 * 1024 * 1024
const MAX_NEURAL_TEXT_MODEL_BYTES = 32 * 1024 * 1024
const MAX_TROCR_MODEL_BYTES = 100 * 1024 * 1024
const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const DELTA_FORMAT = 'fanotes-delta-v1'
const MAX_DELTA_TO_TARGET_RATIO = 0.8
const DELTA_MAGIC = Buffer.from('FANOTESDELTA1\0\0\0', 'ascii')
const MAX_DELTA_HEADER_BYTES = 8 * 1024 * 1024

const analytics = await createAnalyticsService({ directory: ANALYTICS_DIR })
// Kanti+ im Browser (schulnetz.fasrv.ch) borrows the app's connections through the same runtime.
const kantiWebStore = createKantiWebStore()
// The school's timetable PDF (other classes and rooms) lives beside the Schulnetz accounts.
const classTimetables = createClassTimetables({ root: process.env.FANOTES_SCHULNETZ_DIR || '/var/lib/fanotes-schulnetz' })
// Web Push for the browser app; off until the VAPID key file exists (scripts/generate-vapid.mjs).
const webPush = createWebPush({})
const schulnetz = createSchulnetzRuntime({ pruneOrphans: true, web: createKantiWebAppRoutes(kantiWebStore), timetables: classTimetables, webPush })
setAccountDeletedHook(accountDeletionHook({ removeProfile: removeAccountProfile, schulnetz, webStore: kantiWebStore }))
// Profiles of accounts deleted before the hook existed would stay public and keep their name claimed.
void sweepOrphanProfiles().catch((error) => console.warn('Profile sweep failed:', error?.code ?? 'unknown'))
const mensa = createMensa({})
const KANTI_WEB_DIST = resolve(process.env.KANTI_WEB_DIST || join(ROOT, 'kanti-web', 'dist'))
const kantiWeb = createKantiWebApi({
  store: kantiWebStore,
  webPush,
  access: schulnetz.webAccess,
  timetables: classTimetables,
  readVersion: async () => {
    try {
      const parsed = JSON.parse(await fs.readFile(join(KANTI_WEB_DIST, 'version.json'), 'utf8'))
      return { commit: String(parsed.commit || '').slice(0, 40), builtAt: String(parsed.builtAt || '').slice(0, 40) }
    } catch {
      return null
    }
  },
})

const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  // The install commands (install.sh, install.ps1): shown in a browser, read as text by PowerShell.
  ['.ps1', 'text/plain; charset=utf-8'],
  ['.sh', 'text/plain; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
  ['.xml', 'application/xml; charset=utf-8'],
])

const json = (response, status, value, extraHeaders = {}, localize = true) => {
  const body = JSON.stringify(localize ? localizeResponse(value, response.fanotesLanguage || 'de') : value)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  response.end(body)
}

const compareVersions = (left, right) => compareSemanticVersions(right, left)

const stableStringify = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

let updateSigningMaterialPromise = null

const updateSigningMaterial = () => {
  if (!updateSigningMaterialPromise) {
    updateSigningMaterialPromise = fs.readFile(UPDATE_SIGNING_KEY_PATH, 'utf8').then((pem) => {
      const privateKey = createPrivateKey(pem)
      const publicDer = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
      return {
        privateKey,
        keyId: createHash('sha256').update(publicDer).digest('hex').slice(0, 16),
      }
    })
  }
  return updateSigningMaterialPromise
}

/** A release that is not there: answered with 404, like any page that is not there. */
const notThere = (message) => Object.assign(new Error(message), { missing: true })
/** Only what is missing from the release folder: a missing key or store elsewhere stays a server fault. */
const isMissingRelease = (error) => error?.missing === true || (
  ['ENOENT', 'ENOTDIR'].includes(error?.code) && typeof error.path === 'string' &&
  (error.path === RELEASE_DIR || error.path.startsWith(`${RELEASE_DIR}${sep}`))
)

const checksumMapFromText = (text) => new Map(String(text).split(/\r?\n/u).flatMap((line) => {
  const match = /^([a-f0-9]{64})\s+\*?(.+)$/iu.exec(line.trim())
  return match ? [[match[2], match[1].toLowerCase()]] : []
}))

const checksumMap = async () => checksumMapFromText(await fs.readFile(join(RELEASE_DIR, 'SHA256SUMS'), 'utf8'))

let trustedChecksumCache = null
const releaseDigestCache = new Map()

const trustedChecksumMap = async () => {
  const sumsPath = join(RELEASE_DIR, 'SHA256SUMS')
  const [sumsStat, signatureStat] = await Promise.all([
    fs.lstat(sumsPath),
    fs.lstat(RELEASE_CHECKSUM_SIGNATURE_PATH),
  ])
  if (sumsStat.isSymbolicLink() || signatureStat.isSymbolicLink() || !sumsStat.isFile() || !signatureStat.isFile()) {
    throw new Error('Die signierten Release-Prüfsummen sind keine sicheren Dateien.')
  }
  if (
    trustedChecksumCache
    && trustedChecksumCache.sumsMtime === sumsStat.mtimeMs
    && trustedChecksumCache.sumsSize === sumsStat.size
    && trustedChecksumCache.signatureMtime === signatureStat.mtimeMs
    && trustedChecksumCache.signatureSize === signatureStat.size
  ) return trustedChecksumCache.map
  const payload = await fs.readFile(sumsPath)
  const signature = Buffer.from((await fs.readFile(RELEASE_CHECKSUM_SIGNATURE_PATH, 'utf8')).trim(), 'base64')
  const { privateKey } = await updateSigningMaterial()
  if (!verifyChecksumSignature(payload, signature, createPublicKey(privateKey))) {
    throw new Error('Die Release-Prüfsummen sind nicht mit dem FaNotes-Update-Schlüssel signiert.')
  }
  const map = parseChecksumMap(payload.toString('utf8'))
  trustedChecksumCache = {
    sumsMtime: sumsStat.mtimeMs,
    sumsSize: sumsStat.size,
    signatureMtime: signatureStat.mtimeMs,
    signatureSize: signatureStat.size,
    map,
  }
  return map
}

const trustedFileDigest = async (fileName) => {
  assertReleaseFileName(fileName)
  const fullPath = join(RELEASE_DIR, fileName)
  const info = await fs.lstat(fullPath)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${fileName} ist keine sichere Release-Datei.`)
  const cached = releaseDigestCache.get(fileName)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.digest
  const digest = await hashRegularFile(fullPath)
  releaseDigestCache.set(fileName, { mtimeMs: info.mtimeMs, size: info.size, digest })
  return digest
}

const assertTrustedPackage = async (fileName, expectedSha) => {
  const signed = (await trustedChecksumMap()).get(fileName)
  if (!signed || (expectedSha && signed !== expectedSha)) {
    throw new Error(`${fileName} ist nicht von den signierten Release-Prüfsummen abgedeckt.`)
  }
  if (await trustedFileDigest(fileName) !== signed) {
    throw new Error(`${fileName} stimmt nicht mit den signierten Release-Prüfsummen überein.`)
  }
  return signed
}

const changelogFor = async (version) => {
  try {
    const text = await fs.readFile(join(RELEASE_DIR, 'CHANGELOG.md'), 'utf8')
    const lines = text.split(/\r?\n/u)
    const start = lines.findIndex((line) => line.trim() === `## ${version}`)
    if (start < 0) return []
    const nextHeading = lines.findIndex((line, index) => index > start && /^##\s+/u.test(line.trim()))
    return lines.slice(start + 1, nextHeading < 0 ? undefined : nextHeading)
      .map((line) => /^-\s+(.+)$/u.exec(line.trim())?.[1])
      .filter(Boolean)
      .slice(0, 10)
  } catch {
    return []
  }
}

const RELEASE_PLATFORMS = Object.freeze({
  linux: Object.freeze({
    manifestPlatform: 'linux',
    label: 'Arch Linux & Linux x86_64',
    match: LINUX_PACKAGE_PATTERN,
    fileKind: (format) => format === 'AppImage' ? 'appimage' : 'portable',
    files: Object.freeze({
      appimage: Object.freeze({ label: 'AppImage', url: '/download/appimage' }),
      portable: Object.freeze({ label: 'Portables Linux-Archiv', url: '/download/portable' }),
    }),
    installGuideUrl: '/download/install-guide',
  }),
  windows: Object.freeze({
    manifestPlatform: 'windows',
    label: 'Windows 10/11 x64',
    match: WINDOWS_PACKAGE_PATTERN,
    fileKind: (format) => format === 'Setup' ? 'installer' : 'portable',
    files: Object.freeze({
      installer: Object.freeze({ label: 'Windows-Installer', url: '/download/windows-installer' }),
      portable: Object.freeze({ label: 'Windows Portable', url: '/download/windows-portable' }),
    }),
    installGuideUrl: '/download/windows-guide',
  }),
})

const discoverPlatformRelease = async (platform, entries, checksums, channel = 'stable') => {
  const config = RELEASE_PLATFORMS[platform]
  const candidates = new Map()
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const match = config.match.exec(entry.name)
    if (!match) continue
    const version = platform === 'linux' ? match[1] : match[2]
    const format = platform === 'linux' ? match[2] : match[1]
    const current = candidates.get(version) || {}
    current[config.fileKind(format)] = entry.name
    candidates.set(version, current)
  }
  const requiredKinds = Object.keys(config.files)
  const version = [...candidates.keys()].sort(compareVersions)
    .find((candidate) => (
      releaseVisibleOnChannel(candidate, channel) &&
      requiredKinds.every((kind) => candidates.get(candidate)?.[kind])
    ))
  if (!version) return null

  const files = candidates.get(version)
  const described = await Promise.all(requiredKinds.map(async (kind) => {
    const fileName = files[kind]
    const stats = await fs.stat(join(RELEASE_DIR, fileName))
    return [kind, {
      kind,
      label: config.files[kind].label,
      fileName,
      sizeBytes: stats.size,
      sha256: checksums.get(fileName) || null,
      url: config.files[kind].url,
      modifiedAt: stats.mtimeMs,
    }]
  }))
  const packages = Object.fromEntries(described)
  const changes = await changelogFor(version)
  if (changes.length === 0 && versionChannel(version) === 'nightly') changes.push(EMPTY_NIGHTLY_CHANGELOG)
  return {
    product: 'FaNotes',
    version,
    platform: config.label,
    manifestPlatform: config.manifestPlatform,
    releasedAt: new Date(Math.max(...Object.values(packages).map((file) => file.modifiedAt))).toISOString(),
    packages,
    checksumsUrl: '/download/checksums',
    installGuideUrl: config.installGuideUrl,
    changes,
  }
}

const discoverReleases = async (channel = 'stable') => {
  if (!UPDATE_CHANNELS.includes(channel)) throw new Error('Unbekannter Release-Kanal.')
  // A child, not fs.readdir: a hung share must not keep a libuv thread, and a
  // second listing waits until that child has actually exited.
  const share = await readReleaseShare(RELEASE_DIR)
  const entries = share.files.map((name) => ({ name, isFile: () => true }))
  const checksums = checksumMapFromText(share.checksums)
  const [linux, windows] = await Promise.all([
    discoverPlatformRelease('linux', entries, checksums, channel),
    discoverPlatformRelease('windows', entries, checksums, channel),
  ])
  if (!linux) throw notThere('Kein vollständiger FaNotes-Linux-Release gefunden.')
  return { linux, windows }
}

// The release share can take many seconds when its directory cache is cold.
// Health and download routes keep the last listing for five minutes.
// The last good listing is also kept on disk (a state directory the service may write to), so a restart while
// the share is down still serves the download pages. Without a writable directory it stays in memory only.
const RELEASE_STATE_DIR = resolve(process.env.FANOTES_RELEASE_STATE_DIR || ANALYTICS_DIR)
const releaseCache = createReleaseCache(discoverReleases, 5 * 60 * 1000, Date.now, {
  persist: createReleaseListStore(RELEASE_STATE_DIR, { fs, join }),
})

// The updater's release list, the last good one kept while GitHub fails. loadGithubReleases decides how often GitHub is
// asked (every 2 minutes); this cache only saves rebuilding the answer, so a new release shows up within 2.5 minutes.
const releaseFeedCache = createReleaseCache(async () => buildReleaseFeed(await loadGithubReleases()), 30 * 1000, Date.now)

/** The release the download buttons lead to (GitHub), in the form of the share's releases; null when GitHub has none. */
const githubRelease = async () => {
  let release = null
  try {
    release = describeGithubRelease(await loadGithubReleases())
  } catch (error) {
    console.warn('GitHub-Release konnte nicht gelesen werden:', error?.message ?? error)
  }
  if (!release) return null
  const changes = release.changes.length ? release.changes : await changelogFor(release.version)
  const platform = (name, kinds) => {
    const config = RELEASE_PLATFORMS[name]
    return {
      product: 'FaNotes',
      version: release.version,
      platform: config.label,
      manifestPlatform: config.manifestPlatform,
      releasedAt: release.releasedAt,
      packages: Object.fromEntries(Object.entries(kinds).map(([kind, download]) => [kind, { kind, ...config.files[kind], ...release.packages[download] }])),
      checksumsUrl: '/download/checksums',
      installGuideUrl: config.installGuideUrl,
      changes,
    }
  }
  return {
    linux: platform('linux', { appimage: 'appimage', portable: 'portable' }),
    windows: platform('windows', { installer: 'windows-installer', portable: 'windows-portable' }),
  }
}

/**
 * The versions /api/health reports: the GitHub release the download routes lead to, else the share's listing (as
 * discoverRelease does). The whole lookup is bound to two seconds; a slow source gives nulls, never a slow health check.
 */
const healthVersions = async () => {
  const lookup = (async () => {
    try {
      const version = describeGithubRelease(await loadGithubReleases())?.version
      // describeGithubRelease only answers for a release with every Linux and Windows package.
      if (version) return { version, windowsVersion: version }
    } catch { /* the share below */ }
    const releases = await releaseCache.get('stable', 2_000)
    return { version: releases?.linux?.version ?? null, windowsVersion: releases?.windows?.version ?? null }
  })().catch(() => null)
  let timer
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2_000) })
  const found = await Promise.race([lookup, limit]).finally(() => clearTimeout(timer))
  return found ?? { version: null, windowsVersion: null }
}

const discoverRelease = async () => {
  const { linux, windows } = await githubRelease() ?? await releaseCache.get()
  return {
    product: 'FaNotes',
    version: linux.version,
    platform: windows ? 'Windows 10/11 & Linux x86_64' : linux.platform,
    releasedAt: linux.releasedAt,
    appimage: linux.packages.appimage,
    portable: linux.packages.portable,
    linux,
    windows,
    checksumsUrl: '/download/checksums',
    installGuideUrl: linux.installGuideUrl,
    changes: linux.changes,
  }
}

const readDeltaHeader = async (filePath) => {
  const stats = await fs.lstat(filePath)
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size < DELTA_MAGIC.length + 6) throw new Error('Das Delta-Paket ist keine sichere reguläre Datei.')
  const handle = await fs.open(filePath, 'r')
  try {
    const prefix = Buffer.alloc(DELTA_MAGIC.length + 4)
    const prefixRead = await handle.read(prefix, 0, prefix.length, 0)
    if (prefixRead.bytesRead !== prefix.length || !prefix.subarray(0, DELTA_MAGIC.length).equals(DELTA_MAGIC)) throw new Error('Das Delta-Paket besitzt keine gültige Kennung.')
    const headerBytes = prefix.readUInt32BE(DELTA_MAGIC.length)
    if (!headerBytes || headerBytes > MAX_DELTA_HEADER_BYTES || prefix.length + headerBytes >= stats.size) throw new Error('Der Kopf des Delta-Pakets ist ungültig.')
    const encoded = Buffer.alloc(headerBytes)
    const headerRead = await handle.read(encoded, 0, encoded.length, prefix.length)
    if (headerRead.bytesRead !== encoded.length) throw new Error('Der Kopf des Delta-Pakets ist unvollständig.')
    return { header: JSON.parse(encoded.toString('utf8')), stats }
  } finally {
    await handle.close()
  }
}

const deltaForRelease = async (release, currentVersion, channel = 'stable') => {
  if (!release || compareSemanticVersions(release.version, currentVersion) <= 0) return null
  const platform = release.manifestPlatform
  const fileName = `FaNotes-Delta-${platform}-x64-${currentVersion}-to-${release.version}.fndelta`
  const fullPath = join(RELEASE_DIR, fileName)
  let parsed
  try {
    parsed = await readDeltaHeader(fullPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const { header, stats } = parsed
  const checksums = await checksumMap()
  const patchSha256 = checksums.get(fileName)
  const expectedKind = platform === 'linux' ? 'appimage' : 'app-asar'
  const expectedTargetName = platform === 'linux' ? release.packages.appimage.fileName : 'app.asar'
  if (
    header?.format !== DELTA_FORMAT || header.platform !== platform || header.baseVersion !== currentVersion || header.targetVersion !== release.version ||
    header.source?.kind !== expectedKind || header.target?.kind !== expectedKind || header.target?.fileName !== expectedTargetName ||
    !Number.isSafeInteger(header.source?.sizeBytes) || !Number.isSafeInteger(header.target?.sizeBytes) ||
    !SHA256_PATTERN.test(header.source?.sha256 || '') || !SHA256_PATTERN.test(header.target?.sha256 || '') || !patchSha256
  ) throw new Error(`Das Delta-Paket ${fileName} passt nicht zum Release.`)
  if (platform === 'linux' && (header.target.sizeBytes !== release.packages.appimage.sizeBytes || header.target.sha256 !== release.packages.appimage.sha256)) {
    throw new Error('Das Linux-Delta-Ziel stimmt nicht mit dem veröffentlichten AppImage überein.')
  }
  // A compression-format transition can technically produce a valid delta
  // that is almost as large as the complete package. Downloading that patch
  // and reconstructing the target would waste bandwidth, CPU time and battery.
  // In that one-time case, advertise the already signed full package instead.
  if (stats.size >= header.target.sizeBytes * MAX_DELTA_TO_TARGET_RATIO) return null
  return {
    format: DELTA_FORMAT,
    fileName,
    url: `${PUBLIC_ORIGIN}${deltaPathname(platform, currentVersion, channel)}`,
    sizeBytes: stats.size,
    sha256: patchSha256,
    source: {
      kind: header.source.kind,
      sizeBytes: header.source.sizeBytes,
      sha256: header.source.sha256,
    },
    target: {
      kind: header.target.kind,
      fileName: header.target.fileName,
      sizeBytes: header.target.sizeBytes,
      sha256: header.target.sha256,
    },
  }
}

const signedUpdateManifest = async (release, currentVersion, language, channel = 'stable') => {
  if (!release || Object.values(release.packages).some((candidate) => !candidate.sha256)) {
    throw new Error('Der aktuelle Release besitzt keine vollständigen SHA-256-Prüfsummen.')
  }
  const payload = {
    schemaVersion: 1,
    product: 'FaNotes',
    channel,
    platform: release.manifestPlatform,
    arch: 'x64',
    currentVersion,
    latestVersion: release.version,
    updateAvailable: compareSemanticVersions(release.version, currentVersion) > 0,
    mandatory: false,
    publishedAt: release.releasedAt,
    // Localize before signing: the transported bytes and the verified payload
    // must always describe the same manifest in every supported language.
    releaseNotes: release.changes.map((note) => localizeExactText(note, language)),
    packages: Object.fromEntries(Object.entries(release.packages).map(([kind, candidate]) => [kind, {
      fileName: candidate.fileName,
      url: `${PUBLIC_ORIGIN}${channel === 'stable' ? candidate.url : packagePathname(channel, kind === 'appimage' ? 'appimage' : kind === 'installer' ? 'windows-installer' : release.manifestPlatform === 'windows' ? 'windows-portable' : 'portable')}`,
      sizeBytes: candidate.sizeBytes,
      sha256: candidate.sha256,
    }])),
    delta: await deltaForRelease(release, currentVersion, channel),
    websiteUrl: `${PUBLIC_ORIGIN}/`,
  }
  for (const candidate of Object.values(payload.packages)) {
    await assertTrustedPackage(candidate.fileName, candidate.sha256)
  }
  if (payload.delta) await assertTrustedPackage(payload.delta.fileName, payload.delta.sha256)
  const { privateKey, keyId } = await updateSigningMaterial()
  return {
    ...payload,
    signature: {
      algorithm: 'ed25519',
      keyId,
      value: sign(null, Buffer.from(stableStringify(payload)), privateKey).toString('base64'),
    },
  }
}

const deltaDownload = async (request, response, platform, currentVersion, channel = 'stable') => {
  const releases = await releaseCache.get(channel)
  const delta = await deltaForRelease(releases[platform], currentVersion, channel)
  if (!delta) throw notThere('Für diese Basisversion ist kein differentielles Update verfügbar.')
  await assertTrustedPackage(delta.fileName, delta.sha256)
  response.statusCode = 200
  response.setHeader('Content-Disposition', `attachment; filename="${delta.fileName}"`)
  response.setHeader('Content-Type', 'application/vnd.fanotes.delta')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Accel-Redirect', `${INTERNAL_DOWNLOAD_PREFIX}${encodeURIComponent(delta.fileName)}`)
  response.setHeader('X-FaNotes-Version', releases[platform].version)
  response.end()
}

const PACKAGE_DOWNLOAD_KINDS = new Set(['appimage', 'portable', 'windows-installer', 'windows-portable'])

/** A package fetch counts once, for the request that downloads it: a HEAD (a link check, a resume probe) is not a download. */
const countDownload = async (request, artifact, version) => {
  if (!countsAsDownload(request.method)) return
  await analytics.recordDownload(request, { artifact, version }).catch((error) => {
    console.warn('FaNotes-Downloadstatistik konnte nicht gespeichert werden:', error?.message ?? error)
  })
}

// The install guides come with the site (guides/, equal to fanotes/packaging/: release-guides.test.mjs), not from
// the release folder.
const GUIDES = { 'install-guide': 'INSTALL_ARCH.md', 'windows-guide': 'INSTALL_WINDOWS.md' }

const guideDownload = async (request, response, fileName) => {
  const body = await fs.readFile(join(ROOT, 'guides', fileName))
  response.writeHead(200, {
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  response.end(request.method === 'HEAD' ? undefined : body)
}

const releaseDownload = async (request, response, kind, channel = 'stable') => {
  if (Object.hasOwn(GUIDES, kind)) return guideDownload(request, response, GUIDES[kind])
  if (PACKAGE_DOWNLOAD_KINDS.has(kind) || kind === 'checksums') {
    let redirect = null
    try {
      redirect = pickGithubPackage(await loadGithubReleases(), channel, kind)
    } catch (error) {
      console.warn('GitHub-Release konnte nicht gelesen werden:', error?.message ?? error)
    }
    if (redirect) {
      if (kind !== 'checksums') await countDownload(request, kind, redirect.version)
      response.writeHead(302, {
        Location: redirect.url,
        'Cache-Control': 'no-store',
        'X-FaNotes-Version': redirect.version,
      })
      response.end()
      return
    }
  }
  const releases = await releaseCache.get(channel)
  const target = kind === 'appimage'
    ? releases.linux.packages.appimage
    : kind === 'portable'
      ? releases.linux.packages.portable
      : kind === 'windows-installer'
        ? releases.windows?.packages.installer
        : kind === 'windows-portable'
          ? releases.windows?.packages.portable
          : { fileName: 'SHA256SUMS', label: 'Prüfsummen' }
  if (!target) throw notThere('Für diese Plattform ist noch kein vollständiger Release verfügbar.')
  assertReleaseFileName(target.fileName)
  const fullPath = join(RELEASE_DIR, target.fileName)
  const stats = await fs.lstat(fullPath)
  if (!stats.isFile() || stats.isSymbolicLink()) throw notThere('Download nicht gefunden.')
  if (PACKAGE_DOWNLOAD_KINDS.has(kind)) {
    await assertTrustedPackage(target.fileName, target.sha256)
  } else if (kind === 'checksums') {
    await trustedChecksumMap()
  }
  const downloadName = target.fileName.replaceAll('"', '')
  const releaseVersion = kind.startsWith('windows') ? releases.windows?.version ?? releases.linux.version : releases.linux.version
  if (PACKAGE_DOWNLOAD_KINDS.has(kind)) await countDownload(request, kind, releaseVersion)
  response.statusCode = 200
  response.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`)
  response.setHeader('Content-Type', kind === 'appimage'
    ? 'application/vnd.appimage'
    : kind === 'portable'
      ? 'application/gzip'
      : kind === 'windows-installer' || kind === 'windows-portable'
        ? 'application/vnd.microsoft.portable-executable'
        : 'text/plain; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Accel-Redirect', `${INTERNAL_DOWNLOAD_PREFIX}${encodeURIComponent(target.fileName)}`)
  response.setHeader('X-FaNotes-Version', releaseVersion)
  response.end()
}

const BAD_PATH = Symbol('malformed percent-encoding')
const staticPathFor = (pathname) => {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return BAD_PATH }
  const requested = decoded === '/'
    ? 'index.html'
    : cleanPageFile(decoded) ?? (decoded.endsWith('/')
      ? `${decoded.replace(/^\/+/, '')}index.html`
      : decoded.replace(/^\/+/, ''))
  const candidate = resolve(PUBLIC_DIR, normalize(requested))
  if (candidate !== PUBLIC_DIR && !candidate.startsWith(`${PUBLIC_DIR}${sep}`)) return null
  return candidate
}

const serveStatic = async (request, response, pathname) => {
  const filePath = staticPathFor(pathname)
  if (filePath === BAD_PATH) {
    json(response, 400, { error: 'Ungültiger Pfad.' })
    return true
  }
  if (!filePath) return false
  let stats
  try {
    stats = await fs.stat(filePath)
  } catch {
    return false
  }
  // Only these inert, lazy OCR graphs may exceed the general static limit.
  // Keep every wider limit bound to exact paths so another oversized file can
  // never become publicly readable by accident.
  const maximumBytes = pathname === '/notes/ocr/pylaia-iam.onnx'
      ? MAX_NEURAL_TEXT_MODEL_BYTES
    : [
        '/notes/ocr/fanotes-trocr/onnx/encoder_model.onnx',
        '/notes/ocr/fanotes-trocr/onnx/decoder_model_merged.onnx',
        '/notes/ocr/fanotes-trocr-web/onnx/encoder_model.onnx',
        '/notes/ocr/fanotes-trocr-web/onnx/decoder_model_merged.onnx',
      ].includes(pathname)
      ? MAX_TROCR_MODEL_BYTES
    : MAX_STATIC_BYTES
  if (!stats.isFile() || stats.size > maximumBytes) return false
  const etag = `W/"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`
  if (request.headers['if-none-match'] === etag) {
    response.writeHead(304)
    response.end()
    return true
  }
  const extension = extname(filePath).toLowerCase()
  response.writeHead(200, {
    'Content-Type': MIME_TYPES.get(extension) || 'application/octet-stream',
    'Content-Length': stats.size,
    ETag: etag,
    'Cache-Control': publicCacheControl(pathname),
  })
  if (request.method === 'HEAD') response.end()
  else {
    const stream = createReadStream(filePath)
    stream.once('error', (error) => {
      console.warn(`Statische Datei konnte nicht gelesen werden (${pathname}):`, error?.message ?? error)
      if (!response.destroyed) response.destroy()
    })
    // pipe() does not destroy the source when the client goes away: without this the descriptor stays open until GC.
    response.once('close', () => stream.destroy())
    stream.pipe(response)
  }
  return true
}

// Browsers get a readable 404 page; API clients and scripts keep the JSON error.
const serveNotFoundPage = async (request, response) => {
  const accept = String(request.headers.accept || '').trim()
  const wantsHtml = /\btext\/html\b/u.test(accept)
  // Crawlers may send no Accept header or */*; give them the HTML 404 for page-like paths (not /api/).
  let pathname = ''
  try {
    pathname = new URL(request.url || '/', 'http://localhost').pathname
  } catch {
    pathname = ''
  }
  const pageLike = (accept === '' || accept === '*/*') && !pathname.startsWith('/api/') && (pathname.endsWith('/') || !extname(pathname))
  if (!wantsHtml && !pageLike) return false
  let body
  try {
    body = await fs.readFile(join(PUBLIC_DIR, '404.html'))
  } catch {
    return false
  }
  response.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  })
  response.end(request.method === 'HEAD' ? undefined : body)
  return true
}

const limitPublic = createPublicLimiter()

// Modules that own a route family, asked in this order; the first that answers wins. A handler must return false for
// every path that is not its own (route-prefix.test.mjs).
const API_HANDLERS = [
  handleBackupRequest,
  handleSyncRequest,
  (request, response, url) => mensa.handle(request, response, url),
  (request, response, url) => schulnetz.handle(request, response, url),
  (request, response, url) => kantiWeb.handle(request, response, url),
  handleHomeworkRequest,
  handleShareRequest,
  handleProfileRequest,
  handleRemoteSupportRequest,
  handleBugReportRequest,
  handleSendDataRequest,
  handleDiagnosticsRequest,
  handleWorkRequestsRequest,
  handleAiProxyRequest,
  createAddonStore({ ask: process.env.NODE_ENV === 'production' && process.env.FANOTES_TEST_RUN !== '1' }),
]

const server = createServer(async (request, response) => {
  try {
    response.fanotesLanguage = languageForRequest(request)
    if (!request.url) {
      json(response, 400, { error: 'Die Anfrage besitzt keine gültige Adresse.' })
      return
    }
    const url = new URL(request.url, 'http://localhost')
    if (limitPublic({ ip: clientAddress(request.headers['x-forwarded-for']), pathname: url.pathname, method: request.method || 'GET' })) {
      response.writeHead(429, { 'Cache-Control': 'no-store', 'Retry-After': '1', 'Content-Length': '0' })
      response.end()
      return
    }
    if (url.pathname === '/favicon.ico' && (request.method === 'GET' || request.method === 'HEAD')) {
      response.writeHead(308, { Location: FAVICON_TARGET, 'Cache-Control': 'public, max-age=86400' })
      response.end()
      return
    }
    for (const handle of API_HANDLERS) if (await handle(request, response, url)) return
    if (url.pathname === '/api/v1/analytics/event') {
      if (request.method !== 'POST') {
        json(response, 405, { error: 'Nur POST ist für Statistikereignisse erlaubt.' }, { Allow: 'POST' })
        return
      }
      try {
        await analytics.recordPublicEvent(request)
        response.writeHead(204, { 'Cache-Control': 'no-store' })
        response.end()
      } catch (error) {
        const failure = publicFailure(error, 'analytics')
        json(response, failure.status, { error: failure.message })
      }
      return
    }
    if (!['GET', 'HEAD'].includes(request.method || '')) {
      json(response, 405, { error: 'Nur GET und HEAD sind erlaubt.' }, { Allow: 'GET, HEAD' })
      return
    }
    if (url.pathname === '/notes') {
      response.writeHead(308, { Location: '/notes/', 'Cache-Control': 'no-store' })
      response.end()
      return
    }
    if (url.pathname === '/share') {
      response.writeHead(308, { Location: `/share/${url.search}`, 'Cache-Control': 'no-store' })
      response.end()
      return
    }
    if (url.pathname === '/viewer') {
      response.writeHead(308, { Location: '/viewer/', 'Cache-Control': 'no-store' })
      response.end()
      return
    }
    if (url.pathname === '/api/health') {
      // The release share can stop answering. Health must still return the grade promise.
      const { version, windowsVersion } = await healthVersions()
      const kanti = await Promise.race([
        schulnetz.health().catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 2_000)),
      ])
      const backup = await Promise.race([
        readBackupStatus(process.env.FANOTES_SYNC_BACKUP_DIR || '/var/lib/fanotes-sync-backups').catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 2_000)),
      ])
      // Public callers (everything that came through the reverse proxy) get the status and the version only.
      // The grade poller and backup details are for the operator who asks the loopback port directly.
      const viaProxy = Boolean(request.headers['x-real-ip'] || request.headers['x-forwarded-for'] || request.headers['cf-connecting-ip'])
      json(response, 200, {
        status: 'ok',
        version,
        windowsVersion,
        ...(viaProxy ? {} : { backup }),
        ...(kanti && !viaProxy ? { schulnetz: { status: kanti.status, reason: kanti.reason, needsReauth: kanti.gradeChecks.needsReauth, gradeCheckMaxAgeSeconds: kanti.gradeChecks.maxAgeSeconds, overdue: kanti.gradeChecks.overdue, slaSeconds: kanti.slaSeconds, pollErrors: kanti.pollErrors, push: { p50LatencyMs: kanti.pushes24h.p50LatencyMs, p95LatencyMs: kanti.pushes24h.p95LatencyMs, maxLatencyMs: kanti.pushes24h.maxLatencyMs, overdue: kanti.pushes24h.overdue } } } : {}),
      })
      return
    }
    if (url.pathname === '/api/release') {
      json(response, 200, await discoverRelease())
      return
    }
    if (url.pathname === '/api/v1/analytics/summary') {
      json(response, 200, await analytics.summary(), {}, false)
      return
    }
    if (url.pathname === FEED_PATH) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        json(response, 405, { error: 'Methode nicht erlaubt.' }, { Allow: 'GET, HEAD' }, false)
        return
      }
      let feed
      try {
        feed = await releaseFeedCache.get('github-feed')
      } catch {
        json(response, 503, { error: 'Die Release-Liste ist vorübergehend nicht verfügbar.' }, {}, false)
        return
      }
      json(response, 200, feed, { 'Cache-Control': 'public, max-age=60' }, false)
      return
    }
    const updatePlatform = url.pathname === '/api/v1/updates/linux-x64'
      ? 'linux'
      : url.pathname === '/api/v1/updates/windows-x64'
        ? 'windows'
        : null
    if (updatePlatform) {
      const currentVersion = url.searchParams.get('current') || ''
      const channel = url.searchParams.get('channel') || 'stable'
      if (!VERSION_PATTERN.test(currentVersion)) {
        json(response, 400, { error: 'Der Parameter „current“ muss eine semantische Version sein.' })
        return
      }
      if (!UPDATE_CHANNELS.includes(channel)) {
        json(response, 400, { error: 'Dieser Update-Kanal wird nicht unterstützt.' })
        return
      }
      const releases = await releaseCache.get(channel)
      // A signed manifest must be emitted byte-for-byte from the object that was
      // signed. Language selection therefore happens before Ed25519 signing.
      json(response, 200, await signedUpdateManifest(releases[updatePlatform], currentVersion, response.fanotesLanguage, channel), {}, false)
      return
    }
    const deltaMatch = DELTA_ROUTE_PATTERN.exec(url.pathname)
    if (deltaMatch) {
      await deltaDownload(request, response, deltaMatch[1], deltaMatch[3], deltaMatch[2] || 'stable')
      return
    }
    const downloadMatch = DOWNLOAD_ROUTE_PATTERN.exec(url.pathname)
    if (downloadMatch) {
      await releaseDownload(request, response, downloadMatch[2], downloadMatch[1] || 'stable')
      return
    }
    if (await serveStatic(request, response, url.pathname)) return
    if (await serveNotFoundPage(request, response)) return
    json(response, 404, { error: 'Nicht gefunden.' })
  } catch (error) {
    if (isMissingRelease(error) && !response.headersSent) {
      if (!await serveNotFoundPage(request, response)) json(response, 404, { error: 'Nicht gefunden.' })
      return
    }
    // A fault with an HTTP status keeps it; anything else is a server fault: 500 with a generic message, details in the log only.
    const failure = publicFailure(error, `${request.method} ${request.url?.split('?')[0]}`)
    if (!response.headersSent) json(response, failure.status, { error: failure.message })
    else response.destroy()
  }
})

server.keepAliveTimeout = 65_000
server.headersTimeout = 70_000
// Sync accepts a 1 GiB encrypted note (a .fanote of a large PDF). nginx only limits the pause between two reads
// of the body (client_body_timeout), so the whole body may take long on a slow link: 30 minutes is about 1.2 Mbit/s.
// 30 s, and later 300 s, aborted slow uploads before they could be stored. FANOTES_REQUEST_TIMEOUT_MS overrides it.
const REQUEST_TIMEOUT_MS = Number(process.env.FANOTES_REQUEST_TIMEOUT_MS)
server.requestTimeout = Number.isInteger(REQUEST_TIMEOUT_MS) && REQUEST_TIMEOUT_MS >= 60_000 ? REQUEST_TIMEOUT_MS : 1_800_000

startSystemdWatchdog()

// The backup service needs a token, scanners and a local store. If any of them is missing, only that feature is
// switched off (its routes answer 503); sync, accounts, /privacy and /delete-account must still start.
let backupService = null
try {
  backupService = await initializeBackupService()
} catch (error) {
  disableBackupService()
  console.warn(`Backup service disabled, the site starts without it: ${error instanceof Error ? error.message : error}`)
}

server.listen(PORT, HOST, () => {
  console.log(`FaNotes website listening on http://${HOST}:${PORT}`)
  console.log(`Release source: ${RELEASE_DIR}`)
  console.log(backupService ? `Protected backup store: ${backupService.root}` : 'Protected backup store: disabled')
  schulnetz.start()
})

// Live share text goes into the records and open event streams and long polls are cut after a short grace, so
// systemd never has to SIGKILL the service.
const shutdown = createShutdown({
  server,
  flush: () => Promise.all([flushShareLive(), flushLiveRelay()]),
  release: releaseShareLive,
})
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

// One missed await in any module must not take the whole site down: log it and keep serving. A real uncaught
// exception still ends the process and systemd restarts it (state may be inconsistent).
let processFaults = 0
const logProcessFault = (kind) => (error) => {
  processFaults += 1
  console.error(new Date().toISOString(), `${kind} (#${processFaults})`, error)
}
process.on('unhandledRejection', logProcessFault('unhandledRejection'))
