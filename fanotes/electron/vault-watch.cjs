'use strict'
// Detects files that appear, change or vanish in the vault (or a linked folder
// location) without FaNotes doing it. fs.watch is only a hint; a periodic and
// on-focus rescan compares cheap signatures, so it also works where recursive
// watching is missing or unreliable (Linux, network drives).

/** Names the tree never shows or that are FaNotes internals / temp files. */
function isIgnoredWatchPath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) return true
  const parts = relativePath.split(/[\\/]+/).filter(Boolean)
  if (!parts.length) return true
  for (const part of parts) {
    if (part.startsWith('.')) return true // .fanotes/, hidden files, atomic-write temp files
  }
  const leaf = parts[parts.length - 1].toLowerCase()
  if (leaf.endsWith('.tmp') || leaf.endsWith('~') || leaf.endsWith('.part') || leaf.endsWith('.crdownload')) return true
  if (leaf.includes('.sync-conflict-') || leaf.includes('.conflict-spool')) return true
  return false
}

/** The import candidate watcher also sees PDF side pages; every other internal path stays invisible. */
function isIgnoredImportWatchPath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) return true
  const parts = relativePath.split(/[\\/]+/).filter(Boolean)
  const story = parts.findIndex((part) => /\.story$/iu.test(part))
  if (story >= 0 && story < parts.length - 1) return true // full rescans cover files inside a story
  if (parts[0] === '.fanotes' && (parts.length === 1 || parts[1] === 'pdf-side')) {
    if (parts.length === 1) return false
    if (parts.slice(2).some((part) => part.startsWith('.'))) return true
    const leaf = parts[parts.length - 1].toLowerCase()
    return leaf.endsWith('.tmp') || leaf.endsWith('~') || leaf.endsWith('.part') || leaf.endsWith('.crdownload')
  }
  return isIgnoredWatchPath(relativePath)
}

/** Flatten a tree to Map(path -> signature). Folders only carry their kind. */
function flattenTree(entries, out = new Map()) {
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.relativePath !== 'string') continue
    if (entry.kind === 'folder') {
      out.set(entry.relativePath, 'd')
      flattenTree(entry.children, out)
    } else {
      out.set(entry.relativePath, `f:${entry.modifiedAt || ''}:${entry.size ?? ''}`)
    }
  }
  return out
}

/** Signatures of the direct children of one folder (`entries` is a shallow listing): files `f:...`, folders `d`. */
function flattenChildren(entries, out = new Map()) {
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.relativePath !== 'string') continue
    out.set(entry.relativePath, entry.kind === 'folder' ? 'd' : `f:${entry.modifiedAt || ''}:${entry.size ?? ''}`)
  }
  return out
}

/** The signature keys that are direct children of `directory` ('' is the vault root). */
function childKeys(signature, directory) {
  const prefix = directory ? `${directory}/` : ''
  const keys = []
  for (const key of signature.keys()) {
    if (key.startsWith(prefix) && !key.includes('/', prefix.length)) keys.push(key)
  }
  return keys
}

/** Compare two signature maps. */
function diffSignatures(previous, next) {
  const added = []
  const removed = []
  const changed = []
  for (const [key, value] of next) {
    if (!previous.has(key)) added.push(key)
    else if (previous.get(key) !== value) changed.push(key)
  }
  for (const key of previous.keys()) if (!next.has(key)) removed.push(key)
  return { added, removed, changed }
}

function isEmptyDiff(diff) {
  return !diff.added.length && !diff.removed.length && !diff.changed.length
}

/**
 * createVaultWatcher({ getRoots, scan, onChange, watch, setIntervalFn, ... })
 * scan() resolves the current tree; getRoots() the absolute directories to hint-watch (the vault first).
 * scanFolders(directories) (optional) lists only those vault folders, shallow, as Map(folder -> entries), or resolves
 * null when it cannot. A save of a note only names that note's folder, so the watcher re-reads that one folder instead
 * of walking the whole vault (thousands of lstat calls on the main thread after every autosave); the periodic rescan,
 * the window-focus rescan and every change it cannot place (a new or removed folder, a linked location, an event
 * without a name) still walk everything.
 */
function createVaultWatcher(options) {
  const {
    getRoots, scan, scanFolders = null, onChange, watch,
    isIgnoredPath = isIgnoredWatchPath,
    fileChangesOnly = false,
    ignoreAdded = null,
    deferAdded = null,
    maxTargetedFolders = 12,
    debounceMs = 1200, intervalMs = 20000, healthyIntervalMs = 120000,
    setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout,
    setIntervalFn = setInterval, clearIntervalFn = clearInterval,
  } = options
  let signature = null
  let timer = null
  let interval = null
  let running = false
  let again = false
  let stopped = false
  let watchers = []
  let watchedKey = ''
  let healthy = false
  let active = true
  let armedMs = 0
  // Bumped whenever the caller reports the tree it handed out; a scan that started before is stale.
  let epoch = 0
  // Folders the watcher events named since the last pass; `fullNeeded` once an event cannot be placed.
  const hintFolders = new Set()
  let fullNeeded = false

  // 20 s only while fs.watch is missing or failing; healthy watchers are only a hint, so back off.
  const wantedInterval = () => (healthy ? Math.max(healthyIntervalMs, intervalMs) : intervalMs)
  const armInterval = () => {
    if (stopped || !active) return
    const wanted = wantedInterval()
    if (interval && armedMs === wanted) return
    if (interval) clearIntervalFn(interval)
    armedMs = wanted
    interval = setIntervalFn(() => { void rescan() }, wanted)
    interval?.unref?.()
  }

  const closeWatchers = () => {
    for (const watcher of watchers) { try { watcher.close() } catch { /* already closed */ } }
    watchers = []
    watchedKey = ''
    healthy = false
  }

  const syncWatchers = () => {
    if (!watch) return
    let roots = []
    try { roots = [...new Set(getRoots())] } catch { roots = [] }
    const key = roots.join('\n')
    if (key === watchedKey) return
    closeWatchers()
    watchedKey = key
    let failed = false
    roots.forEach((root, index) => {
      try {
        const watcher = watch(root, { recursive: true, persistent: false }, (_event, name) => {
          if (name && isIgnoredPath(String(name))) return
          if (index !== 0 || !name) fullNeeded = true
          else {
            const parts = String(name).split(/[\\/]+/).filter(Boolean)
            parts.pop()
            hintFolders.add(parts.join('/'))
          }
          schedule()
        })
        watcher.on?.('error', () => {
          // The periodic rescan still covers this root, at the fast rate again.
          healthy = false
          armInterval()
        })
        watchers.push(watcher)
      } catch { failed = true /* unsupported or missing: rely on the rescan */ }
    })
    healthy = !failed && watchers.length > 0
  }

  /** The folders a targeted pass may re-read, or null when the pass must walk the whole vault. */
  const takeTargets = (viaTimer) => {
    const folders = [...hintFolders]
    const needFull = fullNeeded || !viaTimer
    hintFolders.clear()
    fullNeeded = false
    if (needFull || !scanFolders || signature === null || !folders.length || folders.length > maxTargetedFolders) return null
    return folders
  }

  /** The next signature when only the given folders changed, or null when the change needs the full walk. */
  async function scanTargeted(folders) {
    const listed = await scanFolders(folders)
    if (!listed) return null
    const next = new Map(signature)
    for (const folder of folders) {
      const entries = listed.get(folder)
      if (!entries) return null
      const children = flattenChildren(entries)
      const before = childKeys(next, folder)
      // A folder that appeared or vanished changes the structure below it: that needs the full walk.
      const oldFolders = before.filter((key) => next.get(key) === 'd').sort().join('\n')
      const newFolders = [...children].filter(([, value]) => value === 'd').map(([key]) => key).sort().join('\n')
      if (oldFolders !== newFolders) return null
      for (const key of before) next.delete(key)
      for (const [key, value] of children) next.set(key, value)
    }
    return next
  }

  async function rescan(viaTimer = false) {
    if (stopped) return null
    if (running) { again = true; if (!viaTimer) fullNeeded = true; return null }
    running = true
    try {
      syncWatchers()
      armInterval()
      const startedAt = epoch
      const targets = takeTargets(viaTimer)
      let next = targets ? await scanTargeted(targets).catch(() => null) : null
      if (!next) next = flattenTree(await scan())
      // The renderer was given a newer tree while this walk ran: compare against that one on the next pass.
      if (epoch !== startedAt) { again = true; fullNeeded = true; return null }
      if (signature === null) { signature = next; return null }
      const raw = diffSignatures(signature, next)
      const diff = fileChangesOnly ? {
        added: raw.added.filter((key) => next.get(key) !== 'd'),
        removed: raw.removed.filter((key) => signature.get(key) !== 'd'),
        changed: raw.changed.filter((key) => next.get(key) !== 'd' && signature.get(key) !== 'd'),
      } : raw
      // A pending importer restoration must not become the baseline: after a failure, a file that appeared at the
      // destination meanwhile is still reported as an external addition. Confirmed restorations simply adopt it.
      const deferred = deferAdded ? diff.added.filter((key) => deferAdded(key, next.get(key))) : []
      if (ignoreAdded) diff.added = diff.added.filter((key) => !ignoreAdded(key, next.get(key), signature.get(key)))
      for (const key of deferred) next.delete(key)
      signature = next
      if (isEmptyDiff(diff)) return null
      onChange(diff)
      return diff
    } catch {
      fullNeeded = true
      return null
    } finally {
      running = false
      if (again && !stopped) { again = false; schedule() }
    }
  }

  function schedule() {
    if (stopped) return
    if (timer) clearTimeoutFn(timer)
    timer = setTimeoutFn(() => { timer = null; void rescan(true) }, debounceMs)
    timer?.unref?.()
  }

  return {
    start() {
      stopped = false
      void rescan()
      armInterval()
    },
    /** False while every window is hidden or minimized: no periodic rescans. True: rescan now. */
    setActive(value) {
      if (stopped || active === Boolean(value)) return
      active = Boolean(value)
      if (!active) {
        if (interval) clearIntervalFn(interval)
        interval = null
        armedMs = 0
        return
      }
      armInterval()
      schedule()
    },
    currentIntervalMs: () => (interval ? armedMs : 0),
    /**
     * The tree the renderer now shows (a full getTree after an own change such as trash, rename or import).
     * The next scan reports whatever differs from it, so a change that undoes or follows an own change
     * (a file restored from the trash, moved back) is never swallowed as "unchanged since the last walk".
     */
    adopt(entries) {
      if (stopped) return
      const adopted = flattenTree(entries)
      if (deferAdded) for (const [key, value] of adopted) {
        if (!signature?.has(key) && deferAdded(key, value)) adopted.delete(key)
      }
      signature = adopted
      epoch += 1
      // With working fs.watch events, a change after this tree schedules its own pass; without them the periodic
      // rescan is the only cue, so look soon.
      if (!healthy) schedule()
    },
    /** True while the watcher knows of no change it has not looked at yet (events work, nothing queued or running). */
    isSettled: () => !stopped && healthy && active && !running && timer === null && !again && !fullNeeded && hintFolders.size === 0 && signature !== null,
    /** Window focus or another cue: look soon. */
    nudge: schedule,
    rescan,
    stop() {
      stopped = true
      if (timer) clearTimeoutFn(timer)
      if (interval) clearIntervalFn(interval)
      timer = interval = null
      armedMs = 0
      closeWatchers()
    },
  }
}

module.exports = { isIgnoredWatchPath, isIgnoredImportWatchPath, flattenTree, flattenChildren, diffSignatures, isEmptyDiff, createVaultWatcher }
