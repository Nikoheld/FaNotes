// Writing on while a note switch is under way loses no stroke and puts none into the wrong note (audit section 10, "Strokes
// missing right after a note switch"). The note that leaves stays on the screen while the next one is read.
//   1. strokes one after the other from the click on: every one is in one of the two files afterwards, none twice
//   2. the pen is on the sheet when the switch would happen: the stroke is whole
//   3. a stroke that takes longer than any wait of the app (12 s): the note changes only after it, and it is whole
//   4. the way back, where the picture of the note is shown before its board: a stroke made on that picture is that note's
// Rounds 3 and 4 and part 4 run in a slowed-down window (CPU throttling), as on a busy machine.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-note-switch-electron: skipped (${why})`); process.exit(0) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { parseFamd, serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const profile = createProfile('ink-switch-', { experimentalFanoteFormat: false, shapeSnapSensitivity: 0 })
const AT = '2026-11-01T08:00:00.000Z'
// Enough saved ink that reading and painting a note takes a moment. It lies below the place the check writes on.
const saved = (seed) => Array.from({ length: 900 }, (_, n) => ({
  id: `s${seed}-${n}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 40 }, (_, k) => ({ x: 0.06 + (n % 20) * 0.045 + k * 0.0007, y: 0.55 + Math.floor(n / 20) * 0.009 + Math.sin(k / 3 + seed) * 0.002, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
}))
const NOTES = ['Links', 'Rechts']
NOTES.forEach((name, seed) => {
  const ink = { schemaVersion: 1, title: name, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 2400, createdAt: AT, updatedAt: AT, strokes: saved(seed) }
  fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(`# ${name}\n`, { ...emptyFamdPayload(), updatedAt: AT, ink, paperStyle: 'lines' }))
})
/** The strokes this check has drawn, as the file holds them. */
const own = (name) => (parseFamd(fs.readFileSync(path.join(profile.vault, `${name}.famd`), 'utf8')).payload?.ink?.strokes ?? []).filter((stroke) => !/^s\d+-/u.test(stroke.id ?? ''))
/** The strokes a note had before: all of its own, none of the other's. A save that goes to the wrong note shows here. */
const strangers = () => NOTES.map((name, seed) => {
  const ids = (parseFamd(fs.readFileSync(path.join(profile.vault, `${name}.famd`), 'utf8')).payload?.ink?.strokes ?? []).map((stroke) => stroke.id ?? '')
  return [ids.filter((id) => id.startsWith(`s${seed}-`)).length, ids.filter((id) => id.startsWith(`s${1 - seed}-`)).length].join('+')
}).join(' ')
const counts = () => NOTES.map((name) => own(name).length)
const sum = (list) => list.reduce((total, count) => total + count, 0)
const spanOf = (stroke) => Math.max(...stroke.points.map(({ x }) => x)) - Math.min(...stroke.points.map(({ x }) => x))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  for (const name of NOTES) {
    await openFile(page, name)
    await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 30_000 })
    await sleep(1200)
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('button[data-ink-tool="write"]').first().click()
    await sleep(2500)
  }
  const already = sum(counts())
  ok('the notes start without ink of this check', already === 0, already)
  const cdp = await page.context().newCDPSession(page)
  const throttle = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate })
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
  let lane = 0
  let made = 0
  const stroke = async (moves = 10, wait = 6) => {
    const x = Math.max(box.x, 0) + 90 + (lane % 6) * 125
    const y = 200 + (Math.floor(lane / 6) % 9) * 34
    lane += 1
    made += 1
    await pen('mousePressed', x, y)
    for (let i = 1; i <= moves; i += 1) { await pen('mouseMoved', x + i * (90 / moves), y + (i % 2 ? 9 : 0)); await sleep(wait) }
    await pen('mouseReleased', x + 90, y)
  }
  /** Clicks the note in the tree from inside the page, so the click itself takes no time. */
  const go = (name) => page.evaluate((title) => { [...document.querySelectorAll('.file-tree__name')].find((node) => node.textContent === title).click() }, name)
  const openNow = () => page.evaluate(() => document.querySelector('.file-tree__item.is-active .file-tree__name')?.textContent ?? '')
  const settle = async () => { await throttle(1); await sleep(3500) }

  // ---- 1. writing on through the switch, there and back ------------------------------------------------------
  for (const [round, target] of ['Links', 'Rechts', 'Links', 'Rechts'].entries()) {
    await throttle(round < 2 ? 1 : 4)
    await go(target)
    for (let n = 0; n < 6; n += 1) { await stroke(); await sleep(25) }
    await settle()
    ok(`round ${round + 1}: every stroke written during the switch is saved once`, sum(counts()) === made, `${counts()} of ${made}`)
    made = sum(counts())
  }

  // ---- 2. the pen is down when the switch would happen ---------------------------------------------------------
  {
    const before = counts()
    const under = stroke(60, 20)
    await sleep(150)
    await go('Links')
    await under
    await settle()
    const [left, right] = NOTES.map(own)
    ok('a stroke under way during the switch is whole and stays in its note', right.length === before[1] + 1 && left.length === before[0] && right.length > 1 && spanOf(right.at(-1)) > 0.97 * spanOf(right[0]), `${before} -> ${left.length},${right.length}, width ${right.length ? spanOf(right.at(-1)).toFixed(4) : '-'} of ${right.length ? spanOf(right[0]).toFixed(4) : '-'}, points ${right.at(-1)?.points.length}`)
    ok('the switch still happens', await openNow() === 'Links')
    made = sum(counts())
  }

  // ---- 3. a stroke longer than the app waits -----------------------------------------------------------------------
  {
    const before = counts()
    await go('Rechts')
    await stroke()
    await stroke(60, 200)
    await settle()
    const [left, right] = NOTES.map(own)
    ok('a stroke of 12 s is whole and no stroke is in both notes', left.length + right.length === sum(before) + 2 && spanOf((left.length > before[0] ? left : right).at(-1)) > 0.97 * spanOf(right[0]), `${before} -> ${left.length},${right.length}`)
    ok('the switch happens after it', await openNow() === 'Rechts')
    made = sum(counts())
  }

  // ---- 4. a stroke on the picture of the next note ---------------------------------------------------------------
  {
    let hit = false
    // The app takes the picture of a note once it has been quiet for a while: both notes need one.
    const pictures = (count) => page.waitForFunction((n) => Number(document.documentElement.dataset.tabSnapshots) >= n, count, { timeout: 12_000 }).then(() => true, () => false)
    await pictures(2)
    for (let attempt = 0; attempt < 4 && !hit; attempt += 1) {
      const target = await openNow() === 'Links' ? 'Rechts' : 'Links'
      const at = NOTES.indexOf(target)
      await pictures(2)
      const before = counts()
      await throttle(4)
      await go(target)
      hit = await page.waitForFunction(() => Boolean(document.querySelector('.tab-snapshot')), null, { timeout: 1500, polling: 'raf' }).then(() => true, () => false)
      if (hit) await stroke()
      await settle()
      if (hit) ok('a stroke on the picture of the next note is in that note', counts()[at] === before[at] + 1 && counts()[1 - at] === before[1 - at], `${target}: ${before} -> ${counts()}`)
    }
    ok('the picture of the next note was seen', hit)
  }
  const last = sum(counts())
  await quit(app, page)
  ok('each note still has its own earlier strokes and none of the other', strangers() === '900+0 900+0', strangers())
  ok('closing the app changes nothing about it', sum(counts()) === last, `${counts()} of ${last}`)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `ink-note-switch-electron: ${failed()} failed` : 'ink-note-switch-electron: ok')
process.exit(failed() ? 1 : 0)
