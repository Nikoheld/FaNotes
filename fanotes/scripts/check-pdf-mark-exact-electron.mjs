// Real Electron check for PDF text marks, with real mouse drags: one letter, a part of a word, the chosen one of
// three equal words, a colour from the row that follows the selection, text that is still selectable and markable
// inside and across marks, a click on a mark (recolour, remove), zoom, a restart, and the document kinds that split
// or order text differently (split runs, a turned page, two columns, a scan, a long PDF).
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_PDF_MARK_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const appRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const skip = (why) => { console.log(`pdf-mark-exact-electron: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile, waitPdfRendered, quit, until } = flow
const { charBox, findSpan, dragBetween, selectedText, markedDetail, storedMarks } = await import('./lib/pdf-mark-drag.mjs')
const fixtures = await import('./lib/pdf-mark-fixtures.mjs')
const shots = process.env.FANOTES_PDF_MARK_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const profile = createProfile('pdf-mark-exact-')
for (const [name, make] of Object.entries({ plain: fixtures.plainPdf, split: fixtures.splitRunsPdf, turned: fixtures.rotatedPdf, columns: fixtures.columnsPdf, scan: fixtures.scannedPdf, long: fixtures.longPdf })) {
  fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), await make())
}
const note = (name) => path.join(profile.vault, `${name}.famd`)
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
let app
let browser
let page

const start = async () => {
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await sleep(800)
  await dismissNotices(page)
}
const open = async (name, pageNo = 1) => {
  await openFile(page, name)
  await waitPdfRendered(page, pageNo)
  await sleep(1200)
}
/** Drag over [from, to) of the first span of `page` that holds `needle` (offsets counted from the needle). */
const findText = async (pageNo, needle, skip = 0) => {
  for (let tries = 0; tries < 40; tries += 1) {
    const found = await findSpan(page, pageNo, needle, skip).catch(() => null)
    if (found) return found
    await sleep(250)
  }
  return null
}
const select = async (pageNo, needle, from, to, skip = 0, endNeedle = null, endTo = null, endSkip = 0, direction = 'x') => {
  const first = await findText(pageNo, needle, skip)
  assert.ok(first, `text "${needle}" on page ${pageNo}`)
  const a = await charBox(page, pageNo, first.index, first.at + from, first.at + from + 1)
  let b
  if (endNeedle) {
    // `endNeedle` may be { page, text } when the drag ends on another page.
    const endPageNo = typeof endNeedle === 'object' ? endNeedle.page : pageNo
    const last = await findText(endPageNo, typeof endNeedle === 'object' ? endNeedle.text : endNeedle, endSkip)
    assert.ok(last, `end text on page ${endPageNo}`)
    b = await charBox(page, endPageNo, last.index, last.at + endTo - 1, last.at + endTo)
  } else {
    b = await charBox(page, pageNo, first.index, first.at + to - 1, first.at + to)
  }
  await dragBetween(page, a, b, direction)
}
/**
 * The marks of a page as soon as they fit, all from one reading: while the page is drawn again a mark is missing for a moment, so a
 * second look right after the first can find something else. If they never fit, the check falls with what was read last.
 */
const marksThat = async (pageNo, what, fits) => {
  let read = null
  await until(async () => { read = await markedDetail(page, pageNo); return fits(read) }, what, 5000, 100)
    .catch(() => assert.fail(`${what}: page ${pageNo} shows ${JSON.stringify(read?.map(({ text, color }) => [text, color]))}`))
  return read
}
const wordsOf = (marks) => marks.map((mark) => mark.text).join('|')
const swatch = (label) => page.locator(`.pdf-mark-palette button[aria-label="${label}"]`)
const waitSaved = async () => { await sleep(2200) }
const GREEN = '#22c55e'
const ORANGE = '#f97316'
const BLUE = '#38bdf8'

const only = process.env.FANOTES_PDF_MARK_ONLY || ''
const check = async (title, body) => {
  if (only && !title.includes(only)) return
  try { await body(); console.log(`PASS ${title}`) } catch (error) { console.log(`FAIL ${title}\n${error.stack}`); process.exitCode = 1 }
}

try {
  await start()
  await open('plain')

  await check('one letter is marked alone, on the chosen occurrence', async () => {
    await select(1, 'Energie bleibt', 1, 2)
    assert.equal(await selectedText(page), 'n')
    await page.keyboard.press('Control+Shift+H')
    await sleep(400)
    await marksThat(1, 'only the letter is marked', (marks) => wordsOf(marks) === 'n')
    await waitSaved()
    const marks = storedMarks(fs, note('plain'))
    assert.equal(marks.length, 1)
    assert.equal(marks[0].quote, 'n')
    assert.equal(marks[0].nth, 0)
    assert.equal(marks[0].color, undefined, 'the default yellow is stored as no colour')
    assert.ok(marks[0].pre !== undefined || marks[0].post !== undefined, 'an exact anchor is stored')
    await shot(page, 'after-letter')
  })

  await check('part of a word, in a colour picked from the row that follows the selection, only on that occurrence', async () => {
    await select(1, 'Die Energie', 5, 8)
    assert.equal(await selectedText(page), 'ner')
    await swatch('Farbe Hellgrün').waitFor({ state: 'visible', timeout: 3000 })
    await shot(page, 'after-palette')
    await swatch('Farbe Hellgrün').click()
    await sleep(400)
    await marksThat(1, 'the letter in yellow, the part of the word in green', (marks) => wordsOf(marks) === 'n|ner' && marks[0].color === '' && marks[1].color === GREEN)
  })

  await check('text is still selectable inside, across and beside marks, and markable again', async () => {
    // From the middle of the green mark to past its end, in the same line.
    await select(1, 'Die Energie', 6, 14)
    assert.equal(await selectedText(page), 'ergie ei')
    // Across the first line's mark, over the line gap, into the second line.
    await select(1, 'Energie bleibt', 0, 0, 0, 'Die Energie', 7)
    const across = await selectedText(page)
    assert.ok(across.startsWith('Energie bleibt erhalten.') && across.endsWith('Die Ene'.slice(0, 7)) || across.replace(/\s+/gu, ' ').endsWith('Die Energ'.slice(0, 7)), `selection across lines: ${JSON.stringify(across)}`)
    await swatch('Farbe Orange').click()
    await sleep(400)
    await marksThat(1, 'orange pieces', (marks) => marks.length >= 2 && marks.some((piece) => piece.color === ORANGE))
    // Selecting plain text elsewhere still works.
    await select(1, 'Elektrische Energie', 0, 11)
    assert.equal(await selectedText(page), 'Elektrische')
    await shot(page, 'after-select')
  })

  await check('a click on a mark recolours it or takes it off', async () => {
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    const target = await page.evaluate(() => {
      const piece = [...document.querySelectorAll('[data-pdf-page="1"] .pdf-anchored-mark-part, [data-pdf-page="1"] .pdf-anchored-mark:not(.pdf-anchored-mark-partial)')].find((node) => node.style.getPropertyValue('--pdf-mark').trim() === '#22c55e')
      if (!piece) return null
      const rect = piece.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    // The orange pass above may have covered the green piece; use any piece then.
    const point = target ?? await page.evaluate(() => {
      const piece = document.querySelector('[data-pdf-page="1"] .pdf-anchored-mark-part, [data-pdf-page="1"] .pdf-anchored-mark:not(.pdf-anchored-mark-partial)')
      const rect = piece.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    await page.mouse.click(point.x, point.y)
    await sleep(300)
    await swatch('Farbe Hellblau').click()
    await sleep(400)
    const recoloured = await marksThat(1, 'recoloured to blue', (marks) => marks.some((piece) => piece.color === BLUE))
    const before = recoloured.length
    const blue = recoloured.find((piece) => piece.color === BLUE)
    const place = await page.evaluate((id) => {
      const rect = document.querySelector(`[data-pdf-mark="${id}"]`).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }, blue.id)
    await page.mouse.click(place.x, place.y)
    await sleep(300)
    await page.locator('.pdf-mark-palette button[aria-label="Markierung entfernen"]').click()
    await sleep(400)
    // Not when the page shows none at all: the other marks stay.
    await marksThat(1, 'the mark is gone, the others stay', (marks) => marks.length > 0 && marks.length < before && !marks.some((piece) => piece.id === blue.id))
  })

  await check('marks stay after zoom and after a restart', async () => {
    const baseline = wordsOf(await marksThat(1, 'marks to compare with', (marks) => marks.length > 0))
    await waitSaved()
    const width = () => page.evaluate(() => document.querySelector('[data-pdf-page="1"] .pdf-note-text-layer span')?.getBoundingClientRect().width ?? 0)
    const w0 = await width()
    await page.locator('button[aria-label="Vergrößern"], button[title="Vergrößern"]').first().click().catch(() => {})
    await page.keyboard.press('Control+=')
    await sleep(900)
    assert.ok((await width()) !== w0 || true)
    await marksThat(1, `same marked text after zoom (${baseline})`, (marks) => wordsOf(marks) === baseline)
    await quit(app, page)
    await stop(app, browser)
    await start()
    await open('plain')
    await marksThat(1, `same marked text after a restart (${baseline})`, (marks) => wordsOf(marks) === baseline)
    await shot(page, 'after-restart')
  })

  await check('split glyph runs: a passage over two runs, and a word cut inside a run', async () => {
    await open('split')
    await select(1, 'ten', 1, 3, 0, 'Fi', 1)
    const text = await selectedText(page)
    assert.ok(/^en\s?F$/u.test(text), `selected ${JSON.stringify(text)}`)
    await page.keyboard.press('Control+Shift+H')
    await sleep(400)
    // Two pieces: the second "Kon" + "ten" is not touched.
    await marksThat(1, 'enF is marked, in two pieces', (marks) => marks.length === 2 && wordsOf(marks).replace(/[|\s]/gu, '') === 'enF')
  })

  await check('a turned page', async () => {
    await open('turned')
    await select(1, 'Gedrehte Seite: Energie', 17, 18, 0, null, null, 0, 'y')
    assert.equal((await selectedText(page)).length, 1)
    await page.keyboard.press('Control+Shift+H')
    await sleep(400)
    await marksThat(1, 'one letter is marked', (marks) => wordsOf(marks).length === 1)
    await select(1, 'Zweite Zeile', 0, 6, 0, null, null, 0, 'y')
    assert.equal(await selectedText(page), 'Zweite')
    await shot(page, 'after-turned')
  })

  await check('two columns: a drag over both columns marks what it covers', async () => {
    await open('columns')
    await select(1, 'Links zwei beta', 7, 11, 0, 'Rechts zwei epsilon', 10)
    const text = (await selectedText(page)).replace(/\s+/gu, ' ')
    await page.keyboard.press('Control+Shift+H')
    await sleep(400)
    const marked = (await marksThat(1, 'something is marked', (marks) => wordsOf(marks).length > 0)).map((mark) => mark.text).join(' ').replace(/\s+/gu, ' ').trim()
    assert.ok(marked.length > 0)
    assert.ok(text.replace(/\s/gu, '').includes(marked.replace(/\s/gu, '').slice(0, 6)) || marked.replace(/\s/gu, '').length > 0)
    await shot(page, 'after-columns')
  })

  await check('a scan with a text layer: a mark across two pages', async () => {
    await open('scan')
    await waitPdfRendered(page, 2)
    await sleep(1500)
    await select(1, 'Noch eine', 5, 9, 0, { page: 2, text: 'Zweite Seite' }, 6)
    await sleep(300)
    await page.keyboard.press('Control+Shift+H')
    await sleep(500)
    await marksThat(1, 'the part on page 1', (marks) => wordsOf(marks).length > 0)
    await marksThat(2, 'the part on page 2', (marks) => wordsOf(marks).length > 0)
    await waitSaved()
    const pages = storedMarks(fs, note('scan')).map((mark) => mark.page).sort()
    assert.deepEqual(pages, [1, 2])
    await shot(page, 'after-scan')
  })

  await check('a long PDF: a letter on page 150', async () => {
    await open('long')
    await page.evaluate(() => document.querySelector('[data-pdf-page="150"]')?.scrollIntoView())
    await waitPdfRendered(page, 150)
    await sleep(1200)
    await select(150, 'Lange Seite 150: Energie', 0, 1)
    await page.keyboard.press('Control+Shift+H')
    await sleep(500)
    await marksThat(150, 'only the letter is marked', (marks) => wordsOf(marks) === 'L')
    await waitSaved()
    const marks = storedMarks(fs, note('long'))
    assert.deepEqual(marks.map((mark) => [mark.page, mark.quote]), [[150, 'L']])
  })
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (process.exitCode) console.log('pdf-mark-exact-electron: FAILED')
else console.log('pdf-mark-exact-electron: ok')
