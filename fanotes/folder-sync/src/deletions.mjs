import crypto from 'node:crypto'

const WINDOW_MS = 10 * 60_000
const FILE = 'deletions.json'
/** A write that the share lost is done again so many times; then the owner decides. */
const MAX_LOST = 3

/**
 * Decides about synced files that are no longer in the folder.
 * - Missing in fewer than two looks: wait. Programs delete and write again when they save.
 * - Few: the user deleted them; the delete goes to the other devices.
 * - More than `maxDeletes`, or more than `maxDeletePercent` of the synced files (both with what was deleted in the last
 *   ten minutes, so a mass delete that runs across several looks counts as one): nothing is deleted on the server
 *   until the owner confirms. Once held, later missing files are held with them.
 * The files stay tracked meanwhile: nothing is put back, nothing is deleted, everything else syncs.
 */
export const createDeletions = ({ config, tracker, readJson, writeJson, assertGone, converted = async () => [], now = () => Date.now() }) => {
  const stored = readJson(FILE) ?? {}
  const state = {
    held: new Map(Object.entries(stored.held ?? {})),
    confirmed: new Set(stored.confirmed ?? []),
    restoring: new Set(stored.restoring ?? []),
    /** Deletes let through without a question: path -> when. Written down before the first request leaves. */
    recent: new Map(Object.entries(stored.recent ?? {}).filter(([, at]) => Number.isFinite(at))),
  }
  let waiting = 0
  let saved = JSON.stringify(stored)
  const save = () => {
    const value = { held: Object.fromEntries(state.held), confirmed: [...state.confirmed], restoring: [...state.restoring], recent: Object.fromEntries(state.recent) }
    const text = JSON.stringify(value)
    if (text === saved) return
    writeJson(FILE, value)
    saved = text
  }
  const token = () => (state.held.size ? crypto.createHash('sha256').update([...state.held.keys()].sort().join('\n')).digest('hex').slice(0, 16) : null)
  /** Deletes of the last ten minutes, without the ones asked about now. Not what the importer replaced, nor old names of moved files. */
  const recent = (open) => {
    const at = now()
    for (const [relative, time] of state.recent) if (Math.abs(at - time) >= WINDOW_MS) state.recent.delete(relative)
    return [...state.recent.keys()].filter((relative) => !open.has(relative)).length
  }

  const prune = (isMissing) => {
    for (const list of [state.held, state.confirmed, state.restoring]) for (const relative of [...list.keys()]) if (!isMissing(relative)) list.delete(relative)
  }

  return {
    /** After a look: what is back in the folder, or no longer synced, needs no decision any more. */
    looked() {
      prune((relative) => tracker.isMissing(relative))
      if (!tracker.missingCount()) waiting = 0
    },
    /** The engine's `reviewMissing`. */
    async review(missing, trackedFiles) {
      const present = new Set(missing)
      prune((relative) => present.has(relative))
      const imported = new Set(await converted(missing))
      const open = []
      const remove = [...imported]
      const restore = []
      waiting = 0
      for (const relative of missing) {
        if (imported.has(relative)) continue
        const lost = tracker.lostTimes(relative)
        if (state.restoring.has(relative) || (lost && lost <= MAX_LOST)) restore.push(relative)
        // Nobody ever saw the file here, so nobody deleted it.
        else if (lost) { if (!state.held.has(relative)) state.held.set(relative, now()) }
        else if (!tracker.isGone(relative)) { waiting += 1; open.push(relative) }
        else if (state.confirmed.has(relative)) remove.push(relative)
        else open.push(relative)
      }
      const before = recent(new Set(open))
      const count = open.length + before
      const tooMany = count > config.maxDeletes || count * 100 > config.maxDeletePercent * (trackedFiles + before)
      if (open.length && (state.held.size || tooMany)) {
        // Those seen missing only once may still turn out to be moved: nothing happens to them, but they do not count as held.
        for (const relative of open) if (tracker.isGone(relative) && !state.held.has(relative)) state.held.set(relative, now())
      } else {
        for (const relative of open) {
          if (!tracker.isGone(relative)) continue
          // Counted from now on, whatever becomes of the request: a process that is killed right after it does not
          // start counting anew. One that failed is asked about again, and not counted twice.
          state.recent.set(relative, now())
          remove.push(relative)
        }
      }
      const really = []
      for (const relative of remove) if (await assertGone(relative)) really.push(relative)
      save()
      return { delete: really, restore }
    },
    save,
    /** `action`: 'delete' on all devices, or 'restore' from the account. Only for exactly the files the caller was told about. */
    confirm(expected, action) {
      if (!state.held.size) return { ok: false, reason: 'nothing-held' }
      if (expected !== token()) return { ok: false, reason: 'changed', count: state.held.size, token: token() }
      const count = state.held.size
      for (const relative of state.held.keys()) (action === 'restore' ? state.restoring : state.confirmed).add(relative)
      state.held.clear()
      save()
      return { ok: true, count }
    },
    summary: () => ({ held: state.held.size, heldSince: state.held.size ? new Date(Math.min(...state.held.values())).toISOString() : null, token: token(), waiting }),
    pending: () => waiting > 0 || state.confirmed.size > 0 || state.restoring.size > 0,
  }
}
