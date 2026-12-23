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
assert.match(app, /event\.key === '\/'(?: && !event\.defaultPrevented)?\) \{ event\.preventDefault\(\); setPaletteMode\('shortcuts'\)/)
assert.match(app, /item\.message === message && item\.kind === kind/)
assert.match(read('src/components/CommandPalette.tsx'), /'commands' \| 'notes' \| 'shortcuts'/)
console.log('qol shell: zoom steps, window state, shortcut overview and toast checks passed')

// Trash undo: snapshot, restore, never over an existing file, bad tokens rejected, purge of old snapshots.
{
  const undo = require(path.join(root, 'electron', 'trash-undo.cjs'))
  const os = await import('node:os')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qol-undo-'))
  const vault = path.join(tmp, 'vault')
  const base = path.join(tmp, 'undo')
  fs.mkdirSync(path.join(vault, 'Mathe', 'Sub'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'Mathe', 'a.md'), 'alpha')
  fs.writeFileSync(path.join(vault, 'Mathe', 'Sub', 'b.md'), 'beta')
  const locate = async (rel) => path.join(vault, rel)
  const token = await undo.snapshot(base, [{ relativePath: 'Mathe', absolutePath: path.join(vault, 'Mathe') }])
  assert.match(token, /^[0-9a-f]{32}$/u)
  fs.rmSync(path.join(vault, 'Mathe'), { recursive: true })
  assert.deepEqual(await undo.restore(base, token, locate), ['Mathe'])
  assert.equal(fs.readFileSync(path.join(vault, 'Mathe', 'Sub', 'b.md'), 'utf8'), 'beta')
  await assert.rejects(undo.restore(base, token, locate), /nicht mehr möglich/u, 'one use only')
  await assert.rejects(undo.restore(base, '../../etc', locate), /nicht mehr möglich/u, 'path-like token')
  const second = await undo.snapshot(base, [{ relativePath: 'Mathe/a.md', absolutePath: path.join(vault, 'Mathe', 'a.md') }])
  await assert.rejects(undo.restore(base, second, locate), /existiert bereits/u, 'never overwrites')
  const old = path.join(base, second)
  fs.mkdirSync(old, { recursive: true })
  const past = new Date(Date.now() - 2 * undo.KEEP_MS)
  fs.utimesSync(old, past, past)
  await undo.purgeOld(base)
  assert.ok(!fs.existsSync(old), 'old snapshot purged')
  assert.equal(await undo.snapshot(base, [{ relativePath: 'x', absolutePath: path.join(tmp, 'missing') }]), null, 'unreadable: no undo')
  fs.rmSync(tmp, { recursive: true, force: true })
  const appSource = read('src/App.tsx')
  assert.match(appSource, /'success', \{ label: 'Rückgängig', run \}\)/u, 'the trash toast offers Undo')
  assert.match(appSource, /await restoreTrashed\(item\.token\)/u)
  // FS4: undo puts the pins back; FS6: a multi-selection is one batch with one Undo
  assert.match(appSource, /updatePinnedNotes\(\(current\) => \[\.\.\.current, \.\.\.back\.filter/u)
  assert.match(appSource, /for \(const path of paths\) if \(change\.here\(\)\) await trashEntry\(path, \{ items, change \}\)\s*if \(items\.length[^\n]*showTrashUndo\(items\)/u)
  assert.match(read('src/components/FileTree.tsx'), /onTrashMany && paths\.length > 1\) await onTrashMany\(paths\)/u)
  // FS2: Ctrl+Z restores the newest trash outside editors and the ink canvas, while its Undo is live
  assert.match(appSource, /(?:key\.toLowerCase\(\)|letterKey) === 'z' && !event\.defaultPrevented && trashUndoRef\.current && !drawingOpenRef\.current/u)
  assert.match(appSource, /\.lw-drawing-board[^\n]*\)\) \{\s*event\.preventDefault\(\)\s*trashUndoRef\.current\.run\(\)/u)
  // FS1: Ctrl+/ is Shift+7 on a German layout
  assert.match(appSource, /mod && !event\.altKey && event\.key === '\/'(?: && !event\.defaultPrevented)?\) \{ event\.preventDefault\(\); setPaletteMode\('shortcuts'\)/u)
  // FS5 / FF3: files beyond the drop limit are reported and the vault session is checked per file
  assert.match(appSource, /failed\.push\(\.\.\.files\.slice\(50\)\.map\(\(file\) => file\.name\)\)\s*for \(const file of files\.slice\(0, 50\)\) \{\s*[^\n]*\n\s*if \(session !== vaultSessionGenerationRef\.current\) return/u)
  // FE2: the scroll listener is removed from the element it was added to
  const findBar = read('src/lib/editorFindBar.ts')
  assert.match(findBar, /scrollTarget = scrollHost \?\? window\s*scrollTarget\.addEventListener\('scroll'/u)
  assert.match(findBar, /scrollTarget\?\.removeEventListener\('scroll', onScroll\)/u)
  assert.match(appSource, /syncState\.status === 'offline' \|\| syncState\.status === 'error'\) void syncEngine\.syncNow/u)
  console.log('qol shell: trash undo and sync retry checks passed')
}
