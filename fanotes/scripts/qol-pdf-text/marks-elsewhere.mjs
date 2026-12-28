// Strg+Z and Delete of a text mark while another device or window added a mark and a stroke to the same PDF: only the own one goes.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { charBox, dragBetween, findSpan, storedMarks } from '../lib/pdf-mark-drag.mjs'

const names = ['Fremd eins', 'Fremd zwei', 'Fremd drei']
export const seed = ({ at, pdf }) => { for (const name of names) fs.writeFileSync(at(`${name}.pdf`), pdf) }
const stroke = { id: 's-fremd', tool: 'pen', color: '#b91c1c', size: 3, points: [0.2, 0.3, 0.4, 0.5].map((x) => ({ x, y: 0.5, pressure: 0.5, t: 0 })) }
const AT = '2026-11-24T10:00:00.000Z'

export default async ({ page, at, arrive, read, serializeFamd, until, sleep, openFile, waitPdfRendered }) => {
  const word = async (needle, length) => {
    const found = await until(() => findSpan(page, 1, needle).catch(() => null), `"${needle}" on the page`)
    return [await charBox(page, 1, found.index, found.at, found.at + 1), await charBox(page, 1, found.index, found.at + length - 1, found.at + length)]
  }
  const mark = async (needle, length) => { await dragBetween(page, ...await word(needle, length)); await page.keyboard.press('Control+Shift+H') }
  const file = (name) => `${name}.famd`
  const marks = (name) => (fs.existsSync(at(file(name))) ? storedMarks(fs, at(file(name))) : []).map(({ quote }) => quote).sort()
  const saved = (name, want, what) => until(() => marks(name).join() === want.join(), what, 8000).catch((error) => { throw new Error(`${name}: ${error.message}: ${marks(name).join()}`) })
  /** The other side adds the mark "Weg" and a stroke to what it had. */
  const others = async (name) => {
    const { markdown, payload } = read(file(name))
    const [mine] = storedMarks(fs, at(file(name)))
    const theirs = JSON.stringify({ ...mine, id: 'fremd', quote: 'Weg', pre: undefined, post: undefined, nth: 0, color: '#f97316' })
    const body = markdown.replace(/"marks": ?\[/u, (start) => `${start}${theirs},`)
    const ink = payload.ink?.strokes ? { ...payload.ink, strokes: [...payload.ink.strokes, stroke] } : { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [stroke] }
    await arrive(file(name), serializeFamd(body, { ...payload, pdfFrame: payload.pdfFrame ?? 2, ink, updatedAt: new Date().toISOString() }, 'v1'))
  }
  const strokeStays = (name, what) => assert.ok(read(file(name)).payload.ink?.strokes.some(({ color }) => color === stroke.color), `${name}: ${what}: the stroke of the others is there`)
  for (const name of names) {
    await openFile(page, name)
    await waitPdfRendered(page, 1)
    await sleep(800)
    await mark('Energie', 7)
    await saved(name, ['Energie'], 'marked')
    await mark('Kraft', 5)
    await saved(name, ['Energie', 'Kraft'], 'both marked')
    await others(name)
    await saved(name, ['Energie', 'Kraft', 'Weg'], 'the mark of the others came')
    if (name === names[0]) {
      await page.keyboard.press('Control+z')
      await saved(name, ['Energie', 'Weg'], 'Strg+Z takes the own mark')
      await page.keyboard.press('Control+z')
      await saved(name, ['Weg'], 'and the one before it')
      await page.keyboard.press('Control+z')
      await sleep(1200)
      assert.deepEqual(marks(name), ['Weg'], 'never the one of the others')
      await page.keyboard.press('Control+Shift+Z')
      await page.keyboard.press('Control+Shift+Z')
      await saved(name, ['Energie', 'Kraft', 'Weg'], 'both forward again')
    } else if (name === names[1]) {
      const [first] = await word('Energie', 7)
      await page.mouse.click((first.left + first.right) / 2, first.y)
      await page.locator('.pdf-mark-palette__remove').waitFor()
      await page.keyboard.press('Delete')
      await saved(name, ['Kraft', 'Weg'], 'Delete takes the clicked one')
      await page.keyboard.press('Control+z')
      await saved(name, ['Energie', 'Kraft', 'Weg'], 'and Strg+Z brings it back')
    } else {
      // The others took one of the own marks off: Strg+Z passes it over, it never comes back twice.
      const { markdown, payload } = read(file(name))
      const kraft = storedMarks(fs, at(file(name))).find(({ quote }) => quote === 'Kraft')
      const all = storedMarks(fs, at(file(name))).filter(({ id }) => id !== kraft.id)
      const start = markdown.indexOf('{', markdown.indexOf('<!-- fanotes-pdf-marks-v1'))
      const body = `${markdown.slice(0, start)}${JSON.stringify({ marks: all })}${markdown.slice(markdown.indexOf('\n-->', start))}`
      await arrive(file(name), serializeFamd(body, { ...payload, updatedAt: new Date().toISOString() }, 'v1'))
      await saved(name, ['Energie', 'Weg'], 'one is gone')
      await page.keyboard.press('Control+z')
      await saved(name, ['Weg'], 'the next own one is meant')
    }
    await sleep(700)
    strokeStays(name, 'after the steps')
  }
}
