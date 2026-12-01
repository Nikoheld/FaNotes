/**
 * Remember a release listing so /api/health does not wait on a cold file share every time.
 *
 * The listing comes from an automounted NAS that now and then stops answering. So:
 *  - a failed read is tried once more before it counts as failed;
 *  - the last good listing stays in memory and, with `persist`, on disk. It is served while a refresh fails
 *    (also right after a restart while the share is down), and a refresh is retried soon, not after a full TTL;
 *  - when nothing at all can be served, the failure is remembered for failureTtlMs so a burst of requests makes one lookup;
 *  - an outage is logged as one warning, and one line when it ends, not an error per request.
 * Only when no good listing exists anywhere does a request see the failure.
 */
export const createReleaseCache = (load, ttlMs, now = Date.now, {
  retryDelayMs = 750,
  staleRetryMs = 30_000,
  failureTtlMs = 15_000,
  persist = null,
  log = console,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) => {
  const snapshots = new Map()
  const pending = new Map()
  const quiet = new Set()
  const failing = new Set()
  // Negative cache: when a lookup failed and there is nothing older to serve, the next requests see the same
  // error for a moment instead of each one hitting the failing source again.
  const failures = new Map()
  const loadWithRetry = async (channel) => {
    try {
      return await load(channel)
    } catch (first) {
      // A bad channel name or a missing release is not a flaky share; only a failed read is worth a second try.
      if (first?.code !== 'ELIST') throw first
      await sleep(retryDelayMs)
      return load(channel)
    }
  }
  const remember = (channel, value) => {
    snapshots.set(channel, { at: now(), value })
    failures.delete(channel)
    quiet.delete(channel)
    if (failing.delete(channel)) log.warn?.(`Release list for "${channel}" is readable again.`)
    if (persist?.write) Promise.resolve().then(() => persist.write(channel, value)).catch(() => {})
  }
  const fallback = async (channel, error) => {
    if (!failing.has(channel)) {
      failing.add(channel)
      log.warn?.(`Release list for "${channel}" failed (${error?.code || error?.message || 'error'}); serving the last good list while it fails.`)
    }
    const kept = snapshots.get(channel)
    if (kept) {
      // Look again after staleRetryMs, not after a whole TTL and not on every request (keeping the old `at` would stay stale).
      snapshots.set(channel, { at: now() - ttlMs + staleRetryMs, value: kept.value })
      return kept.value
    }
    let stored = null
    try { stored = persist?.read ? await persist.read(channel) : null } catch { stored = null }
    if (stored != null) {
      snapshots.set(channel, { at: now() - ttlMs + staleRetryMs, value: stored })
      return stored
    }
    failures.set(channel, { at: now(), error })
    throw error
  }
  const refresh = (channel) => {
    if (pending.has(channel)) return pending.get(channel)
    const failed = failures.get(channel)
    if (failed && now() - failed.at < failureTtlMs) return Promise.reject(failed.error)
    const job = Promise.resolve().then(() => loadWithRetry(channel)).then((value) => {
      remember(channel, value)
      return value
    }, (error) => fallback(channel, error)).finally(() => { pending.delete(channel) })
    pending.set(channel, job)
    return job
  }
  return {
    get(channel = 'stable', waitMs = Infinity) {
      const snapshot = snapshots.get(channel)
      const fresh = snapshot && now() - snapshot.at < ttlMs
      if (fresh) return Promise.resolve(snapshot.value)
      if (!snapshot && Number.isFinite(waitMs) && quiet.has(channel) && pending.has(channel)) return Promise.resolve(null)
      const job = refresh(channel)
      if (!snapshot && Number.isFinite(waitMs)) {
        let timer
        const limited = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs) })
        const settled = job.then((value) => value, () => null)
        return Promise.race([settled, limited]).finally(() => clearTimeout(timer)).then((value) => {
          if (value == null && !snapshots.has(channel)) quiet.add(channel)
          return value
        })
      }
      if (!snapshot) return job
      // A later request observes the refresh. This one keeps the previous listing.
      job.catch(() => {})
      return Promise.resolve(snapshot.value)
    },
  }
}

const validPackage = (file) => file && typeof file === 'object' && typeof file.fileName === 'string' && typeof file.url === 'string'
const validRelease = (release) => release && typeof release === 'object' && typeof release.version === 'string'
  && release.packages && typeof release.packages === 'object' && Object.values(release.packages).every(validPackage)

/** The last good listing as one JSON file per channel in a writable directory. Reads and writes never throw. */
export const createReleaseListStore = (directory, { fs, join }) => {
  const file = (channel) => join(directory, `.release-list-${String(channel).replace(/[^a-z0-9-]/giu, '')}.json`)
  return {
    async read(channel) {
      try {
        const parsed = JSON.parse(await fs.readFile(file(channel), 'utf8'))
        const value = parsed?.value
        if (parsed?.v !== 1 || !validRelease(value?.linux) || (value.windows != null && !validRelease(value.windows))) return null
        return value
      } catch { return null }
    },
    async write(channel, value) {
      const target = file(channel)
      const temporary = `${target}.${process.pid}.tmp`
      try {
        await fs.writeFile(temporary, JSON.stringify({ v: 1, savedAt: Date.now(), value }), { mode: 0o640 })
        await fs.rename(temporary, target)
      } catch { await fs.rm(temporary, { force: true }).catch(() => {}) }
    },
  }
}
