// Writing in the grid table editor, driven like a person would with a real Chromium (the same
// CodeMirror widget the Electron app mounts, via scripts/table-harness): typing, Tab / Enter / arrows,
// IME composition, multi-line and spreadsheet paste, undo / redo, leaving the table with the arrows,
// narrow columns, escaped pipes / backslashes / math, selecting across cells, edits from outside the
// table (sync, split view) while a cell is being typed in.
// Run: xvfb-run -a node scripts/check-table-writing-electron.mjs   (skipped without chromium / playwright-core)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('table writing check skipped (no chromium / playwright-core)')
  process.exit(77)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  cacheDir: mkdtempSync(join(tmpdir(), 'fanotes-table-writing-vite-')),
  server: { host: '127.0.0.1', port: 0, fs: { strict: false } },
  plugins: [noFileWatcher()],
})
await server.listen()
const errors = []
try {
  const t = await server.ssrLoadModule('/src/lib/markdownTable.ts')
  const dom = await server.ssrLoadModule('/src/lib/markdownTableDom.ts')
  // Model-level: spreadsheet text with quoted multi-line fields.
  assert.deepEqual(dom.tabularText('a\t"b\nc"\n"d""e"\tf'), [['a', 'b\nc'], ['d"e', 'f']], 'quoted TSV fields keep their line breaks')
  assert.equal(dom.tabularText('plain text'), null)
  assert.deepEqual(dom.tabularText('a\t"b\n'), [['a', '"b']], 'an unbalanced quote is plain text')
  assert.equal(dom.cellRawToEdit('a<br>b <br/> c'), 'a\nb\nc')

  const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
  const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/table-harness/index.html`
  const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
  const open = async (content, viewport = { width: 1000, height: 800 }) => {
    const context = await browser.newContext({ viewport, locale: 'en-US', permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${base}?content=${encodeURIComponent(content)}`, { waitUntil: 'domcontentloaded' })
    if (viewport.moveToEnd) await page.evaluate(() => window.__setSelection(window.__text().length))
    await page.waitForSelector('.cm-table-shell')
    return page
  }
  const text = (page) => page.evaluate(() => window.__text())
  const lines = async (page) => (await text(page)).split('\n')
  const cell = (row, column) => `.cm-table-shell [data-row="${row}"][data-column="${column}"]`
  const settle = (page, ms = 600) => page.waitForTimeout(ms)
  const active = (page) => page.evaluate(() => {
    const element = document.activeElement
    return element?.dataset?.row === undefined ? null : [Number(element.dataset.row), Number(element.dataset.column)]
  })
  const caret = (page) => page.evaluate(() => {
    const selection = getSelection()
    const host = document.activeElement
    if (!selection.rangeCount || !host.contains(selection.anchorNode)) return null
    const range = document.createRange()
    range.selectNodeContents(host)
    range.setEnd(selection.anchorNode, selection.anchorOffset)
    return range.toString().length
  })
  const paste = (page, plain) => page.evaluate((value) => {
    const data = new DataTransfer()
    data.setData('text/plain', value)
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, plain)
  const table = ['| A | B | C |', '| --- | --- | --- |', '| 1 | 2 | 3 |', '| 4 | 5 | 6 |'].join('\n')
  const note = `Intro\n\n${table}\n\nOutro`
  const rowOf = async (page, n) => (await lines(page))[n + 2]

  // 1. Clicking selects into the cell at once; typing lands in it.
  let page = await open(note)
  await page.locator(cell(1, 0)).click()
  assert.deepEqual(await active(page), [1, 0], 'first click edits the cell')
  await page.keyboard.type('x')
  await settle(page)
  assert.equal(await rowOf(page, 2), '| 1x | 2 | 3 |')

  // 2. Arrows move between cells at the cell edges.
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await active(page), [1, 1], 'ArrowRight at the end of a cell moves right')
  assert.equal(await caret(page), 0, 'and lands at the start of the next cell')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await active(page), [1, 0], 'ArrowLeft at the start moves back')
  assert.equal(await caret(page), 2, 'and lands at the end of the previous cell')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await active(page), [1, 0], 'ArrowLeft inside a cell stays in it')
  await page.keyboard.press('ArrowDown')
  assert.deepEqual(await active(page), [2, 0], 'ArrowDown moves to the row below')
  await page.keyboard.press('ArrowUp')
  assert.deepEqual(await active(page), [1, 0], 'ArrowUp moves up')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await active(page), [1, 1], 'ArrowRight inside a cell first walks the text')

  // 3. Tab, Shift+Tab, Enter; a new row at the end.
  await page.locator(cell(2, 2)).click()
  await page.keyboard.press('Tab')
  assert.deepEqual(await active(page), [3, 0], 'Tab in the last cell adds a row')
  await settle(page, 400)
  assert.equal(await page.locator('.cm-table-shell tbody tr').count(), 3)
  await page.keyboard.type('new')
  await page.keyboard.press('Enter')
  assert.deepEqual(await active(page), [4, 0], 'Enter in the last row adds a row')
  await page.keyboard.press('Shift+Tab')
  assert.deepEqual(await active(page), [3, 2], 'Shift+Tab wraps to the row above')
  await settle(page)
  assert.equal((await text(page)).split('\n').filter((line) => line.startsWith('|')).length, 6)
  assert.ok((await text(page)).includes('| new |  |  |'))
  await page.close()

  // 4. Leaving the table with the arrows, above and below, and coming back.
  page = await open(note)
  await page.locator(cell(2, 1)).click()
  await page.keyboard.press('ArrowDown')
  assert.equal(await active(page), null, 'ArrowDown in the last row leaves the grid')
  assert.equal(await page.locator('.cm-table-shell').count(), 1, 'the table stays rendered')
  await page.keyboard.type('below')
  assert.equal((await text(page)).split('\n').at(-2), 'below', 'text typed after leaving lands under the table')
  assert.equal((await text(page)).split('\n').slice(2, 6).join('\n'), table, 'the table itself is untouched')
  await page.keyboard.press('ArrowUp')
  assert.deepEqual(await active(page), [2, 0], 'ArrowUp from the line below enters the last row')
  await page.locator(cell(0, 1)).click()
  await page.keyboard.press('ArrowUp')
  assert.equal(await active(page), null, 'ArrowUp in the header leaves the grid')
  await page.keyboard.type('above')
  assert.equal((await lines(page))[1], 'above', 'text typed after leaving lands above the table')
  await page.close()
  page = await open(`${table}\n`, { width: 1000, height: 800, moveToEnd: true })
  await page.locator(cell(0, 0)).click()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('top')
  assert.equal((await text(page)).split('\n')[0], 'top', 'a table at the very top gets a line above it')
  await page.close()

  // 5. Fast typing and IME composition (umlauts) keep every character and the caret.
  page = await open(note)
  await page.locator(cell(1, 1)).click()
  await page.keyboard.press('End')
  const sentence = 'The quick brown fox jumps over the lazy dog 0123456789 '.repeat(3).trim()
  await page.keyboard.type(sentence, { delay: 6 })
  assert.equal(await caret(page), 1 + sentence.length, 'caret at the end after fast typing')
  await settle(page)
  assert.equal(await rowOf(page, 2), `| 1 | 2${sentence} | 3 |`, 'no character lost or moved while typing')
  await page.close()
  page = await open(note)
  await page.locator(cell(2, 0)).click()
  await page.keyboard.press('End')
  const cdp = await page.context().newCDPSession(page)
  for (const [dead, composed] of [['u', 'ü'], ['a', 'ä'], ['o', 'ö']]) {
    await cdp.send('Input.imeSetComposition', { text: dead, selectionStart: 1, selectionEnd: 1 })
    await page.waitForTimeout(120)
    await cdp.send('Input.imeSetComposition', { text: composed, selectionStart: 1, selectionEnd: 1 })
    await page.waitForTimeout(450)
    await cdp.send('Input.insertText', { text: composed })
    await page.keyboard.type('x')
  }
  // A composition that spans the debounced save must not be cut off or duplicated.
  await cdp.send('Input.imeSetComposition', { text: 'ß', selectionStart: 1, selectionEnd: 1 })
  await page.waitForTimeout(700)
  await cdp.send('Input.insertText', { text: 'ß' })
  await settle(page)
  assert.equal(await rowOf(page, 3), '| 4üxäxöxß | 5 | 6 |', 'IME text is stored once, in order')
  assert.equal(await caret(page), 8, 'caret stays after the composed text')
  assert.deepEqual(await active(page), [2, 0])
  await page.close()

  // 6. Line breaks: Shift+Enter and pasted multi-line text become <br>, shown as breaks.
  page = await open(note)
  await page.locator(cell(1, 0)).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('second')
  await settle(page)
  assert.equal(await rowOf(page, 2), '| 1<br>second | 2 | 3 |', 'Shift+Enter writes <br> into the Markdown')
  assert.deepEqual(await active(page), [1, 0], 'Shift+Enter stays in the cell')
  await page.keyboard.press('Tab')
  assert.equal(await page.locator(cell(1, 0)).locator('br').count(), 1, 'the break renders as a line break')
  assert.ok((await page.locator(cell(1, 0)).evaluate((node) => node.offsetHeight)) > 40, 'the row grows for two lines')
  await page.locator(cell(1, 0)).click()
  assert.equal(await page.locator(cell(1, 0)).evaluate((node) => node.innerText), '1\nsecond', 'editing shows a real line break, not <br> text')
  await page.keyboard.press('ArrowUp')
  assert.deepEqual(await active(page), [1, 0], 'ArrowUp inside a two-line cell moves between its lines first')
  await page.locator(cell(2, 1)).click()
  await paste(page, 'l1\r\nl2\n\nl3\n')
  await settle(page)
  assert.equal(await rowOf(page, 3), '| 4 | 5l1<br>l2<br><br>l3 | 6 |', 'multi-line paste keeps its line breaks')
  assert.equal(t.findTableBlocksInText(await text(page)).length, 1, 'still one valid pipe table')
  await page.close()

  // 7. Pasting spreadsheet text fills cells from the caret and grows the table.
  page = await open(note)
  await page.locator(cell(2, 1)).click()
  await paste(page, 'a\tb\tc\r\n1\t"two\nlines"\t3\r\n')
  await settle(page)
  const grown = await lines(page)
  assert.equal(grown[2], '| A | B | C |  |', 'a column was added')
  assert.equal(grown[5], '| 4 | a | b | c |')
  assert.equal(grown[6], '|  | 1 | two<br>lines | 3 |', 'a new row holds the rest, quoted cells keep their breaks')
  assert.deepEqual(await active(page), [2, 1], 'focus stays at the paste origin')
  await page.close()

  // 8. Pipes, backslashes and math in cells.
  page = await open(note)
  await page.locator(cell(1, 0)).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' a|b c\\d $x^2$')
  await settle(page)
  assert.equal(await rowOf(page, 2), '| 1 a\\|b c\\d $x^2$ | 2 | 3 |', 'a typed pipe is escaped, a lone backslash stays')
  assert.equal(t.findTableBlocksInText(await text(page))[0].model.header.length, 3, 'the column count did not change')
  await page.keyboard.press('Tab')
  await page.waitForSelector(`${cell(1, 0)} .katex`, { timeout: 15000 })
  assert.ok((await page.locator(cell(1, 0)).textContent()).includes('a|b'), 'the pipe shows unescaped')
  await page.locator(cell(1, 0)).click()
  assert.equal(await page.locator(cell(1, 0)).evaluate((node) => node.textContent), '1 a\\|b c\\d $x^2$', 'editing shows the stored source')
  await page.close()

  // 9. Undo / redo restore the exact cell and caret.
  page = await open(note)
  await page.locator(cell(2, 1)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('abc')
  await settle(page, 700)
  await page.locator(cell(1, 2)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('def')
  await settle(page, 700)
  await page.keyboard.press('Control+z')
  await settle(page, 300)
  assert.equal(await rowOf(page, 2), '| 1 | 2 | 3 |')
  assert.deepEqual(await active(page), [1, 2], 'undo returns to the cell that was changed')
  assert.equal(await caret(page), 1, 'with the caret where the text was removed')
  await page.keyboard.press('Control+z')
  await settle(page, 300)
  assert.equal(await rowOf(page, 3), '| 4 | 5 | 6 |')
  assert.deepEqual(await active(page), [2, 1])
  assert.equal(await caret(page), 1)
  await page.keyboard.press('Control+Shift+z')
  await settle(page, 300)
  assert.equal(await rowOf(page, 3), '| 4 | 5abc | 6 |')
  assert.deepEqual(await active(page), [2, 1], 'redo too')
  assert.equal(await caret(page), 4, 'caret behind the restored text')
  await page.keyboard.type('!')
  await settle(page)
  assert.equal(await rowOf(page, 3), '| 4 | 5abc! | 6 |', 'typing continues from the restored caret')
  await page.close()

  // 10. Select across cells: range, copy as TSV, clear, paste at the range start.
  page = await open(note)
  const from = await page.locator(cell(1, 0)).boundingBox()
  const to = await page.locator(cell(2, 1)).boundingBox()
  await page.mouse.move(from.x + 10, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 8 })
  await page.mouse.up()
  assert.equal(await page.locator('.cm-table-shell .is-selected').count(), 4, 'dragging across cells selects a block')
  await page.keyboard.press('Control+c')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '1\t2\n4\t5', 'copy writes tab-separated text')
  await page.keyboard.press('Delete')
  await settle(page, 300)
  assert.deepEqual((await lines(page)).slice(4, 6), ['|  |  | 3 |', '|  |  | 6 |'], 'Delete clears every selected cell')
  await page.keyboard.press('Control+z')
  await settle(page, 300)
  assert.deepEqual((await lines(page)).slice(4, 6), ['| 1 | 2 | 3 |', '| 4 | 5 | 6 |'], 'and one undo brings them back')
  await page.locator(cell(1, 2)).click()
  await page.keyboard.down('Shift')
  await page.locator(cell(2, 2)).click()
  await page.keyboard.up('Shift')
  assert.equal(await page.locator('.cm-table-shell .is-selected').count(), 2, 'Shift+click extends the selection')
  await page.keyboard.press('Control+x')
  await settle(page, 300)
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '3\n6')
  assert.deepEqual((await lines(page)).slice(4, 6), ['| 1 | 2 |  |', '| 4 | 5 |  |'], 'cut clears the block')
  await page.close()

  // 11. Narrow window: columns share the width and wrap long text instead of running off.
  const long = `| Short | Mid | Long |\n| --- | --- | --- |\n| ${'word '.repeat(40).trim()} | b | ${'Unbroken'.repeat(12)} |\n`
  page = await open(`x\n\n${long}\ny`, { width: 760, height: 800 })
  const metrics = await page.evaluate(() => {
    const scroll = document.querySelector('.cm-table-scroll')
    const widths = [...document.querySelectorAll('.cm-table th')].map((node) => node.getBoundingClientRect().width)
    return { inner: scroll.scrollWidth, outer: scroll.clientWidth, widths, rowHeight: document.querySelector('.cm-table td').offsetHeight }
  })
  assert.ok(metrics.inner <= metrics.outer + 1, `the table fits its container (${JSON.stringify(metrics)})`)
  assert.ok(metrics.widths.every((width) => width >= 60), 'no column collapses')
  assert.ok(metrics.widths[1] < metrics.widths[0] && metrics.widths[1] < metrics.widths[2], 'the short column stays narrow')
  assert.ok(metrics.rowHeight > 70, 'long text wraps onto several lines')
  await page.close()

  // 12. Outside edits (sync pull, a split view on the same note) while a cell is being edited.
  const outside = (page, search, replace) => page.evaluate(([a, b]) => window.__outside(a, b), [search, replace])
  // 12a. A saved cell keeps the caret: an outside change elsewhere must not pull it into that cell.
  page = await open(note)
  await page.locator(cell(1, 0)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('x')
  await settle(page)
  await outside(page, '| 4 | 5 | 6 |', '| 4 | 5 | 6z |')
  assert.deepEqual(await active(page), [1, 0], 'an outside edit keeps the active cell')
  assert.equal(await caret(page), 2, 'and the caret offset')
  await page.keyboard.type('Q')
  await settle(page)
  assert.equal(await rowOf(page, 2), '| 1xQ | 2 | 3 |', 'typing after an outside edit stays in its cell')
  assert.equal(await rowOf(page, 3), '| 4 | 5 | 6z |', 'the outside edit is kept as it came')
  await page.close()

  // 12b. Typing not saved yet (inside the save delay) survives an outside edit, elsewhere or in the same cell.
  page = await open(note)
  await page.locator(cell(1, 0)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('xy')
  await page.waitForTimeout(50)
  await outside(page, '| 4 | 5 | 6 |', '| 4 | 5 | 6z |')
  assert.deepEqual(await active(page), [1, 0])
  assert.equal(await caret(page), 3, 'caret stays behind the typed text')
  await page.keyboard.type('w')
  await settle(page)
  assert.equal(await rowOf(page, 2), '| 1xyw | 2 | 3 |', 'typed text inside the save delay is not lost')
  assert.equal(await rowOf(page, 3), '| 4 | 5 | 6z |')
  await page.close()
  page = await open(note)
  await page.locator(cell(1, 0)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('xy')
  await page.waitForTimeout(50)
  await outside(page, '| 1 | 2 | 3 |', '| 1Q | 2 | 3 |')
  await settle(page)
  assert.equal(await rowOf(page, 2), '| 1xy | 2 | 3 |', 'the same cell changed outside: the local typing (newer) wins')
  assert.deepEqual(await active(page), [1, 0])
  assert.equal(await caret(page), 3)
  await page.close()

  // 12c. A row inserted above while typing: the typed text and the caret follow their row.
  page = await open(note)
  await page.locator(cell(2, 1)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('ab')
  await outside(page, '| --- | --- | --- |\n', '| --- | --- | --- |\n| n | n | n |\n')
  assert.deepEqual(await active(page), [3, 1], 'the caret follows the row it types into')
  await page.keyboard.type('c')
  await settle(page)
  assert.deepEqual((await lines(page)).slice(4, 7), ['| n | n | n |', '| 1 | 2 | 3 |', '| 4 | 5abc | 6 |'], 'typed text lands in its own row')
  await page.close()

  // 12d. Typing through a burst of outside edits: no character lost, the caret stays in its cell.
  page = await open(note)
  await page.locator(cell(1, 1)).click()
  await page.keyboard.press('End')
  await page.evaluate(() => {
    let n = 0
    window.__burst = setInterval(() => {
      const row = window.__text().split('\n').find((line) => line.startsWith('| 4'))
      window.__outside(row, `| 4${'.'.repeat(++n % 7)} | 5 | 6 |`)
    }, 37)
  })
  const burst = 'typing through a sync burst 12345'
  await page.keyboard.type(burst, { delay: 15 })
  await page.evaluate(() => clearInterval(window.__burst))
  assert.deepEqual(await active(page), [1, 1], 'the caret stayed in its cell during the burst')
  assert.equal(await caret(page), 1 + burst.length, 'at the end of the typed text')
  await settle(page)
  assert.equal(await rowOf(page, 2), `| 1 | 2${burst} | 3 |`, 'no character lost during the burst')
  assert.match(await rowOf(page, 3), /^\| 4\.* \| 5 \| 6 \|$/u, 'the outside edits are kept')
  await page.close()

  // 12e. The editor's own undo / redo (toolbar, menu) still puts the caret at the changed cell.
  page = await open(note)
  await page.locator(cell(2, 1)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('abc')
  await settle(page, 700)
  await page.locator(cell(1, 2)).click()
  await page.evaluate(() => window.__historyUndo())
  assert.equal(await rowOf(page, 3), '| 4 | 5 | 6 |')
  assert.deepEqual(await active(page), [2, 1], 'editor undo returns to the changed cell')
  assert.equal(await caret(page), 1)
  await page.evaluate(() => window.__historyRedo())
  assert.equal(await rowOf(page, 3), '| 4 | 5abc | 6 |')
  assert.deepEqual(await active(page), [2, 1], 'editor redo too')
  assert.equal(await caret(page), 4)
  await page.close()

  await browser.close()
  assert.deepEqual(errors, [], 'no page errors')
  console.log('table writing check ok')
} finally {
  await server.close()
}
