/** How often a note keeps a local snapshot, shared by the desktop and browser vaults. */

export const SHORT_INTERVAL_MS = 12 * 60 * 60 * 1000
export const SHORT_RETENTION_MS = 2 * 24 * 60 * 60 * 1000
export const WEEK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024
/** For the state a restore replaces (Android: HISTORY_LARGE_MAX_BYTES). More than the largest note the app opens. */
export const MAX_FORCED_SNAPSHOT_BYTES = 128 * 1024 * 1024

export const snapshotExtension = (relativePath) => {
  const normalized = String(relativePath ?? '').replace(/\\/gu, '/')
  const slash = normalized.lastIndexOf('/')
  const dot = normalized.lastIndexOf('.')
  const ext = dot > slash ? normalized.slice(dot).toLowerCase() : ''
  return ext === '.famd' ? '.famd' : '.md'
}

const timeOf = (snapshot) => {
  const value = Date.parse(snapshot?.createdAt)
  return Number.isFinite(value) ? value : null
}

const storedExtension = (snapshot) => (snapshot?.ext === '.famd' ? '.famd' : '.md')

const thin = (snapshots, nowMs) => {
  const sorted = [...snapshots]
    .sort((left, right) => (timeOf(left) ?? 0) - (timeOf(right) ?? 0))
  const kept = []
  let lastWeek = null
  let lastAny = null
  for (const snapshot of sorted) {
    const at = timeOf(snapshot)
    const ext = storedExtension(snapshot)
    if (at == null) {
      kept.push({ ...snapshot, tier: snapshot.tier === 'short' ? 'short' : 'week', ext })
      continue
    }
    if (snapshot.tier === 'week') {
      kept.push({ ...snapshot, tier: 'week', ext })
      lastWeek = at
      lastAny = at
      continue
    }
    if (snapshot.tier === 'short') {
      if (nowMs - at < SHORT_RETENTION_MS) {
        kept.push({ ...snapshot, tier: 'short', ext })
        lastAny = at
      }
      continue
    }
    if (lastWeek == null || at - lastWeek >= WEEK_INTERVAL_MS) {
      kept.push({ ...snapshot, tier: 'week', ext })
      lastWeek = at
      lastAny = at
      continue
    }
    if (nowMs - at < SHORT_RETENTION_MS && (lastAny == null || at - lastAny >= SHORT_INTERVAL_MS)) {
      kept.push({ ...snapshot, tier: 'short', ext })
      lastAny = at
    }
  }
  const newest = sorted.filter((snapshot) => timeOf(snapshot) != null).at(-1)
  if (newest && !kept.some((snapshot) => snapshot.id === newest.id)) kept.push({ ...newest, tier: 'short', ext: storedExtension(newest) })
  return kept
}

/**
 * Whose versions these are, for the clean-up. An entry of a `.fanote` note has `noteCreated`, the `created` of its note; the
 * same path may have belonged to several notes. `note`: the one there now, as `{ created, madeAtAnotherTime }` (the rule of
 * src/lib/fanote/noteDate.ts); nothing for a loose note. `own`: this note's. `unnamed`: without a readable date, of a loose
 * note or an older app. `others`: of another note, or of one that cannot be told apart from it.
 */
const splitByNote = (snapshots, note) => {
  const readable = (date) => typeof date === 'string' && ['1970-01-01T00:00:00Z', '1971-01-01T00:00:00Z'].some((other) => note.madeAtAnotherTime(date, other))
  const groups = { own: [], unnamed: [], others: [] }
  for (const snapshot of snapshots) {
    if (!snapshot.noteCreated || (note && !readable(snapshot.noteCreated))) groups.unnamed.push(snapshot)
    else if (note?.created && !note.madeAtAnotherTime(snapshot.noteCreated, note.created)) groups.own.push(snapshot)
    else groups.others.push(snapshot)
  }
  return groups
}

/** The versions that count for how often this note keeps one: its own, for a loose note those without a date. */
export const versionsOfNote = (snapshots, note = null) => splitByNote(snapshots, note)[note?.created ? 'own' : 'unnamed']

/**
 * Weekly snapshots stay. A 12-hour snapshot stays for two days, the newest one until there is a newer one.
 * Older files with no tier are folded into that same rule: one weekly
 * snapshot per seven days, and 12-hour snapshots only while they are
 * still inside the two-day window. The versions of the note and those without a date are thinned each for themselves; those
 * of another note stay (scripts/fixtures/text-version-cases.json, for the desktop and the tablet).
 */
export const retainSnapshots = (snapshots, nowMs, note = null) => {
  const { own, unnamed, others } = splitByNote((Array.isArray(snapshots) ? snapshots : []).filter((snapshot) => snapshot && typeof snapshot.id === 'string'), note)
  return [...others, ...thin(own, nowMs), ...thin(unnamed, nowMs)].sort((left, right) => (timeOf(left) ?? 0) - (timeOf(right) ?? 0))
}

/** `week` wins when both a weekly and a 12-hour snapshot are due. */
export const nextSnapshotTier = (snapshots, nowMs) => {
  let lastWeek = null
  let lastAny = null
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const at = timeOf(snapshot)
    if (at == null) continue
    if (snapshot.tier === 'week') lastWeek = lastWeek == null ? at : Math.max(lastWeek, at)
    if (snapshot.tier === 'week' || snapshot.tier === 'short') lastAny = lastAny == null ? at : Math.max(lastAny, at)
  }
  if (lastWeek == null || nowMs - lastWeek >= WEEK_INTERVAL_MS) return 'week'
  if (lastAny == null || nowMs - lastAny >= SHORT_INTERVAL_MS) return 'short'
  return null
}
