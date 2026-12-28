// Strg+F, Strg+H and F3 in a table cell.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

export default async ({ page, profile, shot, until, sleep, openFile, hits, focused }) => {
  await openFile(page, 'Tabelle')
  const cell = (row, column) => page.locator(`.cm-table-shell [data-row="${row}"][data-column="${column}"]`)
  const bar = page.locator('.fanotes-find')
  await cell(1, 0).waitFor()
  await sleep(500)
  await cell(2, 1).click()
  await page.keyboard.press('Control+f')
  await bar.waitFor({ timeout: 3000 })
  assert.equal(await focused(), 'search', 'the search field has the keyboard')
  await page.keyboard.type('Kraft')
  await hits('2 Treffer', 'the search counts')
  await shot('table-find')
  await page.keyboard.press('Escape')
  await bar.waitFor({ state: 'detached', timeout: 3000 })
  // The selected word of the cell is looked for, and what the cell holds is not lost.
  await cell(2, 0).click()
  await page.keyboard.press('End')
  await page.keyboard.type('en')
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+f')
  await bar.waitFor({ timeout: 3000 })
  assert.equal(await page.locator('.fanotes-find input[name="search"]').inputValue(), 'Arbeiten')
  await page.keyboard.press('Escape')
  await cell(1, 0).click()
  await page.keyboard.press('Control+h')
  await bar.waitFor({ timeout: 3000 })
  await page.keyboard.press('Escape')
  await cell(1, 0).click()
  // The last word is known: on to its next match, as in the text, and the keyboard is in the note.
  await page.keyboard.press('F3')
  await until(() => page.evaluate(() => window.getSelection().toString() === 'Arbeiten' && Boolean(document.activeElement?.closest('.cm-content'))), 'F3 selects the next match')
  await page.keyboard.press('Control+s')
  await until(() => /\| Arbeiten \| W \|/u.test(fs.readFileSync(path.join(profile.vault, 'Tabelle.md'), 'utf8')), 'the typed cell is saved')
  assert.equal(fs.readFileSync(path.join(profile.vault, 'Tabelle.md'), 'utf8'), '# Tabelle\n\nVorher ein Satz.\n\n| Wort | Zeichen |\n| --- | --- |\n| Kraft | F |\n| Arbeiten | W |\n\nNachher Kraft im Text.\n')
}
