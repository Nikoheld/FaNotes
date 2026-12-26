// A pen or mouse that rests on the sheet, and an app that stands still (audit FN-05, FN-06). Real Electron under Xvfb.
//   1. a rest longer than the 1.6 s silence guard, in the middle of a stroke and right after the press: one whole stroke,
//      one undo step (it used to end at the pause and the rest was dropped)
//   2. the guard still does its work: after a missed lift the next contact is a stroke of its own, a pen that hovers with a
//      stuck button bit draws nothing, and the old stroke gains no point
//      A palm beside the resting pen, landing after or before the guard: the pen's stroke stays one, the palm draws nothing.
//      A finger that draws after a long silence: the pen that writes on has its ink all the same
//   3. samples that arrive late carry their own time: a freeze is no hold, the curve stays a curve; a real hold still
//      straightens the line
//   4. a line held at the bottom of the page, which grows under it: it starts and stays where the pen drew it
// Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-pause-electron: skipped (${why})`); process.exit(0) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { ok, failed } = createReporter()
const profile = createProfile('ink-pause-', { experimentalFanoteFormat: true })
fs.writeFileSync(path.join(profile.vault, 'Blatt.md'), '# Blatt\n')
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await openFile(page, 'Blatt')
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('button[data-ink-tool="write"]').first().click()
  await page.locator('.lw-drawing-board.is-input-active').waitFor({ timeout: 30_000 })
  await sleep(1200)
  const cdp = await page.context().newCDPSession(page)
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
  /** `at`: when the sample was made (epoch seconds), for one that reaches the page late. */
  const send = (type, x, y, { pointerType = 'mouse', force = 0.4, at = null } = {}) => cdp.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType,
    ...(pointerType === 'pen' ? { force: type === 'mouseReleased' ? 0 : force } : {}), ...(at === null ? {} : { timestamp: at }),
  })
  /** The strokes of the page. The probe answers only while its flag is set; left on, the flag would also tidy the ink. */
  const strokes = () => page.evaluate(() => {
    window.__beautifyTest = true
    try { return (window.__beautifyStrokes?.() ?? []).map((stroke) => stroke.points.map(({ x, y }) => [x * window.__beautifyPage().width, y * window.__beautifyPage().height])) } finally { window.__beautifyTest = false }
  })
  let lane = 0
  const nextLane = () => ({ x: Math.max(box.x, 0) + 120 + (lane % 2) * 420, y: 260 + Math.floor(lane++ / 2) * 95 })
  const wave = (from, i) => [from.x + i * 5, from.y + Math.sin(i / 4) * 22]
  const added = async (before, count, what) => until(async () => { const now = await strokes(); return now.length >= before + count ? now.slice(before) : null }, what, 6000).catch(async () => (await strokes()).slice(before))
  const width = (points) => Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x))

  // ---- 1. a rest is part of the stroke ------------------------------------------------------------------------
  for (const pointerType of ['mouse', 'pen']) {
    for (const [name, restAt] of [['in the middle', 20], ['right after the press', 0]]) {
      const label = `${pointerType}, rest ${name}`
      const before = (await strokes()).length
      const from = nextLane()
      await send('mousePressed', ...wave(from, 0), { pointerType })
      for (let i = 1; i <= 60; i += 1) {
        if (i === restAt + 1) await sleep(2600)
        await send('mouseMoved', ...wave(from, i), { pointerType })
        await sleep(8)
      }
      await send('mouseReleased', ...wave(from, 60), { pointerType })
      await sleep(700)
      const drawn = await added(before, 1, label)
      ok(`${label}: one stroke, from its first to its last point`, drawn.length === 1 && drawn[0].length >= 50 && width(drawn[0]) > 270, `${drawn.length} strokes, points ${drawn.map((points) => points.length)}, width ${drawn.map((points) => Math.round(width(points)))}`)
      await page.keyboard.press('Control+z')
      await sleep(300)
      ok(`${label}: one undo takes all of it back`, (await strokes()).length === before)
      await page.keyboard.press('Control+y')
      await sleep(300)
      ok(`${label}: redo brings it back whole`, (await strokes()).at(-1)?.length === drawn[0]?.length)
    }
  }

  // ---- 2. a missed lift ---------------------------------------------------------------------------------------
  {
    const before = (await strokes()).length
    const from = nextLane()
    await send('mousePressed', ...wave(from, 0), { pointerType: 'pen' })
    for (let i = 1; i <= 20; i += 1) { await send('mouseMoved', ...wave(from, i), { pointerType: 'pen' }); await sleep(8) }
    await sleep(2300)
    const ended = (await strokes()).slice(before)
    ok('missed lift: the stroke is on the page without one', ended.length === 1, `${ended.length}`)
    for (let i = 21; i <= 40; i += 1) { await send('mouseMoved', ...wave(from, i), { pointerType: 'pen', force: 0 }); await sleep(8) }
    ok('missed lift: hovering with a stuck button draws nothing', JSON.stringify((await strokes()).slice(before)) === JSON.stringify(ended))
    const next = nextLane()
    await send('mousePressed', ...wave(next, 0))
    for (let i = 1; i <= 20; i += 1) { await send('mouseMoved', ...wave(next, i)); await sleep(8) }
    await send('mouseReleased', ...wave(next, 20))
    const both = await added(before, 2, 'the next contact')
    ok('missed lift: the next contact is a stroke of its own', both.length === 2 && JSON.stringify(both[0]) === JSON.stringify(ended[0]) && both[1].length >= 15, `${both.length} strokes, points ${both.map((points) => points.length)}`)
  }

  // ---- 2b. the palm beside a pen that rests -------------------------------------------------------------------
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y, id: 1 }] })
  /** `palmAt`: how long the pen has been silent when the hand lands. `silent`: how long until the pen writes on. */
  const palmBeside = async ({ palmAt, silent }) => {
    const before = (await strokes()).length
    const from = nextLane()
    await send('mousePressed', ...wave(from, 0), { pointerType: 'pen' })
    for (let i = 1; i <= 20; i += 1) { await send('mouseMoved', ...wave(from, i), { pointerType: 'pen' }); await sleep(8) }
    const since = Date.now()
    await sleep(palmAt)
    const [px, py] = [from.x + 60, from.y + 60]
    await touch('touchStart', px, py)
    for (let i = 1; i <= 10; i += 1) { await touch('touchMove', px + i * 10, py + i); await sleep(16) }
    await sleep(Math.max(0, silent - (Date.now() - since)))
    const rested = Date.now() - since
    for (let i = 21; i <= 60; i += 1) { await send('mouseMoved', ...wave(from, i), { pointerType: 'pen' }); if (i < 40) await touch('touchMove', px + 100 + i, py + 10); await sleep(8) }
    await touch('touchEnd')
    await send('mouseReleased', ...wave(from, 60), { pointerType: 'pen' })
    await sleep(900)
    const drawn = (await strokes()).slice(before)
    return { drawn, told: `rest ${rested} ms, ${drawn.length} strokes, points ${drawn.map((points) => points.length)}, width ${drawn.map((points) => Math.round(width(points)))}` }
  }
  for (const [name, palmAt] of [['the palm lands after the guard', 2200], ['the palm lands first, then the guard', 500]]) {
    const { drawn, told } = await palmBeside({ palmAt, silent: 2900 })
    ok(`${name}: one stroke from first to last point, none of the palm`, drawn.length === 1 && drawn[0].length >= 50 && width(drawn[0]) > 270, told)
  }
  {
    const { drawn, told } = await palmBeside({ palmAt: 6600, silent: 7200 })
    const last = drawn.at(-1) ?? []
    ok('a touch after a long silence counts as a finger again', drawn.length === 3 && width(drawn[1]) > 60, told)
    ok('and the pen that writes on beside it has its ink', last.length >= 35 && width(last) > 185, told)
  }

  // ---- 3. a freeze is no hold ---------------------------------------------------------------------------------
  /** A gentle arc, straight enough to be taken for a line when the pen rests. */
  const arc = (from, i) => [from.x + i * 6, from.y + Math.sin((i / 50) * Math.PI) * 9]
  const bend = (points) => {
    const [ax, ay] = points[0]
    const [bx, by] = points.at(-1)
    return Math.max(...points.map(([x, y]) => Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / Math.hypot(bx - ax, by - ay)))
  }
  for (const frozen of [true, false]) {
    const before = (await strokes()).length
    const from = nextLane()
    await send('mousePressed', ...arc(from, 0))
    for (let i = 1; i <= 30; i += 1) { await send('mouseMoved', ...arc(from, i)); await sleep(8) }
    const stoppedAt = Date.now() / 1000
    await sleep(1100)
    if (frozen) for (let i = 31; i <= 50; i += 1) await send('mouseMoved', ...arc(from, i), { at: stoppedAt + (i - 30) * 0.012 })
    await send('mouseReleased', ...arc(from, frozen ? 50 : 30), frozen ? { at: stoppedAt + 0.26 } : {})
    const [drawn] = await added(before, 1, 'the arc')
    if (frozen) ok('a freeze of 1.1 s: the curve stays as it was drawn', drawn?.length >= 40 && bend(drawn) > 4, `${drawn?.length} points, bend ${drawn ? bend(drawn).toFixed(1) : '-'}`)
    else ok('a real hold of 1.1 s still makes the line straight', Boolean(drawn) && bend(drawn) < 1, `${drawn?.length} points, bend ${drawn ? bend(drawn).toFixed(1) : '-'}`)
  }

  // ---- 4. held where the page grows ----------------------------------------------------------------------------
  {
    const paper = () => page.evaluate(() => { const at = document.querySelector('.unified-paper').getBoundingClientRect(); const view = document.querySelector('.unified-note-view').getBoundingClientRect(); return { bottom: at.bottom, view: view.bottom, height: document.querySelector('.unified-paper').offsetHeight } })
    await page.evaluate(() => { const view = document.querySelector('.unified-note-view'); view.scrollTop = view.scrollHeight })
    await sleep(600)
    // The page has to grow after the pen came down: at its first move, not with the press. How near the bottom that is depends on the page.
    let forced = false
    for (const up of [390, 350, 310, 430, 470]) {
      const before = (await strokes()).length
      await page.evaluate(() => { const view = document.querySelector('.unified-note-view'); view.scrollTop = view.scrollHeight })
      await sleep(400)
      const sheet = await paper()
      const y = Math.min(sheet.bottom - up, sheet.view - 60)
      const x = Math.max(box.x, 0) + 160
      await send('mousePressed', x, y, { pointerType: 'pen' })
      await sleep(60)
      const pressed = (await paper()).height
      for (let i = 1; i <= 12; i += 1) { await send('mouseMoved', x + i * 6, y, { pointerType: 'pen' }); await sleep(8) }
      // The pen rests, but goes on telling where it is.
      for (let i = 0; i < 14; i += 1) { await sleep(90); await send('mouseMoved', x + 72, y, { pointerType: 'pen' }) }
      const grown = (await paper()).height - pressed
      await send('mouseReleased', x + 72, y, { pointerType: 'pen' })
      const [line] = await added(before, 1, 'the line at the bottom')
      if (grown <= 0) continue
      forced = true
      const tall = Math.max(...(line ?? [[0, 0]]).map(([, at]) => at)) - Math.min(...(line ?? [[0, 0]]).map(([, at]) => at))
      ok('a line held where the page grows is as flat as it was drawn', Boolean(line) && tall < 2 && Math.abs(width(line) - 72) < 4, `${up} px above the bottom, grown ${grown} px: ${line?.length} points, height ${tall.toFixed(1)}, width ${line ? width(line).toFixed(1) : '-'}`)
      break
    }
    ok('forced: the page grows under a pen that is down', forced)
  }
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `ink-pause-electron: ${failed()} failed` : 'ink-pause-electron: ok')
process.exit(failed() ? 1 : 0)
