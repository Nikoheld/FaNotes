// Handwriting is saved into the note it was written in, whatever is open by the time the save runs. A board that closes with
// something unsaved saves about 0.1 s after the next note is shown; its page went into that next note and replaced its ink.
//   1. notes are changed while the pen is still writing, in a slowed-down window: every note keeps its own page, and none of another
//   2. a note (and a PDF) is renamed while the pen is still writing: one file, under the new name, with the ink
//   3. a new note under the freed name is a note of its own: its ink stays there, the renamed one keeps its page
//   4. a note is deleted while the pen is still writing: it does not come back, and its neighbour gets nothing
//   5. the next note is renamed while the switch to it waits for the pen: it opens under its new name
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-own-note-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { parseFamd, serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const profile = createProfile('ink-own-note-', { experimentalFanoteFormat: false, shapeSnapSensitivity: 0 })
const AT = '2026-11-01T08:00:00.000Z'
// Enough saved ink that reading and painting a note takes a moment. It lies below the place the check writes on.
const saved = (seed) => Array.from({ length: 900 }, (_, n) => ({
  id: `s${seed}-${n}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 40 }, (_, k) => ({ x: 0.06 + (n % 20) * 0.045 + k * 0.0007, y: 0.55 + Math.floor(n / 20) * 0.009 + Math.sin(k / 3 + seed) * 0.002, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
}))
const inVault = (name) => path.join(profile.vault, name)
const NOTES = ['Eins', 'Zwei', 'Drei', 'Vier', 'Fuenf', 'Sechs']
const RENAMED = NOTES.length, FRESH = RENAMED + 1, GONE = RENAMED + 2
const write = (name, seed) => {
  const ink = { schemaVersion: 1, title: name, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 2400, createdAt: AT, updatedAt: AT, strokes: saved(seed) }
  fs.writeFileSync(inVault(`${name}.famd`), serializeFamd(`# ${name}\n`, { ...emptyFamdPayload(), updatedAt: AT, ink, paperStyle: 'lines' }))
}
NOTES.forEach(write)
write('Alt', RENAMED)
write('Weg', GONE)
fs.writeFileSync(inVault('Blatt.pdf'), await plainPdf())
const ids = (name) => (fs.existsSync(inVault(`${name}.famd`)) ? (parseFamd(fs.readFileSync(inVault(`${name}.famd`), 'utf8')).payload?.ink?.strokes ?? []).map((stroke) => stroke.id ?? '') : null)
/** `own+foreign` of the ink the notes had before. */
const page0 = (name, seed) => { const list = ids(name); return list ? `${list.filter((id) => id.startsWith(`s${seed}-`)).length}+${list.filter((id) => /^s\d+-/u.test(id) && !id.startsWith(`s${seed}-`)).length}` : 'no file' }
const pages = () => NOTES.map(page0).join(' ')
const UNTOUCHED = NOTES.map(() => '900+0').join(' ')
/** Conflict copies with what is in them: a stroke that is only there counts as lost above. */
const conflicts = () => fs.readdirSync(profile.vault).filter((name) => /Konflikt/u.test(name)).map((name) => { const list = ids(name.replace(/\.famd$/u, '')) ?? []; return `${name.split(' (')[0]}: ${list.length} strokes, ${list.filter((id) => !/^s\d+-/u.test(id)).length} drawn` })
const drawn = (name) => (ids(name) ?? []).filter((id) => !/^s\d+-/u.test(id)).length

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  // Every note was left in pen mode the last time: a note has a mode of its own, the one in use is not carried over.
  await page.evaluate((paths) => localStorage.setItem('fanotes.docInputMode.v1', JSON.stringify(Object.fromEntries(paths.map((path) => [path, true])))), [...NOTES.map((name) => `${name}.famd`)])
  await openFile(page, NOTES[0])
  await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 30_000 })
  await sleep(1200)
  if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('button[data-ink-tool="write"]').first().click()
  await sleep(2500)
  const cdp = await page.context().newCDPSession(page)
  const throttle = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate })
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
  let lane = 0
  await page.evaluate(() => { window.__inkDropTrace = [] })
  const stroke = async (moves = 10, wait = 6) => {
    const x = Math.max(box.x, 0) + 90 + (lane % 6) * 125
    const y = 200 + (Math.floor(lane / 6) % 9) * 34
    lane += 1
    at = { x, y }
    await pen('mousePressed', x, y)
    for (let i = 1; i <= moves; i += 1) { await pen('mouseMoved', x + i * (90 / moves), y + (i % 2 ? 9 : 0)); await sleep(wait) }
    await pen('mouseReleased', x + 90, y)
  }
  const go = (name) => page.evaluate((title) => { [...document.querySelectorAll('.file-tree__name')].find((node) => node.textContent === title).click() }, name)
  const settle = async (arrived = () => true) => { await throttle(1); await sleep(3500); for (let n = 0; n < 40 && !arrived(); n += 1) await sleep(250) }
  /** What the pen would meet now, for a red line that says why. */
  const state = () => page.evaluate(({ x, y }) => {
    const name = (node) => (node ? `${node.tagName}.${String(node.className?.baseVal ?? node.className).slice(0, 60)}` : 'nothing')
    return JSON.stringify({
      tab: document.querySelector('.note-tab.active')?.textContent, row: document.querySelector('.file-tree__item.is-active .file-tree__name')?.textContent,
      boards: document.querySelectorAll('.lw-drawing-board').length, writing: document.querySelectorAll('.lw-drawing-board.is-input-active').length,
      tool: document.querySelector('.lw-canvas-surface')?.className, under: name(document.elementFromPoint(x, y)), dialog: name(document.querySelector('[role="dialog"], [role="alertdialog"]')),
      notices: [...document.querySelectorAll('[class*="toast"]')].map((node) => node.textContent.slice(0, 90)).slice(0, 3), dropped: (window.__inkDropTrace ?? []).slice(-6),
    })
  }, { x: at.x + 5, y: at.y + 5 })
  let at = { x: 300, y: 200 }
  const shot = async (name) => { if (process.env.INK_SHOTS) await page.screenshot({ path: path.join(process.env.INK_SHOTS, `own-note-${name}.png`) }) }
  /** Opens a note and says it when that did not happen: whatever is checked after it would mean nothing. */
  const open = async (name) => {
    await go(name)
    const shown = (pen) => page.waitForFunction(([title, writing]) => document.querySelector('.note-tab.active')?.textContent?.includes(title) && (!writing || document.querySelectorAll('.lw-drawing-board.is-input-active').length === 1), [name, pen], { timeout: 15_000 }).then(() => true, () => false)
    await shown(false)
    await sleep(1000)
    // A note opens in the mode it was left in. The app shows the first note by itself at the start, with the keyboard.
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    const there = await shown(true)
    if (!there) await shot(`open-${name}`)
    ok(`${name} is open and takes the pen`, there, there ? '' : await state())
    await settle()
  }
  /** One stroke that has to be in the note's file before the case begins. */
  const arrives = async (name) => {
    const before = drawn(name)
    await stroke()
    await settle(() => drawn(name) > before)
    const there = drawn(name) === before + 1
    if (!there) await shot(`stroke-${name}`)
    ok(`${name}: a stroke arrives before the case begins`, there, there ? '' : `${before} -> ${drawn(name)}; others ${NOTES.map((other) => drawn(other)).join()}; ${await state()}`)
  }

  // ---- 1. the next note is shown while the board of the last one has unsaved strokes --------------------------------
  // A switch waits until the note is saved; taken out here, or no board would save after its note was left.
  await page.evaluate(() => { window.__inkSaveTrace = []; window.__inkSwitchWithoutWait = true })
  for (const target of NOTES.slice(1)) {
    const before = NOTES.map(drawn)
    await throttle(8)
    await go(target)
    await stroke()
    await stroke(40, 100)
    await settle()
    const there = await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title), target, { timeout: 15_000 }).then(() => true, () => false)
    if (!there) await shot(`part1-${target}`)
    ok(`${target} is open after the strokes`, there, there ? '' : await state())
    const after = NOTES.map(drawn)
    // Without that wait a stroke made while the next note opens can be lost; it may only be in one of these two notes.
    const now = NOTES.indexOf(target)
    console.log(`     strokes: ${after.reduce((sum, value, n) => sum + value - before[n], 0)} of 2 kept`)
    ok(`${target}: no stroke is in a third note, none twice`, after.every((value, n) => value === before[n] || n === now || n === now - 1) && after.reduce((sum, value) => sum + value, 0) <= before.reduce((sum, value) => sum + value, 0) + 2, `${before} -> ${after}`)
  }
  const saves = await page.evaluate(() => { window.__inkSwitchWithoutWait = false; return window.__inkSaveTrace })
  ok('a board saved after its note was left', saves.some(({ board, open }) => board && board !== open), `${saves.length} saves`)
  ok('every save writes the note its board was made for', saves.length > 0 && saves.every(({ board, writes }) => board && board === writes), JSON.stringify(saves.filter(({ board, writes }) => board !== writes).slice(0, 3)))
  ok('every note has its own page and nothing of another one', pages() === UNTOUCHED, pages())
  ok('no conflict copy was made', conflicts().length === 0, conflicts().join('; '))

  // ---- 2. renamed while the pen writes ---------------------------------------------------------------------------------
  /** Everything is ready before the pen starts; the last key is pressed from inside the page. */
  const rename = async (file, to) => {
    const before = drawn(file.replace(/\.[^.]+$/u, ''))
    await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
    await page.locator('.file-tree__rename-input').fill(to)
    await throttle(8)
    await page.locator('.file-tree__rename-input').press('Enter')
    for (let n = 0; n < 6; n += 1) await stroke(6, 4)
    await settle(() => drawn(to) > before)
    return before
  }
  for (const [file, to] of [['Alt.famd', 'Neu'], ['Blatt.pdf', 'Bogen']]) {
    const old = file.replace(/\.[^.]+$/u, '')
    await open(old)
    await arrives(old)
    const before = await rename(file, to)
    ok(`${file} renamed while writing: no handwriting file under the old name`, !fs.existsSync(inVault(`${old}.famd`)), fs.readdirSync(profile.vault).filter((name) => /^(?:Alt|Neu|Blatt|Bogen)/u.test(name)).join(', '))
    ok(`${file} renamed while writing: the ink is under the new name`, before > 0 && drawn(to) >= before && (old !== 'Alt' || page0(to, RENAMED) === '900+0'), `${before} -> ${drawn(to)}, ${page0(to, RENAMED)}`)
  }

  // ---- 3. another note under the freed name ----------------------------------------------------------------------------
  {
    const kept = JSON.stringify(ids('Neu'))
    write('Alt', FRESH)
    await page.locator('.file-tree__entry-button[data-path="Alt.famd"]').first().waitFor({ timeout: 20_000 })
    await open('Alt')
    await arrives('Alt')
    await throttle(8)
    await go(NOTES[1])
    await stroke()
    await settle(() => drawn('Alt') > 0)
    ok('a new note under the freed name keeps its own ink', page0('Alt', FRESH) === '900+0' && drawn('Alt') > 0, `${page0('Alt', FRESH)}, ${drawn('Alt')}`)
    ok('the renamed note is unchanged by it', JSON.stringify(ids('Neu')) === kept)
  }

  // ---- 4. deleted while the pen writes ----------------------------------------------------------------------------------
  {
    await open('Weg')
    await arrives('Weg')
    const others = NOTES.map((name) => drawn(name)).join()
    await page.locator('.file-tree__entry-button[data-path="Weg.famd"]').first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().click()
    await throttle(8)
    const confirm = page.locator('[role="alertdialog"] button, [role="dialog"] button').filter({ hasText: /Papierkorb|Löschen|Verschieben/u }).first()
    if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.click()
    for (let n = 0; n < 6; n += 1) await stroke(6, 4)
    await settle()
    await sleep(3000)
    ok('a deleted note does not come back', !fs.existsSync(inVault('Weg.famd')), await state())
    ok('no other note got its page', pages() === UNTOUCHED, `${pages()}; ${others} -> ${NOTES.map((name) => drawn(name)).join()}`)
  }

  // ---- 5. the next note is renamed while the pen still writes in the last one --------------------------------------------
  // The switch waits for the pen at two places: before its first save, and (the pen comes down during that save) after the next note is read.
  for (const [old, to, late] of [['Neu', 'Spaet', false], ['Spaet', 'Zuletzt', true]]) {
    const name = `renamed ${late ? 'after' : 'before'} the first save`
    await open(old)
    await arrives(old)
    await open(NOTES[0])
    await arrives(NOTES[0])
    const before = drawn(NOTES[0])
    const [x, y] = [300, late ? 420 : 380]
    const down = async () => { await pen('mousePressed', x, y); for (let i = 1; i <= 5; i += 1) { await pen('mouseMoved', x + i * 9, y + (i % 2) * 9); await sleep(20) } }
    const click = () => page.locator('.note-tab', { hasText: old }).first().locator('.note-tab-main').dispatchEvent('click')
    // The pen stays down, so the switch waits; everything else goes by events and keys, without the mouse.
    if (late) { await throttle(8); await stroke(6, 4); await click(); await down(); await throttle(1) } else { await down(); await click() }
    // It goes on writing in place: silent for 1.6 s it would count as lifted, and the switch would rightly go on.
    let writes = true
    const writing = (async () => { for (let i = 0; writes; i += 1) { await pen('mouseMoved', x + 45 + (i % 2) * 4, y + 9); await sleep(100) } })().catch(() => { /* the app is gone: the check says why */ })
    await page.locator(`.file-tree__entry-button[data-path="${old}.famd"]`).first().dispatchEvent('contextmenu', { bubbles: true, button: 2, clientX: 60, clientY: 200 })
    await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().dispatchEvent('click')
    await page.locator('.file-tree__rename-input').fill(to)
    // Long enough for the second wait: the next note is read by then.
    if (late) await sleep(1500)
    await page.locator('.file-tree__rename-input').press('Enter')
    await page.locator('.note-tab', { hasText: to }).first().waitFor({ timeout: 10_000 })
    const waiting = await page.locator('.note-tab.active').first().textContent()
    ok(`forced, ${name}: the switch still waits for the pen`, waiting.includes(NOTES[0]), waiting)
    writes = false
    await writing
    for (let i = 6; i <= 10; i += 1) { await pen('mouseMoved', x + i * 9, y + (i % 2) * 9); await sleep(20) }
    await pen('mouseReleased', x + 90, y)
    const there = await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title) && document.querySelectorAll('.lw-drawing-board').length === 1, to, { timeout: 15_000 }).then(() => true, () => false)
    if (!there) await shot(`renamed-${to}`)
    ok(`${name}: the note opens under its new name`, there, there ? '' : await state())
    const made = late ? 2 : 1
    await settle(() => drawn(NOTES[0]) >= before + made)
    ok(`${name}: what the pen wrote is in the note it was written in`, drawn(NOTES[0]) === before + made, `${before} -> ${drawn(NOTES[0])}`)
    ok(`${name}: the note has its page, and nothing is under the old name`, page0(to, RENAMED) === '900+0' && !fs.existsSync(inVault(`${old}.famd`)), page0(to, RENAMED))
  }
  await quit(app, page)
  ok('closing the app changes nothing about it', pages() === UNTOUCHED && page0('Zuletzt', RENAMED) === '900+0' && !fs.existsSync(inVault('Weg.famd')) && !fs.existsSync(inVault('Blatt.famd')), pages())
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `ink-own-note-electron: ${failed()} failed` : 'ink-own-note-electron: ok')
process.exit(failed() ? 1 : 0)
