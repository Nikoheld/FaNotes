// Looking at files of the stores, with the desktop's read-only access (readonly.cjs): opened for reading only, no
// link followed, no lock, nothing made, moved or repaired. A missing, locked or damaged file is a word, never an error.

import { say, readonly } from './frame.mjs'

const { rootOf, readText, readJson, entriesIn, statOf, openHandle, wordOf } = readonly

/** What can be said about a file or folder that was not read. */
export const STATES = ['ok', 'missing', 'not-allowed', 'damaged', 'too-large', 'unreadable', 'is-a-link', 'changing', 'in-use', 'disk-error', 'not-a-file', 'cannot-be-read']
say(...STATES)
const stateOf = (word) => (word === 'gone' ? 'missing' : STATES.includes(word) ? word : 'unreadable')

export const root = (folder) => rootOf(folder)

/** A place below `place`, or null for a name that cannot be one. */
export const below = (place, name) => { try { return place.at(name) } catch { return null } }

/** `{ state, entries }` of a folder. */
export const folder = (place) => {
  if (!place) return { state: 'missing', entries: [] }
  try { return { state: 'ok', entries: entriesIn(place) } } catch (error) { return { state: stateOf(wordOf(error)), entries: [] } }
}

const MAX_JSON = 128 * 1024 * 1024
/** `{ state, value }` of a JSON file. */
export const json = (place, max = MAX_JSON) => {
  if (!place) return { state: 'missing' }
  const found = readJson(place, max)
  if (found.missing) return { state: 'missing' }
  return found.error ? { state: stateOf(found.error) } : { state: 'ok', value: found.value }
}

export const info = (place) => (place ? statOf(place) : null)

export const text = (place, max) => {
  try { return { state: 'ok', value: readText(place, max) } } catch (error) { return { state: stateOf(wordOf(error)) } }
}

/**
 * The lines of a file that grows while it is read: as far as it was long when it was opened. A torn last line is the
 * reader's business (it does not parse). At most the last `max` bytes.
 */
export const appended = async (place, max = MAX_JSON) => {
  if (!place) return { state: 'missing', lines: [] }
  let open
  try { open = await openHandle(place) } catch (error) { return { state: stateOf(wordOf(error)), lines: [] } }
  const { handle, info: stat } = open
  try {
    const from = Math.max(0, stat.size - max)
    const bytes = Buffer.alloc(stat.size - from)
    let done = 0
    while (done < bytes.length) {
      const { bytesRead } = await handle.read(bytes, done, bytes.length - done, from + done)
      if (!bytesRead) break
      done += bytesRead
    }
    const lines = bytes.subarray(0, done).toString('utf8').split('\n').filter((line) => line.trim())
    return { state: 'ok', lines: from > 0 ? lines.slice(1) : lines, cut: from > 0 }
  } catch (error) {
    return { state: stateOf(wordOf(error)), lines: [] }
  } finally { await handle.close().catch(() => {}) }
}

export const parse = (line) => { try { return JSON.parse(line) } catch { return undefined } }

/**
 * Files, bytes and the times of the newest and oldest file below a folder. `each(size, mtimeMs, parts)` sees every file.
 * Links are counted and not followed. `once`: a file with several names (hard links) takes its bytes once.
 */
export const walk = (place, { each, limit = 400_000, once = false } = {}) => {
  const taken = new Set()
  const total = { state: 'ok', files: 0, folders: 0, bytes: 0, links: 0, newestMs: 0, oldestMs: 0, unreadableFolders: 0, complete: true }
  let left = limit
  const visit = (at, parts) => {
    const found = folder(at)
    if (found.state !== 'ok') {
      if (!parts.length) total.state = found.state
      else if (found.state !== 'missing') total.unreadableFolders += 1
      return
    }
    for (const entry of found.entries) {
      if ((left -= 1) < 0) { total.complete = false; return }
      if (entry.isSymbolicLink()) { total.links += 1; continue }
      const next = below(at, entry.name)
      if (!next) continue
      if (entry.isDirectory()) { total.folders += 1; if (parts.length < 8) visit(next, [...parts, entry.name]); else total.complete = false; continue }
      if (!entry.isFile()) continue
      const stat = info(next)
      if (!stat) continue
      total.files += 1
      const again = once && stat.nlink > 1 && taken.has(`${stat.dev}:${stat.ino}`)
      if (once && stat.nlink > 1) taken.add(`${stat.dev}:${stat.ino}`)
      if (!again) total.bytes += stat.size
      if (stat.mtimeMs > total.newestMs) total.newestMs = stat.mtimeMs
      if (!total.oldestMs || stat.mtimeMs < total.oldestMs) total.oldestMs = stat.mtimeMs
      each?.(stat.size, stat.mtimeMs, [...parts, entry.name])
    }
  }
  visit(place, [])
  return total
}
