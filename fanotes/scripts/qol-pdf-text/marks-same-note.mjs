// Strg+Z for a text mark never puts it into another note that got the name: after a rename, a move, the trash, a closed tab, another
// folder of notes, or a file that another program put there. The steps go with the note, also to its own window and the second pane.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { charBox, dragBetween, findSpan, storedMarks } from '../lib/pdf-mark-drag.mjs'

const NAMES = ['Bio', 'Weg', 'Zug', 'Tausch', 'Texttausch', 'Fenster', 'Teil', 'Zu', 'Mathe']
const OTHER = 'Zweites Heft'
export const seed = ({ at, pdf }) => {
  for (const name of NAMES) fs.writeFileSync(at(`${name}.pdf`), pdf)
  fs.mkdirSync(at('Ablage'))
  const other = path.join(path.dirname(at('x')), '..', OTHER)
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'Mathe.pdf'), pdf)
}

export default async ({ page, profile, at, arrive, read, serializeFamd, until, sleep, openFile, waitPdfRendered, menu, rename }) => {
  const pdf = fs.readFileSync(at('Skript.pdf'))
  const quotesIn = (file) => (fs.existsSync(file) ? storedMarks(fs, file) : []).map(({ quote }) => quote).sort().join()
  const marks = (name) => quotesIn(at(`${name}.famd`))
  const saved = (name, want, what) => until(() => marks(name) === want, what, 8000).catch(() => { throw new Error(`${name}: ${what}: ${marks(name)}`) })
  const open = async (name) => { await openFile(page, name); await waitPdfRendered(page, 1); await sleep(700) }
  const word = async (where, needle) => {
    const found = await until(() => findSpan(where, 1, needle).catch(() => null), `"${needle}" on the page`)
    return [await charBox(where, 1, found.index, found.at, found.at + 1), await charBox(where, 1, found.index, found.at + needle.length - 1, found.at + needle.length)]
  }
  /** Marks a word and takes the mark off again: a step back would put it on the page. */
  const markedOnce = async (name, where = page) => {
    await dragBetween(where, ...await word(where, 'Energie'))
    await where.keyboard.press('Control+Shift+H')
    await saved(name, 'Energie', 'marked')
    await sleep(300)
    const [first] = await word(where, 'Energie')
    await where.mouse.click((first.left + first.right) / 2, first.y)
    await where.locator('.pdf-mark-palette__remove').waitFor()
    await where.keyboard.press('Delete')
    await saved(name, '', 'taken off')
    await sleep(300)
  }
  const nothingComes = async (name, what, file = at(`${name}.famd`)) => {
    await page.locator('.pdf-note-view').first().focus()
    await page.keyboard.press('Control+z')
    await sleep(1500)
    assert.equal(quotesIn(file), '', `${what}: the mark of another note came into ${name}`)
    await page.keyboard.press('Control+Shift+Z')
    await sleep(500)
    assert.equal(quotesIn(file), '', `${what}: nor with the redo`)
  }
  const arrivesAgain = async (name) => {
    await sleep(1200)
    fs.writeFileSync(at(name), pdf)
    await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first().waitFor({ timeout: 20_000 })
  }

  // Renamed, and another PDF comes under the old name. The step still works in the renamed note.
  await open('Bio')
  await markedOnce('Bio')
  await rename('Bio.pdf', 'Chemie')
  await arrivesAgain('Bio.pdf')
  await open('Bio')
  await nothingComes('Bio', 'renamed')
  await open('Chemie')
  await page.locator('.pdf-note-view').first().focus()
  await page.keyboard.press('Control+z')
  await saved('Chemie', 'Energie', 'the step went with the renamed note')

  // Moved into a folder.
  await open('Zug')
  await markedOnce('Zug')
  await menu('Zug.pdf', 'Verschieben nach')
  await page.locator('.move-to-dialog__list [role="option"]', { hasText: 'Ablage' }).first().click()
  await until(() => fs.existsSync(at('Ablage/Zug.pdf')), 'moved')
  await arrivesAgain('Zug.pdf')
  await page.locator('.file-tree__entry-button[data-path="Zug.pdf"]').first().dblclick()
  await waitPdfRendered(page, 1)
  await sleep(700)
  await nothingComes('Zug', 'moved')

  // Trashed.
  await open('Weg')
  await markedOnce('Weg')
  await menu('Weg.pdf', 'In Papierkorb')
  await sleep(400)
  const confirm = page.locator('[role="alertdialog"] button, [role="dialog"] button').filter({ hasText: /Papierkorb|Löschen|Verschieben/u }).first()
  if (await confirm.count()) await confirm.click()
  await until(() => !fs.existsSync(at('Weg.pdf')), 'trashed')
  await arrivesAgain('Weg.pdf')
  await open('Weg')
  await nothingComes('Weg', 'trashed')

  // Closed and opened again: the steps ended with the last view of the note.
  await open('Zu')
  await markedOnce('Zu')
  await page.keyboard.press('Control+w')
  await sleep(1200)
  await open('Zu')
  await nothingComes('Zu', 'closed')

  // Another program puts another file under the name while the note is open: only the PDF, or only the text beside it.
  await open('Tausch')
  await markedOnce('Tausch')
  fs.writeFileSync(at('.tausch.tmp'), pdf)
  fs.renameSync(at('.tausch.tmp'), at('Tausch.pdf'))
  await sleep(1500)
  await nothingComes('Tausch', 'the PDF was replaced')
  await open('Texttausch')
  await markedOnce('Texttausch')
  const theirs = read('Texttausch.famd')
  assert.ok(theirs.payload.pageStats?.createdAt, 'the file says when the note was made')
  const older = { ...theirs.payload, pageStats: { ...theirs.payload.pageStats, createdAt: '2025-02-03T10:00:00.000Z' }, updatedAt: new Date().toISOString() }
  await arrive('Texttausch.famd', serializeFamd(theirs.markdown, older, 'v1'), false)
  await sleep(1500)
  await nothingComes('Texttausch', 'the text was replaced')

  // Marked in a window of its own; the note is renamed in the main window.
  await open('Fenster')
  await page.locator('.pdf-note-view').first().focus()
  await page.keyboard.press('Control+Shift+O')
  const own = await until(async () => {
    for (const other of page.context().pages()) if (await other.evaluate(() => window.location.hash.startsWith('#note-popout=')).catch(() => false)) return other
    return null
  }, 'the window of the note', 15_000)
  await waitPdfRendered(own, 1)
  await sleep(800)
  await markedOnce('Fenster', own)
  await rename('Fenster.pdf', 'Fenster neu')
  await arrivesAgain('Fenster.pdf')
  await open('Fenster')
  await nothingComes('Fenster', 'renamed, in its own window')
  await own.locator('.pdf-note-view').first().focus()
  await own.keyboard.press('Control+z')
  await saved('Fenster neu', 'Energie', 'the step went along, in its own window')
  assert.equal(marks('Fenster'), '')
  await own.evaluate(() => window.close()).catch(() => undefined)

  // Marked in the second pane.
  await open('Buch')
  await page.locator('.file-tree__entry-button[data-path="Teil.pdf"]').first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button').filter({ hasText: "Rechts öffnen" }).first().click()
  const pane = page.locator('.pdf-note-view').nth(1)
  await pane.waitFor()
  await sleep(1500)
  // It opens in the middle of the page.
  await pane.evaluate((view) => view.querySelector('[data-pdf-page="1"]').scrollIntoView({ block: 'start', inline: 'start' }))
  await sleep(500)
  const spot = await pane.evaluate((view) => {
    const walk = document.createTreeWalker(view, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const from = node.data.indexOf('Energie')
      if (from < 0 || !node.parentElement.closest('.textLayer, [class*="text-layer"]')) continue
      const range = document.createRange()
      range.setStart(node, from); range.setEnd(node, from + 7)
      const box = range.getBoundingClientRect()
      return { left: box.left, right: box.right, y: box.top + box.height / 2 }
    }
    return null
  })
  assert.ok(spot, 'the word in the second pane')
  await page.mouse.move(spot.left + 1, spot.y)
  await page.mouse.down()
  await page.mouse.move(spot.right - 1, spot.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Control+Shift+H')
  await saved('Teil', 'Energie', 'marked in the second pane')
  await sleep(400)
  await page.mouse.click((spot.left + spot.right) / 2, spot.y)
  await page.locator('.pdf-mark-palette__remove').waitFor()
  await page.keyboard.press('Delete')
  await saved('Teil', '', 'taken off there')
  await rename('Teil.pdf', 'Teil neu')
  await arrivesAgain('Teil.pdf')
  await pane.focus()
  await page.keyboard.press('Control+z')
  await saved('Teil neu', 'Energie', 'the step went along in the second pane')
  await page.locator('button[aria-label="Teilung schließen"]').first().click()
  await sleep(500)
  await open('Teil')
  await nothingComes('Teil', 'renamed, in the second pane')

  // Another folder of notes with a PDF of the same name, and back.
  await open('Mathe')
  await markedOnce('Mathe')
  const other = path.join(path.dirname(profile.vault), OTHER)
  const choose = async (folder) => {
    profile.answerDialogs({ open: [folder] })
    await page.locator('button:has-text("Einstellungen")').first().click()
    await page.locator('.settings-modal button', { hasText: 'Dateien & Vault' }).first().click()
    await page.getByRole('button', { name: 'Ordner wechseln' }).click()
    await until(async () => await page.locator('.settings-modal .vault-path code').first().textContent() === folder, 'the other folder', 20_000)
    await sleep(1500)
    await page.keyboard.press('Escape')
    await page.locator('.settings-modal').waitFor({ state: 'hidden' })
    await sleep(800)
  }
  await choose(other)
  await open('Mathe')
  await nothingComes('Mathe', 'another folder', path.join(other, 'Mathe.famd'))
  await choose(profile.vault)
  await open('Mathe')
  await nothingComes('Mathe', 'back in the first folder')
}
