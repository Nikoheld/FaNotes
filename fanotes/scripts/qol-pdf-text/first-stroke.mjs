// The first stroke of a note that had no ink: its text boxes stay in sight, beside the same words.
import assert from 'node:assert/strict'
import fs from 'node:fs'

const name = 'Erster Strich'
export const seed = ({ at, famd, box }) => fs.writeFileSync(at(`${name}.famd`), famd(`# ${name}\n\nText.\n\nZeile 1.\n\nZeile 2.\n`, [{ ...box('box-a', 'Eins', 0.3), x: 0.6 }]))

export default async ({ page, read, until, sleep, openFile, shot }) => {
  await openFile(page, name)
  const box = page.locator('.note-text-field').filter({ hasText: 'Eins' })
  await box.waitFor()
  await sleep(1200)
  const gap = async () => {
    const [field, line] = [await box.boundingBox(), await page.locator('.cm-line', { hasText: 'Text.' }).first().boundingBox()]
    return [field.x - line.x, field.y - line.y].map(Math.round)
  }
  const before = await gap()
  await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))
  await page.locator('button[aria-label="Schreiben"]').first().click()
  await sleep(400)
  await page.mouse.move(700, 480)
  await page.mouse.down()
  for (let step = 1; step < 14; step += 1) await page.mouse.move(700 + step * 5, 480 + Math.sin(step / 2) * 8)
  await page.mouse.up()
  await until(() => read(`${name}.famd`).payload.ink?.strokes?.length > 0, 'the stroke is saved', 8000)
  await sleep(1200)
  await shot('first-stroke')
  assert.equal(await box.evaluate((node) => getComputedStyle(node).opacity), '1', 'the box is shown')
  const after = await gap()
  assert.ok(Math.abs(after[0] - before[0]) <= 2 && Math.abs(after[1] - before[1]) <= 2, `beside the same words (${before} -> ${after})`)
  await page.keyboard.press('Control+d')
  await sleep(500)
}
