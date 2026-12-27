// Where a text box and what belongs to it stand on the sheet, and what a click opens.
//   - a click on a box or its handle, opening and closing it, changes neither its stored place nor its height
//   - a dragged box follows the pointer, also on a sheet that has become taller since the box was written, and twice in a row
//   - every click on a table cell opens that cell: at the second and third opening, after an undo, after Escape; a click on
//     the text below the table goes there
//   - a picture pasted in a box is shown at once and covers no text: box at the edge, box taller than the window, zoomed sheet
// Drives the real app (Electron under Xvfb) over CDP with a synthetic vault. Needs a built renderer (`vite build`), xvfb-run and
// playwright-core (PLAYWRIGHT_CORE). FANOTES_SHOT_DIR=<dir> saves screenshots, FANOTES_PART=<text> runs only the parts with it.
import './lib/test-run.cjs'
import fs from 'node:fs'
import path from 'node:path'
import { paragraph, sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const TABLE = '| Name | Wert |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |\n\nText darunter steht hier'
const box = (key, x, y, width, text, extra = {}) => ({ id: `tf-${key}`, page: 1, x, y, width, fontSize: 16, text, updatedAt: 1000, ...extra })
const long = (count) => Array.from({ length: count }, (_, i) => paragraph(i + 1)).join('\n\n')
const app = await startTextBoxApp({
  label: 'text box places',
  notes: {
    // Written when the sheet was 0.9 times as high as wide; it is several times as high now.
    Zug: { body: `# Zug\n\n${long(40)}\n`, boxes: [box('zug', 0.1, 0.4, 0.3, 'Ziehen', { aspect: 0.9 })] },
    Tabelle: { body: '# Tabelle\n', boxes: [box('tabelle', 0.1, 0.1, 0.4, TABLE, { aspect: 1.2 })] },
    Rand: { body: `# Rand\n\n${long(12)}\n`, boxes: [box('rand', 0.7, 0.3, 0.29, 'Am Rand', { aspect: 0.9 })] },
    Hoch: { body: `# Hoch\n\n${long(60)}\n`, boxes: [box('hoch', 0.02, 0.1, 0.5, Array.from({ length: 70 }, (_, i) => `Zeile ${i + 1}`).join('\n'), { aspect: 0.9 })] },
  },
})
if (!app) process.exit(77)
const { page } = app
const shots = process.env.FANOTES_SHOT_DIR
const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name) }) } }
let failed = 0
let passed = 0
const check = (label, condition, detail = '') => {
  if (condition) passed += 1
  else failed += 1
  console.log(`${condition ? 'ok' : 'FAILED'} ${label}${condition || !detail ? '' : ` (${detail})`}`)
}
const part = async (name, run) => {
  if (process.env.FANOTES_PART && !name.includes(process.env.FANOTES_PART)) return
  try { await run() } catch (error) {
    failed += 1
    console.log(`FAILED ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
    await shot(`failure-${name.replace(/[^a-z0-9]+/giu, '-')}.png`).catch(() => undefined)
  }
  for (let press = 0; press < 3; press += 1) { await page.keyboard.press('Escape'); await sleep(150) }
}
const until = async (label, test, ms = 8000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const value = await test(); if (value) return value; await sleep(80) }
  throw new Error(`${label}: not reached`)
}
const field = (key) => page.locator(`.note-text-field:has([data-note-text-field="tf-${key}"])`)
const stored = (note, key) => app.storedFields(note).find((item) => item.id === `tf-${key}`)
const place = (note, key) => { const { page: at, x, y, width, aspect } = stored(note, key); return JSON.stringify({ at, x, y, width, aspect }) }
const rect = (key) => field(key).evaluate((node) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })
const wheelTo = async (key, wanted = 260) => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { y } = await rect(key)
    if (Math.abs(y - wanted) < 60) return
    await page.mouse.move(1100, 600)
    await page.mouse.wheel(0, y - wanted)
    await sleep(350)
  }
}
/** Sideways, with the wheel too: a zoomed sheet is wider than the window, and its left part then lies behind the note list. */
const wheelAside = async (key) => {
  const left = async () => (await rect(key)).x - (await page.locator('.paper-view').boundingBox()).x
  for (let attempt = 0; attempt < 8 && await left() < 8; attempt += 1) {
    await page.mouse.move(1100, 600)
    await page.mouse.wheel(await left() - 40, 0)
    await sleep(350)
  }
  return left()
}
const hasKeyboard = () => page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field')))
const leave = async () => { for (let press = 0; press < 3 && await hasKeyboard(); press += 1) { await page.keyboard.press('Escape'); await sleep(200) } await sleep(700) }
const grip = async (key) => { const r = await field(key).locator('.note-text-field-move').boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
const near = (a, b, slack = 2) => Math.abs(a - b) <= slack

const drag = async (label, dx, dy) => {
  const from = await rect('zug')
  const at = await grip('zug')
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 8 })
  await page.mouse.up()
  await sleep(500)
  const to = await rect('zug')
  check(`${label}: the box moves with the pointer`, near(to.x - from.x, dx) && near(to.y - from.y, dy), `asked for ${dx}, ${dy}, moved ${(to.x - from.x).toFixed(1)}, ${(to.y - from.y).toFixed(1)}`)
  return to
}

await part('drag', async () => {
  await app.openNote('Zug', 1)
  await wheelTo('zug')
  const before = place('Zug', 'zug')
  const rest = await rect('zug')
  await field('zug').locator('.note-text-field-render').click()
  await until('the box has the keyboard', hasKeyboard)
  await sleep(500)
  const open = await rect('zug')
  check('the box keeps place and height when it opens', near(open.y, rest.y, 1) && near(open.height, rest.height, 1), JSON.stringify([rest, open]))
  const at = await grip('zug')
  await page.mouse.click(at.x, at.y)
  await sleep(700)
  check('a click on the handle does not move the box', near((await rect('zug')).y, rest.y, 1), JSON.stringify([rest, await rect('zug')]))
  await leave()
  const closed = await rect('zug')
  check('nor does closing it', near(closed.y, rest.y, 1) && near(closed.height, rest.height, 1), JSON.stringify([rest, closed]))
  check('the stored place is the same', place('Zug', 'zug') === before, `${before} -> ${place('Zug', 'zug')}`)

  await field('zug').locator('.note-text-field-render').click()
  await until('the box has the keyboard again', hasKeyboard)
  await drag('first drag on a sheet that has grown', 60, 40)
  const second = await drag('second drag', -30, 50)
  await leave()
  await sleep(900)
  check('the box stands where it was let go', near((await rect('zug')).y, second.y, 1), JSON.stringify([second, await rect('zug')]))
  await shot('drag.png')
})

if (await page.evaluate(() => Boolean(document.querySelector('.note-text-field-render')))) {
  const editsNote = async () => {
    await app.openNote('Tabelle', 1)
    const cell = await field('tabelle').locator('td').first().boundingBox()
    await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2)
    await sleep(600)
    const embedded = await page.locator('.note-text-field-editor .cm-editor').count()
    await leave()
    return embedded === 1
  }
  if (process.env.FANOTES_PART === 'drag' || !await editsNote()) console.log('text box places: tables and pictures not run (asked for, or this build edits boxes in a plain field)')
  else {
    const focused = () => page.evaluate(() => { const a = document.activeElement; return a?.matches('td, th') && a.closest('.note-text-field') ? `${a.parentElement.rowIndex},${a.cellIndex}` : a?.tagName ?? '' })
    const clickCell = async (label, row, column) => {
      const cell = await field('tabelle').locator('tr').nth(row).locator('td, th').nth(column).boundingBox()
      await page.mouse.click(cell.x + cell.width - 8, cell.y + cell.height / 2)
      await sleep(600)
      check(`${label}: the clicked cell has the keyboard`, await focused() === `${row},${column}`, `wanted ${row},${column}, is ${await focused()}`)
      check(`${label}: the table is still a table`, await field('tabelle').locator('table:visible').count() === 1, `${await field('tabelle').locator('table:visible').count()} tables`)
    }
    await part('cells', async () => {
      await app.openNote('Tabelle', 1)
      await clickCell('first opening', 1, 0)
      await leave()
      await clickCell('second opening', 2, 1)
      await leave()
      await clickCell('third opening', 0, 0)
      await leave()
      await clickCell('fourth opening', 1, 1)
      await page.keyboard.press('End')
      await page.keyboard.type('77')
      await until('the edit is saved', () => stored('Tabelle', 'tabelle').text.includes('177'))
      await page.keyboard.press('Control+z')
      await until('the undo is saved', () => stored('Tabelle', 'tabelle').text === TABLE)
      await leave()
      await clickCell('after an undo in the box', 2, 0)
      await shot('cell-after-undo.png')
      await leave()
      const line = await field('tabelle').getByText('Text darunter steht hier').locator('visible=true').last().boundingBox()
      const typedAt = { x: line.x + 34, y: line.y + line.height / 2 }
      await page.mouse.click(typedAt.x, typedAt.y)
      await sleep(600)
      await page.keyboard.type('#')
      const text = await until('the key is saved', () => stored('Tabelle', 'tabelle').text !== TABLE && stored('Tabelle', 'tabelle').text)
      check('a click on the text below the table types there', /\n\nText? ?#[a-z ]*darunter steht hier$|\n\nT[ext]*#[ext]* darunter steht hier$/u.test(text), JSON.stringify(text.slice(-30)))
      await page.keyboard.press('Control+z')
      await leave()
      await clickCell('after the text had the caret', 2, 1)
      await leave()
    })

    const paste = async (color) => {
      await page.evaluate(async (color) => {
        const canvas = document.createElement('canvas')
        canvas.width = 240; canvas.height = 160
        const draw = canvas.getContext('2d'); draw.fillStyle = color; draw.fillRect(0, 0, 240, 160)
        const data = new DataTransfer()
        data.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))], 'image.png', { type: 'image/png' }))
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, color)
      await until('the picture is on the sheet', () => page.locator('.worksheet-page').count().then((count) => count === 1), 15_000)
      await sleep(900)
      return page.evaluate(() => {
        const plain = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })
        const picture = plain(document.querySelector('.worksheet-page').getBoundingClientRect())
        const view = plain(document.querySelector('.paper-view').getBoundingClientRect())
        const covers = (r) => r.width > 0 && picture.left < r.right - 1 && picture.right > r.left + 1 && picture.top < r.bottom - 1 && picture.bottom > r.top + 1
        const covered = []
        for (const line of document.querySelectorAll('.markdown-editor:not(.is-embedded) .cm-line')) {
          if (!line.textContent.trim()) continue
          const range = document.createRange(); range.selectNodeContents(line)
          if ([...range.getClientRects()].some(covers)) covered.push(line.textContent.slice(0, 24))
        }
        for (const other of document.querySelectorAll('.note-text-field')) if (covers(other.getBoundingClientRect())) covered.push('a text box')
        const sheet = plain(document.querySelector('.unified-paper').getBoundingClientRect())
        return { picture, view, covered, onSheet: picture.left >= sheet.left - 1 && picture.right <= sheet.right + 1 && picture.top >= sheet.top - 1, inView: picture.top >= view.top && picture.bottom <= view.bottom && picture.left >= view.left && picture.right <= view.right }
      })
    }
    const pictureCase = async (label, note, key, color, before = async () => undefined, y = 300) => {
      await app.openNote(note, 1)
      await before()
      await wheelTo(key, y)
      const left = await wheelAside(key)
      check(`${label}: the whole width of the box can be scrolled into view`, left >= 0, `${left} px from the left edge of the sheet's window`)
      const r = await rect(key)
      await page.mouse.click(r.x + 24, Math.max(r.y + 14, 420 > r.y && 420 < r.y + r.height ? 420 : r.y + 14))
      await until('the box has the keyboard', hasKeyboard)
      const result = await paste(color)
      check(`${label}: the picture covers no text`, result.covered.length === 0, result.covered.join(' | '))
      check(`${label}: the picture is on the sheet`, result.onSheet, JSON.stringify(result.picture))
      check(`${label}: the picture is on screen`, result.inView, JSON.stringify([result.picture, result.view]))
      await shot(`picture-${key}-${color.slice(1)}.png`)
      await leave()
      // The next case starts without it.
      await page.locator('.worksheet-page').first().click()
      await page.keyboard.press('Delete')
      await until('the picture is gone', () => page.locator('.worksheet-page').count().then((count) => count === 0), 8000)
      await sleep(600)
    }
    await part('pictures', async () => {
      await pictureCase('box at the edge of the sheet', 'Rand', 'rand', '#c0392b')
      await pictureCase('box taller than the window', 'Hoch', 'hoch', '#2980b9', undefined, -300)
      const zoom = (times) => async () => { for (let i = 0; i < times; i += 1) { await page.keyboard.press('Control+-'); await sleep(200) } await sleep(500) }
      await pictureCase('sheet zoomed out', 'Rand', 'rand', '#27ae60', zoom(3))
      const zoomIn = async () => { await page.keyboard.press('Control+0'); await sleep(200); for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Control++'); await sleep(200) } await sleep(500) }
      await pictureCase('sheet zoomed in', 'Tabelle', 'tabelle', '#8e44ad', zoomIn)
      await page.keyboard.press('Control+0')
    })
  }
}
check('the page raised no error', app.pageErrors.length === 0, app.pageErrors.join('\n'))
console.log(`text box places: ${passed} of ${passed + failed} ok`)
await app.quit()
app.cleanup()
process.exit(failed ? 1 : 0)
