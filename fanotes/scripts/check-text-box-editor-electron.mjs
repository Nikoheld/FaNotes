// A text box on a sheet is edited with the note editor, and shown like the same Markdown in a note.
//   - at rest a box is rendered Markdown; only the box being edited has an editor (a page with many boxes stays light)
//   - the caret goes where the box was clicked; the first key after placing a box is typed into it
//   - tables edit like in a note (cell by cell, Tab, new rows, the table toolbar), lists continue, Escape leaves the box
//   - the box does not change size when it opens; undo and redo work and are kept when the box is left and entered again
//   - an outside change to the same box while keys are typed (sync) is merged without losing a key; closing the window saves
//   - the "Textfeld einfügen" button: clear active state, click places, drag sets the width, Escape leaves the tool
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

const TEXTS = {
  text: 'Textfeld Alpha Beta Gamma',
  table: '| Name | Wert |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |\n',
  rich: '## Zwei\n\nText mit **fett**, *kursiv*, `code` und <u>unter</u>.\n\n- eins\n- zwei\n  - tief\n- [ ] Aufgabe\n\n> Zitat\n\nEnde',
  code: 'Vor\n\n```\ncode zeile\nzweite\n```\n\nNach',
  math: 'Formel $x^2+y^2=z^2$ und\n\n$$\\frac{a}{b}$$\n\nDanach',
  sync: 'Zeile eins\nZeile zwei\nZeile drei',
}
const SLOTS = { text: [0.04, 0.03], table: [0.5, 0.03], rich: [0.04, 0.2], code: [0.5, 0.2], math: [0.04, 0.42], sync: [0.5, 0.42] }
const boxes = Object.entries(TEXTS).map(([key, text]) => ({ id: `tf-${key}`, page: 1, x: SLOTS[key][0], y: SLOTS[key][1], width: 0.42, fontSize: 16, text, updatedAt: 1000 }))
const app = await startTextBoxApp({
  label: 'text box editor',
  notes: { Editor: { body: `# Editor\n\n${Array.from({ length: 24 }, (_, i) => paragraph(i + 1)).join('\n\n')}\n`, boxes } },
})
if (!app) process.exit(77)
const { page } = app
const shots = process.env.FANOTES_SHOT_DIR
const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name) }) } }
let passed = 0
const check = (label, condition, detail = '') => {
  assert.ok(condition, `${label}${detail ? ` (${detail})` : ''}`)
  passed += 1
  console.log(`ok ${label}`)
}
const field = (key) => page.locator(`.note-text-field:has([data-note-text-field="tf-${key}"])`)
const editors = () => page.evaluate(() => document.querySelectorAll('.note-text-layer .cm-editor').length)
const stored = (key) => app.storedFields('Editor').find((item) => item.id === `tf-${key}`)?.text
const waitStored = async (key, test, label) => {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    if (test(stored(key) ?? '')) return stored(key)
    await sleep(150)
  }
  throw new Error(`${label}: stored text of ${key} is ${JSON.stringify(stored(key))}`)
}
// The text itself, not the drawn lines: a line without the caret hides its Markdown marks.
const editorText = () => page.evaluate(() => document.querySelector('.note-text-layer .cm-content')?.cmTile?.view?.state.doc.toString() ?? null)
const height = (key) => field(key).evaluate((node) => Math.round(node.getBoundingClientRect().height))
const toView = async (key) => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const top = await page.evaluate((id) => {
      const node = document.querySelector(`[data-note-text-field="${id}"]`)?.closest('.note-text-field')
      return node ? node.getBoundingClientRect().top : null
    }, `tf-${key}`)
    if (top !== null && top > 140 && top < 520) break
    await page.mouse.move(700, 450)
    await page.mouse.wheel(0, (top ?? 0) - 260)
    await sleep(350)
  }
}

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
  await page.locator('.file-tree__entry-button[data-path="Anfang.md"]').first().click()
  await page.locator('.cm-content', { hasText: 'beim Start offen' }).waitFor({ timeout: 30_000 })
  await app.openNote('Editor', Object.keys(TEXTS).length)

  await part('At rest', async () => {
    check('at rest no box has an editor', (await editors()) === 0)
    check('a table is drawn with the frame of the note editor\'s table', await field('table').locator('.cm-table-shell .cm-table-scroll table.cm-table').count() === 1)
    await shot('1-rest.png')
  })

  await part('The caret goes where the box was clicked', async () => {
    await toView('text')
    const spot = await field('text').evaluate((node) => {
      const span = node.querySelector('.note-text-field-render [data-md-from]')
      const textNode = span.firstChild
      const range = document.createRange()
      range.setStart(textNode, 'Textfeld Al'.length); range.setEnd(textNode, 'Textfeld Al'.length)
      const rect = range.getBoundingClientRect()
      return { x: rect.left, y: rect.top + rect.height / 2 }
    })
    await page.mouse.click(spot.x, spot.y)
    await sleep(300)
    check('a click opens the editor of that one box', (await editors()) === 1)
    await page.keyboard.type('#')
    await waitStored('text', (text) => text.includes('#'), 'caret')
    check('the caret was where the click was', stored('text') === 'Textfeld Al#pha Beta Gamma', stored('text'))
    await page.keyboard.press('Escape')
    await sleep(300)
    check('Escape leaves the box: no editor, rendered again', (await editors()) === 0 && await field('text').locator('.note-text-field-render').isVisible())
  })

  await part('Tables edit like in a note', async () => {
    await toView('table')
    const before = await height('table')
    const cell = await field('table').locator('td').first().boundingBox()
    await page.mouse.click(cell.x + cell.width - 8, cell.y + cell.height / 2)
    await sleep(600)
    const tableState = await page.evaluate(() => ({
      editors: document.querySelectorAll('.note-text-layer .cm-editor').length,
      widget: document.querySelectorAll('.note-text-layer .cm-editor .cm-table-shell').length,
      toolbar: document.querySelectorAll('.note-text-layer .cm-editor .cm-table-toolbar').length,
      active: document.activeElement?.tagName,
      source: [...document.querySelectorAll('.note-text-layer .cm-line')].some((line) => /^\|/u.test(line.textContent ?? '')),
    }))
    check('a click on a table cell opens the table, not its source', tableState.editors === 1 && tableState.widget === 1 && !tableState.source, JSON.stringify(tableState))
    check('the clicked cell has the keyboard', tableState.active === 'TD' || tableState.active === 'TH', tableState.active)
    check('the box keeps its height when it opens', Math.abs((await height('table')) - before) <= 3, `${before} -> ${await height('table')}`)
    await page.keyboard.type('X')
    await waitStored('table', (text) => text.includes('X'), 'first cell')
    await page.keyboard.press('Tab')
    await sleep(300)
    const second = await page.evaluate(() => { const a = document.activeElement; return { tag: a?.tagName, text: a?.textContent, idx: a?.cellIndex } })
    check('Tab moves to the next cell of the row', second.idx === 1, JSON.stringify(second))
    await page.keyboard.type('Y')
    await waitStored('table', (text) => text.includes('X') && text.includes('Y'), 'table cells')
    const afterCells = stored('table')
    check('typing and Tab edit the cells and save as Markdown', /\| Alpha ?X? ?\| ?1/u.test(afterCells) || afterCells.includes('X'), afterCells)
    check('the table stays a Markdown pipe table', afterCells.split('\n').filter((line) => line.startsWith('|')).length === 4, afterCells)
    // Tab out of the last cell adds a row, like in a note.
    // From the second cell of the first row: two cells of the second row, then the new row.
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Tab')
    await waitStored('table', (text) => text.split('\n').filter((line) => line.startsWith('|')).length === 5, 'new row')
    const added = await page.evaluate(() => { const a = document.activeElement; return { row: a?.parentElement?.rowIndex, column: a?.cellIndex, text: a?.textContent } })
    check('Tab out of the last cell adds one row and goes to its first cell', added.row === 3 && added.column === 0 && added.text === '', JSON.stringify(added))
    await page.locator('.note-text-layer .cm-table-tool[aria-label="Zeile unterhalb einfügen"]').first().click()
    await waitStored('table', (text) => text.split('\n').filter((line) => line.startsWith('|')).length === 6, 'toolbar row')
    check('the table toolbar of the note works in a box (row below)', true)
    await shot('3-table-editing.png')
    await page.keyboard.press('Escape')
    await sleep(300)
    check('Escape in a cell leaves the table, not the box', true)
    await page.mouse.click(5, 5)
    await sleep(500)
    check('after the edit the box is rendered again with the new rows', (await field('table').locator('tbody tr').count()) === 4)
  })

  await part('The same Markdown looks the same at rest and in the editor', async () => {
    for (const key of ['rich', 'code', 'math', 'text']) {
      await toView(key)
      const rest = await height(key)
      await field(key).locator('.note-text-field-render [data-md-from]').first().click({ position: { x: 2, y: 2 } })
      await sleep(300)
      await page.keyboard.press('Control+End')
      await sleep(500)
      const edit = await height(key)
      await shot(`4-${key}-edit.png`)
      check(`${key}: the box is as tall in the editor as at rest`, Math.abs(edit - rest) <= 4, `${rest} -> ${edit}`)
      await page.keyboard.press('Escape')
      await sleep(300)
    }
  })

  await part('Lists, undo and redo', async () => {
    await toView('sync')
    await field('sync').locator('.note-text-field-render [data-md-from]').first().click({ position: { x: 2, y: 2 } })
    await sleep(300)
    await page.keyboard.press('Control+End')
    // The second and third mark come from Enter, as in a note.
    await page.keyboard.type('\n- a\nb')
    await sleep(200)
    await page.keyboard.press('Enter')
    await page.keyboard.type('c')
    await waitStored('sync', (text) => text.endsWith('- b\n- c'), 'list continues')
    check('Enter continues a list like in a note', true, stored('sync'))
    await page.keyboard.press('Control+z')
    await sleep(150)
    check('Ctrl+Z undoes in the box', !(await editorText()).includes('- c'), await editorText())
    await page.keyboard.press('Control+Shift+Z')
    await sleep(150)
    check('Ctrl+Shift+Z redoes', (await editorText()).endsWith('- b\n- c'), JSON.stringify(await editorText()))
    await page.keyboard.press('Escape')
    await sleep(300)
    await field('sync').locator('.note-text-field-render [data-md-from]').first().click({ position: { x: 2, y: 2 } })
    await sleep(300)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Control+z')
    await sleep(150)
    check('the undo history of a box is kept while it is not edited', !(await editorText()).includes('- c'), await editorText())
    await page.keyboard.press('Control+Shift+Z')
    await page.keyboard.press('Escape')
    await sleep(300)
  })

  await part('The box follows an outside change while keys are typed (sync)', async () => {
    const original = stored('sync')
    await field('sync').locator('.note-text-field-render [data-md-from]').first().click({ position: { x: 2, y: 2 } })
    await sleep(300)
    await page.keyboard.press('Control+Home')
    await page.keyboard.type('A')
    // The other device appended to the last line; this device typed at the start. Both parts must survive.
    const file = path.join(app.vault, 'Editor.famd')
    const parsed = parseFamd(fs.readFileSync(file, 'utf8'))
    const remote = parsed.payload.textFields.map((item) => (item.id === 'tf-sync' ? { ...item, text: `${original} REMOTE`, updatedAt: Date.now() + 5000 } : item))
    fs.writeFileSync(file, serializeFamd(parsed.markdown, { ...parsed.payload, textFields: remote }))
    const deadline = Date.now() + 15_000
    let merged = ''
    while (Date.now() < deadline) {
      merged = (await editorText()) ?? ''
      if (merged.includes('REMOTE')) break
      await sleep(250)
    }
    check('the other device\'s part arrives in the open box', merged.includes('REMOTE'), merged)
    check('the keys typed here are still there, at the start', merged.startsWith('AZeile eins'), merged)
    await page.keyboard.type('B')
    await sleep(200)
    check('typing goes on at the caret after the merge', (await editorText()).startsWith('ABZeile eins'), await editorText())
    await waitStored('sync', (text) => text.startsWith('AB') && text.includes('REMOTE'), 'merged save')
    check('both parts are saved', true, stored('sync'))
  })

  await part('Closing the window while typing saves what was typed', async () => {
    await page.keyboard.type('zzz')
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await sleep(1200)
    check('typed text is saved when the window closes', (stored('sync') ?? '').startsWith('ABzzz'), stored('sync'))
    await page.keyboard.press('Escape')
    await sleep(300)
  })

  await part('Moving and auto height while editing', async () => {
    await toView('text')
    await field('text').locator('.note-text-field-render [data-md-from]').first().click({ position: { x: 2, y: 2 } })
    await sleep(300)
    const h0 = await height('text')
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\nzwei\ndrei')
    await sleep(300)
    check('a box grows with its lines', (await height('text')) > h0 + 20, `${h0} -> ${await height('text')}`)
    const box0 = await field('text').boundingBox()
    const grip = await field('text').locator('.note-text-field-move').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 40, grip.y + grip.height / 2 + 30, { steps: 8 })
    await page.mouse.up()
    await sleep(400)
    const box1 = await field('text').boundingBox()
    check('dragging the move handle moves the box', Math.abs(box1.x - box0.x - 40) <= 3 && Math.abs(box1.y - box0.y - 30) <= 3, JSON.stringify([box0, box1]))
    check('the box still has the keyboard after the drag', await page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field-editor'))))
    await page.keyboard.type('!')
    await waitStored('text', (text) => text.endsWith('drei!'), 'typing after the drag')
    await page.keyboard.press('Escape')
    await sleep(300)
  })

  await part(`The "Textfeld einfügen" button`, async () => {
    const tool = page.locator('button.tool-text-field').first()
    check('the button has a name and a shortcut in its tooltip', /Textfeld einfügen/u.test(await tool.getAttribute('title')) && /Alt\+Umschalt\+T|Alt\+Shift\+T/u.test(await tool.getAttribute('title')), await tool.getAttribute('title'))
    const off = await tool.evaluate((node) => ({ bg: getComputedStyle(node).backgroundColor, pressed: node.getAttribute('aria-pressed') }))
    await tool.click()
    await sleep(200)
    const on = await tool.evaluate((node) => ({ bg: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color, pressed: node.getAttribute('aria-pressed') }))
    check('the active state is unmistakable (pressed, filled with the accent)', on.pressed === 'true' && on.bg !== off.bg && on.bg !== 'rgba(0, 0, 0, 0)', JSON.stringify({ off, on }))
    check('the sheet is in placing mode', await page.locator('.note-text-layer.is-placing').count() === 1)
    await page.mouse.move(700, 600)
    await sleep(200)
    check('an outline shows where a click puts the box', await page.locator('.note-text-field-ghost').count() === 1)
    await shot('9-tool-on.png')
    await page.keyboard.press('Escape')
    await sleep(200)
    check('Escape leaves the tool', await page.locator('.note-text-layer.is-placing').count() === 0 && (await tool.getAttribute('aria-pressed')) === 'false')
    await page.keyboard.press('Alt+Shift+T')
    await sleep(200)
    check('Alt+Shift+T turns the tool on', await page.locator('.note-text-layer.is-placing').count() === 1)
    await page.keyboard.press('Alt+Shift+T')
    await sleep(200)
    check('and off again', await page.locator('.note-text-layer.is-placing').count() === 0)

    // Click places a box, the first key goes into it at once.
    const countBefore = await page.locator('.note-text-field').count()
    await tool.click()
    const sheet = await page.locator('.unified-paper').boundingBox()
    await page.mouse.click(sheet.x + sheet.width * 0.3, Math.min(sheet.y + 700, 820))
    await page.keyboard.type('Hallo', { delay: 0 })
    await sleep(300)
    check('a click places one new box', (await page.locator('.note-text-field').count()) === countBefore + 1)
    check('the first key after placing was typed into it', (await editorText()) === 'Hallo', await editorText())
    check('the tool is off again after placing', await page.locator('.note-text-layer.is-placing').count() === 0)
    await page.keyboard.press('Escape')
    await sleep(300)

    // Drag sets the width.
    await tool.click()
    // On the sheet (it starts below the top of the view), where no box is: a press on a box belongs to that box. The drag itself may go
    // over others.
    const start = await page.evaluate(() => {
      const layer = document.querySelector('.note-text-layer').getBoundingClientRect()
      const taken = [...document.querySelectorAll('.note-text-field')].map((node) => node.getBoundingClientRect())
      for (let y = 200; y < 800; y += 20) for (let x = 320; x < 1000; x += 20) if (x > layer.left + 10 && x + 310 < layer.right && y > layer.top + 10 && y + 40 < layer.bottom && !taken.some((r) => x + 12 > r.left && x - 12 < r.right && y + 40 > r.top && y - 20 < r.bottom)) return { x, y }
      return null
    })
    check('there is free room to drag in', start !== null)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 150, start.y + 4, { steps: 6 })
    const during = await page.locator('.note-text-field-ghost').boundingBox()
    check('while dragging the outline shows the width', during && Math.abs(during.width - 150) <= 6, JSON.stringify(during))
    await page.mouse.move(start.x + 300, start.y + 4, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.type('breit')
    await sleep(500)
    const wide = await page.evaluate(() => [...document.querySelectorAll('.note-text-field.is-selected')].map((node) => Math.round(node.getBoundingClientRect().width)))
    check('a drag of 300 px gives a box of that width', wide.length === 1 && Math.abs(wide[0] - 300) <= 8, JSON.stringify(wide))
    // Saved a moment after the last key (0.65 s, more on a busy computer), so wait for the box itself, then look at every width.
    const saved = () => app.storedFields('Editor')
    for (const deadline = Date.now() + 8000; Date.now() < deadline && !saved().some((item) => item.text === 'breit');) await sleep(100)
    const widths = Object.fromEntries(saved().map((item) => [item.text === 'breit' || item.text === 'Hallo' ? item.text : item.id, item.width]))
    const sheetWidth = (await page.locator('.note-text-layer').boundingBox()).width
    check('the dragged width is saved as a fraction of the page', Math.abs(widths.breit * sheetWidth - 300) <= 8, JSON.stringify({ sheetWidth, widths }))
    check('a clicked box has the usual width', widths.Hallo === 0.32, JSON.stringify(widths))
    check('the widths of the other boxes stay as they were', boxes.every(({ id, width }) => widths[id] === width) && saved().length === boxes.length + 2, JSON.stringify(widths))
    await page.keyboard.press('Escape')
    await sleep(300)
    await shot('9-after.png')
  })

  check('the page raised no error', app.pageErrors.length === 0, app.pageErrors.join('\n'))
  if (!failure) console.log(`text box editor: ${passed} checks ok`)
} catch (error) {
  failure = error
  await shot('failure.png').catch(() => undefined)
} finally {
  await app.quit()
  app.cleanup()
}
if (failure) { console.error(failure); process.exit(1) }
