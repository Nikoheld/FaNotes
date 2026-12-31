// Loaded into the Electron main process with `electron -r scripts/electron-test-stub.cjs` by the desktop
// flow checks only. It stands in for the native dialogs: the open/save dialogs answer with the paths in the
// JSON file named by FANOTES_TEST_DIALOGS ({ open: [paths], save: path }). Downloads started by the
// renderer are captured by playwright-core (page 'download' event), so nothing is stubbed for them.
// Ways to close that a renderer cannot trigger come as lines appended to `<FANOTES_TEST_DIALOGS>.commands`: `close` (the X of
// the main window), `quit` (app.quit, as Ctrl+Q, a menu or a tray does), `session-end` (the event Windows sends at logoff).
// More commands, with their values after tabs, stand next to `withWords` below.
// With FANOTES_TEST_UPDATER=<file> an update is always staged, and the install it would start is written to that file.
// With FANOTES_TEST_HOLD_NEW=<path> the first file that is about to get this name (by a link or a rename) is held:
// `<name>.held` in the folder of FANOTES_TEST_DIALOGS says so, and it goes on once `<name>.go` is there.
// With FANOTES_TEST_HOLD_FROM=<before|after><tab><path> the first time this file goes (renamed or deleted) is held, before or after
// it is done: `<name>.from.held` says so, and it goes on once `<name>.from.go` is there.
// A file `<FANOTES_TEST_DIALOGS>.hold-pack` with a folder in it holds the next save of a .fanote there: after the app read the
// archive, before it writes the new one. The file is then called `.held-pack`; the save goes on once that is removed.
// `.hold-compose` (any text) and `.held-compose` do the same for the next rewrite of a big .famd: read and composed, not written.
// `.hold-known` (a folder) and `.held-known` do it for a save that is through, or found nothing to write: the app has not yet
// noted which file it knows.
// `.hold-gone` and `.held-gone`: a rename, move or trash is through, but the window does not hear yet which files went.
// `.hold-move` and `.held-move`: the next rename, move or trash has been asked for and does not begin; with the text `refuse` it fails
// in the end. `.hold-write` and `.held-write` do the same for the next save of a note's text.
// `.hold-call` (the name of a call to the main process, as `story-write`; a space and a part of its path may follow) and
// `.held-call`: the next such call has been asked for and does not begin; with a second line `refuse` it fails in the end.
// `.hold-ink-save` (any text) and `.held-ink-save`: the next save of a board is through, but its answer waits.
// `.hold-sheet` and `.held-sheet` do the same for the import of a worksheet.
// `.hold-tree` (any text) and `.held-tree`: no list of the notes is read until that is gone.
// With FANOTES_TEST_BATTERY=<file> the computer runs on battery for as long as that file is there.
// With FANOTES_TEST_EXTERNAL=<file> web addresses are written to that file instead of opening a browser.
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, dialog, shell } = require('electron')

// The main process does not reach the live host either, unless FANOTES_TEST_LIVE_HOST=1 (launch(…, { liveHost: true })), and never GitHub's API.
require('./lib/no-live-host.cjs').blockLiveHost(process.env.FANOTES_TEST_LIVE_HOST === '1')

// With FANOTES_TEST_COUNT=<file> each call to the main process adds a line there once it is answered: its name, its path, how often it
// listed a folder of the vault and how often it opened a loose `.famd` to read it, `{ call, of, lists, inks }`.
if (process.env.FANOTES_TEST_COUNT) {
  const { ipcMain } = require('electron')
  const running = new (require('node:async_hooks').AsyncLocalStorage)()
  const { readdir, open } = fs.promises
  const inVault = (target) => !/[\\/]\.fanotes(?:[\\/]|$)/u.test(String(target))
  fs.promises.readdir = (target, ...rest) => { const now = running.getStore(); if (now && inVault(target)) now.lists += 1; return readdir(target, ...rest) }
  fs.promises.open = (target, flags, ...rest) => { const now = running.getStore(); if (now && inVault(target) && /\.famd$/iu.test(String(target)) && !(Number(flags) & (fs.constants.O_WRONLY | fs.constants.O_RDWR))) now.inks += 1; return open(target, flags, ...rest) }
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, (...args) => {
    const count = { call: channel.replace(/^fanotes:/u, ''), of: typeof args[1] === 'string' ? args[1] : args[1]?.notePath ?? '', lists: 0, inks: 0 }
    return running.run(count, async () => { try { return await listener(...args) } finally { fs.appendFileSync(process.env.FANOTES_TEST_COUNT, `${JSON.stringify(count)}\n`) } })
  })
}

// With FANOTES_TEST_INK_WRITES=1, `{ "read": ms }` in `ink-writes.json` (lib/slow-ink-writes.cjs) holds back each page of ink the
// window asked for: it is read at once and handed over that much later. `{ "boxes": ms }` does it for the note's text boxes,
// `{ "pictures": ms }` for its pictures and documents. `true` instead of ms: until the file no longer says so.
// `{ "companion": ms, "of": "<part of the path>" }` does it for what a note keeps beside its text, and only for that note.
// `"fail"` instead of ms: the read fails, until the file no longer says so.
if (process.env.FANOTES_TEST_INK_WRITES === '1') {
  const { ipcMain } = require('electron')
  const HELD = { 'fanotes:read-famd-ink': 'read', 'fanotes:merge-note-text-fields': 'boxes', 'fanotes:read-worksheet': 'pictures', 'fanotes:read-note-companion': 'companion' }
  const handle = ipcMain.handle.bind(ipcMain)
  // Which page was asked for, saved and written by an insertion, and when: `ink-calls.log` beside it.
  const TOLD = /^fanotes:(?:read-famd-ink|read-note-companion|save-drawing|note-insert-(?:apply|adjust|undo|redo))$/u
  const tell = (text) => fs.appendFileSync(path.join(process.env.XDG_CONFIG_HOME, 'ink-calls.log'), `${Date.now() % 1e7} ${text}\n`)
  const strokesIn = (json) => { try { return JSON.parse(json).strokes.length } catch { return '?' } }
  ipcMain.handle = (channel, listener) => handle(channel, !HELD[channel] && !TOLD.test(channel) ? listener : async (...args) => {
    const name = channel.slice(8)
    if (TOLD.test(channel)) tell(`> ${name}${name === 'save-drawing' ? ` ${strokesIn(args[1]?.drawingJson)} strokes on ${args[1]?.inkBase?.slice(0, 6)}` : ''}`)
    const page = await listener(...args)
    if (TOLD.test(channel)) tell(`< ${name} ${(page?.inkVersion ?? page?.ink?.inkVersion ?? '').slice(0, 6)}${page?.ok === false ? page.code : ''}`)
    const ordered = () => {
      try {
        const order = JSON.parse(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'ink-writes.json'), 'utf8'))
        return order.of && !String(args[1]).includes(order.of) ? 0 : order[HELD[channel]] ?? 0
      } catch { return 0 /* nothing ordered */ }
    }
    const wait = HELD[channel] ? ordered() : 0
    if (wait === 'fail') throw new Error('The test makes this read fail.')
    for (const end = Date.now() + 20_000; wait === true && ordered() === true && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 20) })
    if (wait && wait !== true) await new Promise((resolve) => { setTimeout(resolve, wait) })
    return page
  })
}

// With FANOTES_TEST_READ_DELAY=<file> a note's text is read at once and handed to the window as many milliseconds later as the
// file says (a busy computer): by then the window has saved again. `hold` keeps it until the file says something else,
// `hold <part of the path>` only the notes with that in their path. A read that fails says so as late.
if (process.env.FANOTES_TEST_READ_DELAY) {
  const { ipcMain } = require('electron')
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, channel !== 'fanotes:read-file' ? listener : async (...args) => {
    let failure = null
    const text = await Promise.resolve(listener(...args)).catch((error) => { failure = { error } })
    const says = () => { try { return fs.readFileSync(process.env.FANOTES_TEST_READ_DELAY, 'utf8') } catch { return '' } }
    let wait = Number(says()) || 0
    while (says() === 'hold' || (says().startsWith('hold ') && String(args[1]).includes(says().slice(5)))) { wait = 0; await new Promise((resolve) => { setTimeout(resolve, 50) }) }
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait) })
    if (failure) throw failure.error
    return text
  })
}

if (process.env.FANOTES_TEST_BATTERY) require('electron').powerMonitor.isOnBatteryPower = () => fs.existsSync(process.env.FANOTES_TEST_BATTERY)

if (process.env.FANOTES_TEST_EXTERNAL) {
  shell.openExternal = async (url) => { fs.appendFileSync(process.env.FANOTES_TEST_EXTERNAL, `${url}\n`) }
  // Files handed to another program or shown in the file manager: `open <path>` and `show <path>`.
  shell.openPath = async (target) => { fs.appendFileSync(process.env.FANOTES_TEST_EXTERNAL, `open ${target}\n`); return '' }
  shell.showItemInFolder = (target) => { fs.appendFileSync(process.env.FANOTES_TEST_EXTERNAL, `show ${target}\n`) }
}

// With FANOTES_TEST_TRASH=<file> the system trash can be made to fail: the file holds { "mode": "reject" | "half", "match": "<part of
// the path>" }. `reject` refuses and leaves the file (locked file, no trash on that drive); `vanish` renames `from` to `to` and refuses; `half` really moves the file and
// then reports an error anyway. `slow` refuses after four seconds; `blink` takes the file away for 150 ms (another program replacing
// it) and refuses.
if (process.env.FANOTES_TEST_TRASH) {
  const realTrash = shell.trashItem.bind(shell)
  shell.trashItem = async (target) => {
    let rule = null
    try { rule = JSON.parse(fs.readFileSync(process.env.FANOTES_TEST_TRASH, 'utf8')) } catch { /* no rule: the real trash */ }
    if (rule?.match && String(target).includes(rule.match)) {
      if (rule.mode === 'half') await realTrash(target)
      // `vanish`: the drive of a linked folder goes away at this moment (rename), and the trash fails.
      if (rule.mode === 'vanish') fs.renameSync(rule.from, rule.to)
      // `placeholder`: the same, but the mount point stays behind as an empty folder.
      if (rule.mode === 'placeholder') { fs.renameSync(rule.from, rule.to); fs.mkdirSync(rule.from) }
      // `kill-after`: the file goes to the trash and the process dies right after it (between the moves of two files).
      if (rule.mode === 'slow') await new Promise((resolve) => { setTimeout(resolve, 4000) })
      if (rule.mode === 'blink') { fs.renameSync(target, `${target}.swap`); setTimeout(() => fs.renameSync(`${target}.swap`, target), 150) }
      if (rule.mode === 'kill-after') { await realTrash(target); process.kill(process.pid, 'SIGKILL') }
      throw new Error(`Test: the trash refused ${path.basename(String(target))}`)
    }
    return realTrash(target)
  }
}

if (process.env.FANOTES_TEST_HOLD_NEW) {
  const held = process.env.FANOTES_TEST_HOLD_NEW
  const sign = path.join(path.dirname(process.env.FANOTES_TEST_DIALOGS), path.basename(held))
  let waited = false
  for (const name of ['link', 'rename']) {
    const original = fs.promises[name]
    fs.promises[name] = async (from, target) => {
      if (!waited && target === held) {
        waited = true
        fs.writeFileSync(`${sign}.held`, name)
        while (!fs.existsSync(`${sign}.go`)) await new Promise((resolve) => { setTimeout(resolve, 50) })
      }
      return original(from, target)
    }
  }
}

if (process.env.FANOTES_TEST_HOLD_FROM) {
  const [when, held] = process.env.FANOTES_TEST_HOLD_FROM.split('\t')
  const sign = path.join(path.dirname(process.env.FANOTES_TEST_DIALOGS), `${path.basename(held)}.from`)
  let waited = false
  const hold = async () => { fs.writeFileSync(`${sign}.held`, when); while (!fs.existsSync(`${sign}.go`)) await new Promise((resolve) => { setTimeout(resolve, 20) }) }
  for (const way of ['rename', 'unlink']) {
    const original = fs.promises[way]
    fs.promises[way] = async (from, ...rest) => {
      const mine = !waited && from === held
      if (mine) waited = true
      if (mine && when === 'before') await hold()
      const result = await original(from, ...rest)
      if (mine && when === 'after') await hold()
      return result
    }
  }
}

if (process.env.FANOTES_TEST_DIALOGS) {
  const wish = `${process.env.FANOTES_TEST_DIALOGS}.hold-pack`
  const held = `${process.env.FANOTES_TEST_DIALOGS}.held-pack`
  const open = fs.promises.open
  fs.promises.open = async (target, ...rest) => {
    if (typeof target === 'string' && /^\.fanotes-\d+\.[0-9a-f]+\.tmp$/u.test(path.basename(target)) && fs.existsSync(wish) && fs.readFileSync(wish, 'utf8') === path.dirname(target)) {
      fs.renameSync(wish, held)
      while (fs.existsSync(held)) await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
    return open(target, ...rest)
  }
  const { FanoteSessions } = require('../electron/fanote-sessions.cjs')
  // Let the window read an open note before the session checks the archive that took its place.
  const archiveChanged = FanoteSessions.prototype.archiveChanged
  FanoteSessions.prototype.archiveChanged = async function (...args) {
    while (fs.existsSync(`${process.env.FANOTES_TEST_DIALOGS}.hold-archive`)) await new Promise((resolve) => { setTimeout(resolve, 20) })
    return archiveChanged.apply(this, args)
  }
  const afterPack = FanoteSessions.prototype.afterPack
  FanoteSessions.prototype.afterPack = async function (session, ...rest) {
    const [knownWish, knownHeld] = ['hold', 'held'].map((word) => `${process.env.FANOTES_TEST_DIALOGS}.${word}-known`)
    if (fs.existsSync(knownWish) && fs.readFileSync(knownWish, 'utf8') === path.dirname(session.archivePath)) {
      fs.renameSync(knownWish, knownHeld)
      while (fs.existsSync(knownHeld)) await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
    return afterPack.call(this, session, ...rest)
  }
  // Before the main process loads it: it takes the function out of the module once.
  const pool = require('../electron/famdOpenPool.cjs')
  const holdCompose = (compose) => async (...args) => {
    const composed = await compose(...args)
    const [composeWish, composeHeld] = ['hold', 'held'].map((word) => `${process.env.FANOTES_TEST_DIALOGS}.${word}-compose`)
    if (fs.existsSync(composeWish)) {
      fs.renameSync(composeWish, composeHeld)
      while (fs.existsSync(composeHeld)) await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
    return composed
  }
  pool.composeFile = holdCompose(pool.composeFile)
  if (pool.composeInk) pool.composeInk = holdCompose(pool.composeInk)
}

const answers = () => {
  try { return JSON.parse(fs.readFileSync(process.env.FANOTES_TEST_DIALOGS, 'utf8')) } catch { return {} }
}
dialog.showOpenDialog = async () => {
  const open = answers().open
  return open?.length ? { canceled: false, filePaths: open } : { canceled: true, filePaths: [] }
}
dialog.showSaveDialog = async () => {
  const save = answers().save
  return save ? { canceled: false, filePath: save } : { canceled: true }
}
// Message boxes are only answered when the answers file has a `message` list (responses in order); every question
// asked is appended to `<FANOTES_TEST_DIALOGS>.messages`. Without the list the real dialog stays in place.
const showMessageBox = dialog.showMessageBox.bind(dialog)
dialog.showMessageBox = async (...args) => {
  const options = args.find((value) => value && typeof value === 'object' && 'message' in value) ?? {}
  const queue = answers().message
  if (!Array.isArray(queue) || !process.env.FANOTES_TEST_DIALOGS) return showMessageBox(...args)
  const log = `${process.env.FANOTES_TEST_DIALOGS}.messages`
  let asked = 0
  try { asked = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length } catch { /* first question */ }
  fs.appendFileSync(log, `${JSON.stringify({ title: options.title, message: options.message, detail: options.detail })}\n`)
  return { response: Number(queue[asked] ?? options.cancelId ?? 0), checkboxChecked: false }
}

if (process.env.FANOTES_TEST_DIALOGS) {
  const file = `${process.env.FANOTES_TEST_DIALOGS}.commands`
  const mainWindow = () => BrowserWindow.getAllWindows().find((win) => win.isVisible() && !/#(subject-book|note-popout)=/u.test(win.webContents.getURL()))
  const commands = {
    close: () => mainWindow()?.close(),
    quit: () => app.quit(),
    // The user comes back to the window (from a file manager): what a `focus` of the real window does in the main process.
    focus: () => mainWindow()?.emit('focus'),
    'session-end': () => { mainWindow()?.emit('query-session-end', { preventDefault() {} }); mainWindow()?.emit('session-end', {}) },
  }
  // `windows <n>` writes what every window is (place, title, on top) to `<FANOTES_TEST_DIALOGS>.windows-<n>`, `bounds <title>
  // <x> <y> <width> <height>` places the window with that title, `display` writes the X display of the app, and `cursor <x> <y>` is where the pointer is said to be.
  const withWords = {
    windows: ([number]) => fs.writeFileSync(`${process.env.FANOTES_TEST_DIALOGS}.windows-${number}`, JSON.stringify(BrowserWindow.getAllWindows().map((win) => ({
      url: win.webContents.getURL(), title: win.getTitle(), bounds: win.getBounds(), minimum: win.getMinimumSize(), onTop: win.isAlwaysOnTop(), visible: win.isVisible(), focused: win.isFocused(), pid: win.webContents.getOSProcessId(),
    })))),
    bounds: ([title, x, y, width, height]) => BrowserWindow.getAllWindows().find((win) => win.getTitle() === title)?.setBounds({ x: Number(x), y: Number(y), width: Number(width), height: Number(height) }),
    display: () => fs.writeFileSync(`${process.env.FANOTES_TEST_DIALOGS}.display`, JSON.stringify({ DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '' })),
    cursor: ([x, y]) => { require('electron').screen.getCursorScreenPoint = () => ({ x: Number(x), y: Number(y) }) },
  }
  // `ink-reader slow|hang|fail|` makes the handwriting model answer after 2 s, never, with an error, or as usual again.
  const { ipcMain } = require('electron')
  const register = ipcMain.handle.bind(ipcMain)
  let inkReader = ''
  // Every call and answer is noted in `<FANOTES_TEST_DIALOGS>.ink-reader`.
  const note = (what) => fs.appendFileSync(`${process.env.FANOTES_TEST_DIALOGS}.ink-reader`, `${Date.now()} ${what}\n`)
  const holdAnswer = (word) => (listener) => async (...args) => {
    const result = await listener(...args)
    const [saveWish, saveHeld] = ['hold', 'held'].map((step) => `${process.env.FANOTES_TEST_DIALOGS}.${step}-${word}`)
    if (fs.existsSync(saveWish)) {
      fs.renameSync(saveWish, saveHeld)
      while (fs.existsSync(saveHeld)) await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
    return result
  }
  /** Held before it begins. */
  const holdCall = (word) => (listener) => async (...args) => {
    const [wish, held] = ['hold', 'held'].map((step) => `${process.env.FANOTES_TEST_DIALOGS}.${step}-${word}`)
    if (fs.existsSync(wish)) {
      const refuse = fs.readFileSync(wish, 'utf8') === 'refuse'
      fs.renameSync(wish, held)
      while (fs.existsSync(held)) await new Promise((resolve) => { setTimeout(resolve, 20) })
      if (refuse) throw new Error('test: the move failed')
    }
    return listener(...args)
  }
  /** `.hold-call`: whichever call the file names. */
  const holdNamed = (channel, listener) => async (...args) => {
    const [wish, held] = ['hold', 'held'].map((step) => `${process.env.FANOTES_TEST_DIALOGS}.${step}-call`)
    let asked = ''
    try { asked = fs.readFileSync(wish, 'utf8') } catch { /* nothing is held */ }
    const [call, refuse] = asked.split('\n')
    const [name, ...part] = call.split(' ')
    if (name && channel === `fanotes:${name}` && String(args[1]).includes(part.join(' '))) {
      fs.renameSync(wish, held)
      while (fs.existsSync(held)) await new Promise((resolve) => { setTimeout(resolve, 20) })
      if (refuse) throw new Error('test: the call failed')
    }
    return listener(...args)
  }
  /** Every list of the notes from `.hold-tree` until `.held-tree` is gone: the app asks for it from several places. */
  const holdList = (listener) => async (...args) => {
    const [wish, held] = ['hold', 'held'].map((step) => `${process.env.FANOTES_TEST_DIALOGS}.${step}-tree`)
    if (fs.existsSync(wish)) fs.renameSync(wish, held)
    while (fs.existsSync(held)) await new Promise((resolve) => { setTimeout(resolve, 20) })
    return listener(...args)
  }
  /** One line in `<FANOTES_TEST_DIALOGS>.startups` each time a window begins its start: it asks for the kept list of the notes then. */
  const countStart = (listener) => (...args) => {
    fs.appendFileSync(`${process.env.FANOTES_TEST_DIALOGS}.startups`, `${Date.now()}\n`)
    return listener(...args)
  }
  const HELD_ANSWERS = {
    'fanotes:get-cached-tree': (listener) => countStart(holdList(listener)), 'fanotes:get-tree': holdList,
    ...Object.fromEntries(['rename-entry', 'move-entry', 'trash-entry'].map((channel) => [`fanotes:${channel}`, holdCall('move')])),
    'fanotes:write-file': holdCall('write'),
    'fanotes:save-drawing': holdAnswer('ink-save'), 'fanotes:files-gone-with': holdAnswer('gone'),
    'fanotes:import-worksheet': holdAnswer('sheet'),
  }
  ipcMain.handle = (channel, listener) => register(channel, HELD_ANSWERS[channel] ? HELD_ANSWERS[channel](listener) : channel !== 'fanotes:recognize-ink-line' ? holdNamed(channel, listener) : async (...args) => {
    note('called')
    if (inkReader === 'hang') return new Promise(() => {})
    if (inkReader === 'fail') throw new Error('test: the reader failed')
    if (inkReader === 'slow') await new Promise((resolve) => { setTimeout(resolve, 2_000) })
    try { return await listener(...args) } finally { note('answered') }
  })
  withWords['ink-reader'] = ([mode]) => { inkReader = mode ?? '' }
  let done = 0
  setInterval(() => {
    let lines = []
    try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch { return }
    for (; done < lines.length; done += 1) {
      const [word, ...rest] = lines[done].split('\t')
      if (withWords[word]) withWords[word](rest)
      else commands[word]?.()
    }
  }, 100).unref()
  // Commands of an earlier run of the same profile are over.
  fs.rmSync(file, { force: true })
}

if (process.env.FANOTES_TEST_UPDATER) {
  const updater = require(path.join(__dirname, '..', 'electron', 'updater.cjs'))
  const create = updater.createUpdateManager
  updater.createUpdateManager = (options) => {
    const manager = create(options)
    return {
      ...manager,
      getState: () => ({ ...manager.getState(), status: 'downloaded', latestVersion: '9999.0.0' }),
      prepareInstall: async (request) => { fs.appendFileSync(process.env.FANOTES_TEST_UPDATER, `${request.mode}\n`) },
    }
  }
}
