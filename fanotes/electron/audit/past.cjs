'use strict'

// Deleting by age, when the clock can be wrong. One look with a clock that is months ahead would find everything too old.
// So a file goes only when it was found old, or nearly so, a week before as well, and the clock was not set back in
// between. `past.json` in the folder of these files remembers since when: the name of the file and a time, nothing else.

const fs = require('node:fs')
const path = require('node:path')

const WEEK = 7 * 86_400_000
const FILE = 'past.json'
const TEMPORARY = 'past.json.tmp'
const MAX_BYTES = 1024 * 1024

const drop = (folder, name) => { try { fs.unlinkSync(path.join(folder, name)); return true } catch (error) { return error?.code === 'ENOENT' } }
const isFolder = (folder) => { try { return fs.lstatSync(folder).isDirectory() } catch { return false } }
const known = (folder) => {
  const file = path.join(folder, FILE)
  try {
    const info = fs.lstatSync(file)
    const value = info.isFile() && info.size <= MAX_BYTES ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

/** Which of these may be deleted for their age. `items`: `{ id, over }`, `over`: how long they are past their time, in ms. */
function longPast(folder, items, now) {
  if (!isFolder(folder)) return new Set()
  // Of a crash while it was written.
  drop(folder, TEMPORARY)
  const before = known(folder)
  const since = {}
  const gone = new Set()
  for (const { id, over } of items) {
    if (!(over > -WEEK)) continue
    const at = Object.hasOwn(before, id) && Number.isFinite(before[id]) && before[id] <= now ? before[id] : now
    if (over > 0 && now - at >= WEEK) gone.add(id)
    // Also of one that goes now: whoever has it open can keep it from going.
    since[id] = at
  }
  try {
    if (!Object.keys(since).length) forgetPast(folder)
    else if (JSON.stringify(since) !== JSON.stringify(before)) {
      fs.writeFileSync(path.join(folder, TEMPORARY), JSON.stringify(since), { mode: 0o600, flag: 'wx' })
      fs.renameSync(path.join(folder, TEMPORARY), path.join(folder, FILE))
    }
  } catch { /* The next look begins again. */ }
  return gone
}
/** For whoever deletes the files of the folder. False when it is still there. */
const forgetPast = (folder) => !isFolder(folder) || [FILE, TEMPORARY].map((name) => drop(folder, name)).every(Boolean)

module.exports = { forgetPast, longPast }
