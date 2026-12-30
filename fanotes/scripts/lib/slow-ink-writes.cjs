// Test only, loaded into the app with NODE_OPTIONS=--require: while the app's configuration folder holds a file
// `ink-writes.json`, every write of a page of ink (a `.famd` or a record of the drawing library) waits `{ delay }` ms
// first (`true`: until the file no longer says so, at most `most` ms, else 25 s; what it says then counts), or fails with `{ fail: true }` (`'once'`: only the next one; `{ code: 'ENOSPC' }`: with that error). `{ profile: 'full' }`: the recovery of unsaved work cannot be written either.
// `{ after }`: the write is done at once and only its answer comes that many ms later. `{ archive: true }`: a `.fanote` counts as well.
// `{ gone: 'words' }`: only once a `.md` without these words was written since the order came: the ink of the step that takes them
// out, never that of a save the step itself waits for.
// Each write that fails is named in `ink-failed.log`, each one that waits in `ink-held.log`: a check that orders one looks there whether it came. The text of a `.md` note is written as always. `{ read }`: a page the window asks for while a note is open comes that many ms later (electron-test-stub.cjs does that part, and `{ boxes }` for text boxes).
// `{ only: 'record' }`: only the record of the drawing library, which a save writes before it asks for the lock of the note.
// `{ names: 'fail' }`: what tells a note from others cannot be read.
// A file in the vault gets its name in a thread of its own (electron/replace-read-worker.cjs), every other one in the main thread:
// both are held here, and what they have to know of each other is in files.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { isMainThread } = require('node:worker_threads')

if (process.env.FANOTES_TEST_INK_WRITES === '1' && process.versions.electron && process.type !== 'renderer') {
  const at = (name) => path.join(process.env.XDG_CONFIG_HOME, name)
  /** When a `.md` without the words of `gone` was written last. */
  const texts = () => { try { return Number(fs.readFileSync(at('ink-texts.log'), 'utf8')) } catch { return 0 } }
  const order = (whole = false) => {
    try { const now = JSON.parse(fs.readFileSync(at('ink-writes.json'), 'utf8')); return !whole && now.gone && texts() < fs.statSync(at('ink-writes.json')).mtimeMs ? null : now } catch { return null }
  }
  /** One write of `from` to `to`: gives the ms to wait before it goes on, throws when it has to fail, and does it at the end. */
  const steps = function* (from, to) {
    if (/\.md$/u.test(to)) {
      const now = order(true)
      const taken = Boolean(now?.gone) && !fs.readFileSync(from, 'utf8').includes(now.gone)
      yield 'rename'
      if (taken) fs.writeFileSync(at('ink-texts.log'), String(Date.now()))
      return
    }
    let now = /\.famd$|[\\/]assets[\\/][^\\/]+\.json$/u.test(to) ? order() : null
    if (/\.fanote$/u.test(to) && order()?.archive) now = order()
    if (now?.only === 'record' && !/\.json$/u.test(to)) now = null
    const held = now?.delay === true
    if (now?.delay || now?.after) fs.appendFileSync(at('ink-held.log'), `${path.basename(to)}\n`)
    for (const end = Date.now() + (now?.most ?? 25_000); now?.delay === true && order()?.delay === true && Date.now() < end;) yield 20
    if (held) now = order()
    if (now?.fail === 'once') fs.rmSync(at('ink-writes.json'), { force: true })
    if (now?.fail) {
      fs.appendFileSync(at('ink-failed.log'), `${path.basename(to)}\n`)
      const code = now.code ?? 'EIO'
      throw Object.assign(new Error(`${code}: test`), { code })
    }
    if (now?.delay && now.delay !== true) yield now.delay
    yield 'rename'
    if (now?.after) yield now.after
  }
  if (isMainThread) {
    const identity = require('../../electron/ink-identity.cjs')
    const { proseFacts } = identity
    identity.proseFacts = (source) => { if (order(true)?.names === 'fail') throw Object.assign(new Error('EIO: test'), { code: 'EIO' }); return proseFacts(source) }
    const { openSync } = fs
    fs.openSync = (file, ...rest) => {
      if (rest[0] === 'wx' && String(file).includes(`${path.sep}unsaved${path.sep}`) && order(true)?.profile === 'full') throw Object.assign(new Error('ENOSPC: test'), { code: 'ENOSPC' })
      return openSync(file, ...rest)
    }
    const { rename } = fsp
    fsp.rename = async (from, to) => {
      for (const step of steps(String(from), String(to))) await (step === 'rename' ? rename(from, to) : new Promise((resolve) => { setTimeout(resolve, step) }))
    }
  } else {
    const { renameSync } = fs
    const clock = new Int32Array(new SharedArrayBuffer(4))
    fs.renameSync = (from, to) => { for (const step of steps(String(from), String(to))) if (step === 'rename') renameSync(from, to); else Atomics.wait(clock, 0, 0, step) }
  }
}
