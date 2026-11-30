// A handwriting section can be made taller or shorter in keyboard mode too.
//
// Each expanded section that has another header below it shows a height
// handle on its bottom edge (pen mode and keyboard mode). Dragging it, or
// Alt+Arrow on the focused handle, moves the next header and everything below
// it. Ink and text above stay on their paper pixel. A shrink stops at the
// lowest ink of the body. One undo step per resize, shared with the pen
// history (Ctrl+Z on the focused handle in keyboard mode).
//
// Part 1 is pure (lib/inkSections.ts). Part 2 drives the real app (Electron
// under Xvfb, keyboard mode) over CDP with a mouse drag on a synthetic note.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core
// (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips part 2.
//   FANOTES_SECTION_RESIZE_SHOTS=<dir>  save before/after screenshots there
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')

// ── Part 1: the plan ────────────────────────────────────────────────────────
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const lib = await server.ssrLoadModule('/src/lib/inkSections.ts')
await server.close()
const { SECTION_BODY_MARGIN_PX, SECTION_MIN_BODY_PX, applyBodyResize, minBodyHeightPx, planBodyResize, sectionPoint } = lib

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
  const floor = Math.max(SECTION_MIN_BODY_PX, 560 - 300 + SECTION_BODY_MARGIN_PX)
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
console.log('section resize plan: ok')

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
  process.exit(0)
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
  settings: { uiLanguage: 'de', autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, lastOpenNotePath: 'Probe.famd' },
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
    try { browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`) } catch { await sleep(250) }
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
