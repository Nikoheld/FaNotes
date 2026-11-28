// Quality-of-life checks for the app shell: remembered window state, UI zoom steps,
// shortcut overview wiring and toast de-duplication.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const shell = require(path.join(root, 'electron', 'shell-state.cjs'))
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

// Zoom steps never leave the range and 'reset' always returns 100 %.
assert.equal(shell.nextZoomFactor(1, 'in'), 1.1)
assert.equal(shell.nextZoomFactor(1, 'out'), 0.9)
assert.equal(shell.nextZoomFactor(2, 'in'), 2)
assert.equal(shell.nextZoomFactor(0.8, 'out'), 0.8)
assert.equal(shell.nextZoomFactor(1.5, 'reset'), 1)
assert.equal(shell.nextZoomFactor(NaN, 'in'), 1.1)
assert.equal(shell.sanitizeZoomFactor(5), 1)
assert.equal(shell.sanitizeZoomFactor(undefined), 1)
assert.equal(shell.sanitizeZoomFactor(1.24), 1.25)

// Window state: sane sizes, stale positions dropped, maximized kept.
const one = [{ x: 0, y: 0, width: 1920, height: 1080 }]
const two = [...one, { x: 1920, y: 0, width: 1920, height: 1080 }]
assert.equal(shell.restoreWindowState(null, one), null)
assert.equal(shell.restoreWindowState({ width: 'a' }, one), null)
assert.deepEqual(shell.restoreWindowState({ x: 100, y: 50, width: 1200, height: 800, maximized: true }, one), { width: 1200, height: 800, maximized: true, x: 100, y: 50 })
assert.deepEqual(shell.restoreWindowState({ x: 2000, y: 10, width: 1200, height: 800 }, one), { width: 1200, height: 800, maximized: false }, 'second monitor gone: no position')
assert.equal(shell.restoreWindowState({ x: 2000, y: 10, width: 1200, height: 800 }, two).x, 2000)
assert.equal(shell.restoreWindowState({ width: 100, height: 100 }, one).width, shell.MIN_WIDTH)
assert.equal(shell.restoreWindowState({ width: 9000, height: 9000 }, one).width, 1920)

// Wiring: preload channel, IPC handler, renderer shortcut overview and de-duplicated toasts.
assert.match(read('electron/preload.cjs'), /uiZoom: 'fanotes:ui-zoom'/)
assert.match(read('electron/main.cjs'), /handle\(IPC\.uiZoom/)
assert.match(read('electron/main.cjs'), /trackWindowState\(mainWindow, savedWindow\)/)
const app = read('src/App.tsx')
assert.match(app, /event\.key === '\/'\) \{ event\.preventDefault\(\); setPaletteMode\('shortcuts'\)/)
assert.match(app, /item\.message === message && item\.kind === kind/)
assert.match(read('src/components/CommandPalette.tsx'), /'commands' \| 'notes' \| 'shortcuts'/)
console.log('qol shell: zoom steps, window state, shortcut overview and toast checks passed')
