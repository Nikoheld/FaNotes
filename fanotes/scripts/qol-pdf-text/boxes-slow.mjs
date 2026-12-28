// A text box on its way back while the file of the note does not answer (a network drive): the keys pressed meanwhile belong to the
// note they were pressed in, and the text gets its Strg+Z after a second. The box comes back once the file was read.
import assert from 'node:assert/strict'
import fs from 'node:fs'

const names = ['Lahm eins', 'Lahm zwei', 'Lahm drei', 'Lahm vier']
export const seed = ({ at, famd, box }) => { for (const name of names) fs.writeFileSync(at(`${name}.famd`), famd(`# ${name}\n\nText.\n`, [box('box-a', 'Eins', 0.4), box('box-b', 'Zwei', 0.6)])) }

export default async ({ page, read, until, sleep, openFile, answers }) => {
  const stored = (name) => (read(`${name}.famd`).payload.textFields ?? []).map(({ text }) => text).sort().join()
  const shown = async () => (await page.locator('.note-text-field').evaluateAll((nodes) => nodes.map((node) => node.innerText.trim()))).sort().join()
  const both = (name, want, what) => until(async () => await shown() === want && stored(name) === want, what, 8000).catch(async () => { throw new Error(`${name}: ${what}: shown ${await shown()}, stored ${stored(name)}`) })
  const open = async (name) => { await openFile(page, name); await both(name, 'Eins,Zwei', 'opened'); await sleep(700) }
  const text = () => page.locator('.unified-paper .cm-content').first().innerText()
  const says = async (want, what, time = 2500) => until(async () => (await text()).includes('mehr') === want, what, time)
  const typed = async () => { await page.locator('.unified-paper .cm-line', { hasText: 'Text.' }).first().click(); await page.keyboard.press('End'); await page.keyboard.type(' mehr'); await says(true, 'typed'); await sleep(900) }
  const remove = async (name) => {
    await page.locator('.note-text-field').filter({ hasText: 'Zwei' }).click()
    await page.locator('.note-text-field-toolbar button[aria-label="Textfeld entfernen"]').click()
    await until(() => stored(name) === 'Eins', 'taken off on disk')
    await sleep(300)
  }
  const toasts = () => page.evaluate(() => [...document.querySelectorAll('[class*="toast"]')].filter((node) => !node.querySelector('[class*="toast"]') && node.textContent.includes('kommt noch nicht zurück')).length)
  const editor = async () => { await page.locator('.unified-paper .cm-line', { hasText: 'Text.' }).first().click(); await sleep(200) }
  try {
    // The other note is chosen while the box waits: Strg+Z there is for the text of that note.
    await open('Lahm zwei')
    await typed()
    await open('Lahm eins')
    await remove('Lahm eins')
    answers({ boxes: true, of: 'Lahm eins' })
    await page.keyboard.press('Control+z')
    await openFile(page, 'Lahm zwei')
    await says(true, 'the other note is there')
    await typed()
    await page.keyboard.press('Control+z')
    await until(async () => !(await text()).includes('mehr mehr'), 'Strg+Z in the other note reaches its text at once', 700)
    answers(null)
    await sleep(1500)
    assert.equal(stored('Lahm zwei'), 'Eins,Zwei', 'no box came into the other note')
    assert.equal(stored('Lahm eins'), 'Eins')

    // The drive hangs: the text gets its key after a second, the box comes back when the drive answers again.
    await open('Lahm drei')
    await typed()
    await remove('Lahm drei')
    answers({ boxes: true, of: 'Lahm drei' })
    await editor()
    await page.keyboard.press('Control+z')
    await until(toasts, 'it says that the file cannot be read', 2500)
    await page.keyboard.press('Control+z')
    await says(false, 'Strg+Z reaches the text while the drive hangs', 600)
    await page.keyboard.press('Control+Shift+Z')
    await says(true, 'and the redo', 600)
    assert.equal(await shown(), 'Eins', 'the box is not back yet')
    assert.equal(await toasts(), 1, 'said once')
    answers(null)
    await sleep(4000)
    await editor()
    await page.keyboard.press('Control+z')
    await both('Lahm drei', 'Eins,Zwei', 'the box is back once the file can be read')

    // Pressed twice while it hangs: the second one is for the text, and goes there once. The read fails instead of hanging.
    await open('Lahm vier')
    await typed()
    await remove('Lahm vier')
    answers({ boxes: 'fail', of: 'Lahm vier' })
    await editor()
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await says(false, 'the second key takes the typed word')
    await sleep(500)
    assert.ok((await text()).includes('Text.'), 'and only that')
    assert.equal(await shown(), 'Eins')
  } finally { answers(null) }
}
