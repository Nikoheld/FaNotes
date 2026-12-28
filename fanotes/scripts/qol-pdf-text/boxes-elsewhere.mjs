// A text box taken off or moved here, changed on another device, then Strg+Z: nothing twice, nothing of the other side lost.
// Also after a note switch and after a restart, where nothing wrong may come back.
import assert from 'node:assert/strict'
import fs from 'node:fs'

const names = ['Kiste davor', 'Kiste danach', 'Kiste andere', 'Kiste zug', 'Kiste wechsel', 'Kiste start', 'Kiste vor', 'Kiste still', 'Kiste name']
export const seed = ({ at, famd, box }) => { for (const name of names) fs.writeFileSync(at(`${name}.famd`), famd(`# ${name}\n\nText.\n`, [box('box-a', 'Eins', 0.4), box('box-b', 'Zwei', 0.6)])) }

export default async (tools) => {
  let { page } = tools
  const { arrive, read, rename, serializeFamd, until, sleep, openFile, restart } = tools
  const shown = async () => (await page.locator('.note-text-field').evaluateAll((nodes) => nodes.map((node) => node.innerText.trim()))).sort().join()
  const stored = (name) => (read(`${name}.famd`).payload.textFields ?? []).map(({ text }) => text).sort().join()
  const both = (name, want, what) => until(async () => await shown() === want && stored(name) === want, what, 6000).catch(async (error) => { throw new Error(`${name}: ${error.message}: shown ${await shown()}, stored ${stored(name)}`) })
  const open = async (name) => { await openFile(page, name); await both(name, 'Eins,Zwei', 'opened'); await sleep(700) }
  const remove = async (name, text) => {
    await page.locator('.note-text-field').filter({ hasText: text }).click()
    await page.locator('.note-text-field-toolbar button[aria-label="Textfeld entfernen"]').click()
    await until(() => !stored(name).includes(text), 'taken off on disk')
    await sleep(300)
  }
  /** The other side's file: made from `from`, the note as it knew it. */
  const theirs = (name, from, change, told = true) => arrive(`${name}.famd`, serializeFamd(from.markdown, { ...from.payload, updatedAt: new Date().toISOString(), textFields: change(from.payload.textFields) }, 'v1'), told)
  const typed = (id, text) => (fields) => fields.map((field) => (field.id === id ? { ...field, text, updatedAt: Date.now() } : field))

  // The others typed into the box before they knew it was taken off: it is back with their text, Strg+Z makes no second one.
  await open('Kiste davor')
  let known = read('Kiste davor.famd')
  await remove('Kiste davor', 'Zwei')
  await theirs('Kiste davor', known, typed('box-b', 'Zwei anders'))
  await both('Kiste davor', 'Eins,Zwei anders', 'the typed box is back')
  await page.keyboard.press('Control+z')
  await sleep(1200)
  await both('Kiste davor', 'Eins,Zwei anders', 'no second box')

  // The same from a program that tells nobody: the file is read before the box comes back, their text stays.
  await open('Kiste still')
  known = read('Kiste still.famd')
  await remove('Kiste still', 'Zwei')
  await theirs('Kiste still', known, typed('box-b', 'Zwei anders'), false)
  await page.keyboard.press('Control+z')
  await both('Kiste still', 'Eins,Zwei anders', 'one box, with their text')

  // The same, but their change comes only after Strg+Z: one box, with their text.
  await open('Kiste danach')
  known = read('Kiste danach.famd')
  await remove('Kiste danach', 'Zwei')
  await page.keyboard.press('Control+z')
  await both('Kiste danach', 'Eins,Zwei', 'back')
  await theirs('Kiste danach', known, typed('box-b', 'Zwei anders'))
  assert.equal(new Set(read('Kiste danach.famd').payload.textFields.map(({ id }) => id)).size, 2, 'two boxes, not three')
  await both('Kiste danach', 'Eins,Zwei anders', 'one box with the text of the others')

  // The others changed the other box and the text of the note.
  await open('Kiste andere')
  await remove('Kiste andere', 'Zwei')
  known = read('Kiste andere.famd')
  known.markdown = known.markdown.replace('Text.', 'Text von drüben.')
  await theirs('Kiste andere', known, typed('box-a', 'Eins anders'))
  await both('Kiste andere', 'Eins anders', 'their change came')
  await page.keyboard.press('Control+z')
  await both('Kiste andere', 'Eins anders,Zwei', 'the own box is back, theirs stays')
  assert.ok(read('Kiste andere.famd').markdown.includes('Text von drüben.'), 'and their text')

  // Moved here, then moved by the others: Strg+Z does not take their move back.
  await open('Kiste zug')
  const box = page.locator('.note-text-field').filter({ hasText: 'Zwei' })
  await box.click()
  const grip = await box.locator('.note-text-field-move').boundingBox()
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + 90, grip.y + 60, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('Escape')
  const placed = () => read('Kiste zug.famd').payload.textFields.find(({ id }) => id === 'box-b')
  await until(() => Math.abs(placed().x - 0.3) > 0.03, 'the move is saved')
  await theirs('Kiste zug', read('Kiste zug.famd'), (fields) => fields.map((field) => (field.id === 'box-b' ? { ...field, x: 0.1, updatedAt: Date.now() } : field)))
  await page.keyboard.press('Control+z')
  await sleep(1200)
  assert.ok(Math.abs(placed().x - 0.1) < 0.001, `the place the others chose stays (${placed().x})`)

  // Renamed after a box was taken off: the step belongs to the note, and the box comes back into its file.
  await open('Kiste name')
  await remove('Kiste name', 'Zwei')
  await rename('Kiste name.famd', 'Kiste neu')
  await page.keyboard.press('Control+z')
  await both('Kiste neu', 'Eins,Zwei', 'the box is back in the renamed note')

  // Another note and back, meanwhile changed: no step is left, nothing comes back.
  await open('Kiste wechsel')
  known = read('Kiste wechsel.famd')
  await remove('Kiste wechsel', 'Zwei')
  await open('Kiste vor')
  await theirs('Kiste wechsel', read('Kiste wechsel.famd'), typed('box-a', 'Eins anders'))
  await page.keyboard.press('Control+z')
  await sleep(800)
  assert.equal(stored('Kiste vor'), 'Eins,Zwei', 'the key does nothing in the other note')
  await openFile(page, 'Kiste wechsel')
  await both('Kiste wechsel', 'Eins anders', 'opened again')
  await page.keyboard.press('Control+z')
  await sleep(1200)
  await both('Kiste wechsel', 'Eins anders', 'nothing wrong comes back')

  // Taken off, put back, taken off again; then a restart.
  await open('Kiste start')
  await remove('Kiste start', 'Zwei')
  await page.keyboard.press('Control+z')
  await both('Kiste start', 'Eins,Zwei', 'back')
  await remove('Kiste start', 'Eins')
  page = await restart()
  await openFile(page, 'Kiste start')
  await both('Kiste start', 'Zwei', 'after the restart')
  await sleep(700)
  await page.keyboard.press('Control+z')
  await sleep(1200)
  await both('Kiste start', 'Zwei', 'nothing wrong after the restart')
}
