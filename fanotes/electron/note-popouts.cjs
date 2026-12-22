'use strict'

// Notes and PDFs in windows of their own.
//
// A pop-out never writes to a note. The note stays a tab of the main window (a hidden one while only the pop-out shows
// it), and the main window stays the only writer: autosave, conflict handling, the .fanote working copy, rename, trash,
// sync and the questions at quit all work as for any other tab. This file only carries messages: the note's current
// state from the main window to the pop-out, and what the user did there (a mark, a link, "back") to the main window.

const crypto = require('node:crypto')
const fs = require('node:fs')
const { fitIntoAreas, parseRemembered, placePopout, remember, MIN_WIDTH, MIN_HEIGHT } = require('./note-popout-bounds.cjs')

const MAX_WINDOWS = 24
const SAVE_DELAY_MS = 400
/** What a pop-out may ask of the main window. The ones in FRONT bring the main window to the front. */
const REQUESTS = new Set(['return', 'edit', 'link', 'open', 'mark-pdf', 'mark-text'])
const FRONT = new Set(['return', 'edit'])
const POPOUT_HASH = '#note-popout='

const CHANNELS = Object.freeze({
  // From the main window.
  open: 'fanotes:note-popout-open',
  publish: 'fanotes:note-popout-publish',
  focus: 'fanotes:note-popout-focus',
  tell: 'fanotes:note-popout-tell',
  dropPoint: 'fanotes:note-popout-drop-point',
  // To the main window.
  request: 'fanotes:note-popout-request',
  // From a pop-out.
  read: 'fanotes:note-popout-read',
  ask: 'fanotes:note-popout-ask',
  onTop: 'fanotes:note-popout-on-top',
  // To a pop-out.
  view: 'fanotes:note-popout-view',
  message: 'fanotes:note-popout-message',
})

const isId = (value) => typeof value === 'string' && /^[0-9a-f-]{8,64}$/iu.test(value)
const isNotePath = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096

/** The renderer rights of a pop-out: the main window's (checked by note-popouts.test.cjs). */
const popoutWebPreferences = (preload, devTools = false) => ({
  preload,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: false,
  backgroundThrottling: true,
  devTools,
})

/**
 * `deps`: BrowserWindow, screen, stateFile (positions), preload, devTools(), pageUrl(), mainWindow(), vaultPath(),
 * busyClosing() (the main window is saving for a quit), frameOptions(), background(), zoomFactor(),
 * canPlaceWindows (false on Wayland, where a client knows no screen positions), prepare(win) (zoom lock, navigation and
 * link rules), setTitle(win, title), writeFile(target, text), visibilityChanged().
 */
function createNotePopouts(deps) {
  /** id → { id, win, path, state, onTop, expected } */
  const open = new Map()
  let settings = null
  let remembered = null
  let displayWatch = false

  const places = () => {
    if (!remembered) {
      try { remembered = parseRemembered(JSON.parse(fs.readFileSync(deps.stateFile, 'utf8'))) } catch { remembered = {} }
    }
    return remembered
  }
  // The path itself is not written into the profile, only a key made from it.
  const placeKey = (notePath) => crypto.createHash('sha256').update(`${deps.vaultPath() ?? ''}\0${notePath}`).digest('hex').slice(0, 24)
  const workAreas = () => { try { return deps.screen.getAllDisplays().map((display) => display.workArea) } catch { return [] } }
  const alive = (win) => Boolean(win) && !win.isDestroyed()
  const send = (win, channel, ...args) => { if (alive(win) && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args) }
  const entryOf = (event) => [...open.values()].find((entry) => alive(entry.win) && entry.win.webContents === event.sender) ?? null

  const savePlace = (entry) => {
    const { win } = entry
    if (!alive(win) || !entry.path) return
    const bounds = win.isMaximized() || win.isFullScreen() || win.isMinimized() ? win.getNormalBounds() : win.getBounds()
    remembered = remember(places(), entry.key, { ...bounds, onTop: entry.onTop }, Date.now())
    try { deps.writeFile(deps.stateFile, JSON.stringify({ version: 1, items: remembered })) } catch { /* remembering is optional */ }
  }

  const watchDisplays = () => {
    if (displayWatch) return
    displayWatch = true
    // A monitor is unplugged while windows are open: none of them stays where nobody can see it.
    const pullBack = () => {
      const areas = workAreas()
      if (!areas.length || !deps.canPlaceWindows) return
      for (const { win } of open.values()) {
        if (!alive(win) || win.isMaximized() || win.isFullScreen() || win.isMinimized()) continue
        const bounds = win.getBounds()
        const fitted = fitIntoAreas(bounds, areas)
        if (['x', 'y', 'width', 'height'].some((key) => fitted[key] !== bounds[key])) win.setBounds(fitted)
      }
    }
    deps.screen.on('display-removed', pullBack)
    deps.screen.on('display-metrics-changed', pullBack)
  }

  const raise = (win) => {
    if (!alive(win)) return false
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return true
  }

  const view = (entry) => ({ id: entry.id, state: entry.state, settings, onTop: entry.onTop })

  /** Closes without telling the main window, which asked for it (or is gone). */
  const closeQuietly = (entry) => {
    entry.expected = true
    if (!alive(entry.win)) { open.delete(entry.id); return }
    savePlace(entry)
    entry.win.destroy()
  }

  /** Opens (or brings to the front) the window of a note. */
  const openNote = (request) => {
    const id = request?.id
    if (!isId(id) || !isNotePath(request.path)) throw new Error('Ungültiger Notizpfad.')
    const same = open.get(id) ?? [...open.values()].find((entry) => entry.path === request.path)
    if (same && alive(same.win)) {
      // The main window was reloaded and gave the note a new id: the window that is there goes on under it.
      if (same.id !== id) { open.delete(same.id); same.id = id; open.set(id, same) }
      if (!request.quiet) raise(same.win)
      return { id, existing: true }
    }
    if (open.size >= MAX_WINDOWS) throw new Error('Es sind schon zu viele Notizfenster offen. Schließe zuerst eines.')
    const key = placeKey(request.path)
    const saved = places()[key] ?? null
    const main = deps.mainWindow()
    const at = request.at && Number.isFinite(request.at.x) && Number.isFinite(request.at.y) ? request.at : null
    const bounds = placePopout({
      // A tab dropped somewhere opens there, in the size this note's window had.
      saved: saved && at ? null : saved,
      at,
      main: alive(main) ? main.getBounds() : null,
      areas: workAreas(),
      taken: [...open.values()].filter((entry) => alive(entry.win)).map((entry) => entry.win.getBounds()),
    })
    const size = saved && at ? fitIntoAreas({ ...bounds, width: saved.width, height: saved.height }, workAreas()) : bounds
    const win = new deps.BrowserWindow({
      ...size,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      backgroundColor: deps.background(),
      title: typeof request.title === 'string' && request.title ? request.title : 'FaNotes',
      ...deps.frameOptions(),
      webPreferences: popoutWebPreferences(deps.preload, Boolean(deps.devTools?.())),
    })
    const entry = { id, win, path: request.path, key, state: null, onTop: saved?.onTop === true, expected: false, crashes: 0 }
    open.set(id, entry)
    watchDisplays()
    win.setMenuBarVisibility(false)
    if (entry.onTop) win.setAlwaysOnTop(true)
    deps.prepare(win)
    // The page's own <title> is the app's name; this window is named after its note.
    win.on('page-title-updated', (event) => event.preventDefault())

    let timer = null
    const later = () => { clearTimeout(timer); timer = setTimeout(() => savePlace(entry), SAVE_DELAY_MS); timer.unref?.() }
    win.on('resize', later)
    win.on('move', later)
    // Back from the last session: shown behind the main window, which keeps the keyboard.
    const reveal = () => { if (alive(win) && !win.isVisible()) { if (request.quiet) win.showInactive(); else win.show() } }
    win.once('ready-to-show', reveal)
    win.webContents.once('dom-ready', reveal)
    win.webContents.on('did-fail-load', reveal)
    win.webContents.on('did-finish-load', () => {
      const factor = deps.zoomFactor()
      if (factor !== 1 && alive(win)) win.webContents.setZoomFactor(factor)
    })
    for (const name of ['show', 'hide', 'minimize', 'restore']) win.on(name, () => deps.visibilityChanged())
    win.webContents.on('render-process-gone', (_event, details) => {
      if (!alive(win) || details?.reason === 'clean-exit') return
      entry.crashes += 1
      // It holds nothing unsaved. Once more, then the note goes back to the main window.
      if (entry.crashes > 2) win.destroy()
      else win.webContents.reload()
    })
    win.on('close', () => { clearTimeout(timer); if (!entry.expected) savePlace(entry) })
    win.on('closed', () => {
      clearTimeout(timer)
      if (open.get(entry.id) === entry) open.delete(entry.id)
      deps.visibilityChanged()
      // While the app closes, the window goes with it: the note is to be there again at the next start.
      if (!entry.expected && !deps.busyClosing()) send(deps.mainWindow(), CHANNELS.request, { id: entry.id, type: 'closed' })
    })
    // The answer does not wait for the page: it asks for its note itself (read) once it runs.
    void win.loadURL(`${deps.pageUrl()}${POPOUT_HASH}${encodeURIComponent(id)}`).catch(() => {})
    return { id, existing: false }
  }

  /** The main window's list of popped-out notes (`ids`), what changed in them, and the settings when they changed. */
  const publish = (update) => {
    if (update?.settings && typeof update.settings === 'object') {
      settings = update.settings
      for (const entry of open.values()) send(entry.win, CHANNELS.view, { settings })
    }
    for (const state of Array.isArray(update?.states) ? update.states : []) {
      const entry = open.get(state?.id)
      if (!entry || !isNotePath(state.path)) continue
      if (state.path !== entry.path) {
        // Renamed or moved: the window's place goes with the note.
        entry.path = state.path
        entry.key = placeKey(state.path)
        savePlace(entry)
      }
      entry.state = state
      if (alive(entry.win) && typeof state.title === 'string') (deps.setTitle ?? ((win, title) => win.setTitle(title)))(entry.win, state.title)
      send(entry.win, CHANNELS.view, { state })
    }
    if (Array.isArray(update?.ids)) {
      const wanted = new Set(update.ids)
      for (const entry of [...open.values()]) if (!wanted.has(entry.id)) closeQuietly(entry)
    }
    return true
  }

  /** What the user did in a pop-out, for the main window. False: not taken (the app is closing). */
  const request = (event, payload) => {
    const entry = entryOf(event)
    const main = deps.mainWindow()
    if (!entry || !REQUESTS.has(payload?.type) || !alive(main)) return false
    // The main window is writing everything for the quit: a change that arrives now might miss it, so it is refused
    // (and never shown as made, because a pop-out shows only what the main window has).
    if (deps.busyClosing()) return false
    if (FRONT.has(payload.type)) raise(main)
    send(main, CHANNELS.request, { ...payload, id: entry.id })
    return true
  }

  return {
    /** `fromMain`: only the main window may open, publish, focus and close; only a pop-out may ask and pin. */
    register(handle) {
      const fromMain = (listener) => async (event, ...args) => {
        const main = deps.mainWindow()
        if (!alive(main) || event.sender !== main.webContents) throw new Error('Nicht vertrauenswürdiger IPC-Aufruf wurde blockiert.')
        return listener(...args)
      }
      handle(CHANNELS.open, fromMain(openNote))
      handle(CHANNELS.publish, fromMain(publish))
      handle(CHANNELS.focus, fromMain((id) => raise(id ? open.get(id)?.win : deps.mainWindow())))
      handle(CHANNELS.tell, fromMain((id, message) => { send(open.get(id)?.win, CHANNELS.message, message); return open.has(id) }))
      // The screen point where a dragged tab was let go, when that is outside the main window; null otherwise.
      handle(CHANNELS.dropPoint, fromMain(() => {
        if (!deps.canPlaceWindows) return null
        const point = deps.screen.getCursorScreenPoint()
        const box = deps.mainWindow().getBounds()
        const outside = point.x < box.x || point.y < box.y || point.x >= box.x + box.width || point.y >= box.y + box.height
        return outside ? { x: point.x, y: point.y } : null
      }))
      handle(CHANNELS.read, async (event) => { const entry = entryOf(event); return entry ? view(entry) : null })
      handle(CHANNELS.ask, async (event, payload) => request(event, payload))
      handle(CHANNELS.onTop, async (event, on) => {
        const entry = entryOf(event)
        if (!entry) return false
        entry.onTop = Boolean(on)
        entry.win.setAlwaysOnTop(entry.onTop)
        savePlace(entry)
        return entry.win.isAlwaysOnTop()
      })
    },
    /** The main window is gone. The pop-outs hold nothing unsaved, so they just go. */
    closeAll() { for (const entry of [...open.values()]) closeQuietly(entry) },
    anyVisible: () => [...open.values()].some(({ win }) => alive(win) && win.isVisible() && !win.isMinimized()),
    count: () => open.size,
  }
}

module.exports = { MAX_WINDOWS, POPOUT_HASH, createNotePopouts, popoutWebPreferences }
