// Test only, loaded into the app with NODE_OPTIONS=--require: the process dies the moment a file of a given name is about
// to take its place, as in a crash between two files. KILL_ON_WRITE names a file with `{ name, during }`; it dies only
// while that file is there and the folder `during` (the app's records of running work) holds a record.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const trigger = process.env.KILL_ON_WRITE
if (trigger && process.versions.electron && process.type !== 'renderer') {
  const rename = fsp.rename
  const due = (to) => {
    try {
      const { name, during } = JSON.parse(fs.readFileSync(trigger, 'utf8'))
      return path.basename(String(to)) === name && fs.readdirSync(during).some((file) => file.endsWith('.json'))
    } catch { return false }
  }
  const dies = (to) => { if (due(to)) { fs.rmSync(trigger); process.kill(process.pid, 'SIGKILL') } }
  fsp.rename = (from, to) => { dies(to); return rename(from, to) }
  // A file in the vault gets its name in a thread of its own (electron/replace-read-worker.cjs).
  if (!require('node:worker_threads').isMainThread) {
    const { renameSync } = fs
    fs.renameSync = (from, to) => { dies(to); renameSync(from, to) }
  }
}
