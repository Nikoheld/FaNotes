import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VERSION_PATTERN, compareSemanticVersions, releaseVisibleOnChannel } from './releaseVersion.mjs'

const GITHUB_API_RELEASES = 'https://api.github.com/repos/Nikoheld/FaNotes/releases'
const GITHUB_REPOSITORY = 'Nikoheld/FaNotes'
const MINUTE = 60_000
// GitHub allows 60 anonymous requests per hour and address, for everything behind it together. An unchanged answer (304)
// is only free with a login, so without one the list is asked every 5 minutes: 12 requests per hour. A release that must
// show up sooner is handed over (scripts/release/hand-over-releases.mjs).
const CHECK_MS = 5 * MINUTE
const CHECK_WITH_TOKEN_MS = 2 * MINUTE
// While GitHub fails: 1, 2, 4 ... up to 30 minutes, or as long as GitHub says (never longer than its hour).
const RETRY_MS = MINUTE
const MAX_RETRY_MS = 30 * MINUTE
const MAX_BLOCK_MS = 65 * MINUTE
const FETCH_MS = 12_000
// With a list in hand nobody waits longer than this for a newer one.
const WAIT_MS = 1_500
const HANDOVER_CHECK_MS = 10_000
// A list that lacks the newest release we know may be an old copy, or the release was taken back. It counts once GitHub
// has said the same for this long.
const CONFIRM_MS = 10 * MINUTE
const LOG_AGAIN_MS = 60 * MINUTE
const MAX_STORED_BYTES = 8 * 1024 * 1024
const FILE_NAME_PATTERN = /^[\w.+-]{1,180}$/u
const PACKAGE_FILE = Object.freeze({
  appimage: (version) => `FaNotes-${version}-x86_64.AppImage`,
  portable: (version) => `FaNotes-${version}-x86_64.tar.gz`,
  'windows-installer': (version) => `FaNotes-Setup-${version}-x64.exe`,
  'windows-portable': (version) => `FaNotes-Portable-${version}-x64.exe`,
  // The checksums of the same release the packages above come from.
  checksums: () => 'SHA256SUMS',
})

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

const text = (value, limit) => (typeof value === 'string' ? value.slice(0, limit) : null)

/** Only what the site reads of GitHub's answer, without drafts: this is what is kept on disk and handed over. */
export const reduceReleases = (list) => (Array.isArray(list) ? list : []).flatMap((item) => {
  const version = typeof item?.tag_name === 'string' && item.tag_name.startsWith('v') ? item.tag_name.slice(1) : ''
  if (item?.draft === true || !VERSION_PATTERN.test(version) || !Array.isArray(item.assets)) return []
  return [{
    tag_name: item.tag_name,
    draft: false,
    prerelease: item.prerelease === true,
    published_at: text(item.published_at, 40),
    body: text(item.body, 64 * 1024),
    assets: item.assets.filter((asset) => typeof asset?.name === 'string' && FILE_NAME_PATTERN.test(asset.name))
      .map((asset) => ({ name: asset.name, size: Number.isSafeInteger(asset.size) ? asset.size : 0, digest: text(asset.digest, 80) })),
  }]
})

const newestOf = (list, wanted) => list.reduce((best, item) => (
  wanted(item) && (!best || compareSemanticVersions(item.tag_name.slice(1), best.tag_name.slice(1)) > 0) ? item : best
), null)

/** True when `next` lacks something newest that `known` has: the newest release, the newest stable, or one of their files. */
export const isOlderList = (next, known) => [() => true, (item) => !item.prerelease].some((wanted) => {
  const had = newestOf(known, wanted)
  const has = newestOf(next, wanted)
  if (!had) return false
  const order = has ? compareSemanticVersions(has.tag_name.slice(1), had.tag_name.slice(1)) : -1
  if (order !== 0) return order < 0
  return had.assets.some(({ name }) => !has.assets.some((asset) => asset.name === name))
})

const readList = async (file) => {
  if ((await stat(file)).size > MAX_STORED_BYTES) throw new Error('too big')
  const value = JSON.parse(await readFile(file, 'utf8'))
  const releases = reduceReleases(value?.releases)
  if (value?.v !== 1 || !Number.isFinite(value.at) || !releases.length) throw new Error('not a release list')
  return { ...value, releases }
}

const clockTime = (at) => new Date(at).toISOString().replace(/\.\d+Z$/u, 'Z')
const minutes = (ms) => `${Math.max(0, Math.round(ms / MINUTE))} min`

/**
 * GitHub's release list. A list that was good once is served for as long as GitHub fails, also after a restart: it is kept
 * in `file`. `handover` is a file the deployer may put there after a release; the service only reads it. `ask: false` never
 * contacts GitHub. `load` rejects only when there is no list at all.
 */
export const createGithubReleases = ({
  file = null, handover = null, ask = true, token = '', fetchImpl = (...args) => fetch(...args), now = Date.now, log = console, waitMs = WAIT_MS,
  files = { writeFile, rename, rm },
} = {}) => {
  // releases, at (when GitHub last said so), etag (of exactly this list), latest (the stable of /latest), handedAt (the last
  // handover that was looked at), blockedUntil
  let state = { releases: null, at: 0, etag: null, latest: null, handedAt: 0, blockedUntil: 0 }
  let restored = null
  let inflight = null
  let login = /^[\w.-]{10,400}$/u.test(token) ? token : ''
  let doubted = null
  let failures = 0
  let failure = null
  let failingSince = 0
  let loggedAt = 0
  let writeFailed = false
  let handoverLookedAt = -Infinity
  let handoverStamp = ''
  let handoverComplained = ''
  let writing = Promise.resolve()

  const save = () => {
    if (!file || !state.releases) return writing
    const body = JSON.stringify({ v: 1, ...state })
    writing = writing.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`
      try {
        await files.writeFile(temporary, body, { mode: 0o640 })
        await files.rename(temporary, file)
        writeFailed = false
      } catch (error) {
        await files.rm(temporary, { force: true }).catch(() => {})
        if (!writeFailed) log.warn(`GitHub release list: cannot be kept on disk (${error.code ?? error.message}).`)
        writeFailed = true
      }
    })
    return writing
  }

  const restore = async () => {
    if (!file) return
    try {
      const kept = await readList(file)
      const time = now()
      state = {
        releases: kept.releases,
        // A clock that was wrong must not keep GitHub from being asked.
        at: Math.min(kept.at, time),
        etag: text(kept.etag, 200),
        latest: reduceReleases([kept.latest])[0] ?? null,
        handedAt: Number.isFinite(kept.handedAt) ? kept.handedAt : 0,
        blockedUntil: kept.blockedUntil > time && kept.blockedUntil <= time + MAX_BLOCK_MS ? kept.blockedUntil : 0,
      }
    } catch (error) {
      if (error.code !== 'ENOENT') log.warn(`GitHub release list: the kept list cannot be read (${error.code ?? error.message}).`)
    }
  }

  const lookAtHandover = async () => {
    const time = now()
    if (!handover || time - handoverLookedAt < HANDOVER_CHECK_MS) return
    handoverLookedAt = time
    let stamp = ''
    try {
      const { mtimeMs, size, ino } = await stat(handover)
      stamp = `${mtimeMs}:${size}:${ino}`
      if (stamp === handoverStamp) return
      const handed = await readList(handover)
      handoverStamp = stamp
      if (handed.at <= state.handedAt || handed.at > time + 5 * MINUTE) return
      // Newer than our last answer: it counts as it is, also when a release was taken back. Our answer may also have come a
      // moment later and still be the old one: then the handed list counts if nothing newest is missing from it.
      const counts = !state.releases || handed.at > state.at || (handed.at > state.at - CONFIRM_MS && !isOlderList(handed.releases, state.releases))
      state = { ...state, handedAt: handed.at }
      if (counts) {
        // The old ETag belongs to the old list: "unchanged" would confirm the wrong one.
        state = { ...state, releases: handed.releases, at: Math.min(Math.max(handed.at, state.at), time), etag: null, latest: newestOf(handed.releases, (item) => !item.prerelease) ?? state.latest }
        doubted = null
        log.warn(`GitHub release list: took over the list handed over at ${clockTime(handed.at)} (newest ${newestOf(handed.releases, () => true).tag_name}).`)
      }
      void save()
    } catch (error) {
      // It is read again next time: it may be half written now. One line per file is enough.
      if (error.code === 'ENOENT' || handoverComplained === stamp) return
      handoverComplained = stamp
      log.warn(`GitHub release list: the handed-over list cannot be read (${error.code ?? error.message}).`)
    }
  }

  const request = async (path, etag, signal) => {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'FaNotes-Website', 'X-GitHub-Api-Version': '2022-11-28' }
    if (login) headers.Authorization = `Bearer ${login}`
    if (etag) headers['If-None-Match'] = etag
    const response = await fetchImpl(`${GITHUB_API_RELEASES}${path}`, { headers, signal })
    if (response.ok || response.status === 304) return response
    await response.body?.cancel?.().catch(() => {})
    const error = new Error(`GitHub answers HTTP ${response.status}`)
    if (response.status === 401 && login) {
      login = ''
      error.message += '; the token is not valid, going on without it'
    } else if (response.status === 403 || response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'))
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
      if (seconds > 0) error.until = now() + seconds * 1000
      else if (response.headers.get('x-ratelimit-remaining') === '0' && reset > now()) {
        error.until = reset + 5_000
        error.message += ', the request limit is used up'
      }
    }
    throw error
  }

  const failed = (error) => {
    const time = now()
    failures += 1
    failingSince ||= time
    failure = error
    const wait = error.until ? Math.min(Math.max(error.until - time, RETRY_MS), MAX_BLOCK_MS) : Math.min(RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS)
    state.blockedUntil = time + wait
    if (failures === 1 || time - loggedAt >= LOG_AGAIN_MS) {
      loggedAt = time
      const serving = state.releases ? `serving the list of ${clockTime(state.at)} (${minutes(time - state.at)} old)` : 'there is no older list to serve'
      log.warn(`GitHub release list: ${error.message}; ${serving}, next request at ${clockTime(state.blockedUntil)}.`)
    }
  }

  const refresh = async () => {
    const started = now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_MS)
    try {
      const response = await request('?per_page=100', state.releases ? state.etag : null, controller.signal)
      if (response.status === 304) {
        // A handover that came in meanwhile cleared the ETag; "unchanged" is then about the list before it.
        if (state.etag) { state.at = started; doubted = null }
      } else {
        const listed = reduceReleases(await response.json())
        if (!listed.length) throw new Error('GitHub sent no usable release list')
        // The first page holds the newest 100. Only when no stable is among them is a second request needed.
        let latest = newestOf(listed, (item) => !item.prerelease)
        if (!latest) {
          try {
            latest = reduceReleases([await (await request('/latest', null, controller.signal)).json()])[0]
          } catch { /* the stable we know stays */ }
          latest ??= state.latest
          if (latest) listed.push(latest)
        }
        await lookAtHandover()
        if (state.releases && isOlderList(listed, state.releases)) {
          const newest = newestOf(listed, () => true).tag_name
          if (doubted?.newest !== newest) {
            doubted = { newest, since: started }
            log.warn(`GitHub release list: GitHub's list ends at ${newest} and lacks something of ours; ours stays until GitHub has said so for ${minutes(CONFIRM_MS)}.`)
          }
        } else doubted = null
        if (!doubted || started - doubted.since >= CONFIRM_MS) {
          state = { ...state, releases: listed, latest: latest ?? null, etag: text(response.headers.get('etag'), 200) }
          doubted = null
        }
        // GitHub answered, so ours was checked, even while an older answer is in doubt.
        state.at = Math.max(state.at, started)
      }
      if (failures) log.warn(`GitHub release list: readable again after ${minutes(now() - failingSince)}.`)
      failures = 0
      failingSince = 0
      failure = null
      state.blockedUntil = 0
    } catch (error) {
      failed(error)
    } finally {
      clearTimeout(timer)
    }
    await save()
  }

  const load = async () => {
    await (restored ??= restore())
    await lookAtHandover()
    const time = now()
    const due = ask && time >= state.blockedUntil && (!state.releases || time - state.at >= (login ? CHECK_WITH_TOKEN_MS : CHECK_MS))
    if (due) inflight ??= refresh().finally(() => { inflight = null })
    if (inflight) {
      if (!state.releases) await inflight
      else {
        let timer
        await Promise.race([inflight, new Promise((resolve) => { timer = setTimeout(resolve, waitMs) })]).finally(() => clearTimeout(timer))
      }
    }
    if (!state.releases) throw failure ?? new Error(ask ? 'There is no GitHub release list yet.' : 'GitHub is not asked outside the live service, and there is no kept list.')
    return state.releases
  }

  /** For monitoring: how long ago GitHub (or a handover) last confirmed the served list, and since when GitHub fails. */
  const status = () => ({
    ageSeconds: state.releases ? Math.max(0, Math.round((now() - state.at) / 1000)) : null,
    newest: state.releases ? newestOf(state.releases, () => true).tag_name.slice(1) : null,
    failingSince: failingSince ? new Date(failingSince).toISOString() : null,
    nextRequestAt: state.blockedUntil > now() ? new Date(state.blockedUntil).toISOString() : null,
  })
  /** Resolves when no look at GitHub and no write of the kept list is under way: load() does not wait for them. */
  const settled = async () => {
    for (let last = null; last !== writing;) { await inflight; last = writing; await last }
  }
  return { load, settled, status }
}

/** Next to server.mjs: only the deployer may write there, the service reads it. */
const HANDOVER_FILE = 'release-list.json'
/** Only the live service (NODE_ENV=production in its unit) asks GitHub: every test and trial server on this address used to spend the same 60 requests. */
export const asksGithub = (env) => env.NODE_ENV === 'production' && env.FANOTES_TEST_RUN !== '1'

let live = null
const liveReleases = () => (live ??= createGithubReleases({
  file: join(process.env.FANOTES_RELEASE_STATE_DIR || process.env.FANOTES_ANALYTICS_DIR || '/var/lib/fanotes-analytics', '.github-releases.json'),
  handover: process.env.FANOTES_RELEASE_HANDOVER_FILE || join(dirname(fileURLToPath(import.meta.url)), HANDOVER_FILE),
  ask: asksGithub(process.env),
  token: process.env.FANOTES_GITHUB_TOKEN ?? '',
}))
let fixedFileLogged = false

export const loadGithubReleases = async () => {
  const fixture = process.env.FANOTES_GITHUB_RELEASES_FILE
  if (!fixture) return liveReleases().load()
  if (!fixedFileLogged && asksGithub(process.env)) console.warn('GitHub release list: read from the fixed file FANOTES_GITHUB_RELEASES_FILE; new releases do not show up.')
  fixedFileLogged = true
  return normalizeReleaseList(JSON.parse(await readFile(fixture, 'utf8')))
}

export const githubReleaseStatus = () => (process.env.FANOTES_GITHUB_RELEASES_FILE ? { fixedFile: true } : liveReleases().status())
