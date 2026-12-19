'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { fitIntoAreas, parseRemembered, placePopout, remember, MAX_REMEMBERED, MIN_WIDTH } = require('./note-popout-bounds.cjs')
const { createNotePopouts, popoutWebPreferences, MAX_WINDOWS } = require('./note-popouts.cjs')

const SCREEN = { x: 0, y: 0, width: 1920, height: 1040 }
const SECOND = { x: 1920, y: 0, width: 1280, height: 1000 }
const inside = (rect, areas) => areas.some((area) => rect.x >= area.x && rect.y >= area.y && rect.x + rect.width <= area.x + area.width && rect.y + rect.height <= area.y + area.height)

test('a saved place on a monitor that is gone moves fully into what is left', () => {
  const saved = { x: 2100, y: 200, width: 700, height: 600 }
  assert.deepEqual(placePopout({ saved, areas: [SCREEN, SECOND] }), saved)
  const moved = placePopout({ saved, areas: [SCREEN] })
  assert.ok(inside(moved, [SCREEN]))
  assert.deepEqual([moved.width, moved.height], [700, 600])
  for (const far of [{ x: -9000, y: 50 }, { x: 50, y: 90_000 }, { x: 1900, y: 1030 }, { x: -600, y: -500 }]) {
    assert.ok(inside(placePopout({ saved: { ...saved, ...far }, areas: [SCREEN] }), [SCREEN]), JSON.stringify(far))
  }
})

test('a window larger than the screen is cut to it, also on a screen narrower than the smallest window', () => {
  assert.deepEqual(fitIntoAreas({ x: 10, y: 10, width: 5000, height: 4000 }, [SCREEN]), SCREEN)
  const tiny = { x: 0, y: 0, width: 300, height: 200 }
  assert.ok(inside(fitIntoAreas({ x: 10, y: 10, width: 400, height: 400 }, [tiny]), [tiny]))
  assert.equal(fitIntoAreas({ x: 10, y: 10, width: 100, height: 400 }, [SCREEN]).width, MIN_WIDTH)
})

test('a new window opens beside the main one, or where the tab was dropped, and never exactly on another', () => {
  const main = { x: 0, y: 0, width: 1100, height: 1000 }
  const first = placePopout({ main, areas: [SCREEN] })
  assert.ok(first.x >= 1100 && inside(first, [SCREEN]))
  const dropped = placePopout({ at: { x: 2500, y: 300 }, main, areas: [SCREEN, SECOND] })
  assert.ok(inside(dropped, [SECOND]) && dropped.x < 2500 && dropped.x + dropped.width > 2500)
  const taken = [first]
  for (let count = 0; count < 4; count += 1) {
    const next = placePopout({ main, areas: [SCREEN], taken })
    assert.ok(inside(next, [SCREEN]) && taken.every((other) => other.x !== next.x || other.y !== next.y))
    taken.push(next)
  }
})

test('the list of places survives damage and stays small', () => {
  for (const raw of [null, 5, 'x', {}, { items: [] }, { items: { short: SCREEN } }, { items: { ['a'.repeat(24)]: { x: 'a', y: 0, width: 1, height: 1 } } }]) assert.deepEqual(parseRemembered(raw), {})
  let items = {}
  for (let count = 0; count < MAX_REMEMBERED + 20; count += 1) items = remember(items, count.toString(16).padStart(24, '0'), SCREEN, count)
  assert.equal(Object.keys(items).length, MAX_REMEMBERED)
  assert.ok(!items['0'.padStart(24, '0')] && items[(MAX_REMEMBERED + 19).toString(16).padStart(24, '0')])
  assert.deepEqual(parseRemembered({ items }), items)
})

test('a pop-out has the same renderer rights as the main window', () => {
  const source = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  const created = source.slice(source.indexOf('mainWindow = new BrowserWindow('))
  const block = created.slice(created.indexOf('webPreferences: {'), created.indexOf('}', created.indexOf('webPreferences: {')))
  const preferences = popoutWebPreferences('preload.cjs')
  for (const key of ['contextIsolation', 'nodeIntegration', 'sandbox', 'webSecurity', 'allowRunningInsecureContent']) {
    assert.match(block, new RegExp(`${key}: ${preferences[key]}`, 'u'), key)
  }
  assert.equal(preferences.devTools, false)
})

/** The manager with fake windows; `call(name, sender, ...args)` is one IPC call. */
function harness({ places, closing = () => false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-popouts-'))
  const stateFile = path.join(dir, 'note-windows.json')
  if (places) fs.writeFileSync(stateFile, JSON.stringify(places))
  const areas = [SCREEN, SECOND]
  const windows = []
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width, height: options.height }
      this.webContents = Object.assign(new EventEmitter(), { sent: [], send: (...args) => this.webContents.sent.push(args), isDestroyed: () => this.gone, setZoomFactor() {}, reload() {} })
      Object.assign(this, { gone: false, visible: false, focused: 0, title: options.title, top: false })
      windows.push(this)
    }
    isDestroyed() { return this.gone }
    isMinimized() { return false }
    isMaximized() { return false }
    isFullScreen() { return false }
    isVisible() { return this.visible }
    show() { this.visible = true }
    showInactive() { this.visible = true }
    focus() { this.focused += 1 }
    getBounds() { return { ...this.bounds } }
    setBounds(bounds) { this.bounds = { ...bounds } }
    setMenuBarVisibility() {}
    setAlwaysOnTop(on) { this.top = on }
    isAlwaysOnTop() { return this.top }
    setTitle(title) { this.title = title }
    loadURL(url) { this.url = url; return Promise.resolve() }
    close() { this.emit('close'); this.destroy() }
    destroy() { if (!this.gone) { this.gone = true; this.emit('closed') } }
  }
  const main = new FakeWindow({ x: 0, y: 0, width: 1100, height: 900 })
  windows.length = 0
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => areas.map((workArea) => ({ workArea })), getCursorScreenPoint: () => screen.cursor, cursor: { x: 50, y: 50 } })
  const popouts = createNotePopouts({
    BrowserWindow: FakeWindow, screen, stateFile, preload: 'preload.cjs', pageUrl: () => 'file:///app/index.html', mainWindow: () => main, vaultPath: () => '/vault',
    busyClosing: closing, frameOptions: () => ({}), background: () => '#fff', zoomFactor: () => 1, canPlaceWindows: true, prepare() {}, visibilityChanged() {},
    writeFile: (file, text) => fs.writeFileSync(file, text),
  })
  const handlers = new Map()
  popouts.register((channel, listener) => handlers.set(channel.replace('fanotes:note-popout-', ''), listener))
  const call = (name, sender, ...args) => handlers.get(name)({ sender: sender.webContents }, ...args)
  return { areas, call, main, popouts, screen, stateFile, windows, dispose: () => fs.rmSync(dir, { recursive: true, force: true }) }
}
const ID = (n) => `00000000-0000-4000-8000-00000000000${n}`
const state = (n, notePath, content = 'text') => ({ id: ID(n), path: notePath, title: notePath, content, seq: 1 })

test('the same note twice brings its window to the front, also after the main window was reloaded', async () => {
  const app = harness()
  assert.deepEqual(await app.call('open', app.main, { id: ID(1), path: 'a.md', title: 'a' }), { id: ID(1), existing: false })
  assert.deepEqual(await app.call('open', app.main, { id: ID(2), path: 'a.md', title: 'a' }), { id: ID(2), existing: true })
  assert.equal(app.windows.length, 1)
  assert.equal(app.windows[0].focused, 1)
  await app.call('publish', app.main, { ids: [ID(2)], states: [state(2, 'a.md', 'new')] })
  assert.equal((await app.call('read', app.windows[0])).state.content, 'new')
  app.dispose()
})

test('only the main window opens and publishes; only a pop-out reads, asks and pins', async () => {
  const app = harness()
  await app.call('open', app.main, { id: ID(1), path: 'a.md', title: 'a' })
  const [popout] = app.windows
  for (const name of ['open', 'publish', 'focus', 'tell', 'drop-point']) await assert.rejects(app.call(name, popout, { id: ID(3), path: 'b.md' }), /blockiert/u, name)
  assert.equal(await app.call('read', app.main), null)
  assert.equal(await app.call('ask', app.main, { type: 'return' }), false)
  assert.equal(await app.call('on-top', app.main, true), false)
  assert.equal(await app.call('ask', popout, { type: 'delete-everything' }), false)
  assert.equal(await app.call('ask', popout, { type: 'mark-text', id: ID(9), changes: [], seq: 1 }), true)
  // The id is the window's own, whatever it claims.
  assert.deepEqual(app.main.webContents.sent.at(-1), ['fanotes:note-popout-request', { type: 'mark-text', id: ID(1), changes: [], seq: 1 }])
  app.dispose()
})

test('nothing is taken from a pop-out while the app writes everything for a quit', async () => {
  let closing = false
  const app = harness({ closing: () => closing })
  await app.call('open', app.main, { id: ID(1), path: 'a.md', title: 'a' })
  closing = true
  assert.equal(await app.call('ask', app.windows[0], { type: 'mark-text', changes: [], seq: 1 }), false)
  app.windows[0].close()
  assert.equal(app.main.webContents.sent.length, 0)
  app.dispose()
})

test('a window whose note is gone closes silently; one the user closes is reported', async () => {
  const app = harness()
  await app.call('open', app.main, { id: ID(1), path: 'a.md', title: 'a' })
  await app.call('open', app.main, { id: ID(2), path: 'b.md', title: 'b' })
  await app.call('publish', app.main, { ids: [ID(2)], states: [] })
  assert.deepEqual(app.windows.map((win) => win.gone), [true, false])
  assert.equal(app.main.webContents.sent.length, 0)
  app.windows[1].close()
  assert.deepEqual(app.main.webContents.sent, [['fanotes:note-popout-request', { id: ID(2), type: 'closed' }]])
  assert.equal(app.popouts.count(), 0)
  app.dispose()
})

test('size, place and "on top" are remembered per note, follow a rename, and the file names no note', async () => {
  const app = harness()
  await app.call('open', app.main, { id: ID(1), path: 'geheim.md', title: 'a' })
  const [first] = app.windows
  first.setBounds({ x: 300, y: 200, width: 500, height: 480 })
  assert.equal(await app.call('on-top', first, true), true)
  await app.call('publish', app.main, { ids: [ID(1)], states: [state(1, 'neu.md')] })
  first.close()
  assert.ok(!fs.readFileSync(app.stateFile, 'utf8').includes('geheim'))
  await app.call('open', app.main, { id: ID(2), path: 'neu.md', title: 'a' })
  assert.deepEqual(app.windows[1].getBounds(), { x: 300, y: 200, width: 500, height: 480 })
  assert.equal(app.windows[1].top, true)
  app.dispose()
})

test('an unplugged monitor brings its windows back to the one that is left', async () => {
  const app = harness()
  await app.call('open', app.main, { id: ID(1), path: 'a.md', title: 'a' })
  app.windows[0].setBounds({ x: 2400, y: 300, width: 600, height: 600 })
  app.areas.splice(1, 1)
  app.screen.emit('display-removed')
  assert.ok(inside(app.windows[0].getBounds(), [SCREEN]))
  app.dispose()
})

test('a dropped tab counts only outside the main window, and the number of windows has an end', async () => {
  const app = harness()
  assert.equal(await app.call('drop-point', app.main), null)
  app.screen.cursor = { x: 1500, y: 400 }
  assert.deepEqual(await app.call('drop-point', app.main), { x: 1500, y: 400 })
  for (let count = 0; count < MAX_WINDOWS; count += 1) await app.call('open', app.main, { id: `${ID(1)}${count}`, path: `${count}.md`, title: 'x' })
  await assert.rejects(app.call('open', app.main, { id: ID(5), path: 'one-more.md', title: 'x' }), /zu viele/u)
  app.popouts.closeAll()
  assert.equal(app.popouts.count(), 0)
  assert.equal(app.main.webContents.sent.length, 0)
  app.dispose()
})
