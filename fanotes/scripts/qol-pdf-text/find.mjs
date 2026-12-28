// Strg+F in a PDF starts at the page being read; F3 / Umschalt+F3 step; F3 opens the last word again.

export default async ({ page, shot, openFile, waitPdfRendered, atPage, goTo, hits }) => {
  await openFile(page, 'Formeln')
  await waitPdfRendered(page, 1)
  await goTo(12)
  await page.keyboard.press('Control+f')
  await page.keyboard.type('Energie', { delay: 30 })
  await hits('12 von 20', 'the search starts at the page being read')
  await atPage(12, 'the page stays')
  await shot('find-start')
  await page.keyboard.press('F3')
  await hits('13 von 20', 'F3')
  await atPage(13, 'F3')
  await page.keyboard.press('Shift+F3')
  await hits('12 von 20', 'Umschalt+F3')
  // Another word: from here on, then around the end.
  await page.locator('.fanotes-find input[name="search"]').fill('Impuls')
  await hits('2 von 2', 'the next word is looked for from here')
  await atPage(17, 'next word')
  await page.keyboard.press('Enter')
  await hits('1 von 2', 'around the end')
  await page.keyboard.press('Escape')
  await goTo(10)
  await page.keyboard.press('F3')
  await hits('2 von 2', 'F3 opens the bar with the last word')
  await page.keyboard.press('Escape')
}
