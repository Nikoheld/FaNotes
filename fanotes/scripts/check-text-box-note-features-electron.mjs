// A text box does what a note does, with the gestures of a user in the real app:
//   - table cells keep the keyboard while the edit is saved; Tab, Shift+Tab, Enter, undo across cells; the toolbar is reachable, zoomed too
//   - another device changing the same table while a cell is typed in: both changes stay, the cell keeps the keyboard
//   - a picture pasted into a box (text or cell) lands on the sheet next to the box; a picture line in the text shows the picture
//   - find and replace, folded headings and collapsible blocks work in a box
//   - typed text survives a switch to another note and closing the window right after the last key
//   - the "Textfeld einfügen" button in a dark app and in a narrow window
// Drives the real app (Electron under Xvfb) over CDP with a synthetic vault. Needs a built renderer (`vite build`), xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it. FANOTES_SHOT_DIR=<dir> saves screenshots.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { paragraph, sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const require = createRequire(import.meta.url)
const { serializeFamd, parseFamd } = require('../electron/famd.cjs')

const TABLE = '| Name | Wert |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |\n'
const TEXTS = {
  table: [0.5, 0.02, TABLE],
  picture: [0.04, 0.1, 'Bildtext Anfang'],
  cells: [0.04, 0.2, TABLE],
  find: [0.04, 0.32, '# Eins\nalpha Haus\n\n<details>\n<summary>Mehr</summary>\n\nInnen Text\n\n</details>\n\n# Zwei\ndelta Haus'],
  inline: [0.55, 0.32, 'Vor\n\n![Rot](rot.png)\n\nNach'],
}
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAAB8ZH1oAAAAEklEQVR42mNk+M9QTwxmGFVIXwUA9+wJAVHz6sIAAAAASUVORK5CYII='
const boxes = Object.entries(TEXTS).map(([key, [x, y, text]]) => ({ id: `tf-${key}`, page: 1, x, y, width: 0.38, fontSize: 16, text, updatedAt: 1000 }))
const app = await startTextBoxApp({
  label: 'text box note features',
  settings: { theme: 'dark' },
  notes: { Kurz: { body: `${TABLE}\nNach` }, Kasten: { body: `# Kasten\n\n${Array.from({ length: 30 }, (_, i) => `${i + 1}.`).join('\n\n')}\n`, boxes }, Zweite: { body: `# Zweite\n\n${paragraph(1)}\n` } },
})
if (!app) process.exit(77)
let { page } = app
fs.writeFileSync(path.join(app.vault, 'rot.png'), Buffer.from(PNG, 'base64'))
const shots = process.env.FANOTES_SHOT_DIR
const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name) }) } }
let passed = 0
const check = (label, condition, detail = '') => {
  assert.ok(condition, `${label}${detail ? ` (${detail})` : ''}`)
  passed += 1
  console.log(`ok ${label}`)
}
const field = (key) => page.locator(`.note-text-field:has([data-note-text-field="tf-${key}"])`)
const stored = (key) => app.storedFields('Kasten').find((item) => item.id === `tf-${key}`)?.text
const until = async (label, test, ms = 8000) => {
  const deadline = Date.now() + ms
  let last
  while (Date.now() < deadline) { last = await test(); if (last) return last; await sleep(80) }
  throw new Error(`${label}: not reached`)
}
const focusedCell = () => page.evaluate(() => { const a = document.activeElement; return a?.matches('td, th') ? { row: a.parentElement.rowIndex, column: a.cellIndex, text: a.textContent } : { tag: a?.tagName } })
const editorText = () => page.evaluate(() => document.querySelector('.note-text-field-editor .cm-content')?.cmTile?.view?.state.doc.toString() ?? null)
/** With the wheel, as a user does: a note that has just opened holds its place until the first real gesture. */
const toView = async (key) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { top, bottom } = await field(key).evaluate((node) => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom } })
    if (top > 150 && (bottom < 860 || top < 260)) return
    await page.mouse.move(860, 700)
    await page.mouse.wheel(0, top - 240)
    await sleep(350)
  }
}
const clickCell = async (key, n) => {
  await toView(key)
  const cell = await field(key).locator('td').nth(n).boundingBox()
  await page.mouse.click(cell.x + cell.width - 8, cell.y + cell.height / 2)
  await until('the clicked cell has the keyboard', async () => (await focusedCell()).column !== undefined)
}
const clickText = async (key, text) => {
  await toView(key)
  await field(key).locator('.note-text-field-render [data-md-from]', { hasText: text }).first().click()
  await until('the box has the keyboard', () => page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field-editor'))))
}
const leave = async () => {
  for (let i = 0; i < 3 && await page.locator('.note-text-field-editor').count(); i += 1) { await page.keyboard.press('Escape'); await sleep(150) }
}
/** The other device's change arrives as a new version of the file. */
const remote = (change) => {
  const file = path.join(app.vault, 'Kasten.famd')
  const parsed = parseFamd(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, serializeFamd(parsed.markdown, { ...parsed.payload, textFields: parsed.payload.textFields.map(change) }))
}
const rects = (selector) => page.evaluate((selector) => [...document.querySelectorAll(selector)].map((node) => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }), selector)
const overlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
const makePicture = (color) => page.evaluate(async (color) => {
  const canvas = document.createElement('canvas')
  canvas.width = 240; canvas.height = 160
  const draw = canvas.getContext('2d'); draw.fillStyle = color; draw.fillRect(0, 0, 240, 160)
  window.__picture = new File([await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))], 'image.png', { type: 'image/png' })
}, color)
const pastePicture = () => page.evaluate(() => {
  const data = new DataTransfer()
  data.items.add(window.__picture)
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
})
/**
 * Room for a pasted picture around box `key`, found by trying every 4 px of the writing column: how far the nearest free place is
 * (any, and one that is fully on screen), in px between the edges. Independent of how the app looks for it.
 */
const roomBeside = (key, size) => page.evaluate(({ key, size }) => {
  const plain = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })
  const paper = document.querySelector('.unified-paper')
  const probe = paper.appendChild(document.createElement('div'))
  probe.style.cssText = 'position:absolute;left:0;top:0;width:var(--paper-width,900px);height:0'
  const column = plain(probe.getBoundingClientRect())
  probe.remove()
  const own = document.querySelector(`[data-note-text-field="tf-${key}"]`).closest('.note-text-field')
  const box = plain(own.getBoundingClientRect())
  const taken = [...document.querySelectorAll('.note-text-field, .worksheet-page')].map((node) => plain(node.getBoundingClientRect()))
  for (const line of document.querySelectorAll('.markdown-editor:not(.is-embedded) .cm-line')) if (line.textContent.trim()) {
    const range = document.createRange(); range.selectNodeContents(line); taken.push(plain(range.getBoundingClientRect()))
  }
  const view = plain(document.querySelector('.paper-view').getBoundingClientRect())
  let any = Infinity
  let onScreen = Infinity
  for (let top = Math.ceil(column.top) + 20; top < box.bottom + 1200; top += 4) for (let left = Math.ceil(column.left); left + size.width <= column.right; left += 4) {
    const spot = { left, top, right: left + size.width, bottom: top + size.height }
    // The app leaves 14 px between a picture and what is around it.
    if (taken.some((other) => spot.left < other.right + 14 && spot.right > other.left - 14 && spot.top < other.bottom + 14 && spot.bottom > other.top - 14)) continue
    const far = Math.max(spot.left - box.right, box.left - spot.right, spot.top - box.bottom, box.top - spot.bottom)
    any = Math.min(any, far)
    if (spot.top >= view.top && spot.bottom <= view.bottom && spot.left >= view.left && spot.right <= view.right) onScreen = Math.min(onScreen, far)
  }
  return { any, onScreen, column, box, view, taken }
}, { key, size })
const toolbarReachable = () => page.evaluate(() => {
  const bar = document.querySelector('.note-text-field-editor .cm-table-toolbar')
  const buttons = [...document.querySelectorAll('.note-text-field-editor .cm-table-tool')]
  if (!bar || !buttons.length) return { buttons: 0 }
  const hidden = buttons.filter((button) => { const r = button.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !hit || !button.contains(hit) }).map((button) => button.getAttribute('aria-label'))
  return { buttons: buttons.length, hidden }
})

let failure = null
/** One part of the flow. After a failure the parts below still run, from outside of every box. */
const part = async (name, run) => {
  try { await run() } catch (error) {
    failure ??= error
    console.error(`FAILED ${name}: ${error?.message ?? error}`)
    await shot(`failure-${name.replace(/[^a-z0-9]+/giu, '-')}.png`).catch(() => undefined)
    for (let press = 0; press < 3; press += 1) { await page.keyboard.press('Escape'); await sleep(150) }
  }
}
try {
  await part('A short note has the same table', async () => {
    await app.openNote('Kurz', 0)
    // A caret in the table's lines shows its source; the table is drawn once the caret is in another line.
    await page.locator('.markdown-editor .cm-line', { hasText: 'Nach' }).click()
    await page.locator('.markdown-editor td').first().click()
    await page.keyboard.type('X')
    await sleep(2500)
    check('a short note with a table: the cell keeps the keyboard after the spell check', (await focusedCell()).text?.includes('X'), JSON.stringify(await focusedCell()))

    await app.openNote('Kasten', Object.keys(TEXTS).length)
  })

  await part('Cells keep the keyboard', async () => {
    await clickCell('table', 0)
    await page.keyboard.type('X')
    await until('the cell is saved', () => stored('table').includes('AlphaX'))
    await sleep(1200)
    check('the cell keeps the keyboard while and after its edit is saved', (await focusedCell()).text?.includes('AlphaX'), JSON.stringify(await focusedCell()))
    await page.keyboard.press('Tab')
    await page.keyboard.type('Y')
    // Tab selects what is in the cell, as in a note: typing replaces it.
    await until('the second cell is saved', () => /\| AlphaX \| Y \|/u.test(stored('table')))
    check('Tab goes to the next cell, typing goes on there', (await focusedCell()).column === 1)
    await page.keyboard.press('Shift+Tab')
    check('Shift+Tab goes back', (await focusedCell()).column === 0 && (await focusedCell()).row === 1, JSON.stringify(await focusedCell()))
    await page.keyboard.press('Enter')
    check('Enter goes down', (await focusedCell()).row === 2, JSON.stringify(await focusedCell()))
    await page.keyboard.type('Z')
    await until('the third cell is saved', () => stored('table').includes('BetaZ') || stored('table').includes('ZBeta') || stored('table').includes('| Z |'))
    for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Control+z'); await sleep(200) }
    await until('undo', () => stored('table') === TABLE || stored('table').trim() === TABLE.trim())
    check('undo takes back the edits of three cells one by one', true)

    const typedCell = (await focusedCell()).text
    const grip = await field('table').locator('.note-text-field-move').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 - 20, grip.y + grip.height / 2 + 16, { steps: 6 })
    await page.mouse.up()
    check('moving the box while a cell is typed in leaves the keyboard in the cell', (await focusedCell()).text === typedCell && typedCell !== undefined, JSON.stringify(await focusedCell()))

    const reach = await toolbarReachable()
    check('every button of the table toolbar can be clicked', reach.buttons > 5 && !reach.hidden.length, JSON.stringify(reach))
    await shot('table-in-box-dark.png')
    for (let i = 0; i < 4; i += 1) { await page.keyboard.down('Control'); await page.mouse.wheel(0, -120); await page.keyboard.up('Control'); await sleep(60) }
    await sleep(500)
    if (!await page.locator('.note-text-field-editor').count()) await clickCell('table', 0)
    await field('table').locator('td').first().scrollIntoViewIfNeeded()
    await sleep(300)
    const zoomed = await toolbarReachable()
    check('zoomed in as well', zoomed.buttons > 5 && !zoomed.hidden.length, JSON.stringify(zoomed))
    await shot('table-in-box-zoomed.png')
    await page.keyboard.press('Control+0')
    await leave()
    await sleep(500)
  })

  await part('The same table changed on two devices', async () => {
    await clickCell('cells', 0)
    await page.keyboard.type('Q')
    remote((item) => (item.id === 'tf-cells' ? { ...item, text: item.text.replace('| Beta | 2 |', '| Beta | 22 |'), updatedAt: Date.now() + 5000 } : item))
    await page.keyboard.type('R')
    await until('both edits are saved', () => stored('cells').includes('QR') && stored('cells').includes('| 22 |'), 15_000)
    check('a cell typed here and a cell changed elsewhere both stay', true)
    check('the cell still has the keyboard', (await focusedCell()).text?.includes('QR'), JSON.stringify(await focusedCell()))
    await page.keyboard.type('S')
    await until('typing goes on', () => stored('cells').includes('QRS') && stored('cells').includes('| 22 |'))
    check('typing goes on in the same cell', true)
  })

  await part('Pictures', async () => {
    const pictureCount = () => page.locator('.worksheet-page').count()
    await makePicture('#c0392b')
    const cellText = stored('cells')
    await pastePicture()
    await until('the picture is on the sheet', async () => (await pictureCount()) === 1, 15_000)
    await sleep(500)
    check('a picture pasted in a cell goes on the sheet, the table stays', stored('cells') === cellText, stored('cells'))
    const gap = (one, box) => Math.max(one.left - box.right, box.left - one.right, one.top - box.bottom, box.top - one.bottom, 0)
    const ofBox = async (key) => (await rects(`.note-text-field:has([data-note-text-field="tf-${key}"])`))[0]
    const besideCells = gap((await rects('.worksheet-page'))[0], await ofBox('cells'))
    check('there is room beside this box, and the picture is there', besideCells < 80, `${besideCells} px`)
    await leave()
    await clickText('picture', 'Bildtext')
    await makePicture('#2980b9')
    const room = await roomBeside('picture', { width: 240, height: 160 })
    await pastePicture()
    await until('the second picture is on the sheet', async () => (await pictureCount()) === 2, 15_000)
    await sleep(800)
    const [pictures, all, sheet] = [await rects('.worksheet-page'), await rects('.note-text-field'), (await rects('.unified-paper'))[0]]
    check('no picture covers a box or another picture', !pictures.some((one, i) => all.some((box) => overlap(one, box)) || pictures.some((two, j) => j > i && overlap(one, two))), JSON.stringify({ pictures, all }))
    check('the pictures are on the sheet', pictures.every((one) => one.left >= sheet.left - 1 && one.right <= sheet.right + 1 && one.top >= sheet.top - 1), JSON.stringify({ pictures, sheet }))
    // The first picture and the other boxes stand around this one: the nearest place that is free, on screen if there is one.
    const nearest = Number.isFinite(room.onScreen) ? room.onScreen : room.any
    // A picture that was just pasted is the selected one.
    const far = gap((await rects('.worksheet-page.is-selected'))[0], await ofBox('picture'))
    if (process.env.FANOTES_TEST_ROOM) console.log(JSON.stringify({ room, pictures, all }))
    check('the picture goes to the free place nearest to its box', far <= nearest + 20, `${far} px, nearest free place ${nearest} px`)
    check('the text of the box is untouched', stored('picture') === 'Bildtext Anfang', stored('picture'))
    await shot('picture-beside-box.png')
    await leave()
    await field('inline').scrollIntoViewIfNeeded()
    await field('inline').locator('.note-text-field-render img[data-md-picture]').waitFor({ timeout: 8000 })
    check('a picture line shows the picture at rest', true)
    await clickText('inline', 'Nach')
    await field('inline').locator('.cm-editor .cm-live-image img').waitFor({ timeout: 8000 })
    check('and while the box is edited', true)
    await leave()
  })

  await part('Find, replace, folds', async () => {
    await clickText('find', 'delta')
    await page.keyboard.press('Control+f')
    await page.locator('.note-text-field-editor .fanotes-find').waitFor()
    await page.keyboard.type('Haus')
    await until('two matches', async () => (await page.locator('.note-text-field-editor .cm-searchMatch').count()) === 2)
    check('Ctrl+F in a box finds in its text', true)
    await shot('find-in-box.png')
    await page.keyboard.press('Control+h')
    await page.keyboard.type('Dach')
    await page.locator('.note-text-field-editor .fanotes-find__action').last().click()
    await until('replaced', () => stored('find').split('Dach').length === 3 && !stored('find').includes('Haus'))
    check('replace all works and is saved', true)
    await page.keyboard.press('Escape')
    check('Escape closes the find bar, the box stays open', await page.locator('.note-text-field-editor').count() === 1 && await page.locator('.note-text-field-editor .fanotes-find').count() === 0)
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+Shift+BracketLeft')
    await sleep(200)
    const beforeFold = stored('find')
    await leave()
    const folded = await field('find').locator('.note-text-field-render').innerText()
    check('a folded heading stays folded at rest', !folded.includes('alpha') && folded.includes('delta'), folded)
    check('folding changes nothing in the stored box', stored('find') === beforeFold)
    await shot('folded-box.png')
  })

  await part('Nothing typed is lost', async () => {
    await clickText('picture', 'Bildtext')
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' gewechselt')
    await page.locator('.file-tree__entry-button[data-path="Zweite.famd"]').first().click()
    await until('switching the note saves the last keys', () => stored('picture') === 'Bildtext Anfang gewechselt')
    check('switching the note right after the last key keeps it', true)
    await app.openNote('Kasten', Object.keys(TEXTS).length)
    await clickCell('table', 1)
    await page.keyboard.type('77')
    await page.locator('.file-tree__entry-button[data-path="Zweite.famd"]').first().click()
    await until('switching the note saves the cell', () => stored('table').includes('77'))
    check('also out of a table cell', true)
    await app.openNote('Kasten', Object.keys(TEXTS).length)
  })

  await part('The button, dark and in a narrow window', async () => {
    const tool = page.locator('button.tool-text-field').first()
    const look = () => tool.evaluate((node) => { const s = getComputedStyle(node); const r = node.getBoundingClientRect(); return { background: s.backgroundColor, color: s.color, width: r.width, height: r.height, icon: Boolean(node.querySelector('svg')) } })
    const off = await look()
    await page.keyboard.press('Alt+Shift+T')
    await page.locator('.note-text-layer.is-placing').waitFor()
    const on = await look()
    check('dark: the active button is filled and keeps its size', on.background !== off.background && on.color !== on.background && on.width === off.width && on.icon, JSON.stringify({ off, on }))
    await page.mouse.move(760, 620)
    await page.locator('.note-text-field-ghost').waitFor()
    await shot('button-on-dark.png')
    await page.keyboard.press('Escape')
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 700, deviceScaleFactor: 1, mobile: false })
    await sleep(600)
    if (!await tool.isVisible()) await page.locator('button[aria-label="Mehr"], button[aria-label*="Weitere"]').locator('visible=true').first().click()
    await tool.click()
    await page.locator('.note-text-layer.is-placing').waitFor()
    check('narrow window: the button can be reached and turns the tool on', true)
    await shot('button-narrow.png')
    await page.keyboard.press('Escape')
    await session.send('Emulation.clearDeviceMetricsOverride')
    await sleep(500)
  })

  await part('Closing the window right after the last key', async () => {
    await clickCell('table', 3)
    await page.keyboard.type('ENDE')
    check('the page raised no error', app.pageErrors.length === 0, app.pageErrors.join('\n'))
    const early = !stored('table').includes('ENDE')
    await app.closeWindow()
    console.log(`     the last keys were ${early ? 'not on the disk yet' : 'already saved'} when the window was closed`)
    await until('closing the window saves the cell', () => stored('table').includes('ENDE')).catch((error) => { throw new Error(`${error.message}, stored: ${JSON.stringify(stored('table'))}`) })
    check('closing the window right after the last key keeps it', true)
    check('the app ended', await app.ended())
  })

  const again = async () => { await app.launch(); page = app.page; await app.openNote('Kasten', Object.keys(TEXTS).length) }
  await part('Quitting the app right after the last key', async () => {
    await again()
    check('after the start the box shows what was typed before the window was closed', (await field('table').innerText()).includes('ENDE'), await field('table').innerText())
    await clickText('picture', 'Bildtext')
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' beendet')
    await app.quitFromMenu()
    check('the app ended by the quit of the menu', await app.ended())
    check('the last keys are in the file', stored('picture').endsWith(' beendet'), stored('picture'))
    await again()
    check('after the start the box shows them', (await field('picture').innerText()).includes('beendet'), await field('picture').innerText())
  })

  if (!failure) console.log(`text box note features: ${passed} checks ok`)
} catch (error) {
  failure = error
  await shot('failure.png').catch(() => undefined)
} finally {
  await app.quit()
  app.cleanup()
}
if (failure) { console.error(failure); process.exit(1) }
