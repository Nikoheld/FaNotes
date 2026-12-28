// The real desktop app (Electron under Xvfb, temp profile, made-up note): the head of the topmost section is dragged as far up
// as it goes, the section is folded, the note closed and opened again, and something is written. Every stroke is still in the
// file, counted from the file. The head used to land a fraction of a px above the page, the section was skipped when the note
// was read, and the next save wrote the page without it and without the handwriting folded away in it.
//   raise     the gesture itself, then undo and redo: the head ends exactly at the top of the page
//   read      notes that hold such a section already (a little above the page, far above it, a subsection, one below the page,
//             handwriting that waits in an open section, a subsection without its section): opening writes nothing, one more
//             stroke is saved and nothing is lost
// CASE=raise runs one. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFileTab, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`section head at the top: skipped (${skip})`); process.exit(77) }
const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const wanted = (process.env.CASE ?? '').split(',').filter(Boolean)
const runs = (name) => !wanted.length || wanted.includes(name)

const [W, H] = [1224, 2800]
const AT = '2026-12-01T08:00:00.000Z'
const stroke = (id, y, h = H) => ({ id, color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', points: Array.from({ length: 12 }, (_, at) => ({ x: 0.15 + at * 0.01, y: (y + at * 2) / h, t: at * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) })
const band = (id, top, more = {}) => ({ id, top: top / H, bodyTop: (top + 72) / H, collapsed: false, title: id, hidden: null, ...more })
const page = (strokes, sections) => serializeFamd('# Probe\n', { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Probe', paperStyle: 'grid', sourceWidth: W, sourceHeight: H, createdAt: AT, updatedAt: AT, strokes, sections }, paperStyle: 'grid' })
const inkOf = (file) => parseFamd(fs.readFileSync(file, 'utf8')).payload.ink
/** Every stroke of a page, wherever it is: on the sheet, folded away, in an entry this app cannot show. */
const countIn = (value) => (Array.isArray(value) ? value.reduce((sum, entry) => sum + countIn(entry), 0)
  : value && typeof value === 'object' ? (Array.isArray(value.points) ? 1 : 0) + ['strokes', 'sections', 'hidden'].reduce((sum, key) => sum + countIn(value[key]), 0) : 0)

const start = async (profile) => {
  const app = launch(profile)
  const { browser, page: window } = await connect(app)
  window.setDefaultTimeout(20_000)
  await dismissNotices(window)
  return { app, browser, window, cdp: await window.context().newCDPSession(window) }
}
const openNote = async ({ window }, name) => {
  await openFileTab(window, name)
  await window.locator('.note-tab.active').filter({ hasText: name }).first().waitFor()
  await window.locator('.paper-view .unified-paper canvas').first().waitFor()
  await sleep(1200)
}
/** One stroke with the pen, `down` layout px below the top of the view. */
const write = async ({ window, cdp }, down = 420) => {
  if (!await window.locator('.lw-drawing-board.is-input-active').count()) await window.locator('button[aria-label="Stift"]').first().click()
  await window.locator('.lw-drawing-board.is-input-active').first().waitFor()
  await sleep(400)
  const box = await window.locator('.paper-view').first().boundingBox()
  const [x, y] = [box.x + box.width * 0.6, box.y + Math.min(down, box.height - 80)]
  const pen = (type, dx) => cdp.send('Input.dispatchMouseEvent', { type, x: x + dx, y: y + dx / 10, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  await pen('mousePressed', 0)
  for (let step = 1; step <= 15; step += 1) { await pen('mouseMoved', step * 6); await sleep(6) }
  await pen('mouseReleased', 90)
}
const saved = async (file, test, what, timeout = 15_000) => {
  await until(() => { try { return test(inkOf(file)) } catch { return false } }, what, timeout).catch(() => undefined)
  await sleep(900)
  return inkOf(file)
}

if (runs('raise')) {
  const profile = createProfile('section-head-top-', { diagnosticsNoticeSeen: true })
  const file = path.join(profile.vault, 'Probe.famd')
  // 99.68 px down: whole steps end at -0.32 px. Three strokes in the body of "Eins", one in "Zwei".
  fs.writeFileSync(file, page([stroke('a', 220), stroke('b', 260), stroke('c', 300), stroke('d', 1200)], [band('Eins', 99.68), band('Zwei', 900)]))
  let at = null
  try {
    at = await start(profile)
    await openNote(at, 'Probe')
    const { window } = at
    const grip = await window.locator('.paper-view .lw-ink-section-titles .lw-ink-section-move').first().boundingBox()
    const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
    await window.mouse.move(x, y)
    await window.mouse.down()
    for (let step = 1; step <= 14; step += 1) { await window.mouse.move(x, y - step * 10); await sleep(25) }
    await window.mouse.up()
    const topPx = (ink, id = 'Eins') => { const one = ink.sections?.find((section) => section.id === id); return one ? one.top * ink.sourceHeight : null }
    const raised = await saved(file, (ink) => topPx(ink) < 50, 'the raised section is saved')
    ok('raise: the head is exactly at the top of the page', topPx(raised) === 0, `${topPx(raised)} px`)
    ok('raise: all strokes are on the page', countIn(raised) === 4, `${countIn(raised)} of 4`)
    const step = async (keys, test) => { await window.keyboard.press(keys); return saved(file, test, keys) }
    const undone = await step('Control+z', (ink) => topPx(ink) > 50)
    ok('raise: undo puts the head back', Math.abs(topPx(undone) - 99.68) < 0.01, `${topPx(undone)} px`)
    const redone = await step('Control+Shift+z', (ink) => topPx(ink) < 50)
    ok('raise: redo ends exactly at the top again', topPx(redone) === 0, `${topPx(redone)} px`)
    await window.locator('.paper-view .lw-ink-section-titles .lw-ink-section-toggle, .paper-view .lw-ink-section-toggle').first().click()
    const folded = await saved(file, (ink) => ink.sections?.some((section) => section.collapsed), 'the folded section is saved')
    ok('raise: folded, the file has every stroke', countIn(folded) === 4 && folded.sections.find((section) => section.id === 'Eins')?.hidden?.strokes.length === 3, `${countIn(folded)} of 4`)
    await quit(at.app, window)
    await stop(at.app, at.browser)
    const closed = fs.readFileSync(file, 'utf8')
    at = await start(profile)
    await openNote(at, 'Probe')
    ok('raise: both sections are shown again', await at.window.locator('.paper-view .lw-ink-section-header').count() === 2, `${await at.window.locator('.paper-view .lw-ink-section-header').count()} of 2`)
    ok('raise: opening alone writes nothing', JSON.stringify(inkOf(file)) === JSON.stringify(parseFamd(closed).payload.ink))
    await write(at)
    const written = await saved(file, (ink) => ink.strokes.some((one) => !['a', 'b', 'c', 'd'].includes(one.id)) && ink.updatedAt !== parseFamd(closed).payload.ink.updatedAt, 'the new stroke is saved')
    ok('raise: after writing on, no handwriting is lost', countIn(written) === 5, `${countIn(written)} of 5 strokes in the file`)
    const history = path.join(profile.vault, '.fanotes', 'history')
    const versions = fs.existsSync(history) ? fs.readdirSync(history, { recursive: true }).map((name) => path.join(history, name)).filter((name) => fs.statSync(name).isFile()).map((name) => { try { return countIn(parseFamd(fs.readFileSync(name, 'utf8')).payload.ink) } catch { return null } }) : []
    console.log(`  strokes in the versions of the note: ${JSON.stringify(versions)}`)
  } catch (error) {
    ok('raise: ran to its end', false, String(error?.message ?? error).split('\n')[0])
  } finally {
    if (at) await stop(at.app, at.browser)
    profile.dispose()
  }
}

if (runs('read')) {
  const profile = createProfile('section-head-read-', { diagnosticsNoticeSeen: true })
  const hidden = (list, sections) => ({ widthPx: W, heightPx: 300, strokes: list.map((id, index) => stroke(id, 40 + index * 60, 300)), ...(sections ? { sections } : {}) })
  const folded = (id, top, list, more = {}) => band(id, top, { collapsed: true, hidden: hidden(list), ...more })
  // name -> the sections of the note, how many heads are shown
  const notes = {
    Knapp: [[folded('Eins', -0.32, ['a', 'b', 'c'])], 1],
    Weit: [[folded('Eins', -900, ['a', 'b', 'c'])], 1],
    Verschachtelt: [[folded('Eins', 100, ['a'], { hidden: hidden(['a'], [{ ...folded('Teil', 0, ['b', 'c']), top: -0.001, bodyTop: 0.1, parentId: 'Eins' }]) })], 1],
    Unterhalb: [[{ ...folded('Eins', 100, ['a', 'b', 'c']), bodyTop: 1.7 }], 0],
    Offen: [[folded('Eins', 100, ['a', 'b', 'c'], { collapsed: false })], 1],
    Verwaist: [[folded('Teil', 100, ['a', 'b', 'c'], { parentId: 'weg' })], 0],
  }
  for (const [name, [sections]] of Object.entries(notes)) fs.writeFileSync(path.join(profile.vault, `${name}.famd`), page([stroke('d', 1200)], sections))
  const ids = (value) => (Array.isArray(value) ? value.flatMap(ids) : value && typeof value === 'object' ? [...(Array.isArray(value.points) ? [value.id ?? '?'] : []), ...['strokes', 'sections', 'hidden'].flatMap((key) => ids(value[key]))] : [])
  let at = null
  try {
    at = await start(profile)
    for (const [name, [, heads]] of Object.entries(notes)) {
      const file = path.join(profile.vault, `${name}.famd`)
      const before = fs.readFileSync(file, 'utf8')
      await openNote(at, name)
      const shown = await at.window.locator('.paper-view .lw-ink-section-header').count()
      ok(`read ${name}: ${heads} of its sections shown`, shown === heads, `${shown}`)
      ok(`read ${name}: opening writes nothing`, fs.readFileSync(file, 'utf8') === before)
      await write(at)
      const first = await saved(file, (ink) => ink.strokes.length > 1, 'the new stroke is saved')
      const have = ids(first)
      ok(`read ${name}: one more stroke, and the handwriting in the section is in the file, once`, have.length === 5 && first.strokes.length === 2, `${have.length} of 5`)
    }
    // Closed and opened again, the second save keeps it just the same.
    await quit(at.app, at.window)
    await stop(at.app, at.browser)
    at = await start(profile)
    for (const name of Object.keys(notes)) {
      const file = path.join(profile.vault, `${name}.famd`)
      await openNote(at, name)
      await write(at, 520)
      const second = await saved(file, (ink) => ink.strokes.length > 2, 'the second stroke is saved')
      ok(`read ${name}: also after a restart and another stroke`, ids(second).length === 6, `${ids(second).length} of 6`)
    }
  } catch (error) {
    ok('read: ran to its end', false, String(error?.message ?? error).split('\n')[0])
  } finally {
    if (at) await stop(at.app, at.browser)
    profile.dispose()
  }
}

console.log(`\n${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
