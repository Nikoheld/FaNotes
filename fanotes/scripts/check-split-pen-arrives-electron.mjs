// The second column with the pen in it, and a stroke of another device comes into the file of its note: every stroke is on the board and
// in the file exactly once, also after the next save.
//   saved    a stroke drawn here was saved before      two    two strokes, saved one after the other
//   again    as `saved`, on a page this app had saved and the pen was put away and taken again (its page fields are the same then)
//   unsaved  the stroke here is not saved yet          empty  the note had no handwriting; the first stroke is drawn here
//   undone   the stroke here was saved and undone      erased an old stroke was rubbed out and saved: neither comes back
//   undo     undone after the other device's stroke came: only our own goes
//   often    the other device writes twice, then both sides once more
//   pendown  the page cannot join the board (an old stroke was changed) while the pen writes: the stroke is not cut
// Real Electron under Xvfb, temp profile, synthetic notes. Needs `vite build` (dist/), xvfb-run and playwright-core
// (PLAYWRIGHT_CORE).   PEN_ONLY=saved,two  only these
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`split pen arrives electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')

const require = createRequire(import.meta.url)
const { parseFamd, serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const startedAt = Date.now()
const only = new Set((process.env.PEN_ONLY || '').split(',').filter(Boolean))
const AT = '2026-11-01T08:00:00.000Z'
const OLD_Y = 0.16
const line = (id, y, color = '#1d3557') => ({ id, color, baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.03 * k, y, t: k * 8, pressure: 0.5 })) })
const page0 = (strokes) => ({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes })
const NOTES = { saved: 'Gesichert', two: 'Zwei', again: 'Nochmals', unsaved: 'Offen', empty: 'Leer', undone: 'Zurueck', erased: 'Radiert', undo: 'Danach', often: 'Oft', pendown: 'Feder' }
const textOf = (name) => `# ${name}\n\nHier steht ${name}.\n${name === 'Leer' ? '' : `\n<!-- fanotes-ink:ink-${name.toLowerCase()} -->\n`}`
const profile = createProfile('split-pen-', { shapeSnapSensitivity: 0, autosaveDelay: 900 })
const at = (name) => path.join(profile.vault, name)
fs.writeFileSync(at('Anfang.md'), '# Anfang\n\nHier beginnt es.\n')
for (const name of Object.values(NOTES)) {
  fs.writeFileSync(at(`${name}.md`), textOf(name))
  if (name !== 'Leer') fs.writeFileSync(at(`${name}.famd`), serializeFamd(textOf(name), { ...emptyFamdPayload(), updatedAt: AT, paperStyle: 'plain', ink: page0([line('alt-1', OLD_Y), line('alt-2', OLD_Y + 0.05)]) }))
}
const app = launch(profile)
let browser = null
const end = async () => { await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('split pen arrives electron: timed out'); await end(); process.exit(1) }, 360_000).unref()
let broken = null
try {
  const opened = await connect(app)
  browser = opened.browser
  const { page } = opened
  page.setDefaultTimeout(15_000)
  await dismissNotices(page)
  await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
  const cdp = await page.context().newCDPSession(page)
  const BOARD = '.split-pane .lw-drawing-board.is-input-active'
  const idOf = (stroke) => stroke.id ?? 'own'
  const onBoard = () => page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map((stroke) => stroke.id ?? 'own'))
  const stored = (name) => { try { return parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8')).payload?.ink?.strokes ?? [] } catch { return [] } }
  const inFile = (name) => stored(name).map(idOf)
  const same = (ids, wanted) => [...ids].sort().join() === [...wanted].sort().join()
  /** Both hold `wanted`, and still do a moment later. */
  const settled = async (name, wanted, ms = 15_000) => {
    const both = async () => same(await onBoard(), wanted) && same(inFile(name), wanted)
    await until(both, 'the strokes', ms, 100).catch(() => undefined)
    await sleep(1800)
    return both()
  }
  const says = async (name) => `board ${JSON.stringify(await onBoard())}, file ${JSON.stringify(inFile(name))}, ${JSON.stringify(await page.evaluate(() => window.__inkExternalTrace.slice(-6)))}`
  /** The other device: its page is renamed into place, as the sync does, and reported. */
  const arrives = async (name, change) => {
    const now = parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8'))
    const next = path.join(profile.temporary, 'arriving')
    const stamp = new Date().toISOString()
    fs.writeFileSync(next, serializeFamd(textOf(name), { ...now.payload, updatedAt: stamp, ink: { ...now.payload.ink, updatedAt: stamp, strokes: change(now.payload.ink.strokes) } }))
    fs.renameSync(next, at(`${name}.famd`))
    await page.evaluate((file) => { window.__injectRemoteChange({ written: [file], removed: [] }) }, `${name}.famd`)
  }
  const theirs = (name, id, y = 0.6) => arrives(name, (strokes) => [...strokes, line(id, y, '#16a34a')])
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  /** A stroke 160 px long; `slow`: ms between its 40 steps. */
  const draw = async (row, slow = 6) => {
    const box = await page.locator('.split-pane').first().boundingBox()
    const [x, y] = [box.x + 90, box.y + 330 + row * 34]
    await pen('mousePressed', x, y)
    for (let k = 1; k <= 40; k += 1) { await pen('mouseMoved', x + k * 4, y + (k % 3)); await sleep(slow) }
    await pen('mouseReleased', x + 160, y)
  }
  const saves = async (name, wanted) => { if (!await until(() => same(inFile(name), wanted), 'saved', 12_000, 50).then(() => true, () => false)) throw new Error(`not saved: ${await says(name)}`) }
  const undo = async (own) => {
    // The hook of the checks switches the tidying of strokes on, a step of its own.
    for (let step = 0; step < 2 && (await onBoard()).filter((id) => id === 'own').length > own; step += 1) { await page.keyboard.press('Control+z'); await sleep(400) }
  }
  const widthOf = (stroke) => Math.max(...stroke.points.map((point) => point.x)) - Math.min(...stroke.points.map((point) => point.x))
  const OLD = ['alt-1', 'alt-2']
  const scene = async (label, run) => {
    if (only.size && !only.has(label)) return
    const name = NOTES[label]
    try {
      if (await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Tastatur"]').first().click()
      await sleep(400)
      await page.locator('.file-tree__entry-button').filter({ hasText: name }).first().click({ modifiers: ['Shift'] })
      await page.locator('.split-pane-head strong', { hasText: name }).waitFor()
      await page.locator('.split-pane .cm-content').first().click({ position: { x: 60, y: 20 } })
      await page.locator('button[aria-label="Stift"]').first().click()
      await page.waitForSelector(BOARD)
      await page.locator('button[data-ink-tool="write"]').first().click()
      await until(async () => same(await onBoard(), label === 'empty' ? [] : OLD), 'the page on the board of the second column', 15_000, 100)
      await sleep(900)
      await page.evaluate(() => { window.__inkExternalTrace.length = 0 })
      await run(name)
    } catch (error) { ok(`${label}: ${String(error?.message ?? error).split('\n')[0]}`, false) }
  }
  const exactly = async (label, name, wanted, what) => {
    ok(`${label}: ${what}`, await settled(name, wanted), await says(name))
    await draw(8)
    ok(`${label}: also after the next save`, await settled(name, [...wanted, 'own']), await says(name))
  }
  await openFile(page, 'Anfang')
  await sleep(1500)

  await scene('saved', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await sleep(600)
    await theirs(name, 'neu-1')
    await exactly('saved', name, [...OLD, 'own', 'neu-1'], 'the saved stroke and the one that came are there once each')
  })
  await scene('two', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await draw(1)
    await saves(name, [...OLD, 'own', 'own'])
    await sleep(600)
    await theirs(name, 'neu-1')
    await exactly('two', name, [...OLD, 'own', 'own', 'neu-1'], 'both saved strokes and the one that came are there once each')
  })
  await scene('again', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await undo(0)
    await saves(name, OLD)
    await sleep(600)
    await page.locator('button[aria-label="Tastatur"]').first().click()
    await page.locator(BOARD).waitFor({ state: 'detached' })
    await sleep(600)
    await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector(BOARD)
    await until(async () => same(await onBoard(), OLD), 'the page on the new board', 15_000, 100)
    await sleep(900)
    await draw(1)
    await saves(name, [...OLD, 'own'])
    await sleep(600)
    await theirs(name, 'neu-1')
    await exactly('again', name, [...OLD, 'own', 'neu-1'], 'the saved stroke and the one that came are there once each')
  })
  await scene('unsaved', async (name) => {
    await draw(0)
    const early = same(inFile(name), OLD)
    await theirs(name, 'neu-1')
    ok('unsaved: (our stroke was not saved yet)', early)
    await exactly('unsaved', name, [...OLD, 'own', 'neu-1'], 'the unsaved stroke and the one that came are there once each')
  })
  await scene('empty', async (name) => {
    await draw(0)
    await saves(name, ['own'])
    await sleep(1500)
    await theirs(name, 'neu-1')
    await exactly('empty', name, ['own', 'neu-1'], 'the first stroke of the note and the one that came are there once each')
  })
  await scene('undone', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await undo(0)
    await saves(name, OLD)
    await sleep(600)
    await theirs(name, 'neu-1')
    await exactly('undone', name, [...OLD, 'neu-1'], 'the undone stroke does not come back')
  })
  await scene('erased', async (name) => {
    await page.locator('.lw-draw-toolbar button[aria-label="Radierer"]').first().click()
    await sleep(400)
    const whole = page.locator('.lw-eraser-modes button').first()
    if (await whole.isVisible().catch(() => false)) await whole.click()
    await sleep(300)
    const sheet = await page.locator('.split-pane .unified-paper').first().boundingBox()
    const y = sheet.y + OLD_Y * 1273 * sheet.width / 900
    const x = sheet.x + 0.35 * sheet.width
    await pen('mousePressed', x, y - 14)
    for (let k = 1; k <= 9; k += 1) { await pen('mouseMoved', x, y - 14 + k * 3); await sleep(12) }
    await pen('mouseReleased', x, y + 13)
    await saves(name, ['alt-2'])
    await page.locator('button[data-ink-tool="write"]').first().click()
    await sleep(600)
    await theirs(name, 'neu-1')
    await exactly('erased', name, ['alt-2', 'neu-1'], 'the erased stroke does not come back')
  })
  await scene('undo', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await sleep(600)
    await theirs(name, 'neu-1')
    ok('undo: (the stroke came)', await settled(name, [...OLD, 'own', 'neu-1']), await says(name))
    await undo(0)
    await exactly('undo', name, [...OLD, 'neu-1'], 'an undo afterwards takes only our own stroke')
  })
  await scene('often', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await sleep(600)
    await theirs(name, 'neu-1')
    await theirs(name, 'neu-2', 0.65)
    const wanted = [...OLD, 'own', 'neu-1', 'neu-2']
    ok('often: two strokes come one after the other, each is there once', await settled(name, wanted), await says(name))
    await draw(1)
    await saves(name, [...wanted, 'own'])
    await theirs(name, 'neu-3', 0.7)
    await exactly('often', name, [...wanted, 'own', 'neu-3'], 'and once more on both sides')
  })
  await scene('pendown', async (name) => {
    await draw(0)
    await saves(name, [...OLD, 'own'])
    await sleep(600)
    const drawing = draw(1, 90)
    await sleep(500)
    await arrives(name, (strokes) => strokes.map((stroke) => stroke.id === 'alt-2' ? line('alt-2', 0.3) : stroke))
    await drawing
    ok('pendown: every stroke is there once', await settled(name, [...OLD, 'own', 'own'], 25_000), await says(name))
    const [first, second] = stored(name).filter((stroke) => !stroke.id).map(widthOf)
    ok('pendown: the stroke under the pen is a whole one', Math.abs(second / first - 1) < 0.05, `${first?.toFixed(3)} and ${second?.toFixed(3)} of the page`)
    ok('pendown: the board has the change', await page.evaluate(() => Math.abs((window.__beautifyStrokes().find((stroke) => stroke.id === 'alt-2')?.points[0].y ?? 0) - 0.3) < 0.02))
  })
} catch (error) {
  broken = error
} finally {
  await end()
}
if (broken) { console.error(broken); process.exit(1) }
console.log(`split pen arrives electron: ${count() - failed()} of ${count()} ok, ${Math.round((Date.now() - startedAt) / 1000)} s`)
process.exit(failed() ? 1 : 0)
