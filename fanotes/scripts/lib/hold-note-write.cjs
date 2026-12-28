// Test only, loaded into the app with NODE_OPTIONS=--require: holds one write of a note's file at a moment another program (or
// the sync) could choose. The folder FANOTES_TEST_HOLD_WRITE takes the orders:
//   arm.json  { "file": "X.famd", "at": "gap" }   the next write of that file waits after the app's last look at the file, right before it is replaced
//                                            (a file in the vault: before the thread that replaces it looks once more)
//             { "file": "X.famd", "at": "look" }  ... before that look: what is put there meanwhile has to be seen
//   held      written by the app once a write waits; `release` lets it go on (after 20 s it goes on by itself).
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const directory = process.env.FANOTES_TEST_HOLD_WRITE
if (directory && process.versions.electron && process.type !== 'renderer') {
  const { lstat, rename } = fsp
  const at = (name) => path.join(directory, name)
  const order = () => { try { return JSON.parse(fs.readFileSync(at('arm.json'), 'utf8')) } catch { return null } }
  const hold = async () => {
    fs.rmSync(at('arm.json'), { force: true })
    fs.writeFileSync(at('held'), '')
    for (const end = Date.now() + 20_000; !fs.existsSync(at('release')) && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
  /** Temporary files of this program that wait for their rename: with one there, a look at the note is the last one. */
  const waiting = (file) => fs.readdirSync(path.dirname(file)).some((name) => name.startsWith(`.fanotes-${process.pid}.`) && name.endsWith('.tmp') && fs.statSync(path.join(path.dirname(file), name)).size > 0)
  fsp.lstat = async (file, ...rest) => {
    const now = typeof file === 'string' ? order() : null
    if (now?.at === 'look' && path.basename(file) === now.file && waiting(file)) await hold()
    return lstat(file, ...rest)
  }
  fsp.rename = async (from, to) => {
    const now = order()
    if (now?.at === 'gap' && path.basename(String(to)) === now.file) await hold()
    return rename(from, to)
  }
  // The save of a file in the vault (electron/replace-read-worker.cjs, a thread of its own that may stand still).
  const { lstatSync } = fs
  const holdThread = () => {
    fs.rmSync(at('arm.json'), { force: true })
    fs.writeFileSync(at('held'), '')
    for (const end = Date.now() + 20_000; !fs.existsSync(at('release')) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
  }
  if (!require('node:worker_threads').isMainThread) {
    fs.lstatSync = (file, ...rest) => {
      const now = order()
      if (now?.at === 'gap' && path.basename(String(file)) === now.file) holdThread()
      return lstatSync(file, ...rest)
    }
  }
}
