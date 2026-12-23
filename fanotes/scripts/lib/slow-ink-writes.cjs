// Test only, loaded into the app with NODE_OPTIONS=--require: while the app's configuration folder holds a file
// `ink-writes.json`, every write of a page of ink (a `.famd` or a record of the drawing library) waits `{ delay }` ms
// first, or fails with `{ fail: true }`. The text of a `.md` note is written as always. `{ read }`: a page the window asks for
// while a note is open comes that many ms later (it is read at once).
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

if (process.env.FANOTES_TEST_INK_WRITES === '1' && process.versions.electron && process.type !== 'renderer') {
  const rename = fsp.rename
  const order = () => {
    try { return JSON.parse(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'ink-writes.json'), 'utf8')) } catch { return null }
  }
  const { ipcMain } = require('electron')
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, channel !== 'fanotes:read-famd-ink' ? listener : async (...args) => {
    const page = await listener(...args)
    const wait = order()?.read
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait) })
    return page
  })
  fsp.rename = async (from, to) => {
    const now = /\.famd$|[\\/]assets[\\/][^\\/]+\.json$/u.test(String(to)) ? order() : null
    if (now?.fail) throw Object.assign(new Error('EIO: test'), { code: 'EIO' })
    if (now?.delay) await new Promise((resolve) => { setTimeout(resolve, now.delay) })
    return rename(from, to)
  }
}
