// Real Electron, real mouse and keys: a section taken off the sheet comes back with undo, and its typed title is never lost.
//   Regression: "Abschnitt auflösen" (the small x at the end of the band) and "Zusammenführen" threw the typed titles
//   away and left no undo step: one stray click and the title was gone for good.
//   Dissolve: the band goes, its title stays in its place as a text box, the ink stays; Ctrl+Z brings the band back
//     (title, place) and takes the box away, Ctrl+Shift+Z the other way round, also after the page was saved
//   Folded:   the ink of a folded section shows again; Ctrl+Z brings the band back, open, no stroke lost
//   Between:  a stroke before and one after: three times Ctrl+Z, three times Ctrl+Shift+Z, each step in its turn
//   Merge:    one step takes the merged bands off, one brings them back
//   Switch:   the note is left and opened again, undo has ended: the title is a text box on the page and in the file
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`section dissolve undo: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section dissolve undo: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()

const W = 900
const H = 1600
const at = '2026-11-01T00:00:00.000Z'
const pt = (x, y) => ({ x, y: y / H, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
const stroke = (y) => ({ color: '#000000', baseWidth: 4, pressureEnabled: true, points: [pt(0.1, y), pt(0.2, y + 24), pt(0.3, y)] })
const band = (id, y, title) => ({ id, top: y / H, bodyTop: (y + 72) / H, collapsed: false, title, hidden: null })
const profile = createProfile('section-dissolve-', { lastOpenNotePath: 'Heft.famd', diagnosticsEnabled: false })
const fileOf = (name) => path.join(profile.vault, `${name}.famd`)
for (const name of ['Heft', 'Falten', 'Reihe', 'Verbund']) {
  fs.writeFileSync(fileOf(name), serializeFamd('', {
    ...emptyFamdPayload(at),
    ink: {
      schemaVersion: 1, title: name, paperStyle: 'grid', sourceWidth: W, sourceHeight: H, createdAt: at, updatedAt: at,
      strokes: [stroke(200), stroke(440), stroke(660)],
      sections: [band('s1', 80, 'Eins'), band('s2', 320, 'Zwei'), band('s3', 540, 'Drei')],
    },
    paperStyle: 'grid',
  }))
}
/** The note on disk: titles on bands, texts of the boxes, number of strokes (folded ones too). */
const saved = (name) => {
  try {
    const { ink, textFields } = parseFamd(fs.readFileSync(fileOf(name), 'utf8')).payload
    return {
      bands: ink.sections.map((section) => section.title).join(' '),
      boxes: (textFields ?? []).map((field) => field.text).sort().join(' '),
      strokes: ink.strokes.length + ink.sections.reduce((sum, section) => sum + (section.hidden?.strokes.length ?? 0), 0),
    }
  } catch { return null }
}

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  page.setDefaultTimeout(6000)
  await dismissNotices(page)
  const penOn = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
  const open = async (name, count = 3) => {
    await openFile(page, name)
    await page.waitForFunction(([name, count]) => document.querySelector('.note-tab.active')?.textContent.includes(name) && document.querySelectorAll('.lw-ink-section-header').length === count, [name, count], { timeout: 20_000 })
    await sleep(900)
    if (!await penOn()) { await page.keyboard.press('Control+d'); await until(penOn, 'pen mode') }
    await page.evaluate(() => { document.querySelector('.unified-note-view').scrollTop = 0 })
    await sleep(500)
  }
  /** Title and place (sheet px from the top and left) of each band. */
  const bands = () => page.evaluate(() => {
    const overlay = document.querySelector('.lw-ink-sections')?.getBoundingClientRect()
    return [...document.querySelectorAll('.lw-ink-section-header')].map((el) => { const box = el.getBoundingClientRect(); return [el.querySelector('.lw-ink-section-title')?.value ?? '', Math.round(box.top - overlay.top), Math.round(box.left - overlay.left), Math.round(box.width)].join('/') }).join(' ')
  })
  const titles = async () => (await bands()).split(' ').map((entry) => entry.split('/')[0]).join(' ')
  const boxes = () => page.evaluate(() => [...document.querySelectorAll('[data-note-text-field]')].map((el) => el.value).sort().join(' '))
  const state = async () => `${await titles()} | ${await boxes()}`
  const becomes = async (name, want) => { await until(async () => await state() === want, name, 4000).catch(() => {}); ok(name, await state() === want, await state()) }
  const onDisk = async (name, want, note) => { const read = () => { const now = saved(note); return now && `${now.bands} | ${now.boxes} | ${now.strokes}` }; await until(() => read() === want, name, 9000).catch(() => {}); ok(name, read() === want, read()) }
  const header = (index) => page.locator('.lw-ink-section-header').nth(index)
  const undo = async () => { await page.keyboard.press('Control+z'); await sleep(350) }
  const redo = async () => { await page.keyboard.press('Control+Shift+z'); await sleep(350) }
  const dissolve = async (index) => { await header(index).locator('.lw-ink-section-remove').click(); await sleep(350) }
  const write = async (y) => {
    const paper = await page.locator('.lw-ink-sections').boundingBox()
    await page.mouse.move(paper.x + 420, paper.y + y)
    await page.mouse.down()
    for (let step = 1; step <= 12; step += 1) { await page.mouse.move(paper.x + 420 + step * 9, paper.y + y + (step % 3) * 8); await sleep(16) }
    await page.mouse.up()
    await sleep(350)
  }
  const part = async (name, run) => { try { await run() } catch (error) { ok(`${name}: ran to its end`, false, error.message.split('\n')[0]) } }

  await part('Dissolve', async () => {
    await open('Heft')
    const start = await bands()
    await dissolve(1)
    await becomes('Dissolve: the band goes, its title stays as text', 'Eins Drei | Zwei')
    const place = await page.evaluate(() => {
      const paper = document.querySelector('.lw-ink-sections').getBoundingClientRect()
      const box = document.querySelector('[data-note-text-field]')?.getBoundingClientRect()
      return box ? { x: Math.round(box.left - paper.left), y: Math.round(box.top - paper.top) } : null
    })
    ok('Dissolve: that text stands where the title was', place && place.y > 310 && place.y < 392 && place.x > 40 && place.x < 130, JSON.stringify(place))
    await onDisk('Dissolve: saved so', 'Eins Drei | Zwei | 3', 'Heft')
    await undo()
    await becomes('Dissolve: Ctrl+Z after the save brings the band back and takes the text away', 'Eins Zwei Drei | ')
    ok('Dissolve: every band stands exactly where it was', await bands() === start, await bands())
    await onDisk('Dissolve: saved so too', 'Eins Zwei Drei |  | 3', 'Heft')
    await redo()
    await becomes('Dissolve: Ctrl+Shift+Z takes it off again', 'Eins Drei | Zwei')
    await undo()
    await redo()
    await undo()
    await becomes('Dissolve: quick undo, redo, undo ends with the band and no text', 'Eins Zwei Drei | ')
    await onDisk('Dissolve: and so does the file', 'Eins Zwei Drei |  | 3', 'Heft')
  })

  await part('Folded', async () => {
    await open('Falten')
    await header(1).locator('.lw-ink-section-toggle').click()
    await sleep(900)
    await dissolve(1)
    await becomes('Folded: dissolving leaves the title as text', 'Eins Drei | Zwei')
    await undo()
    await becomes('Folded: Ctrl+Z brings the band back', 'Eins Zwei Drei | ')
    await onDisk('Folded: no stroke is lost', 'Eins Zwei Drei |  | 3', 'Falten')
  })

  await part('Between', async () => {
    await open('Reihe')
    await write(200)
    // Writing near the end of a section pushes the ones below down: the places count from here.
    const start = await bands()
    await dissolve(2)
    await write(430)
    await onDisk('Between: two strokes and the text are saved', 'Eins Zwei | Drei | 5', 'Reihe')
    await undo()
    await onDisk('Between: first Ctrl+Z takes the later stroke', 'Eins Zwei | Drei | 4', 'Reihe')
    await undo()
    await becomes('Between: second Ctrl+Z brings the band back', 'Eins Zwei Drei | ')
    ok('Between: in its place', await bands() === start, await bands())
    await undo()
    await onDisk('Between: third Ctrl+Z takes the earlier stroke', 'Eins Zwei Drei |  | 3', 'Reihe')
    for (let step = 0; step < 3; step += 1) await redo()
    await onDisk('Between: three times Ctrl+Shift+Z, all is as before', 'Eins Zwei | Drei | 5', 'Reihe')
    // A stroke at the end of "Eins" pushes "Zwei" and its ink down while "Drei" is off the sheet: "Drei" comes back as far below.
    const tops = async () => (await bands()).split(' ').map((entry) => Number(entry.split('/')[1]))
    const [, second, third] = start.split(' ').map((entry) => Number(entry.split('/')[1]))
    await undo()
    await write(270)
    await undo()
    await undo()
    const now = await tops()
    ok('Between: pushed down meanwhile, the band comes back at its ink', now[1] > second + 10 && Math.abs((now[2] - now[1]) - (third - second)) <= 1, `${start} -> ${await bands()}`)
  })

  await part('Merge', async () => {
    await open('Verbund')
    const start = await bands()
    await page.locator('button[aria-label="Mehr Werkzeuge"]:visible').first().click()
    await page.getByText('Zusammenführen', { exact: true }).first().click()
    await page.keyboard.press('Escape')
    for (const index of [0, 2]) await header(index).locator('.lw-ink-section-pick').click()
    if (!await page.getByText('Im obersten zusammenführen').first().isVisible()) await page.locator('button[aria-label="Mehr Werkzeuge"]:visible').first().click()
    await page.getByText('Im obersten zusammenführen').first().click()
    await sleep(500)
    await becomes('Merge: one band is left, the other titles stay as text', 'Eins | Drei Zwei')
    await undo()
    await becomes('Merge: one Ctrl+Z brings both bands back', 'Eins Zwei Drei | ')
    ok('Merge: in their places', await bands() === start, await bands())
    await redo()
    await becomes('Merge: Ctrl+Shift+Z merges again', 'Eins | Drei Zwei')
    await undo()
    await onDisk('Merge: saved with every band', 'Eins Zwei Drei |  | 3', 'Verbund')
  })

  await part('Switch', async () => {
    await open('Heft')
    await dissolve(1)
    await open('Falten')
    await open('Heft', 2)
    await becomes('Switch: the title is on the page as text after the note was left', 'Eins Drei | Zwei')
    await onDisk('Switch: and in the file', 'Eins Drei | Zwei | 3', 'Heft')
    ok('Switch: the other note has nothing of it', saved('Falten')?.boxes === '' && saved('Falten').strokes === 3, JSON.stringify(saved('Falten')))
  })
} catch (error) {
  ok('the run came to its end', false, error.message)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `${failed()} of ${count()} failed` : `section dissolve undo: all ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
