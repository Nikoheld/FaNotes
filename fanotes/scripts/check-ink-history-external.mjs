// The history of an open handwritten note while another device changes it: strokes that arrive while the pen is down wait
// for the lift and are then taken in place; undo and redo only ever touch my own strokes (the arrived ones stay, never
// come back, never doubled); the board after all that equals a fresh load of the file point by point; a stroke removed
// or recolored by the other device loads the page again and ends equal to the file. A program outside the app that replaces
// the file at the very moment the app writes it is not overwritten: its version stays, mine is kept in a conflict copy. A
// stroke that arrives while the app saves the page statistics is not written away with the older page.
// The other device is injected below the sync layer: the file is written into the vault (what sync does on arrival).
//   INK_HISTORY_POINTS=20000  size of the note   INK_HISTORY_HOLD=4000  ms the pen stays down while the change arrives
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : ''
if (skip) { console.log(`ink history external: skipped (${skip})`); process.exit(77) }

const POINTS = Number(process.env.INK_HISTORY_POINTS || 20_000)
const HOLD = Number(process.env.INK_HISTORY_HOLD || 4000)
const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-11-01T08:00:00.000Z'
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const GENERATOR = { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_FANOTE_MIGRATION = '1'
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')

// ── Synthetic notes ─────────────────────────────────────────────────────────
let strokeSeed = 1
const POINTS_PER_STROKE = 60
const makeStroke = (tag) => {
  const seed = strokeSeed++
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.02 + random(2) * 0.95
  return { id: `${tag}-${seed}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: POINTS_PER_STROKE }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }
}
const strokes = (count, tag) => Array.from({ length: count }, () => makeStroke(tag))
/** The preview counts as current (its source is the content hash), so the app does not render it again: like a vault that has been used. */
const packed = async (kind, title, entries, at = new Date().toISOString()) => {
  const listed = Object.fromEntries(Object.entries(entries).map(([name, bytes]) => [name, { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength }]))
  const source = await store.core.fanoteContentHash(listed)
  return new Uint8Array((await store.core.writeFanote({ kind, title, created: AT, modified: at, generator: GENERATOR, entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source } })).bytes)
}
const enc = (text) => new TextEncoder().encode(text)
const inkFamd = (note, at) => enc(famd.serializeFamd(note.text, { schema: 'fanotes-famd-v1', updatedAt: at, ink: { schemaVersion: 1, title: note.title, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: at, strokes: note.strokes }, worksheets: [], paperStyle: 'lines' }, 'v2'))

const bytesOf = (item, at = new Date().toISOString()) => (item.markdown
  ? packed('markdown', item.model.title, { 'note.md': enc(item.model.text) }, at)
  : packed('famd', item.model.title, { 'note.famd': inkFamd(item.model, at) }, at))
const NOTE = 'Handschrift/Heft gross.fanote'
const OTHER = 'Handschrift/Andere Notiz.fanote'
const problems = []
const check = (label, pass, detail = '') => { console.log(`${pass ? 'PASS' : 'FAIL'}: ${label}${detail ? ` (${detail})` : ''}`); if (!pass) problems.push(`${label} ${detail}`) }

// The pen's tidying of a stroke is an undo step of its own; on a busy machine a gap between two moves counted as holding still.
const profile = createProfile('ink-history-', { experimentalFanoteFormat: true, shapeSnapSensitivity: 0 })
const onDisk = (file) => path.join(profile.vault, file)
const model = { title: 'Heft', text: '# Heft\n\nZeile eins', strokes: strokes(Math.round(POINTS / POINTS_PER_STROKE), 'basis') }
/** The other device writes the file: whole archive into a temporary name, then renamed over (what the sync layer does). */
let reportToApp = async () => undefined
const noteWith = async (next) => {
  // The page as it is on disk, only its strokes replaced: what a device that took the page and added to it writes.
  const { archive } = await store.readFanoteFile(onDisk(NOTE))
  const parsed = famd.parseFamd(Buffer.from(await archive.read('note.famd')).toString('utf8'))
  const source = famd.serializeFamd(parsed.markdown, { ...parsed.payload, updatedAt: new Date().toISOString(), ink: { ...parsed.payload.ink, strokes: next } }, 'v2')
  return packed('famd', model.title, { 'note.famd': enc(source) })
}
const writeNote = async (next, report = true) => {
  const target = onDisk(NOTE)
  fs.writeFileSync(`${target}.part`, await noteWith(next))
  fs.renameSync(`${target}.part`, target)
  // The app's file watcher refreshes what it keeps of the file (the sync layer writes through the app, which does it itself).
  // While a save is held it cannot: then this waits its time and goes on.
  await until(openCopyIsCurrent, 'the app took the written file', 2500, 50).catch(() => undefined)
  if (report) await reportToApp()
}
/**
 * The other program puts its file in place while the app is saving the note: after the app read the archive, before it puts
 * its own there. The save is held at that moment (electron-test-stub.cjs), so it is met every time. `moment` 'known': after the
 * save is through or found nothing to write, before the app notes which file it knows. `start` gives the app something to save:
 * the hold is set before it, a save follows within seconds and would be through before the file is made on a slow machine.
 */
const writeNoteDuringSave = async (next, start, moment = 'pack') => {
  const target = onDisk(NOTE)
  fs.writeFileSync(`${target}.part`, await noteWith(next))
  fs.writeFileSync(`${profile.dialogs}.hold-${moment}.new`, path.dirname(target))
  fs.renameSync(`${profile.dialogs}.hold-${moment}.new`, `${profile.dialogs}.hold-${moment}`)
  await start()
  await until(() => fs.existsSync(`${profile.dialogs}.held-${moment}`), 'the app saves the note', 60_000, 50)
  fs.renameSync(`${target}.part`, target)
  fs.rmSync(`${profile.dialogs}.held-${moment}`)
}
/** Whether the app's open copy holds the archive that is there now: its record says so. The log does not when the copy only had other statistics. */
const openCopyIsCurrent = () => {
  const work = path.join(profile.userData, 'fanote-work')
  const now = createHash('sha256').update(fs.readFileSync(onDisk(NOTE))).digest('hex')
  return vaultFiles(work, { hidden: true }).filter((name) => path.basename(name) === 'session.json').some((name) => {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(work, name), 'utf8'))
      return record.archivePath === onDisk(NOTE) && record.archiveSha256 === now
    } catch { return false }
  })
}
const conflictCopies = () => fs.readdirSync(path.dirname(onDisk(NOTE))).filter((name) => name.startsWith('Heft gross (')).map((name) => `Handschrift/${name}`)
fs.mkdirSync(path.dirname(onDisk(NOTE)), { recursive: true })
fs.writeFileSync(onDisk(NOTE), await bytesOf({ model }))
fs.writeFileSync(onDisk(OTHER), await bytesOf({ markdown: true, model: { title: 'Andere Notiz', text: '# Andere Notiz\n\nNur Text' } }))

const plain = (stroke) => ({ id: stroke.id, color: stroke.color, n: stroke.points.length, p: stroke.points.map((point) => [point.x, point.y, point.pressure ?? 0.5, point.t ?? 0, point.tiltX ?? 0, point.tiltY ?? 0]) })
const diskRaw = async (file = NOTE) => {
  const { archive } = await store.readFanoteFile(onDisk(file))
  const parsed = famd.parseFamd(Buffer.from(await archive.read('note.famd')).toString('utf8'))
  return parsed.payload?.ink?.strokes ?? []
}
/** `tolerance`: saving rounds the page box to whole pixels and rescales the strokes by it (about 5e-6), whatever the other device did. */
const sameInk = (left, right, tolerance = 1e-9) => {
  if (left.length !== right.length) return `${left.length} strokes against ${right.length}`
  for (let i = 0; i < left.length; i += 1) {
    if (left[i].id !== right[i].id || left[i].color !== right[i].color || left[i].n !== right[i].n) return `stroke ${i} (${left[i].id}/${right[i].id}) differs`
    for (let k = 0; k < left[i].n; k += 1) for (let c = 0; c < 6; c += 1) if (Math.abs(left[i].p[k][c] - right[i].p[k][c]) > tolerance * Math.max(1, Math.abs(left[i].p[k][c]))) return `stroke ${i} point ${k} field ${c}: ${left[i].p[k][c]} against ${right[i].p[k][c]}`
  }
  return ''
}

const app = launch(profile, [])
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
  const board = () => page.evaluate(() => { let own = 0; return (window.__beautifyStrokes?.() ?? []).map((stroke) => ({ id: stroke.id ?? `own#${own++}`, color: stroke.color, n: stroke.points.length, p: stroke.points.map((point) => [point.x, point.y, point.pressure ?? 0.5, point.t ?? 0, point.tiltX ?? 0, point.tiltY ?? 0]) })) })
  const boardIds = () => page.evaluate(() => { let own = 0; return (window.__beautifyStrokes?.() ?? []).map((stroke) => stroke.id ?? `own#${own++}`) })
  reportToApp = () => page.evaluate((file) => window.__injectRemoteChange({ written: [file], removed: [] }), NOTE)
  const trace = () => page.evaluate(() => window.__inkExternalTrace.slice())
  const waitIds = (what, test, timeout = 60_000) => until(async () => test(await boardIds()), what, timeout, 150).catch(async (error) => { console.log(`${what}: board ${(await boardIds()).length} strokes, disk ${(await savedIds()).length}, trace ${JSON.stringify((await trace()).slice(-6))}`); throw error })
  const savedIds = async (file = NOTE) => { let own = 0; return (await diskRaw(file).catch(() => [])).map((stroke) => stroke.id ?? `own#${own++}`) }
  const once = (ids, list) => list.every((id) => ids.filter((x) => x === id).length === 1)
  const sameSet = (list, expected) => list.length === expected.length && once(list, expected)
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4, tangentialPressure: 0, tiltX: 0, tiltY: 0 })
  /** The change was reported to the app once (writeNote); if the app has not shown it in 8 s, the page is handed over again below the sync layer, up to 3 times (what is read of the file may lag behind a write by a moment). */
  const arrive = async (test, what) => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const ok = await until(async () => test(await boardIds()), what, 8000, 200).then(() => true, () => false)
      if (ok) { if (attempt) console.log(`${what}: needed ${attempt} more hand-overs`); return }
      console.log(`${what}: not there yet, trace ${JSON.stringify((await trace()).slice(-3))}`)
      await page.evaluate(() => window.__injectRemoteInk())
    }
    await until(async () => test(await boardIds()), what, 20_000, 200).catch(async (error) => {
      console.log(`${what}: the file ${test(await savedIds()) ? 'has it' : 'does not have it either'}; conflict copies ${JSON.stringify(conflictCopies())}; the app: ${app.output().split('\n').filter((line) => line.includes('fanote')).slice(-12).join(' | ')}`)
      throw error
    })
  }
  const takePen = async () => {
    await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 30_000 })
  }
  const reopen = async () => {
    await openFile(page, 'Andere Notiz', 'Handschrift')
    // The board of the note is gone: what is on a board after this was loaded again.
    await until(() => page.evaluate(() => !document.querySelector('.lw-drawing-board canvas') || !(window.__beautifyStrokes?.() ?? []).length), 'the other note is open', 30_000, 50)
    await openFile(page, 'Heft gross', 'Handschrift')
  }

  await openFile(page, 'Heft gross', 'Handschrift')
  await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 60_000 })
  await waitIds('the page on the board', (ids) => ids.length === model.strokes.length, 120_000)
  await sleep(3000)
  const opening = await board()
  const openingIds = opening.map((stroke) => stroke.id)
  await takePen()
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
  const startX = box.x + box.width / 2 - 150
  // More than 40 mm wide: a drawing to the handwriting beautifier, which leaves it alone. `__beautifyTest`, needed here to read the
  // board, also switches the beautifier on (off by default for users), and it tidied a narrower stroke now and then: one more undo step.
  const ADVANCE = 15
  let lane = 0
  /** A stroke by the pen; `during` runs while the pen is down, which then keeps moving for `hold` ms (a still pen ends its stroke). */
  const draw = async (during = null, hold = 0, mid = null) => {
    lane += 1
    const y = 400 + lane * 40
    await pen('mousePressed', startX, y)
    for (let i = 1; i <= 12; i += 1) { await pen('mouseMoved', startX + i * ADVANCE + (i % 2 ? 7 : -7), y + (i % 3) * 11 + (i % 5) * 3); await sleep(16) }
    if (during) await during()
    const end = Date.now() + hold
    let midDone = false
    for (let w = 0; Date.now() < end; w += 1) {
      if (mid && !midDone && Date.now() > end - hold / 2) { midDone = true; await mid() }
      await pen('mouseMoved', startX + 12 * ADVANCE + (w % 2 ? 24 : -24), y + 12 + (w % 3) * 18); await sleep(60)
    }
    for (let i = 13; i <= 20; i += 1) { await pen('mouseMoved', startX + i * ADVANCE + (i % 2 ? 7 : -7), y + (i % 3) * 11 + (i % 5) * 3); await sleep(16) }
    await pen('mouseReleased', startX + 20 * ADVANCE, y)
  }

  // ── 1. my first stroke (S0), saved ──
  await draw()
  await waitIds('S0 on the board', (ids) => ids.length === openingIds.length + 1)
  const S0 = (await boardIds()).find((id) => !openingIds.includes(id))
  await until(async () => (await savedIds()).includes(S0), 'S0 saved', 60_000, 300)
  const beforeT0 = await board()
  // ── 2. a change while the pen rests: taken in place ──
  const T0 = makeStroke('tablet')
  await writeNote([...(await diskRaw()), T0])
  await waitIds('T0 on the board', (ids) => ids.includes(T0.id), 60_000)
  const afterT0 = await board()
  console.log(`after T0: trace ${JSON.stringify(await trace())}; first difference: ${sameInk(afterT0.slice(0, beforeT0.length), beforeT0)}; ids once: ${once(afterT0.map((s) => s.id), [S0, T0.id])}; before ${beforeT0.length} after ${afterT0.length}`)
  check('a change at rest joins the board once; the strokes before are untouched', once(afterT0.map((s) => s.id), [S0, T0.id]) && sameInk(afterT0.slice(0, beforeT0.length), beforeT0) === '', `${afterT0.length} strokes`)
  await sleep(3000)

  // ── 3. a change while the pen is down: waits, then applies after the lift ──
  const T1 = makeStroke('tablet')
  const before = await board()
  const beforeIds = before.map((s) => s.id)
  let seenDuring = null
  // The file is written first (and settles); the page reaches the board only once the pen is down.
  await writeNote([...(await diskRaw()), T1], false)
  await draw(async () => { await page.evaluate(() => window.__injectRemoteInk()) }, HOLD, async () => { seenDuring = { ids: await boardIds(), trace: await trace() } })
  check('while the pen was down the board waited (the retry ran) and stayed as it was', Boolean(seenDuring) && seenDuring.trace.some((event) => event.startsWith('waits')) && sameSet(seenDuring.ids, beforeIds), `${seenDuring?.ids.length} strokes against ${beforeIds.length}; ${JSON.stringify(seenDuring?.trace.slice(-3))}`)
  await waitIds('T1 and my stroke', (ids) => ids.includes(T1.id) && ids.length === beforeIds.length + 2, 90_000)
  await sleep(2500)
  const afterBoth = await board()
  const all = afterBoth.map((s) => s.id)
  const mine = all.find((id) => !beforeIds.includes(id) && id !== T1.id)
  const xs = afterBoth.find((s) => s.id === mine)?.p.map((point) => point[0]) ?? [0]
  const wide = (Math.max(...xs) - Math.min(...xs)) * 210
  check('my stroke is too wide for the beautifier, whose tidying would be an undo step of its own', wide > 42, `${wide.toFixed(1)} mm`)
  console.log(`after the lift: trace ${JSON.stringify(await trace())}`)
  check('after the lift my stroke and every arrived stroke are there, once', Boolean(mine) && once(all, [...openingIds, S0, T0.id, T1.id, mine]) && all.length === beforeIds.length + 2, `${all.length} strokes`)
  check('the stroke I was drawing has its points', (afterBoth.find((s) => s.id === mine)?.n ?? 0) >= 18, `${afterBoth.find((s) => s.id === mine)?.n} points`)
  check('the strokes from before are untouched point by point', sameInk(afterBoth.filter((s) => beforeIds.includes(s.id)), before) === '')
  const byId = new Map(afterBoth.map((s) => [s.id, s]))
  await until(async () => { const ids = await savedIds(); return ids.includes(mine) && ids.includes(T1.id) }, 'both saved', 60_000, 300)

  // ── 4. undo and redo only touch my strokes ──
  await page.locator('.lw-drawing-board canvas').first().hover({ position: { x: 5, y: 5 } }).catch(() => undefined)
  // Exactly one press per step: a press that does nothing is a failure (the pen's hold-still tidy and the beautifier leave the
  // strokes of this check alone; a tidied stroke has two undo steps by design).
  const step = async (key, expected, label) => {
    await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus({ preventScroll: true }))
    const now = await boardIds()
    await page.keyboard.press(key)
    // A step that changes the board: until it did, then a moment for anything more. One that must change nothing: the whole time.
    if (sameSet(now, expected)) await sleep(1200)
    else { await until(async () => sameSet(await boardIds(), expected), label, 1200, 30).catch(() => undefined); await sleep(300) }
    const ids = await boardIds()
    check(label, sameSet(ids, expected), `${ids.length} strokes, expected ${expected.length}, one press`)
  }
  await step('Control+z', all.filter((id) => id !== mine), 'undo takes back my stroke only; the arrived strokes stay')
  await step('Control+z', all.filter((id) => id !== mine && id !== S0), 'undo again goes to my previous step, the arrived strokes stay')
  await step('Control+z', all.filter((id) => id !== mine && id !== S0), 'undo with nothing left removes nothing, brings nothing back')
  await step('Control+y', all.filter((id) => id !== mine), 'redo brings back my first stroke')
  await step('Control+y', all, 'redo brings back my last stroke')
  await step('Control+y', all, 'redo with nothing left changes nothing')
  const afterRedo = await board()
  check('redo restored the same points', sameInk([...afterRedo].sort((a, b) => all.indexOf(a.id) - all.indexOf(b.id)), all.map((id) => byId.get(id))) === '')

  // ── 5. what the file says is what the board shows ──
  await until(async () => sameSet(await savedIds(), all), 'the file has every stroke', 60_000, 300)
  await sleep(3000)
  const settled = await board()
  await reopen()
  await waitIds('the reloaded page', (ids) => ids.length === all.length, 90_000)
  const reloaded = await board()
  check('the board equals a fresh load of the file, point by point (1e-4)', sameInk(settled, reloaded, 1e-4) === '', sameInk(settled, reloaded, 1e-4))

  // ── 6. the other device removes a stroke, then recolors one: the page is loaded again ──
  const victim = openingIds[10]
  // Written at the end of a save that finds nothing to write (undo and redo, or page statistics, leave one behind): the app must
  // not take the new file for the one it knows. It did, and showed the removed stroke until the next edit.
  // Not waited for while the save is held: when that is an earlier one, this one waits for it.
  let statistics = null
  const saveStatistics = () => page.evaluate(async (file) => { await window.fanotes.writeFile(file, await window.fanotes.readFile(file), { statisticsOnly: true }) }, 'Handschrift/Heft gross.famd')
  await writeNoteDuringSave((await diskRaw()).filter((stroke) => stroke.id !== victim), async () => { statistics = saveStatistics() }, 'known')
  await statistics
  await sleep(2500)
  await reportToApp()
  await arrive((ids) => !ids.includes(victim), 'the removed stroke is gone')
  await sleep(3000)
  const afterRemoval = await board()
  check('a removed stroke is gone, the rest is as the file says', afterRemoval.length === all.length - 1 && sameSet(afterRemoval.map((s) => s.id), (await savedIds())), `${afterRemoval.length} strokes`)
  const recolor = openingIds[20]
  await writeNote((await diskRaw()).map((stroke) => stroke.id === recolor ? { ...stroke, color: '#e63946' } : stroke))
  await arrive(async () => (await board()).find((s) => s.id === recolor)?.color === '#e63946', 'the recolored stroke')
  await sleep(3000)
  const afterRecolor = await board()
  await reopen()
  await waitIds('the reloaded page', (ids) => ids.length === all.length - 1, 90_000)
  const reloaded2 = await board()
  check('after the recolor the board equals a fresh load of the file, point by point (1e-4)', sameInk(afterRecolor, reloaded2, 1e-4) === '', sameInk(afterRecolor, reloaded2, 1e-4))
  check('the recolor and the removal are both there', reloaded2.find((s) => s.id === recolor)?.color === '#e63946' && !reloaded2.some((s) => s.id === victim))

  // ── 7. another program replaces the file while the app is writing it ──
  const gone = openingIds[30]
  const T2 = makeStroke('tablet')
  const known = await boardIds()
  if (await page.locator('.lw-drawing-board.is-input-active').count() === 0) await takePen()
  let last = ''
  await writeNoteDuringSave([...(await diskRaw()).filter((stroke) => stroke.id !== gone), T2], async () => {
    await draw()
    await waitIds('my last stroke', (ids) => ids.length === known.length + 1)
    last = (await boardIds()).find((id) => !known.includes(id))
  })
  await arrive((ids) => ids.includes(T2.id) && !ids.includes(gone), 'what the other program wrote')
  // The save that was held can be one from before my stroke. The stroke is then only in the app's working copy until the next
  // save, 4 s after the last edit: waited for, with a limit, instead of looking at a fixed moment. A lost stroke never comes.
  const everywhere = async () => (await Promise.all([NOTE, ...conflictCopies()].map((file) => savedIds(file)))).flat()
  await until(async () => (await everywhere()).includes(last), 'my stroke in a file', 45_000, 300).catch(() => undefined)
  await until(async () => sameSet(await boardIds(), await savedIds()), 'the board shows the file', 45_000, 300).catch(() => undefined)
  // Everything is saved and at rest: what holds now is not turned back by a later save.
  await sleep(14_000)
  const afterMoment = await savedIds()
  check('its stroke is in the file and the one it removed is not', afterMoment.includes(T2.id) && !afterMoment.includes(gone), `${afterMoment.length} strokes`)
  check('the board shows the file', sameSet(await boardIds(), afterMoment))
  check('my stroke is not lost: in the note or in a conflict copy', (await everywhere()).includes(last), `${conflictCopies().length} conflict copies`)

  // ── 8. a stroke arrives while the app saves the page statistics: read before it, written after it ──
  const T3 = makeStroke('tablet')
  const copiesBefore = conflictCopies().length
  const hold = `${profile.dialogs}.hold-compose`
  const heldCompose = `${profile.dialogs}.held-compose`
  fs.writeFileSync(hold, '1')
  const saving = page.evaluate(async (file) => { await window.fanotes.writeFile(file, await window.fanotes.readFile(file), { statisticsOnly: true }); return 'saved' }, 'Handschrift/Heft gross.famd').catch((error) => String(error))
  await until(() => fs.existsSync(heldCompose), 'the statistics are being saved', 30_000, 50)
  await writeNote([...(await diskRaw()), T3], false)
  await until(openCopyIsCurrent, 'the open copy took the file', 30_000, 100)
  fs.rmSync(heldCompose)
  check('the statistics are saved all the same', await saving === 'saved', await saving)
  await arrive((ids) => ids.includes(T3.id), 'the stroke that came during the statistics')
  await sleep(16_000) // the next save of the note
  const afterStatistics = await savedIds()
  check('the stroke that came meanwhile is still in the file and on the board', afterStatistics.includes(T3.id) && sameSet(await boardIds(), afterStatistics), `${afterStatistics.length} strokes`)
  check('and there is no new conflict copy', conflictCopies().length === copiesBefore, `${conflictCopies().length} against ${copiesBefore}`)

  // ── 9. a stroke arrives while the drawing itself is being saved: the save read the file before it. With and without the app being told ──
  if (await page.locator('.lw-drawing-board.is-input-active').count() === 0) await takePen()
  for (const report of [false, true]) {
    const label = `ink save (${report ? 'the app is told' : 'the app is not told'})`
    const T4 = makeStroke('tablet')
    const before = await boardIds()
    await sleep(3000)
    fs.writeFileSync(hold, '1')
    await draw()
    await until(() => fs.existsSync(heldCompose), 'the ink save is held', 30_000, 20)
    await writeNote([...(await diskRaw()), T4], report)
    const reloaded = await until(openCopyIsCurrent, 'the open copy took the file', 15_000, 100).then(() => true, () => false)
    if (report) await sleep(3000)
    console.log(`${label}: open copy reloaded ${reloaded}, on the board before the save goes on ${(await boardIds()).includes(T4.id)}`)
    fs.rmSync(heldCompose)
    await sleep(20_000)
    const now = await boardIds()
    const drawn = now.find((id) => !before.includes(id) && id !== T4.id)
    const inFile = await savedIds()
    const kept = await Promise.all(conflictCopies().map((file) => savedIds(file)))
    check(`${label}: the tablet stroke is in the file`, inFile.includes(T4.id), `on the board ${now.includes(T4.id)}, conflict copies ${kept.map((ids) => ids.includes(T4.id))}`)
    check(`${label}: my stroke is in the file or a conflict copy`, Boolean(drawn) && (inFile.includes(drawn) || kept.some((ids) => ids.includes(drawn))))
    check(`${label}: the board shows the file, every stroke once`, sameSet(now, inFile) && now.length === before.length + 2, `${now.length} strokes, ${inFile.length} in the file, ${before.length} before`)
  }
  console.log(`trace: ${JSON.stringify((await trace()).slice(-12))}`)
} finally {
  await stop(app, browser)
  profile.dispose()
  await vite.close()
}
assert.deepEqual(problems, [], 'the ink history stays whole')
console.log('ink history external: ok')
process.exit(0)
