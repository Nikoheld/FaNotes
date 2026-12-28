// Test only, loaded into the app with NODE_OPTIONS=--require: while the app's configuration folder holds a file
// `ink-writes.json`, every write of a page of ink (a `.famd` or a record of the drawing library) waits `{ delay }` ms
// first (`true`: until the file no longer says so, at most `most` ms, else 25 s; what it says then counts), or fails with `{ fail: true }` (`'once'`: only the next one).
// `{ after }`: the write is done at once and only its answer comes that many ms later. `{ archive: true }`: a `.fanote` counts as well.
// `{ gone: 'words' }`: only once a `.md` without these words was written since the order came: the ink of the step that takes them
// out, never that of a save the step itself waits for.
// Each write that fails is named in `ink-failed.log`. The text of a `.md` note is written as always. `{ read }`: a page the window asks for while a note is open comes that many ms later (electron-test-stub.cjs does that part, and `{ boxes }` for text boxes).
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

if (process.env.FANOTES_TEST_INK_WRITES === '1' && process.versions.electron && process.type !== 'renderer') {
  const rename = fsp.rename
  let texts = 0
  const order = (whole = false) => {
    const file = path.join(process.env.XDG_CONFIG_HOME, 'ink-writes.json')
    try { const now = JSON.parse(fs.readFileSync(file, 'utf8')); return !whole && now.gone && texts < fs.statSync(file).mtimeMs ? null : now } catch { return null }
  }
  fsp.rename = async (from, to) => {
    if (/\.md$/u.test(String(to))) {
      const now = order(true)
      const taken = Boolean(now?.gone) && !(await fsp.readFile(from, 'utf8')).includes(now.gone)
      await rename(from, to)
      if (taken) texts = Date.now()
      return
    }
    let now = /\.famd$|[\\/]assets[\\/][^\\/]+\.json$/u.test(String(to)) ? order() : null
    if (/\.fanote$/u.test(String(to)) && order()?.archive) now = order()
    const held = now?.delay === true
    for (const end = Date.now() + (now?.most ?? 25_000); now?.delay === true && order()?.delay === true && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 20) })
    if (held) now = order()
    if (now?.fail === 'once') fs.rmSync(path.join(process.env.XDG_CONFIG_HOME, 'ink-writes.json'), { force: true })
    if (now?.fail) fs.appendFileSync(path.join(process.env.XDG_CONFIG_HOME, 'ink-failed.log'), `${path.basename(String(to))}\n`)
    if (now?.fail) throw Object.assign(new Error('EIO: test'), { code: 'EIO' })
    if (now?.delay && now.delay !== true) await new Promise((resolve) => { setTimeout(resolve, now.delay) })
    if (now?.after) { await rename(from, to); return new Promise((resolve) => { setTimeout(resolve, now.after) }) }
    return rename(from, to)
  }
}
