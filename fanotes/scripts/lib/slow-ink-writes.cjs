// Test only, loaded into the app with NODE_OPTIONS=--require: while the app's configuration folder holds a file
// `ink-writes.json`, every write of a page of ink (a `.famd` or a record of the drawing library) waits `{ delay }` ms
// first (`true`: until the file no longer says so), or fails with `{ fail: true }`. The text of a `.md` note is written as always. `{ read }`: a page the window asks for
// while a note is open comes that many ms later (electron-test-stub.cjs does that part, and `{ boxes }` for text boxes).
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

if (process.env.FANOTES_TEST_INK_WRITES === '1' && process.versions.electron && process.type !== 'renderer') {
  const rename = fsp.rename
  const order = () => {
    try { return JSON.parse(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'ink-writes.json'), 'utf8')) } catch { return null }
  }
  fsp.rename = async (from, to) => {
    const now = /\.famd$|[\\/]assets[\\/][^\\/]+\.json$/u.test(String(to)) ? order() : null
    if (now?.fail) throw Object.assign(new Error('EIO: test'), { code: 'EIO' })
    for (const end = Date.now() + 25_000; now?.delay === true && order()?.delay === true && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 20) })
    if (now?.delay && now.delay !== true) await new Promise((resolve) => { setTimeout(resolve, now.delay) })
    return rename(from, to)
  }
}
