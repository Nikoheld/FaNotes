// Real Electron: a text box placed on a handwriting sheet keeps its place among the ink when sections are inserted,
// resized, folded, unfolded and moved, the way placed pictures do (check-section-pictures-electron.mjs).
//   Regression (found on Kanti+, same on desktop): every section edit moved the ink, the bands and the pictures,
//   never the text boxes. A box stayed on its paper pixel, so after an insert or a height change it sat over other
//   ink, a fold left it on top of the next section, and a moved section left its boxes behind.
// The gestures are the user's: the fold arrow, a mouse drag of the height bar, the "Abschnitt" tool and a tap on the
// sheet, a mouse drag of a header's move grip. Positions are read on screen (sheet px from the band overlay) and
// from the saved note.
//   1. folding "Eins" hides its box; the box in the header of "Zwei" and the one in its body move up with it
//   2. unfolding puts every box back where it was; then text typed into the box in "Eins" (click, keys) survives
//      folding "Eins" right away and unfolding it, on screen and in the saved note, exactly as typed
//   3. dragging the height bar of "Eins" down moves the boxes of "Zwei" down; Ctrl+Z and Ctrl+Shift+Z move them
//      back and forth with the ink
//   4. a section inserted above the box in "Zwei" (pen mode, tool menu, tap) pushes that box down with the ink
//   5. dragging "Zwei" above "Eins" by its move grip takes each section's boxes along; the box now in the new section
//      stays with it
//   6. a folded box stays folded after reopening the note (the saved fold holds its place); unfolding brings it
//      back beside its own section. No box lost its text, no stand-in was saved as ink.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   SECTION_TEXT_SHOTS=<dir>  keep the screenshots there
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`section text boxes: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section text boxes: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const near = (a, b, slack = 3) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= slack

// The sheet, in sheet px (W wide, H tall):
//   "Eins" 100 (body 172): ink 200 and 300, box "tf-a" at 230 in the body
//   "Zwei" 440 (body 512): box "tf-h" at 448 in the header, ink 560 and 900, box "tf-b" at 700 in the body
// The boxes have no basis (`aspect`), like boxes of older files: y is a fraction of the sheet height, so they land on
// the same sheet px whatever width the pane gives the sheet on open. A section edit gives a moved box its basis.
const W = 900
const H = 2400
const BOX = { 'tf-a': 230, 'tf-h': 448, 'tf-b': 700 }
const at = '2026-11-01T00:00:00.000Z'
const pt = (x, y) => ({ x, y: y / H, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
const stroke = (y) => ({ color: '#000000', baseWidth: 4, pressureEnabled: true, points: [pt(0.1, y), pt(0.2, y + 24), pt(0.3, y)] })
const TEXTS = { 'tf-a': 'Alpha im Abschnitt Eins', 'tf-h': 'Kopf von Zwei', 'tf-b': 'Beta im Abschnitt Zwei\nzweite Zeile' }
// y is a fraction of the sheet height at the basis `aspect` (height / width): the box sits y * aspect sheet widths down.
const box = (id, x) => ({ id, page: 1, x, y: BOX[id] / H, width: 0.3, text: TEXTS[id], fontSize: 16, updatedAt: Date.parse(at) })
const profile = createProfile('section-text-', { lastOpenNotePath: 'Boxen.famd', diagnosticsEnabled: false })
const notePath = path.join(profile.vault, 'Boxen.famd')
fs.writeFileSync(notePath, serializeFamd('# Boxen\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Boxen', paperStyle: 'grid', sourceWidth: W, sourceHeight: H, createdAt: at, updatedAt: at,
    strokes: [stroke(200), stroke(300), stroke(560), stroke(900)],
    sections: [
      { id: 's1', top: 100 / H, bodyTop: 172 / H, collapsed: false, title: 'Eins', hidden: null },
      { id: 's2', top: 440 / H, bodyTop: 512 / H, collapsed: false, title: 'Zwei', hidden: null },
    ],
  },
  paperStyle: 'grid',
  textFields: [box('tf-a', 0.55), box('tf-h', 0.6), box('tf-b', 0.55)],
}))
const shots = process.env.SECTION_TEXT_SHOTS || profile.temporary
fs.mkdirSync(shots, { recursive: true })
const readNote = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload
/** The saved note: sheet height, section edges by title (sheet px), stroke tops, text boxes by id (top in sheet px; the paper is as wide as the sheet). */
const readSaved = () => {
  try {
    const payload = readNote()
    const h = payload.ink.sourceHeight
    const w = payload.ink.sourceWidth
    return {
      h,
      raw: payload,
      sections: Object.fromEntries((payload.ink.sections ?? []).map((section) => [section.title, { top: section.top * h, collapsed: section.collapsed, hidden: section.hidden }])),
      strokes: payload.ink.strokes.map((entry) => Math.min(...entry.points.map((point) => point.y * h))),
      boxes: Object.fromEntries((payload.textFields ?? []).map((field) => [field.id, { top: field.y * (field.aspect ?? h / w) * w, text: field.text }])),
    }
  } catch { return null }
}
const savedWhen = async (predicate, timeout = 12_000) => {
  const deadline = Date.now() + timeout
  let last = readSaved()
  while (Date.now() < deadline) {
    await sleep(300)
    const now = readSaved()
    if (now && predicate(now)) {
      await sleep(600)
      const settled = readSaved()
      if (settled && JSON.stringify(settled.raw) === JSON.stringify(now.raw)) return settled
    }
    if (now) last = now
  }
  return last
}

let app = launch(profile)
let browser = null
try {
  let connected = await connect(app)
  browser = connected.browser
  let page = connected.page
  const ready = async () => {
    await dismissNotices(page)
    await page.waitForFunction(() => document.querySelectorAll('.lw-ink-section-header').length >= 2 && document.querySelectorAll('.note-text-field').length >= 1, null, { timeout: 90_000 })
    await sleep(2500)
  }
  await ready()

  /**
   * On screen, in screen px from the top of the sheet (the band overlay is the sheet): header tops by title, text box
   * tops by id (null when not shown), and `scale`, screen px per sheet px of the sheet height `h`.
   */
  const layout = (h = H) => page.evaluate((h) => {
    const overlay = document.querySelector('.lw-ink-sections').getBoundingClientRect()
    const paper = document.querySelector('.unified-paper').getBoundingClientRect()
    const px = (top) => top - overlay.top
    const titles = [...document.querySelectorAll('.lw-ink-section-title')].map((el) => { const r = el.getBoundingClientRect(); return { value: el.value ?? el.textContent ?? '', mid: r.top + r.height / 2 } })
    const headers = {}
    for (const el of document.querySelectorAll('.lw-ink-section-header')) {
      const r = el.getBoundingClientRect()
      const title = titles.find((entry) => entry.mid >= r.top && entry.mid <= r.bottom)?.value ?? ''
      headers[title] = px(r.top)
    }
    const boxes = {}
    for (const id of ['tf-a', 'tf-h', 'tf-b']) {
      const area = document.querySelector(`[data-note-text-field="${id}"]`)
      const wrap = area?.closest('.note-text-field')
      const r = wrap?.getBoundingClientRect()
      boxes[id] = r && r.height > 0 && getComputedStyle(wrap).opacity !== '0' ? px(r.top) : null
    }
    return { headers, boxes, paperOffset: overlay.top - paper.top, scale: overlay.height / h }
  }, h)
  const shot = (name) => page.screenshot({ path: path.join(shots, `text-${name}.png`) })
  /** Scrolls so `y` (screen px from the sheet top, as `layout` gives it) sits at `fraction` of the view. */
  const reveal = async (y, fraction = 0.5) => {
    await page.evaluate(({ y, fraction }) => {
      const overlay = document.querySelector('.lw-ink-sections').getBoundingClientRect()
      const view = document.querySelector('.unified-note-view')
      const box = view.getBoundingClientRect()
      view.scrollTop += overlay.top + y - (box.top + box.height * fraction)
    }, { y, fraction })
    await sleep(400)
  }
  const sheetTop = () => page.evaluate(() => document.querySelector('.lw-ink-sections').getBoundingClientRect().top)
  const toggle = async (title) => {
    const index = await page.evaluate((title) => {
      const headers = [...document.querySelectorAll('.lw-ink-section-header')]
      const titles = [...document.querySelectorAll('.lw-ink-section-title')]
      const titleOf = (header) => { const r = header.getBoundingClientRect(); return titles.find((el) => { const t = el.getBoundingClientRect(); const mid = t.top + t.height / 2; return mid >= r.top && mid <= r.bottom })?.value ?? '' }
      const header = headers.find((entry) => titleOf(entry) === title)
      const toggles = [...document.querySelectorAll('.lw-ink-section-toggle')]
      const hr = header.getBoundingClientRect()
      return toggles.findIndex((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 >= hr.top && r.top + r.height / 2 <= hr.bottom })
    }, title)
    await page.locator('.lw-ink-section-toggle').nth(index).scrollIntoViewIfNeeded()
    await page.locator('.lw-ink-section-toggle').nth(index).click({ force: true })
    await sleep(1500)
  }
  /** A mouse drag from (x, y) by dy screen px in small steps, like a hand. */
  const drag = async (x, y, dy) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let step = 1; step <= 14; step += 1) { await page.mouse.move(x, y + dy * step / 14); await sleep(30) }
    await sleep(150)
    await page.mouse.up()
    await sleep(1200)
  }

  const start = await layout()
  await shot('1-start')
  check('the three boxes and both bands are on the sheet', ['tf-a', 'tf-h', 'tf-b'].every((id) => start.boxes[id] !== null) && start.headers.Eins !== undefined && start.headers.Zwei !== undefined, JSON.stringify(start))
  check('the bands overlay starts where the paper starts (boxes and ink share one origin)', near(start.paperOffset, 0, 1), String(start.paperOffset))
  check('each box shows where it was placed (in its section)', Object.entries(BOX).every(([id, y]) => near(start.boxes[id], y * start.scale, 4)) && near(start.headers.Eins, 100 * start.scale, 3) && near(start.headers.Zwei, 440 * start.scale, 3), JSON.stringify({ boxes: start.boxes, headers: start.headers, scale: start.scale }))

  // ── 1. Fold "Eins" ───────────────────────────────────────────────────────────────────────────────────────────
  await toggle('Eins')
  const folded = await layout()
  await shot('2-folded')
  const lift = start.headers.Zwei - folded.headers.Zwei
  check('folding "Eins" pulls "Zwei" up', lift > 100, JSON.stringify({ lift }))
  check('the box in the folded body folds away with it (not left on top of "Zwei")', folded.boxes['tf-a'] === null, JSON.stringify(folded.boxes))
  check('the box in the header of "Zwei" moves up with that header', near(start.boxes['tf-h'] - folded.boxes['tf-h'], lift), JSON.stringify({ was: start.boxes['tf-h'], now: folded.boxes['tf-h'], lift }))
  check('the box in the body of "Zwei" moves up with its ink', near(start.boxes['tf-b'] - folded.boxes['tf-b'], lift), JSON.stringify({ was: start.boxes['tf-b'], now: folded.boxes['tf-b'], lift }))
  const foldSaved = await savedWhen((state) => state.sections.Eins?.collapsed && state.sections.Eins.hidden?.textFields?.length)
  check('the saved fold keeps the place of the folded box', foldSaved?.sections.Eins?.hidden?.textFields?.[0]?.id === 'tf-a', JSON.stringify(foldSaved?.sections.Eins?.hidden))

  // ── 2. Unfold ────────────────────────────────────────────────────────────────────────────────────────────────
  await toggle('Eins')
  const unfolded = await layout()
  check('unfolding brings every box back where it was', ['tf-a', 'tf-h', 'tf-b'].every((id) => near(unfolded.boxes[id], start.boxes[id])), JSON.stringify({ start: start.boxes, now: unfolded.boxes }))

  // Type into the box in "Eins", then fold "Eins" straight away (the click on the arrow ends the typing) and unfold.
  const typedText = `${TEXTS['tf-a']} – noch getippt äöü`
  const areaOf = (id) => page.locator(`textarea[data-note-text-field="${id}"]`)
  const areaValue = (id) => page.evaluate((id) => document.querySelector(`textarea[data-note-text-field="${id}"]`)?.value ?? null, id)
  // A click on the shown text of the box starts editing it, as for a user.
  const shown = page.locator('.note-text-field', { has: areaOf('tf-a') }).locator('.note-text-field-render')
  await shown.scrollIntoViewIfNeeded()
  await shown.click()
  await sleep(400)
  check('the click opens the box for typing', await page.evaluate(() => document.activeElement?.matches?.('textarea[data-note-text-field="tf-a"]') ?? false))
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' – noch getippt äöü', { delay: 25 })
  check('the keys land in the box', await areaValue('tf-a') === typedText, JSON.stringify(await areaValue('tf-a')))
  await toggle('Eins')
  const typedFolded = await layout()
  check('folding right after typing hides the box with its body', typedFolded.boxes['tf-a'] === null, JSON.stringify(typedFolded.boxes))
  const typedSaved = await savedWhen((state) => state.sections.Eins?.collapsed && state.boxes['tf-a']?.text === typedText)
  check('the typed text is saved while the box is folded away', typedSaved?.boxes['tf-a']?.text === typedText, JSON.stringify(typedSaved?.boxes['tf-a']))
  await toggle('Eins')
  check('unfolding shows the typed text exactly', await areaValue('tf-a') === typedText, JSON.stringify(await areaValue('tf-a')))
  const typedBack = await layout()
  check('and the box is back in its place', near(typedBack.boxes['tf-a'], start.boxes['tf-a']), JSON.stringify({ was: start.boxes['tf-a'], now: typedBack.boxes['tf-a'] }))
  const typedOpen = await savedWhen((state) => !state.sections.Eins?.collapsed && state.boxes['tf-a']?.text === typedText)
  check('the saved note holds the typed text after the unfold', typedOpen?.boxes['tf-a']?.text === typedText, JSON.stringify(typedOpen?.boxes['tf-a']))
  TEXTS['tf-a'] = typedText

  // ── 3. Drag the height bar of "Eins" down; undo; redo ───────────────────────────────────────────────────────
  await reveal(start.headers.Zwei, 0.4)
  const bar = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('.lw-ink-section-height')].map((node) => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
    return bars.sort((a, b) => a.y - b.y)[0] ?? null
  })
  check('the height bar of "Eins" is on screen', Boolean(bar))
  const beforeResize = await savedWhen(() => true, 1500)
  if (bar) await drag(bar.x, bar.y, 120)
  const resized = await layout()
  await shot('3-taller')
  const grow = resized.headers.Zwei - unfolded.headers.Zwei
  check('dragging the bar down 120 px makes "Eins" taller by 120 px', near(grow, 120, 6), JSON.stringify({ grow }))
  check('the box in "Eins" stays where it is', near(resized.boxes['tf-a'], unfolded.boxes['tf-a']), JSON.stringify({ was: unfolded.boxes['tf-a'], now: resized.boxes['tf-a'] }))
  check('the boxes of "Zwei" move down with its header and ink', near(resized.boxes['tf-h'] - unfolded.boxes['tf-h'], grow) && near(resized.boxes['tf-b'] - unfolded.boxes['tf-b'], grow), JSON.stringify({ grow, h: resized.boxes['tf-h'] - unfolded.boxes['tf-h'], b: resized.boxes['tf-b'] - unfolded.boxes['tf-b'] }))
  const afterResize = await savedWhen((state) => state.h > beforeResize.h + 4)
  // The lowest stroke is the one at 900 (an unfold puts the folded strokes at the end of the list).
  const lowest = (state) => Math.max(...state.strokes)
  check('the saved box below moved by the same px as the saved ink below', afterResize.h > beforeResize.h && near(afterResize.boxes['tf-b'].top - beforeResize.boxes['tf-b'].top, lowest(afterResize) - lowest(beforeResize), 1), JSON.stringify({ box: afterResize.boxes['tf-b'].top - beforeResize.boxes['tf-b'].top, ink: lowest(afterResize) - lowest(beforeResize) }))
  await page.keyboard.press('Control+z')
  await sleep(1200)
  const undone = await layout()
  check('Ctrl+Z puts the boxes of "Zwei" back with the ink', near(undone.headers.Zwei, unfolded.headers.Zwei) && near(undone.boxes['tf-h'], unfolded.boxes['tf-h']) && near(undone.boxes['tf-b'], unfolded.boxes['tf-b']), JSON.stringify({ want: unfolded.boxes, now: undone.boxes }))
  await page.keyboard.press('Control+Shift+z')
  await sleep(1200)
  const redone = await layout()
  check('Ctrl+Shift+Z moves them down again', near(redone.boxes['tf-b'], resized.boxes['tf-b']) && near(redone.boxes['tf-h'], resized.boxes['tf-h']), JSON.stringify({ want: resized.boxes, now: redone.boxes }))

  // ── 4. Insert a section above the box in "Zwei" (pen mode, tool menu, tap on the sheet) ─────────────────────
  await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 }).catch(() => {})
  await sleep(600)
  const beforeInsert = await layout()
  const savedBeforeInsert = await savedWhen(() => true, 1500)
  // Between the first stroke of the body (560 sheet px plus the growth above) and the box.
  const tapY = beforeInsert.boxes['tf-b'] - 90
  await reveal(tapY, 0.5)
  await page.locator('.lw-draw-toolbar button[aria-label="Mehr Werkzeuge"]').first().click()
  await page.locator('[role="menuitem"][aria-label="Abschnitt"]').first().click()
  await sleep(300)
  {
    const sheet = await page.evaluate(() => { const r = document.querySelector('.lw-ink-sections').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width } })
    await page.mouse.click(sheet.left + sheet.width * 0.4, sheet.top + tapY)
  }
  const inserted = await savedWhen((state) => Object.keys(state.sections).length === 3)
  const added = inserted.h - savedBeforeInsert.h
  const afterInsert = await layout(inserted.h)
  await shot('4-inserted')
  check('a section was inserted with the tool', Object.keys(inserted.sections).length === 3 && added > 60, JSON.stringify({ sections: Object.keys(inserted.sections), added }))
  check('the box below the new header moves down by the inserted height, like the ink below it', near(afterInsert.boxes['tf-b'] - beforeInsert.boxes['tf-b'], added * afterInsert.scale) && near(lowest(inserted) - lowest(savedBeforeInsert), added, 1), JSON.stringify({ box: afterInsert.boxes['tf-b'] - beforeInsert.boxes['tf-b'], ink: lowest(inserted) - lowest(savedBeforeInsert), added, scale: afterInsert.scale }))
  check('the boxes above the new header stay', near(afterInsert.boxes['tf-a'], beforeInsert.boxes['tf-a']) && near(afterInsert.boxes['tf-h'], beforeInsert.boxes['tf-h']), JSON.stringify({ before: beforeInsert.boxes, after: afterInsert.boxes }))
  check('the box is below the new header, not under it', afterInsert.boxes['tf-b'] > afterInsert.headers[''] + 72 * afterInsert.scale - 4, JSON.stringify({ box: afterInsert.boxes['tf-b'], header: afterInsert.headers[''] }))
  check('the saved box below moved like the saved ink', near(inserted.boxes['tf-b'].top - savedBeforeInsert.boxes['tf-b'].top, added, 1), JSON.stringify({ box: inserted.boxes['tf-b'].top - savedBeforeInsert.boxes['tf-b'].top, added }))

  // ── 5. Drag "Zwei" above "Eins" by its move grip ─────────────────────────────────────────────────────────────
  await reveal(afterInsert.headers.Eins, 0.15)
  const grip = await page.evaluate(() => {
    const grips = [...document.querySelectorAll('.lw-ink-section-move')].map((node) => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
    return grips.sort((a, b) => a.y - b.y)
  })
  const top = await sheetTop()
  const beforeMove = await layout()
  const viewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  // Grip of "Zwei" (the second band from the top), dragged to just below the top of "Eins".
  const zweiGrip = grip[1]
  check('the move grip of "Zwei" is on screen', Boolean(zweiGrip) && zweiGrip.y > 0 && zweiGrip.y < viewport.height, JSON.stringify({ zweiGrip, viewport }))
  if (zweiGrip) await drag(zweiGrip.x, zweiGrip.y, top + beforeMove.headers.Eins + 10 - zweiGrip.y)
  const moved = await layout()
  await shot('5-moved')
  check('"Zwei" is now above "Eins"', moved.headers.Zwei < moved.headers.Eins, JSON.stringify(moved.headers))
  check('the box in the header of "Zwei" moved with it (same distance to its header)', near(moved.boxes['tf-h'] - moved.headers.Zwei, beforeMove.boxes['tf-h'] - beforeMove.headers.Zwei), JSON.stringify({ was: beforeMove.boxes['tf-h'] - beforeMove.headers.Zwei, now: moved.boxes['tf-h'] - moved.headers.Zwei }))
  // Since the insert, "tf-b" is in the body of the new section below "Zwei", which did not move.
  check('the box in the new section stays with that section', near(moved.boxes['tf-b'] - moved.headers[''], beforeMove.boxes['tf-b'] - beforeMove.headers['']) && near(moved.headers[''], beforeMove.headers['']), JSON.stringify({ was: beforeMove.boxes['tf-b'] - beforeMove.headers[''], now: moved.boxes['tf-b'] - moved.headers[''] }))
  check('the box of "Eins" moved with it', near(moved.boxes['tf-a'] - moved.headers.Eins, beforeMove.boxes['tf-a'] - beforeMove.headers.Eins), JSON.stringify({ was: beforeMove.boxes['tf-a'] - beforeMove.headers.Eins, now: moved.boxes['tf-a'] - moved.headers.Eins }))

  // ── 6. Fold "Eins", reopen the app, unfold ──────────────────────────────────────────────────────────────────
  await toggle('Eins')
  const foldedAgain = await layout()
  check('folding the moved "Eins" hides its box again', foldedAgain.boxes['tf-a'] === null)
  const savedFold = await savedWhen((state) => state.sections.Eins?.collapsed && state.sections.Eins.hidden?.textFields?.some((entry) => entry.id === 'tf-a'))
  check('the saved fold holds the box place', savedFold?.sections.Eins?.hidden?.textFields?.some((entry) => entry.id === 'tf-a'), JSON.stringify(savedFold?.sections.Eins?.hidden?.textFields))
  await stop(app, browser)
  app = launch(profile)
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await ready()
  const reopened = await layout()
  check('after reopening, the folded box is still folded away', reopened.boxes['tf-a'] === null, JSON.stringify(reopened.boxes))
  check('after reopening, the other boxes show', reopened.boxes['tf-h'] !== null && reopened.boxes['tf-b'] !== null)
  await toggle('Eins')
  const back = await layout()
  await shot('6-reopened-unfolded')
  check('unfolding after reopening brings the box back beside its own section', back.boxes['tf-a'] !== null && near(back.boxes['tf-a'] - back.headers.Eins, moved.boxes['tf-a'] - moved.headers.Eins), JSON.stringify({ was: moved.boxes['tf-a'] - moved.headers.Eins, now: back.boxes['tf-a'] - back.headers.Eins }))

  // Nothing lost.
  const final = await savedWhen((state) => !state.sections.Eins?.collapsed)
  check('every box is still in the note with its text unchanged', Object.entries(TEXTS).every(([id, text]) => final.boxes[id]?.text === text), JSON.stringify(final.boxes))
  const hiddenInk = (final.raw.ink.sections ?? []).reduce((sum, section) => sum + (section.hidden?.strokes?.length ?? 0), 0)
  check('every stroke is still in the note', final.raw.ink.strokes.length + hiddenInk === 4, JSON.stringify({ live: final.raw.ink.strokes.length, hiddenInk }))
  check('no stand-in for a text box was saved as ink', !JSON.stringify(final.raw.ink).includes('sheetTextFieldId'))
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.stack : String(error))
} finally {
  await stop(app, browser)
  if (!process.env.SECTION_TEXT_SHOTS) profile.dispose()
}
console.log(`section text boxes: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
