// Text typed, box moved, stroke drawn, box taken off: back and forward, every key takes exactly one of them, in the order they
// were made. The keyboard's undo in the text does not reach the pen's strokes and the pen's not the text, as ever.
import assert from 'node:assert/strict'
import fs from 'node:fs'

const names = ['Folge text', 'Folge stift', 'Rand links']
export const seed = ({ at, famd, box }) => { for (const name of names) fs.writeFileSync(at(`${name}.famd`), famd(`# ${name}\n\nText.\n\n${Array.from({ length: 6 }, (_, k) => `Zeile ${k + 1}.`).join('\n\n')}\n`, [box('box-a', 'Eins', 0.3), box('box-b', 'Zwei', 0.5)])) }

export default async ({ page, read, until, sleep, openFile, shot }) => {
  // The probe of the runner also turns the beautifier on, which is an undo step of its own.
  await page.evaluate(() => { window.__beautifyTest = false })
  const penOn = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
  const pen = async (on) => {
    for (let turn = 0; turn < 4 && await penOn() !== on; turn += 1) { await page.keyboard.press('Control+d'); await sleep(1000) }
    assert.equal(await penOn(), on, `the pen is ${on ? 'on' : 'off'}`)
    if (on) { await page.locator('button[aria-label="Schreiben"]').first().click(); await sleep(300) }
  }
  const boxOf = (text) => page.locator('.note-text-field').filter({ hasText: text })
  const draw = async (x, y, dx = 60) => {
    await page.mouse.move(x, y); await page.mouse.down()
    for (let step = 1; step <= 14; step += 1) await page.mouse.move(x + step * dx / 14, y + Math.sin(step / 2) * 8)
    await page.mouse.up(); await sleep(900)
  }
  const drag = async (text) => {
    await boxOf(text).click()
    const grip = await boxOf(text).locator('.note-text-field-move').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down(); await page.mouse.move(grip.x + 120, grip.y + 30, { steps: 6 }); await page.mouse.up()
    await page.keyboard.press('Escape'); await sleep(400)
  }
  const remove = async (text) => {
    await boxOf(text).click()
    await page.locator('.note-text-field-toolbar button[aria-label="Textfeld entfernen"]').click()
    await until(async () => await boxOf(text).count() === 0, 'taken off')
  }
  /** T text typed, M box "Eins" moved, S stroke, R box "Zwei" taken off. */
  const start = {}
  const state = async (name) => {
    await page.keyboard.press('Control+s'); await sleep(900)
    const { markdown, payload } = read(`${name}.famd`)
    const one = payload.textFields.find(({ id }) => id === 'box-a')
    return `${markdown.includes('getippt') ? 'T' : ''}${Math.abs(one.x - start[name]) > 0.03 ? 'M' : ''}${payload.ink?.strokes?.length ? 'S' : ''}${payload.textFields.length < 2 ? 'R' : ''}` || '-'
  }
  const make = async (name) => {
    await openFile(page, name)
    await boxOf('Zwei').waitFor(); await sleep(1200)
    start[name] = read(`${name}.famd`).payload.textFields.find(({ id }) => id === 'box-a').x
    await page.locator('.cm-line', { hasText: 'Text.' }).first().click({ position: { x: 8, y: 8 } })
    await page.keyboard.press('End'); await page.keyboard.type(' getippt'); await sleep(700)
    await drag('Eins')
    await pen(true)
    const sheet = await page.locator('.unified-paper').boundingBox()
    await draw(sheet.x + sheet.width * 0.5, sheet.y + 210)
    await pen(false)
    // The first stroke of a note: its boxes stay in sight.
    assert.deepEqual(await page.locator('.note-text-field').evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity)), ['1', '1'], 'the boxes are shown after the first stroke')
    await remove('Zwei')
    assert.equal(await state(name), 'TMSR', 'all four are there')
  }
  const walk = async (name, keys, want, what) => {
    const got = []
    for (const key of keys) { await page.keyboard.press(key); await sleep(500); got.push(await state(name)) }
    assert.equal(got.join(), want.join(), `${what}: ${got.join()}`)
  }
  const back = Array(4).fill('Control+z')
  const forward = Array(4).fill('Control+Shift+Z')

  // The caret is in the text.
  await make('Folge text')
  await page.locator('.cm-line', { hasText: 'Zeile 3.' }).first().click({ position: { x: 8, y: 8 } })
  await walk('Folge text', back, ['TMS', 'TS', 'S', 'S'], 'text mode, back')
  await walk('Folge text', forward, ['TS', 'TMS', 'TMSR', 'TMSR'], 'text mode, forward')

  // The pen is on.
  await make('Folge stift')
  await pen(true)
  await walk('Folge stift', back, ['TMS', 'TM', 'T', 'T'], 'pen, back')
  await walk('Folge stift', forward, ['TM', 'TMS', 'TMSR', 'TMSR'], 'pen, forward')
  // Something new ends the way forward.
  await walk('Folge stift', back.slice(0, 2), ['TMS', 'TM'], 'pen, back twice')
  const sheet = await page.locator('.unified-paper').boundingBox()
  await draw(sheet.x + sheet.width * 0.4, sheet.y + 190)
  await walk('Folge stift', forward.slice(0, 1), ['TMS'], 'a new stroke: the box is not taken off again')
  await pen(false)

  // The sheet grows at its left edge between taking the box off and Strg+Z: the box is back beside the same words and strokes.
  await openFile(page, 'Rand links')
  await boxOf('Zwei').waitFor(); await sleep(1200)
  const gap = async () => {
    const [two, one] = [await boxOf('Zwei').boundingBox(), await boxOf('Eins').boundingBox()]
    return [two.x - one.x, two.y - one.y].map(Math.round)
  }
  const before = await gap()
  await remove('Zwei')
  await pen(true)
  const edge = await page.locator('.unified-paper').boundingBox()
  await draw(edge.x + 6, 560, 40)
  await draw(edge.x + 4, 620, 30)
  await page.keyboard.press('Control+s'); await sleep(900)
  const origin = read('Rand links.famd').payload.ink.sourceOriginX ?? 0
  assert.ok(origin > 0, `the sheet grew at the left (${origin})`)
  await page.keyboard.press('Control+z'); await sleep(600)
  await page.keyboard.press('Control+z'); await sleep(600)
  await page.keyboard.press('Control+z')
  await until(async () => await boxOf('Zwei').count() === 1, 'the box is back')
  await sleep(800)
  const after = await gap()
  await shot('box-after-grow')
  assert.ok(Math.abs(after[0] - before[0]) <= 1 && Math.abs(after[1] - before[1]) <= 1, `it stands where it stood (${before} -> ${after})`)
  await pen(false)
  await page.evaluate(() => { window.__beautifyTest = true })
}
