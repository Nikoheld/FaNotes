// Strg+Z / Strg+Umschalt+Z for text marks (the page of the mark comes into view), Delete on a clicked mark.
import fs from 'node:fs'
import { charBox, dragBetween, findSpan, markedDetail } from '../lib/pdf-mark-drag.mjs'

// A PDF of its own: one that another part left on another page reopens there, and the words of page 1 are outside the window.
export const seed = ({ at, pdf }) => { fs.writeFileSync(at('Marken.pdf'), pdf) }

export default async ({ page, shot, until, sleep, openFile, waitPdfRendered, atPage, goTo }) => {
  await openFile(page, 'Marken')
  await waitPdfRendered(page, 1)
  await sleep(600)
  const boxOf = async (number, word) => {
    const found = await findSpan(page, number, word)
    return [await charBox(page, number, found.index, found.at, found.at + 1), await charBox(page, number, found.index, found.at + word.length - 1, found.at + word.length)]
  }
  const mark = async (number, word, colour) => {
    await dragBetween(page, ...await boxOf(number, word))
    await page.locator('.pdf-mark-palette button').nth(colour).click()
  }
  /**
   * Waits until page `number` shows exactly the marks `want`, a colour with them where it is given. All from one reading: while the
   * page is drawn again a mark is missing for a moment. The message shows what was read last.
   */
  const marked = async (number, want, what, colours = {}) => {
    let read = null
    await until(async () => {
      read = (await markedDetail(page, number)).map(({ text, color }) => [text, color])
      return JSON.stringify(read.map(([text]) => text).sort()) === JSON.stringify(want) && read.every(([text, color]) => !(text in colours) || color === colours[text])
    }, what, 5000).catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(read)}`) })
  }
  await mark(1, 'Energie', 2)
  await marked(1, ['Energie'], 'marked')
  await mark(1, 'Kraft', 0)
  await marked(1, ['Energie', 'Kraft'], 'both marked')
  await page.keyboard.press('Control+z')
  await marked(1, ['Energie'], 'Strg+Z takes the last mark off')
  await page.keyboard.press('Control+Shift+Z')
  await marked(1, ['Energie', 'Kraft'], 'Strg+Umschalt+Z puts it back')
  // A click on a mark, then Delete; Strg+Z brings it back in its colour.
  const [first] = await boxOf(1, 'Energie')
  await page.mouse.click((first.left + first.right) / 2, first.y)
  await page.locator('.pdf-mark-palette__remove').waitFor()
  await shot('mark-clicked')
  await page.keyboard.press('Delete')
  await marked(1, ['Kraft'], 'Delete takes the clicked mark off')
  await goTo(8)
  await page.keyboard.press('Control+z')
  await atPage(1, 'Strg+Z shows the page of the mark')
  await marked(1, ['Energie', 'Kraft'], 'the deleted mark is back in its colour', { Energie: '#22c55e' })
}
