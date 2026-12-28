// Right after a PDF was opened from the list, page down / up and Strg+G work without a click on the page.
import assert from 'node:assert/strict'
import fs from 'node:fs'

/** Never opened before: it opens on page 1. */
export const seed = ({ at, pdf }) => { fs.writeFileSync(at('Tasten.pdf'), pdf) }

export default async ({ until, page, sleep, openFile, waitPdfRendered, atPage, pageNumber, focused }) => {
  await openFile(page, 'Buch')
  await waitPdfRendered(page, 1)
  await sleep(600)
  assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest('.file-tree'))), 'the focus is still in the list')
  await page.keyboard.press('PageDown')
  await atPage(2, 'page down')
  await page.keyboard.press('PageDown')
  await atPage(3, 'page down again')
  await page.keyboard.press('PageUp')
  await atPage(2, 'page up')
  // Another entry of the list has the focus: its paging is not the PDF's.
  await page.locator('.file-tree__entry-button[data-path="Heft.famd"]').focus()
  await page.keyboard.press('PageDown')
  await sleep(500)
  assert.equal(await pageNumber(), '2', 'a list entry of another note keeps the key')
  await page.locator('.file-tree__entry-button[data-path="Buch.pdf"]').focus()
  await page.keyboard.press('Control+g')
  assert.equal(await focused(), 'Seitennummer', 'Strg+G goes to the page number')
  await page.keyboard.type('9')
  await page.keyboard.press('Enter')
  await atPage(9, 'Strg+G from the list')
  // By keyboard: the arrow keys walk through the list and open nothing, Enter opens, and the arrows still walk after that.
  const row = () => page.evaluate(() => document.activeElement?.closest('.file-tree__entry-button')?.dataset.path ?? '')
  const tab = () => page.locator('.note-tab.active').first().innerText().then((text) => text.trim())
  await page.locator('.file-tree__entry-button[data-path="Buch.pdf"]').focus()
  const open = await tab()
  await page.keyboard.press('ArrowDown')
  const next = await row()
  assert.ok(next && next !== 'Buch.pdf', 'arrow down goes to the next entry')
  assert.equal(await tab(), open, 'and opens nothing')
  await page.locator('.file-tree__entry-button[data-path="Tasten.pdf"]').focus()
  await page.keyboard.press('Enter')
  await until(async () => (await tab()).includes('Tasten'), 'Enter opens the PDF')
  await waitPdfRendered(page, 1)
  await sleep(600)
  assert.equal(await row(), 'Tasten.pdf', 'the keyboard stays in the list')
  const at = await pageNumber()
  await page.keyboard.press('ArrowDown')
  const below = await row()
  assert.ok(below && below !== 'Tasten.pdf', 'arrow down still walks through the list')
  await page.keyboard.press('ArrowUp')
  assert.equal(await row(), 'Tasten.pdf', 'arrow up too')
  assert.equal(await pageNumber(), at, 'the page of the PDF stays')
  // The preview tab (one click).
  await page.locator('.file-tree__entry-button[data-path="Skript.pdf"]').click()
  await until(async () => (await tab()).includes('Skript'), 'a click shows the PDF')
  await waitPdfRendered(page, 1)
  await sleep(600)
  await page.keyboard.press('ArrowUp')
  assert.ok(await row() && await row() !== 'Skript.pdf', 'the arrows walk after a click too')
  // Letters: in the list they look for a name, in the PDF they do nothing.
  const tools = () => page.evaluate(() => JSON.stringify([Boolean(document.querySelector('canvas.is-input-active')), document.querySelectorAll('.pdf-mark-palette, .modal-backdrop, .fanotes-find, [role="dialog"], [role="menu"], .is-placing').length, [...document.querySelectorAll('.pdf-note-toolbar [aria-pressed="true"], .editor-toolbar [aria-pressed="true"]')].map((node) => node.getAttribute('aria-label'))]))
  const quiet = await tools()
  await page.locator('.file-tree__entry-button[data-path="Skript.pdf"]').focus()
  for (const letter of 'hpembtg') { await page.keyboard.press(letter); await sleep(60) }
  assert.equal(await tools(), quiet, 'letters in the list start no tool')
  await page.locator('.file-tree__entry-button[data-path="Skript.pdf"]').focus()
  await page.keyboard.press('PageDown')
  await atPage(2, 'the page keys go to the PDF')
  assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest('.pdf-note-view'))), 'from there on the keyboard is in the PDF')
  for (const letter of 'abcdefghijklmnopqrstuvwxyz') { await page.keyboard.press(letter); await sleep(30) }
  assert.equal(await tools(), quiet, 'letters in the PDF start no tool')
  await atPage(2, 'and turn no page')
}
