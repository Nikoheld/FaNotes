// Strg+Z brings a removed text box back and undoes a move, never the text.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

export default async ({ page, profile, shot, until, sleep, openFile, parseFamd }) => {
  await openFile(page, 'Heft')
  const boxes = page.locator('.note-text-field')
  const texts = async () => (await boxes.evaluateAll((nodes) => nodes.map((node) => node.innerText.trim()))).sort()
  const stored = () => parseFamd(fs.readFileSync(path.join(profile.vault, 'Heft.famd'), 'utf8')).payload.textFields.map((field) => ({ text: field.text, x: Math.round(field.x * 1000), y: Math.round(field.y * 1000) })).sort((a, b) => a.text.localeCompare(b.text))
  await until(async () => (await boxes.count()) === 2 && await boxes.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).opacity !== '0')), 'both boxes are shown')
  await sleep(600)
  const first = boxes.filter({ hasText: 'Erste Antwort' })
  const start = await first.boundingBox()
  // Typed, then moved: Strg+Z puts the box back and leaves its text alone.
  await first.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' mehr')
  const grip = await first.locator('.note-text-field-move').boundingBox()
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + 90, grip.y + 60, { steps: 6 })
  await page.mouse.up()
  const moved = await first.boundingBox()
  assert.ok(moved.x - start.x > 40, `the box moved (${start.x} -> ${moved.x})`)
  await page.keyboard.press('Control+z')
  await until(async () => Math.abs((await first.boundingBox()).x - start.x) < 2 && Math.abs((await first.boundingBox()).y - start.y) < 2, 'Strg+Z puts the box back', 3000)
    .catch(async (error) => { throw new Error(`${error.message}; boxes: ${JSON.stringify(await texts())}`) })
  assert.deepEqual(await texts(), ['Erste Antwort mehr', 'Zweite Antwort'], 'the text stays')
  // The next step is the typing, as ever.
  await page.keyboard.press('Control+z')
  await until(async () => (await texts())[0] === 'Erste Antwort', 'the step after that is the typed text')
  await page.keyboard.press('Escape')
  await until(() => stored()[0].text === 'Erste Antwort', 'saved')
  const before = stored()
  // Taken off, on disk too, and back.
  await boxes.filter({ hasText: 'Zweite Antwort' }).click()
  await page.locator('.note-text-field-toolbar button[aria-label="Textfeld entfernen"]').click()
  await until(async () => (await texts()).join() === 'Erste Antwort', 'the box is gone')
  await until(() => stored().length === 1, 'also on disk')
  await shot('box-removed')
  await page.keyboard.press('Control+z')
  await until(async () => (await texts()).join() === 'Erste Antwort,Zweite Antwort', 'Strg+Z brings the box back', 3000)
  await until(() => stored().length === 2, 'also on disk')
  assert.deepEqual(stored(), before, 'at its place')
  await shot('box-back')
  // It stays when the note is opened again (the mark of the deleted one does not take it off).
  await openFile(page, 'Tabelle')
  await page.locator('.cm-table-shell').waitFor()
  await openFile(page, 'Heft')
  await until(async () => (await texts()).join() === 'Erste Antwort,Zweite Antwort', 'both boxes after opening again')
}
