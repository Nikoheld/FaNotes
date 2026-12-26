// Handwriting is saved into the note it was written in, whatever is open by the time the save runs. A board that closes with
// something unsaved saves about 0.1 s after the next note is shown; its page went into that next note and replaced its ink.
//   1. notes are changed while the pen is still writing, in a slowed-down window: every note keeps its own page, and none of another
//   2. a note (and a PDF) is renamed while the pen is still writing: one file, under the new name, with the ink
//   3. a new note under the freed name is a note of its own: its ink stays there, the renamed one keeps its page
//   4. a note is deleted while the pen is still writing: it does not come back, and its neighbour gets nothing
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-own-note-electron: skipped (${why})`); process.exit(0) }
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
const drawn = (name) => (ids(name) ?? []).filter((id) => !/^s\d+-/u.test(id)).length

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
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
  const stroke = async (moves = 10, wait = 6) => {
    const x = Math.max(box.x, 0) + 90 + (lane % 6) * 125
    const y = 200 + (Math.floor(lane / 6) % 9) * 34
    lane += 1
    await pen('mousePressed', x, y)
    for (let i = 1; i <= moves; i += 1) { await pen('mouseMoved', x + i * (90 / moves), y + (i % 2 ? 9 : 0)); await sleep(wait) }
    await pen('mouseReleased', x + 90, y)
  }
  const go = (name) => page.evaluate((title) => { [...document.querySelectorAll('.file-tree__name')].find((node) => node.textContent === title).click() }, name)
  const settle = async (arrived = () => true) => { await throttle(1); await sleep(3500); for (let n = 0; n < 40 && !arrived(); n += 1) await sleep(250) }
  const openNow = () => page.evaluate(() => document.querySelector('.file-tree__item.is-active .file-tree__name')?.textContent ?? '')

  // ---- 1. the next note is shown while the board of the last one has unsaved strokes --------------------------------
  await page.evaluate(() => { window.__inkSaveTrace = [] })
  for (const target of NOTES.slice(1)) {
    await throttle(8)
    await go(target)
    await stroke()
    await stroke(40, 100)
    await settle()
  }
  const saves = await page.evaluate(() => window.__inkSaveTrace)
  ok('a board saved after its note was left', saves.some(({ board, open }) => board && board !== open), `${saves.length} saves`)
  ok('every save writes the note its board was made for', saves.length > 0 && saves.every(({ board, writes }) => board && board === writes), JSON.stringify(saves.filter(({ board, writes }) => board !== writes).slice(0, 3)))
  ok('every note has its own page and nothing of another one', pages() === UNTOUCHED, pages())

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
    await go(old)
    await settle()
    await stroke()
    await settle(() => drawn(old) > 0)
    const before = await rename(file, to)
    ok(`${file} renamed while writing: no handwriting file under the old name`, !fs.existsSync(inVault(`${old}.famd`)), fs.readdirSync(profile.vault).filter((name) => /^(?:Alt|Neu|Blatt|Bogen)/u.test(name)).join(', '))
    ok(`${file} renamed while writing: the ink is under the new name`, drawn(to) > before && (old !== 'Alt' || page0(to, RENAMED) === '900+0'), `${before} -> ${drawn(to)}, ${page0(to, RENAMED)}`)
  }

  // ---- 3. another note under the freed name ----------------------------------------------------------------------------
  {
    const kept = JSON.stringify(ids('Neu'))
    write('Alt', FRESH)
    await page.locator('.file-tree__entry-button[data-path="Alt.famd"]').first().waitFor({ timeout: 20_000 })
    await go('Alt')
    await settle()
    await stroke()
    await throttle(8)
    await go(NOTES[1])
    await stroke()
    await settle(() => drawn('Alt') > 0)
    ok('a new note under the freed name keeps its own ink', page0('Alt', FRESH) === '900+0' && drawn('Alt') > 0, `${page0('Alt', FRESH)}, ${drawn('Alt')}`)
    ok('the renamed note is unchanged by it', JSON.stringify(ids('Neu')) === kept)
  }

  // ---- 4. deleted while the pen writes ----------------------------------------------------------------------------------
  {
    await go('Weg')
    await settle()
    const others = NOTES.map((name) => drawn(name)).join()
    await page.locator('.file-tree__entry-button[data-path="Weg.famd"]').first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().click()
    await throttle(8)
    const confirm = page.locator('[role="alertdialog"] button, [role="dialog"] button').filter({ hasText: /Papierkorb|Löschen|Verschieben/u }).first()
    if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.click()
    for (let n = 0; n < 6; n += 1) await stroke(6, 4)
    await settle()
    await sleep(3000)
    ok('a deleted note does not come back', !fs.existsSync(inVault('Weg.famd')), await openNow())
    ok('no other note got its page', pages() === UNTOUCHED, `${pages()}; ${others} -> ${NOTES.map((name) => drawn(name)).join()}`)
  }
  await quit(app, page)
  ok('closing the app changes nothing about it', pages() === UNTOUCHED && page0('Neu', RENAMED) === '900+0' && !fs.existsSync(inVault('Weg.famd')) && !fs.existsSync(inVault('Blatt.famd')), pages())
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `ink-own-note-electron: ${failed()} failed` : 'ink-own-note-electron: ok')
process.exit(failed() ? 1 : 0)
