// A handwriting section can be made taller or shorter in keyboard mode too.
//
// Each expanded section that has another header below it shows a height
// handle on its bottom edge (pen mode and keyboard mode). Dragging it, or
// Alt+Arrow on the focused handle, moves the next header and everything below
// it. Ink and text above stay on their paper pixel. A shrink stops at the
// lowest ink of the body. One undo step per resize, shared with the pen
// history (Ctrl+Z on the focused handle in keyboard mode).
//
// The move grip on a section header works in both modes too: dragged into the
// free room above, the section and everything below it move up (one undo step);
// dragged further, past the section above, the two swap places.
//
// Part 1 is pure (lib/inkSections.ts). Part 2 drives the real app (Electron
// under Xvfb, keyboard mode) over CDP with a mouse drag on a synthetic note.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core
// (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips part 2.
//   FANOTES_SECTION_RESIZE_SHOTS=<dir>  save before/after screenshots there
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')

// ── Part 1: the plan ────────────────────────────────────────────────────────
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const lib = await server.ssrLoadModule('/src/lib/inkSections.ts')
await server.close()
const { SECTION_BODY_MARGIN_PX, SECTION_MIN_BODY_PX, SECTION_RESIZE_MIN_BODY_PX, applyBodyResize, minBodyHeightPx, planBodyResize, planSectionDrag, planSectionRaise, sectionPoint, sectionRaiseLimit } = lib

const SHEET = { width: 1224, height: 2000 }
const px = (y) => y / SHEET.height
const band = (id, top, bodyTop) => ({ id, parentId: null, left: 0, width: 1, top: sectionPoint(0, px(top)), bodyTop: sectionPoint(0, px(bodyTop)), collapsed: false, title: id, hidden: null })
const stroke = (y0, y1) => ({ points: [{ x: 0.2, y: px(y0) }, { x: 0.3, y: px(y1) }] })
{
  const sections = [band('a', 228, 300), band('b', 828, 900)]
  const above = stroke(400, 420)
  const below = stroke(1000, 1010)
  const strokes = [above, below]
  const each = (visit) => strokes.forEach(visit)
  const grow = planBodyResize(strokes, sections, sections[0], px(1128), SHEET)
  assert.equal(grow.deltaPx, 300, 'a drag 300 px below the edge grows the body by 300 px')
  // The page grows first; the remap keeps every point on its paper pixel (0-1 of the taller sheet).
  const remap = SHEET.height / (SHEET.height + 300)
  for (const point of [...strokes.flatMap((entry) => entry.points), ...sections.flatMap((entry) => [entry.top, entry.bodyTop])]) point.y *= remap
  applyBodyResize(grow, sections, { width: SHEET.width, height: SHEET.height + 300 }, each)
  const tall = (y) => Math.round(y * (SHEET.height + 300))
  assert.equal(tall(above.points[0].y), 400, 'ink above the edge does not move')
  assert.equal(tall(sections[1].top.y), 828 + 300, 'the next header moves with the edge')
  assert.equal(tall(below.points[0].y), 1300, 'ink below the edge moves with it')
  const cap = planBodyResize(strokes, sections, sections[0], px(5000), SHEET, 120)
  assert.equal(cap.deltaPx, 120, 'the growth is capped by the room the page has left')
}
{
  const sections = [band('a', 228, 300), band('b', 828, 900)]
  const strokes = [stroke(400, 560)]
  const shrink = planBodyResize(strokes, sections, sections[0], px(0), SHEET)
  const floor = Math.max(SECTION_RESIZE_MIN_BODY_PX, 560 - 300 + SECTION_BODY_MARGIN_PX)
  assert.equal(shrink.deltaPx, Math.round(floor - 528), `a shrink stops at the lowest ink plus the margin (${floor} px body)`)
  // A drag asks once for the floor and passes it on: the same plan, without scanning the strokes again.
  const known = minBodyHeightPx(strokes, sections, sections[0], SHEET)
  assert.deepEqual(planBodyResize(strokes, sections, sections[0], px(0), SHEET, Number.POSITIVE_INFINITY, known), shrink, 'a known floor gives the same plan')
  const scanned = { count: 0 }
  const counting = [{ get points() { scanned.count += 1; return strokes[0].points } }]
  planBodyResize(counting, sections, sections[0], px(0), SHEET, Number.POSITIVE_INFINITY, known)
  assert.equal(scanned.count, 0, 'a known floor does not touch the strokes')
  assert.equal(planBodyResize(strokes, [band('a', 228, 300)], band('a', 228, 300), px(900), SHEET), null, 'the last section has no bottom edge to move')
  const collapsed = { ...band('a', 228, 300), collapsed: true }
  assert.equal(planBodyResize([], [collapsed, band('b', 828, 900)], collapsed, px(900), SHEET), null, 'a collapsed section does not resize')
}
{
  // Owner: "New height in sections still can't be moved upwards". The insert height (144 px) was also the floor
  // of a drag, so a freshly inserted body could not shrink at all and a larger empty one stopped at 144 px.
  assert.ok(SECTION_RESIZE_MIN_BODY_PX < SECTION_MIN_BODY_PX && SECTION_RESIZE_MIN_BODY_PX >= 16, 'the drag floor is below the insert height and keeps the 16 px bar grabbable')
  const inserted = [band('a', 228, 300), band('b', 300 + SECTION_MIN_BODY_PX, 372 + SECTION_MIN_BODY_PX)]
  const up = planBodyResize([], inserted, inserted[0], px(300 + SECTION_MIN_BODY_PX - 100), SHEET)
  assert.equal(up?.deltaPx, -100, 'an empty body at the insert height shrinks by a 100 px drag up')
  const empty = [band('a', 228, 300), band('b', 828, 900)]
  assert.equal(planBodyResize([], empty, empty[0], px(0), SHEET).deltaPx, SECTION_RESIZE_MIN_BODY_PX - 528, 'an empty body shrinks down to the drag floor')
  const short = [band('a', 228, 300), band('b', 320, 392)]
  assert.equal(planBodyResize([], short, short[0], px(0), SHEET), null, 'a body already below the floor is not forced taller')
  // A handwritten title can reach into the body: the next header stops below it.
  const title = stroke(240, 330)
  assert.equal(Math.round(minBodyHeightPx([title], empty, empty[0], SHEET)), 330 - 300 + SECTION_BODY_MARGIN_PX, 'ink from the header that reaches into the body counts')
  assert.equal(minBodyHeightPx([stroke(240, 280)], empty, empty[0], SHEET), SECTION_RESIZE_MIN_BODY_PX, 'ink that stays in the header does not')
  const sub = { ...band('s', 600, 648), parentId: 'a' }
  const nested = [band('a', 228, 300), sub, band('b', 828, 900)]
  assert.equal(planBodyResize([], nested, sub, px(0), SHEET).deltaPx, SECTION_RESIZE_MIN_BODY_PX - 180, 'a subsection shrinks to the drag floor too')
  assert.equal(planBodyResize([], nested, nested[0], px(0), SHEET).deltaPx, SECTION_RESIZE_MIN_BODY_PX - 300, 'so does a section whose body ends at its subsection')
}
console.log('section resize plan: ok')
{
  const sections = [band('a', 228, 300), band('b', 828, 900)]
  const inA = stroke(400, 420)
  const inB = stroke(1000, 1010)
  const strokes = [inA, inB]
  const limit = sectionRaiseLimit(strokes, sections, sections[1], SHEET)
  const floor = 300 + Math.max(SECTION_RESIZE_MIN_BODY_PX, 420 - 300 + SECTION_BODY_MARGIN_PX)
  assert.equal(Math.round(limit * SHEET.height), Math.round(floor), 'a header moves up to the ink of the body above plus the margin')
  assert.equal(sectionRaiseLimit(strokes, sections, sections[0], SHEET), 0, 'the top section can move to the top of an empty page')
  const note = stroke(40, 100)
  assert.equal(Math.round(sectionRaiseLimit([note], sections, sections[0], SHEET) * SHEET.height), Math.round(100 + SECTION_BODY_MARGIN_PX), 'it stops below the ink above it')
  assert.equal(sectionRaiseLimit([stroke(200, 220)], sections, sections[0], SHEET), sections[0].top.y, 'ink right above the header leaves no room and never pushes it down')
  const folded = [{ ...band('a', 228, 300), collapsed: true }, band('b', 300, 372)]
  assert.equal(planSectionRaise([], folded, folded[1], 0, SHEET), null, 'no room under a collapsed section')
  assert.equal(planSectionRaise(strokes, sections, sections[1], px(900), SHEET), null, 'a raise never moves down')

  const drag = (pointerPx, topPx) => planSectionDrag(strokes, sections, 'b', px(pointerPx), px(topPx), SHEET)
  const room = drag(714, 678)
  assert.equal(room.kind, 'raise', 'a drop into the free room moves the section there')
  assert.equal(room.plan.deltaPx, -150)
  assert.equal(drag(floor - 4, floor - 40).plan.deltaPx, Math.round(floor - 828), 'a small overshoot stops at the limit')
  assert.deepEqual(drag(260, 224), { kind: 'reorder', toIndex: 0 }, 'a drop onto the section above swaps them')
  assert.equal(drag(900, 864), null, 'a short drag down changes nothing')
  assert.deepEqual(planSectionDrag(strokes, sections, 'a', px(1100), px(1064), SHEET), { kind: 'reorder', toIndex: 1 }, 'dragging down still reorders')
  const tight = [{ ...band('a', 228, 300), collapsed: true }, band('b', 300, 372)]
  assert.deepEqual(planSectionDrag([], tight, 'b', px(250), px(214), SHEET), { kind: 'reorder', toIndex: 0 }, 'without room, passing the middle of the section above swaps')

  applyBodyResize(room.plan, sections, SHEET, (visit) => strokes.forEach(visit))
  const at = (point) => Math.round(point.y * SHEET.height)
  assert.deepEqual([at(inA.points[0]), at(sections[0].top), at(sections[1].top), at(sections[1].bodyTop), at(inB.points[0])], [400, 228, 678, 750, 850], 'the section moves up with its ink; what is above stays')
}
console.log('section move up plan: ok')

// ── Part 2: the app ─────────────────────────────────────────────────────────
const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`section resize keyboard: app part skipped (${missing})`)
  process.exit(77)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const at = '2026-11-01T00:00:00.000Z'
const noteText = '# Probe\n\nText davor.\n\n## Thema\n\nText danach.\n'
const ink = (y0) => ({
  color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner',
  points: Array.from({ length: 24 }, (_, k) => ({ x: 0.2 + k * 0.01, y: px(y0 + k * 4), t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
})
const secs = [
  { id: 's0', top: px(228), bodyTop: px(300), collapsed: false, title: 'Eins', hidden: null },
  { id: 's1', top: px(828), bodyTop: px(900), collapsed: false, title: 'Zwei', hidden: null },
]
const inkPage = { schemaVersion: 1, title: 'Seite', paperStyle: 'grid', sourceWidth: SHEET.width, sourceHeight: SHEET.height, createdAt: at, updatedAt: at, strokes: [ink(400), ink(1000)], sections: secs }

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-section-resize-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
const notePath = path.join(vault, 'Probe.famd')
fs.writeFileSync(notePath, serializeFamd(noteText, { ...emptyFamdPayload(at), ink: inkPage, paperStyle: 'grid', textFields: [] }))
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, lastOpenNotePath: 'Probe.famd' },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const port = 19_400 + Math.floor(Math.random() * 90)
const child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x900x24', executable, root, `--remote-debugging-port=${port}`, '--no-sandbox', '--force-device-scale-factor=1'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const failures = []
const expect = (ok, message) => { if (!ok) failures.push(message) }
const near = (actual, wanted, tolerance, message) => expect(Math.abs(actual - wanted) <= tolerance, `${message}: got ${actual}, wanted ${wanted} ±${tolerance}`)
const shots = process.env.FANOTES_SECTION_RESIZE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
let browser
try {
  for (let tries = 0; tries < 240 && !browser; tries += 1) {
    try { browser = await connectApp(playwright.chromium, port) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-600)}`)
  }
  if (!browser) throw new Error('Electron did not open a debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !candidate.url().startsWith('devtools')) ?? null
    if (!page) await sleep(250)
  }
  if (!page) throw new Error('no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.paper-view .unified-paper canvas') && document.querySelectorAll('.lw-ink-section-height').length), null, { timeout: 90_000 })
  await sleep(1500)

  const measure = () => page.evaluate(() => {
    const paper = document.querySelector('.paper-view .unified-paper')
    const box = paper.getBoundingClientRect()
    const slots = [...document.querySelectorAll('.paper-view .lw-ink-section-title-slot')].map((slot) => Math.round(slot.getBoundingClientRect().top - box.top))
    const handles = [...document.querySelectorAll('.paper-view .lw-ink-section-height')].map((handle) => { const r = handle.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: Math.round(r.bottom - box.top), now: handle.getAttribute('aria-valuenow') } })
    const line = document.querySelector('.paper-view .cm-line')
    return { paperHeight: Math.round(box.height), slots, handles, text: document.querySelector('.paper-view .cm-content')?.textContent ?? '', lineTop: Math.round((line?.getBoundingClientRect().top ?? 0) - box.top), mode: document.querySelector('.paper-view .lw-drawing-board')?.className ?? '' }
  })
  // Screenshots: the notice out of the way, the first section's bottom edge in view.
  let shotScroll = null
  const shot = async (name) => {
    if (!shots) return
    shotScroll = await page.evaluate((fixed) => {
      for (const button of document.querySelectorAll('button')) if (button.textContent?.trim() === 'OK' && button.closest('[class*="notice"], [class*="toast"], [role="dialog"], [role="status"]')) button.click()
      const scroller = document.querySelector('.paper-view .unified-note-view') ?? document.querySelector('.unified-note-view')
      const edge = document.querySelector('.paper-view .lw-ink-section-height')
      if (!scroller || !edge) return fixed
      // The first shot puts the edge 460 px down; the others keep that scroll, so the change shows.
      if (fixed === null) return (scroller.scrollTop += edge.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 460)
      scroller.scrollTop = fixed
      return fixed
    }, shotScroll)
    await sleep(400)
    await page.screenshot({ path: path.join(shots, name) })
  }
  const savedInk = async (predicate) => {
    for (let tries = 0; tries < 60; tries += 1) {
      try {
        const { payload } = parseFamd(fs.readFileSync(notePath, 'utf8'))
        if (payload?.ink && predicate(payload.ink)) return payload.ink
      } catch { /* the autosave may be writing */ }
      await sleep(500)
    }
    return null
  }
  const rel = (page_, which) => {
    const height = page_.sourceHeight
    const stroke = page_.strokes[which]
    const section = page_.sections[which]
    return { offset: Math.round(stroke.points[0].y * height - section.bodyTop * height), bodyTop: Math.round(section.bodyTop * height), top: Math.round(section.top * height), height }
  }

  const before = await measure()
  expect(before.mode.includes('is-writing-mode') && !before.mode.includes('is-input-active'), `the board is not in pen mode (${before.mode})`)
  expect(before.handles.length === 1, `one height handle in keyboard mode (the last section has no bottom edge), got ${before.handles.length}`)
  expect(before.text.includes('Text davor.') && before.text.includes('Text danach.'), 'the note text is shown')
  await shot('keyboard-mode-before.png')
  const inkBefore = await savedInk((saved) => saved.strokes.length === 2)
  expect(Boolean(inkBefore), 'the synthetic note is saved')
  const aBefore = rel(inkBefore, 0)
  const bBefore = rel(inkBefore, 1)

  // Drag the handle 200 px down with the mouse.
  const handle = (await measure()).handles[0]
  await page.mouse.move(handle.x, handle.y)
  await page.mouse.down()
  for (let step = 1; step <= 10; step += 1) { await page.mouse.move(handle.x, handle.y + step * 20); await sleep(30) }
  await page.mouse.up()
  await sleep(800)
  const grown = await measure()
  near(grown.paperHeight - before.paperHeight, 200, 6, 'the sheet grew by the drag')
  near(grown.slots[1] - before.slots[1], 200, 6, 'the next section header moved down by the drag')
  near(grown.slots[0] - before.slots[0], 0, 1, 'the dragged section header stayed')
  near(grown.lineTop - before.lineTop, 0, 1, 'the first text line stayed')
  expect(grown.text === before.text, 'the note text is unchanged')
  await shot('keyboard-mode-after-drag.png')
  const inkGrown = await savedInk((saved) => saved.sourceHeight > aBefore.height + 150)
  if (!inkGrown) failures.push('the grown sheet was not saved')
  else {
    const a = rel(inkGrown, 0)
    const b = rel(inkGrown, 1)
    near(inkGrown.sourceHeight - aBefore.height, 200, 6, 'saved page height grew')
    expect(a.offset === aBefore.offset && a.bodyTop === aBefore.bodyTop, `ink above the edge kept its place (${aBefore.offset} -> ${a.offset})`)
    near(b.offset, bBefore.offset, 1, 'ink in the section below kept its place inside its section')
    near(b.top - bBefore.top, 200, 6, 'the section below moved by the drag')
  }

  // Undo with the focused handle (keyboard mode).
  const focused = await page.evaluate(() => document.activeElement?.classList.contains('lw-ink-section-height') ?? false)
  expect(focused, 'the handle keeps focus after the drag')
  await page.keyboard.press('Control+z')
  await sleep(800)
  const undone = await measure()
  near(undone.paperHeight, before.paperHeight, 3, 'undo restores the sheet height')
  near(undone.slots[1], before.slots[1], 3, 'undo restores the next header')
  expect(undone.text === before.text, 'the note text is unchanged after undo')
  await shot('keyboard-mode-after-undo.png')
  const inkUndone = await savedInk((saved) => Math.abs(saved.sourceHeight - aBefore.height) < 4)
  if (!inkUndone) failures.push('the undone sheet was not saved')
  else {
    near(rel(inkUndone, 1).top, bBefore.top, 2, 'saved: undo restores the section below')
    expect(rel(inkUndone, 0).offset === aBefore.offset && Math.abs(rel(inkUndone, 1).offset - bBefore.offset) <= 1, 'saved: ink inside both sections kept its place after undo')
  }
  await page.keyboard.press('Control+Shift+z')
  await sleep(600)
  near((await measure()).slots[1] - before.slots[1], 200, 6, 'redo repeats the resize')
  await page.keyboard.press('Control+z')
  await sleep(600)

  // Keyboard: Alt+ArrowDown grows by 48 px, Alt+ArrowUp gives it back.
  await page.focus('.paper-view .lw-ink-section-height')
  await page.keyboard.press('Alt+ArrowDown')
  await sleep(500)
  near((await measure()).slots[1] - before.slots[1], 48, 3, 'Alt+ArrowDown grows the section')
  await page.keyboard.press('Alt+ArrowUp')
  await sleep(500)
  near((await measure()).slots[1] - before.slots[1], 0, 3, 'Alt+ArrowUp shrinks it again')

  // A drag far up stops at the lowest ink of the body (ink ends 92 px below the body top).
  const small = await measure()
  await page.mouse.move(small.handles[0].x, small.handles[0].y)
  await page.mouse.down()
  for (let step = 1; step <= 10; step += 1) { await page.mouse.move(small.handles[0].x, small.handles[0].y - step * 60); await sleep(30) }
  await page.mouse.up()
  await sleep(800)
  const shrunk = await measure()
  expect(shrunk.slots[1] < small.slots[1], 'a drag up shrinks the section')
  const bodyPx = shrunk.slots[1] - (aBefore.bodyTop + 0)
  expect(bodyPx >= 92 + SECTION_BODY_MARGIN_PX - 2, `the shrink stops below the lowest ink (body ${bodyPx} px)`)
  expect(shrunk.text === before.text, 'the note text is unchanged after the shrink')
  await shot('keyboard-mode-after-shrink.png')
  await page.keyboard.press('Control+z')
  await sleep(600)
  near((await measure()).slots[1], small.slots[1], 3, 'undo restores the shrink')

  // The move grip in keyboard mode: drag a section up.
  const grip = async (index) => {
    const target = page.locator('.paper-view .lw-ink-section-titles .lw-ink-section-move').nth(index)
    await target.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    await sleep(300)
    const box = await target.boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const dragUp = async (index, distance) => {
    const from = await grip(index)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) { await page.mouse.move(from.x, from.y - step * distance / 10); await sleep(30) }
    await page.mouse.up()
    await sleep(800)
  }
  const grips = await page.evaluate(() => [document.querySelectorAll('.paper-view .lw-ink-section-titles .lw-ink-section-move').length, document.querySelectorAll('.paper-view .lw-ink-section-move').length])
  expect(grips[0] === 2 && grips[1] === 2, `one move grip per section in keyboard mode (${grips})`)
  const still = await measure()
  await shot('keyboard-mode-move-before.png')
  await dragUp(1, 150)
  const raised = await measure()
  near(raised.slots[1] - still.slots[1], -150, 6, 'the dragged section moved up')
  near(raised.slots[0] - still.slots[0], 0, 1, 'the section above stayed')
  near(raised.paperHeight - still.paperHeight, -150, 6, 'the sheet shrank by the move')
  expect(raised.text === before.text, 'the note text is unchanged after the move')
  await shot('keyboard-mode-move-after.png')
  const inkRaised = await savedInk((saved) => saved.sourceHeight < aBefore.height - 100)
  if (!inkRaised) failures.push('the moved section was not saved')
  else {
    expect(rel(inkRaised, 0).offset === aBefore.offset, 'ink above the moved section kept its place')
    near(rel(inkRaised, 1).offset, bBefore.offset, 1, 'ink moved up with its section')
    near(rel(inkRaised, 1).top - bBefore.top, -150, 6, 'saved: the section moved up')
  }
  await page.keyboard.press('Control+z')
  await sleep(800)
  near((await measure()).slots[1], still.slots[1], 3, 'undo moves the section back down')
  await page.keyboard.press('Control+Shift+z')
  await sleep(800)
  near((await measure()).slots[1] - still.slots[1], -150, 6, 'redo repeats the move')
  await page.keyboard.press('Control+z')
  await sleep(800)

  // The top section has no sibling above: it moves into the empty page.
  await dragUp(0, 100)
  near((await measure()).slots[0] - still.slots[0], -100, 6, 'the top section moved up')
  await page.keyboard.press('Control+z')
  await sleep(800)
  near((await measure()).slots[0], still.slots[0], 3, 'undo moves the top section back')
  await page.focus('.paper-view .lw-ink-section-titles .lw-ink-section-move >> nth=1')
  await page.keyboard.press('Alt+ArrowUp')
  await sleep(600)
  near((await measure()).slots[1] - still.slots[1], -48, 3, 'Alt+ArrowUp on the grip moves the section up')
  await page.keyboard.press('Control+z')
  await sleep(600)

  // Dragged past the section above, the two swap.
  const reach = (await measure()).slots[1] - still.slots[0]
  await dragUp(1, reach + 20)
  const swapped = await savedInk((saved) => saved.sections[0]?.title === 'Zwei')
  expect(Boolean(swapped), 'dragging onto the section above swaps the two')
  await dragUp(1, reach + 20)
  expect(Boolean(await savedInk((saved) => saved.sections[0]?.title === 'Eins')), 'and dragging the other one up swaps them back')

  // Typing next to the handle still reaches the text.
  await page.click('.paper-view .cm-line >> nth=0', { position: { x: 4, y: 4 } })
  await page.keyboard.type('X')
  await sleep(200)
  expect((await measure()).text.includes('X'), 'typing in keyboard mode still reaches the note text')
  await page.keyboard.press('Backspace')

  // Pen mode shows the same handle.
  await page.locator('button[title="Stift"], button[aria-label="Stift"]').first().click()
  await sleep(1200)
  const pen = await page.evaluate(() => document.querySelectorAll('.paper-view .lw-ink-sections .lw-ink-section-height').length)
  expect(pen === 1, `pen mode shows the height handle too (${pen})`)
  const penGrips = await page.evaluate(() => document.querySelectorAll('.paper-view .lw-ink-section-move').length)
  expect(penGrips === 2, `pen mode shows one move grip per section (${penGrips})`)
  expect(!page.isClosed(), 'the page is alive')
} catch (error) {
  failures.push(String(error?.stack || error))
} finally {
  try { process.kill(-child.pid) } catch { /* gone */ }
  await sleep(300)
  fs.rmSync(temporary, { recursive: true, force: true })
}
if (failures.length) {
  console.error(failures.map((failure) => `FAIL ${failure}`).join('\n'))
  process.exit(1)
}
console.log('section resize keyboard: ok')
process.exit(0)
