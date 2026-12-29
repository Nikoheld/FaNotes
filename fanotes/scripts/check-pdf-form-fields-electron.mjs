// Real Electron check for "Formularfelder" on PDF notes (the detection itself is covered by check-pdf-form-fields.mjs).
// A worksheet fixture is opened as a PDF note: the old default moves to on once; nothing shows when switched off; with it on the fields of the
// page are found, hovering one shows the ghost, a click puts a text box on the printed rule (measured in a
// screenshot: the typed letters stand on the rule), Tab and Enter walk through the fields, a check box is ticked
// and unticked, a comb takes one character per box, the pen never loses a press to a field, the text tool snaps
// to a field, everything is still there after a restart and in the exported PDF, and a 30 page PDF is read in the
// worker without holding up the window. An open table (rules under the rows only): a cell takes text at its height and
// Tab walks the cells row by row.
// Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { captureDownload, connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'

const skip = (why) => { console.log(`pdf-form-fields-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const famd = createRequire(import.meta.url)('../electron/famd.cjs')
const fixtures = path.join(root, 'scripts', 'fixtures', 'pdf-form')
const expected = JSON.parse(fs.readFileSync(path.join(fixtures, 'expected.json'), 'utf8'))
const builders = await import(pathToFileURL(path.join(root, 'scripts', 'lib', 'pdf-form-fixtures.mjs')).href)
const LONG_PAGES = 30
const SCROLL_PAGES = 40

const { ok, failed } = createReporter()
const profile = createProfile('pdf-form-', { experimentalFanoteFormat: false, pdfFormFields: false, theme: 'light' })
const exercises = await builders.buildExercisePdf()
fs.writeFileSync(path.join(profile.vault, 'Rechnen.pdf'), exercises.bytes)
fs.copyFileSync(path.join(fixtures, 'worksheet.pdf'), path.join(profile.vault, 'Blatt.pdf'))
fs.copyFileSync(path.join(fixtures, 'scan.pdf'), path.join(profile.vault, 'Scan.pdf'))
fs.copyFileSync(path.join(fixtures, 'negative.pdf'), path.join(profile.vault, 'Skript.pdf'))
fs.writeFileSync(path.join(profile.vault, 'Lang.pdf'), (await builders.buildLongWorksheetPdf(LONG_PAGES)).bytes)
// The worksheet with a link (to page 3) lying over its first answer line: the link must stay clickable.
fs.writeFileSync(path.join(profile.vault, 'Scroll.pdf'), (await builders.buildLongWorksheetPdf(SCROLL_PAGES)).bytes)
let linkedPages = 0
const linkedLine = expected.worksheet.find((field) => field.page === 1 && field.kind === 'line')
{
  const { PDFDocument, PDFName, PDFNumber } = await import('pdf-lib')
  const doc = await PDFDocument.load(fs.readFileSync(path.join(fixtures, 'worksheet.pdf')))
  linkedPages = doc.getPageCount()
  const first = doc.getPage(0)
  const { width, height } = first.getSize()
  const left = linkedLine.rect.x * width
  const right = (linkedLine.rect.x + linkedLine.rect.w) * width
  const top = height - linkedLine.rect.y * height
  const bottom = height - (linkedLine.rect.y + linkedLine.rect.h) * height
  const link = doc.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [left, bottom, right, top], Border: [0, 0, 0],
    Dest: [doc.getPage(2).ref, PDFName.of('XYZ'), PDFNumber.of(0), PDFNumber.of(height), null],
  })
  first.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(link)]))
  fs.writeFileSync(path.join(profile.vault, 'Verlinkt.pdf'), await doc.save({ useObjectStreams: false }))
}

// An open table: the Vokabeltabelle page of the tables fixture (rules under the rows only, no vertical line).
const VOCAB_PAGE = expected.tables.find((field) => field.case === 'vokabeltabelle').page
{
  const { PDFDocument } = await import('pdf-lib')
  const source = await PDFDocument.load(fs.readFileSync(path.join(fixtures, 'tables.pdf')))
  const doc = await PDFDocument.create()
  const [copied] = await doc.copyPages(source, [VOCAB_PAGE - 1])
  doc.addPage(copied)
  fs.writeFileSync(path.join(profile.vault, 'Vokabeln.pdf'), await doc.save({ useObjectStreams: false }))
}

const toggle = (page) => page.locator('.pdf-note-toolbar button[aria-label="Formularfelder"]')
const fieldsOf = (page, number) => page.evaluate((pageNumber) => {
  const layer = document.querySelector(`[data-pdf-form-layer="${pageNumber}"]`)
  if (!layer) return null
  const sheet = layer.getBoundingClientRect()
  return [...layer.querySelectorAll('.pdf-form-field')].map((node) => {
    const rect = node.getBoundingClientRect()
    return { kind: node.dataset.kind, source: node.dataset.source, left: rect.left, top: rect.top, width: rect.width, height: rect.height, fx: (rect.left - sheet.left) / sheet.width, fy: (rect.top - sheet.top) / sheet.height, fw: rect.width / sheet.width, fh: rect.height / sheet.height }
  })
}, number)
const waitFields = (page, number, timeout = 30_000) => until(async () => { const list = await fieldsOf(page, number); return list && list.length ? list : null }, `fields of page ${number}`, timeout)
const pageRect = (page, number) => page.evaluate((pageNumber) => {
  const rect = document.querySelector(`[data-pdf-page="${pageNumber}"]`).getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}, number)
const ghost = (page) => page.evaluate(() => {
  const node = document.querySelector('.pdf-form-ghost')
  if (!node || getComputedStyle(node).visibility === 'hidden') return null
  const paper = node.closest('.unified-paper')
  const zoom = paper?.offsetWidth ? paper.getBoundingClientRect().width / paper.offsetWidth : 1
  const outline = node.querySelector('.pdf-form-ghost-outline').getBoundingClientRect()
  const text = node.querySelector('.pdf-form-ghost-text')
  const textRect = text?.getBoundingClientRect()
  return {
    outline: { left: outline.left, top: outline.top, width: outline.width, height: outline.height },
    // Font size as painted: the sheet's zoom is a transform over the layout size.
    text: textRect ? { left: textRect.left, top: textRect.top, height: textRect.height, fontSize: Number.parseFloat(getComputedStyle(text).fontSize) * zoom, sample: text.textContent, caret: Boolean(text.querySelector('.pdf-form-ghost-caret')) } : null,
  }
})
const formBoxes = (page) => page.evaluate(() => [...document.querySelectorAll('.note-text-field.is-form textarea')].map((area) => {
  const rect = area.getBoundingClientRect()
  const paper = area.closest('.unified-paper')
  const zoom = paper?.offsetWidth ? paper.getBoundingClientRect().width / paper.offsetWidth : 1
  return { kind: area.dataset.formField, value: area.value, focused: document.activeElement === area, left: rect.left, top: rect.top, width: rect.width, height: rect.height, fontSize: Number.parseFloat(getComputedStyle(area).fontSize) * zoom }
}))
const plainBoxes = (page) => page.evaluate(() => document.querySelectorAll('.note-text-field:not(.is-form)').length)
const centre = (rect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
/** Scrolls the first field of a kind on a page to the middle of the window and returns where it is then. */
const reveal = async (page, number, kind, nth = 0) => {
  await page.evaluate(([pageNumber, wanted, index]) => {
    const nodes = [...document.querySelectorAll(`[data-pdf-form-layer="${pageNumber}"] .pdf-form-field[data-kind="${wanted}"]`)]
    nodes[index]?.scrollIntoView({ block: 'center' })
  }, [number, kind, nth])
  await sleep(600)
  return (await fieldsOf(page, number)).filter((field) => field.kind === kind)[nth]
}
/** Opens another PDF and waits until its own pages and its own detector are there (not the ones of the PDF before). */
const openPdf = async (page, name, pages) => {
  await page.evaluate(() => { if (window.__fanotesPdfForm) window.__fanotesPdfForm.old = true })
  await openFile(page, name)
  await until(() => page.evaluate((count) => document.querySelectorAll('[data-pdf-page]').length === count && Boolean(window.__fanotesPdfForm) && !window.__fanotesPdfForm.old, pages), `${name} open`, 60_000)
  await waitPdfRendered(page, 1)
}
const scrollToPage = async (page, number) => {
  await page.evaluate((pageNumber) => document.querySelector(`[data-pdf-page="${pageNumber}"]`)?.scrollIntoView({ block: 'start' }), number)
  await sleep(700)
}
/**
 * Resolves once the view has stopped moving (page 1 kept its place for 10 frames), e.g. after the smooth scroll of a
 * link jump. An instant scroll issued while a smooth one is still running does not land where it was sent.
 */
const scrollSettled = (page) => page.evaluate(() => new Promise((resolve) => {
  const deadline = performance.now() + 10_000
  let last = null
  let still = 0
  const tick = () => {
    const top = document.querySelector('[data-pdf-page="1"]')?.getBoundingClientRect().top ?? null
    still = top === last ? still + 1 : 0
    last = top
    if (still >= 10 || performance.now() > deadline) resolve(still >= 10)
    else requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}))
/** The page under a screen point, or 0 (toolbar, tab bar, nothing): a press there reaches that page. */
const pageAt = (page, point) => page.evaluate(([x, y]) => Number(document.elementFromPoint(x, y)?.closest('[data-pdf-page]')?.getAttribute('data-pdf-page') ?? 0), [point.x, point.y])

/** Dark pixel rows of a screenshot region: where the printed rule is and where the typed letters end. */
const inkRows = async (page, clip) => {
  let canvas
  try { canvas = await import('@napi-rs/canvas') } catch { return null }
  const shot = await page.screenshot({ clip, type: 'png' })
  const image = await canvas.loadImage(shot)
  const surface = canvas.createCanvas(image.width, image.height)
  const context = surface.getContext('2d')
  context.drawImage(image, 0, 0)
  const { data, width, height } = context.getImageData(0, 0, image.width, image.height)
  const rows = []
  for (let y = 0; y < height; y += 1) {
    let dark = 0
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4
      if (data[at] * 0.299 + data[at + 1] * 0.587 + data[at + 2] * 0.114 < 150) dark += 1
    }
    rows.push(dark / width)
  }
  return { rows, scale: height / clip.height }
}

let app = launch(profile)
let browser = null
let page = null
const companion = () => {
  const file = path.join(profile.vault, 'Blatt.famd')
  return fs.existsSync(file) ? famd.parseFamd(fs.readFileSync(file, 'utf8')).payload : null
}
try {
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
  await openFile(page, 'Rechnen')
  await waitPdfRendered(page, 1)
  const migrated = await toggle(page).getAttribute('aria-pressed') === 'true'
  ok('a profile with the previous default starts with form fields on', migrated)
  if (!migrated) await toggle(page).click()
  await until(() => page.evaluate(() => Boolean(window.__fanotesPdfForm?.page(1))), 'exercise page analysed', 20_000)
  const list = await fieldsOf(page, 1)
  ok('one field per equation', list?.length === 11)
  if (list?.length === 11) {
    const point = centre(list[0])
    const print = await pageRect(page, 1)
    const formula = { x: print.left + print.width * 0.22, y: point.y }
    await page.mouse.move(point.x, point.y)
    await until(() => ghost(page), 'hover beside the equation', 5000)
    await page.mouse.click(point.x, point.y)
    const focusAt = async (index, value = '') => {
      const box = await until(async () => (await formBoxes(page)).find((box) => box.focused && box.value === value), `answer ${index + 1} focused`, 5000)
      const field = (await fieldsOf(page, 1))[index]
      ok(`focus is on equation ${index + 1}`, Math.abs(box.left - field.left) < 2 && Math.abs(centre(box).y - centre(field).y) < field.height / 2, JSON.stringify({ box, field }))
      return box
    }
    await focusAt(0)
    await page.keyboard.type('2 Mg + O2 = 2 MgO')
    await page.keyboard.press('Tab')
    await focusAt(1)
    await page.keyboard.type('H2 + Br2 = 2 HBr')
    await page.keyboard.press('Enter')
    await focusAt(2)
    await page.keyboard.press('Shift+Tab')
    ok('Tab, Enter and Shift+Tab follow the equations', Boolean(await focusAt(1, 'H2 + Br2 = 2 HBr')))
    await page.keyboard.press('Escape')
    await page.mouse.click(formula.x, formula.y)
    ok('a click in the formula stays outside the field', (await formBoxes(page)).length === 2)
    if (process.env.PDF_FORM_SHOTS) {
      for (const [label, theme] of [['Hell', 'light'], ['Dunkel', 'dark'], ['Hell', 'light']]) {
        if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) {
          await page.keyboard.press('Control+,')
          await page.locator('.theme-choice', { hasText: label }).first().click()
          await until(() => page.evaluate((value) => document.documentElement.dataset.theme === value, theme), 'theme changed')
          await page.keyboard.press('Escape')
          await page.locator('.theme-choice').first().waitFor({ state: 'hidden' })
        }
        const next = centre((await waitFields(page, 1))[2])
        await page.mouse.move(next.x, next.y)
        await until(() => ghost(page), 'exercise preview')
        await page.screenshot({ path: path.join(process.env.PDF_FORM_SHOTS, `exercises-${theme}.png`) })
      }
    }
  }

  // ---- switched off: nothing is detected, nothing shows -------------------------------------------------
  await toggle(page).click()
  await openFile(page, 'Blatt')
  await until(() => page.evaluate(() => document.querySelectorAll('[data-pdf-page]').length === 5), 'worksheet open')
  await waitPdfRendered(page, 1)
  const first = expected.worksheet.find((field) => field.page === 1 && field.kind === 'line')
  const sheet = await pageRect(page, 1)
  const firstPoint = { x: sheet.left + (first.rect.x + first.rect.w / 2) * sheet.width, y: sheet.top + (first.rect.y + first.rect.h / 2) * sheet.height }
  await page.mouse.move(firstPoint.x, firstPoint.y)
  await sleep(300)
  ok('off: no field layer, no ghost', await page.evaluate(() => !document.querySelector('.pdf-form-layer, .pdf-form-ghost') && !window.__fanotesPdfForm))
  await page.mouse.click(firstPoint.x, firstPoint.y)
  await sleep(300)
  ok('off: a click on a writing line does nothing', (await formBoxes(page)).length === 0 && await plainBoxes(page) === 0)

  // ---- on: the fields of the page ---------------------------------------------------------------------------
  await page.mouse.move(sheet.left + 5, sheet.top + 5)
  await toggle(page).click()
  ok('the toggle shows as pressed', await toggle(page).getAttribute('aria-pressed') === 'true')
  const pageOne = await waitFields(page, 1)
  const wantOne = expected.worksheet.filter((field) => field.page === 1)
  ok('page 1: every expected field is offered', pageOne.length === wantOne.length && pageOne.every((field) => field.kind === 'line'), `${pageOne.length} of ${wantOne.length}`)
  const matched = wantOne.every((want) => pageOne.some((got) => Math.abs(got.fx - want.rect.x) < 0.01 && Math.abs(got.fw - want.rect.w) < 0.015 && Math.abs(got.fy + got.fh - want.baseline) < 0.006))
  ok('page 1: the hit areas lie on the printed lines', matched)
  ok('no ghost until a field is pointed at', await ghost(page) === null)

  // ---- hover: outline, caret and sample text at the place and size of the typed text -------------------------
  const lineField = pageOne.slice().sort((a, b) => a.top - b.top || a.left - b.left)[0]
  await page.mouse.move(centre(lineField).x, centre(lineField).y)
  const shown = await until(() => ghost(page), 'ghost on hover', 5000)
  ok('hover: the outline is the field', Math.abs(shown.outline.left - lineField.left) < 1.5 && Math.abs(shown.outline.width - lineField.width) < 2 && Math.abs(shown.outline.top - lineField.top) < 1.5)
  ok('hover: caret and faint sample text', Boolean(shown.text?.caret && shown.text.sample === 'Abc'), JSON.stringify(shown.text))
  const pointsPerPixel = 595 / sheet.width
  const ghostPt = shown.text.fontSize * pointsPerPixel
  ok('hover: the sample has a writing size (7 to 16 pt)', ghostPt >= 6.9 && ghostPt <= 16.1, `${ghostPt.toFixed(1)} pt`)
  await page.mouse.move(sheet.left + 5, sheet.top + 5)
  await sleep(250)
  ok('the ghost goes when the pointer leaves the field', await ghost(page) === null)

  // ---- click: a text box on the rule ---------------------------------------------------------------------------
  await page.mouse.move(centre(lineField).x, centre(lineField).y)
  await until(() => ghost(page), 'ghost before the click', 5000)
  await page.mouse.click(centre(lineField).x, centre(lineField).y)
  const placed = await until(async () => { const list = await formBoxes(page); return list.length === 1 && list[0].focused ? list[0] : null }, 'a focused box in the field', 5000)
  ok('click: one fitted box, focused, no ordinary box', placed.kind === 'line' && await plainBoxes(page) === 0)
  ok('click: the box is as wide as the rule and starts on it', Math.abs(placed.left - lineField.left) < 1.5 && Math.abs(placed.width - lineField.width) < 2, `${placed.left.toFixed(1)} vs ${lineField.left.toFixed(1)}`)
  ok('click: the typed size is the size the ghost showed', Math.abs(placed.fontSize - shown.text.fontSize) < 0.3, `${placed.fontSize.toFixed(2)} vs ${shown.text.fontSize.toFixed(2)}`)
  ok('the ghost is gone while typing', await ghost(page) === null)
  await page.keyboard.type('HEH')

  // Tab: the next field in reading order gets a box and the keyboard.
  await page.keyboard.press('Tab')
  const second = await until(async () => { const list = await formBoxes(page); return list.length === 2 && list.find((box) => box.focused && box.value === '') }, 'Tab goes to the next field', 5000)
  const sameRow = pageOne.filter((field) => Math.abs(field.top - lineField.top) < 2).sort((a, b) => a.left - b.left)
  ok('Tab: the box sits in the next field of the row', sameRow.length >= 2 && Math.abs(second.left - sameRow[1].left) < 1.5, `${second.left.toFixed(1)} vs ${sameRow[1]?.left.toFixed(1)}`)
  await page.keyboard.type('Welt')
  // Enter in a one-line field: on to the next field. Shift+Tab: back.
  await page.keyboard.press('Enter')
  await until(async () => { const list = await formBoxes(page); return list.length === 3 && list.some((box) => box.focused && box.value === '') }, 'Enter goes to the next field', 5000)
  await page.keyboard.press('Shift+Tab')
  const backOn = await until(async () => { const list = await formBoxes(page); return list.find((box) => box.focused && box.value === 'Welt') }, 'Shift+Tab goes back', 5000)
  ok('Shift+Tab: back in the box before, and the empty one is gone again', Boolean(backOn) && (await formBoxes(page)).length === 2)
  ok('a text of one line stays one line (Enter did not break it)', (await formBoxes(page)).every((box) => !box.value.includes('\n')))
  await page.keyboard.press('Escape')
  await page.mouse.move(sheet.left + 5, sheet.top + 5)
  await sleep(500)

  // The letters stand on the printed rule: measured in the picture, not from the layout.
  {
    const clip = { x: Math.floor(lineField.left), y: Math.floor(lineField.top - 6), width: Math.ceil(Math.min(lineField.width, 90)), height: Math.ceil(lineField.height + 14) }
    const picture = await inkRows(page, clip)
    if (!picture) console.log('pixel check skipped (no @napi-rs/canvas)')
    else {
      const ruleRow = picture.rows.findIndex((share) => share > 0.6)
      let letters = -1
      for (let row = 0; row < (ruleRow < 0 ? picture.rows.length : ruleRow); row += 1) if (picture.rows[row] > 0.02 && picture.rows[row] <= 0.6) letters = row
      let lettersTop = -1
      for (let row = 0; row <= letters; row += 1) if (picture.rows[row] > 0.02) { lettersTop = row; break }
      const gapPt = (ruleRow - letters - 1) / picture.scale * pointsPerPixel
      const capPt = (letters - lettersTop + 1) / picture.scale * pointsPerPixel
      ok('picture: the printed rule and the typed letters are both there', ruleRow > 0 && letters > 0 && lettersTop >= 0, `rule row ${ruleRow}, letters ${lettersTop}-${letters}`)
      ok('picture: the letters stand just above the rule (0 to 3 pt)', gapPt >= 0 && gapPt <= 3, `${gapPt.toFixed(2)} pt`)
      const sizePt = placed.fontSize * pointsPerPixel
      ok('picture: capital letters are as tall as the fitted size says', capPt > sizePt * 0.58 && capPt < sizePt * 0.9, `caps ${capPt.toFixed(1)} pt at ${sizePt.toFixed(1)} pt`)
    }
  }

  // A click on a field that has its box goes into that box.
  await page.mouse.click(lineField.left + lineField.width - 6, centre(lineField).y - lineField.height * 0.3)
  await sleep(400)
  ok('a field that has a box: the click goes into it, no second box', (await formBoxes(page)).filter((box) => box.kind === 'line').length === 2 && (await formBoxes(page)).some((box) => box.focused && box.value === 'HEH'))
  await page.keyboard.press('Escape')

  // ---- a long answer: smaller first, then wrapped downward; nothing is cut --------------------------------------
  const narrow = pageOne.filter((field) => !sameRow.slice(0, 2).includes(field)).sort((a, b) => a.width - b.width)[0]
  await page.mouse.click(centre(narrow).x, centre(narrow).y)
  const emptyNarrow = await until(async () => (await formBoxes(page)).find((box) => box.focused && box.value === ''), 'box in the narrow field', 5000)
  const longText = 'Das ist eine ziemlich lange Antwort die nicht auf die Linie passt'
  await page.keyboard.type(longText)
  await sleep(300)
  const grown = (await formBoxes(page)).find((box) => box.focused)
  ok('long text: the font gets smaller, but stays readable', grown.fontSize < emptyNarrow.fontSize - 0.1 && grown.fontSize >= emptyNarrow.fontSize * 0.6, `${emptyNarrow.fontSize.toFixed(1)} -> ${grown.fontSize.toFixed(1)} px`)
  ok('long text: the box grows downward and keeps every character', grown.height > emptyNarrow.height * 1.8 && grown.value === longText && Math.abs(grown.width - emptyNarrow.width) < 1, `${emptyNarrow.height.toFixed(1)} -> ${grown.height.toFixed(1)} px`)
  ok('long text: nothing is clipped', await page.evaluate(() => { const area = document.activeElement; return area.scrollHeight <= area.clientHeight + 1 && area.scrollWidth <= area.clientWidth + 1 }))
  await page.keyboard.press('Escape')

  // ---- comb and check boxes (page 4) ------------------------------------------------------------------------------
  await scrollToPage(page, 4)
  const pageFour = await waitFields(page, 4)
  const wantFour = expected.worksheet.filter((field) => field.page === 4)
  ok('page 4: combs, check boxes and the box are found', pageFour.length === wantFour.length && pageFour.filter((field) => field.kind === 'comb').length === 5 && pageFour.filter((field) => field.kind === 'checkbox').length === 7, JSON.stringify(pageFour.map((field) => field.kind)))
  const comb = await reveal(page, 4, 'comb')
  const combCells = wantFour.filter((field) => field.kind === 'comb').sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)[0].cells
  await page.mouse.move(centre(comb).x, centre(comb).y)
  const combGhost = await until(() => ghost(page), 'comb ghost', 5000)
  ok('comb: the ghost shows one sample character per box', combGhost.text.sample === 'Abc'.slice(0, combCells))
  await page.mouse.click(centre(comb).x, centre(comb).y)
  await until(async () => (await formBoxes(page)).some((box) => box.focused && box.kind === 'comb'), 'comb box', 5000)
  await page.keyboard.type('1234567890123456')
  await sleep(200)
  const combBox = (await formBoxes(page)).find((box) => box.kind === 'comb')
  ok('comb: no more characters than boxes', combBox.value === '1234567890123456'.slice(0, combCells), `${combBox.value} / ${combCells}`)
  const spread = await page.evaluate(() => {
    const area = document.querySelector('textarea[data-form-field="comb"]')
    const style = getComputedStyle(area)
    const context = document.createElement('canvas').getContext('2d')
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const advance = context.measureText('0').width
    return { step: advance + Number.parseFloat(style.letterSpacing), first: Number.parseFloat(style.paddingLeft) + advance / 2, width: area.clientWidth }
  })
  ok('comb: one character per box, centred', Math.abs(spread.step - spread.width / combCells) < 0.6 && Math.abs(spread.first - spread.width / combCells / 2) < 0.6, JSON.stringify(spread))
  await page.keyboard.press('Escape')

  const box = await reveal(page, 4, 'checkbox')
  await page.mouse.click(centre(box).x, centre(box).y)
  const ticked = await until(async () => (await formBoxes(page)).find((item) => item.kind === 'check'), 'tick', 5000)
  ok('check box: a click ticks it, centred in the box', ticked.value === '✓' && Math.abs(centre(ticked).x - centre(box).x) < 1.5 && Math.abs(centre(ticked).y - centre(box).y) < 1.5)
  await page.mouse.move(centre(box).x + 80, centre(box).y + 40)
  await page.mouse.click(centre(box).x, centre(box).y)
  await until(async () => !(await formBoxes(page)).some((item) => item.kind === 'check'), 'untick', 5000)
  ok('check box: a second click takes the tick off', true)
  await page.mouse.click(centre(box).x, centre(box).y)
  await until(async () => (await formBoxes(page)).some((item) => item.kind === 'check'), 'tick again', 5000)

  // ---- the text tool snaps to a field; beside a field it places an ordinary box ---------------------------------
  await page.locator('button[aria-label="Textfeld einfügen"]').first().click()
  const tableBox = await reveal(page, 4, 'box')
  await page.mouse.move(centre(tableBox).x - 40, centre(tableBox).y - 5)
  await page.mouse.move(centre(tableBox).x, centre(tableBox).y)
  ok('text tool: fields still show on hover', Boolean(await until(() => ghost(page), 'ghost under the text tool', 5000)))
  await page.mouse.click(centre(tableBox).x, centre(tableBox).y)
  await until(async () => (await formBoxes(page)).some((item) => item.kind === 'box' && item.focused), 'snapped box', 5000)
  ok('text tool: a click in a field gives the fitted box', await plainBoxes(page) === 0)
  await page.keyboard.type('im Feld')
  await page.keyboard.press('Escape')

  // ---- pen: the press belongs to the pen ---------------------------------------------------------------------------
  await scrollToPage(page, 2)
  const pageTwo = await waitFields(page, 2)
  ok('page 2: the lined areas are found', pageTwo.filter((field) => field.kind === 'lines').length === 2)
  const before = (await formBoxes(page)).length
  await page.locator('button[aria-label="Stift"]').first().click()
  await sleep(900)
  const linedNow = await reveal(page, 2, 'lines')
  await page.mouse.move(centre(linedNow).x - 30, centre(linedNow).y - 10)
  await page.mouse.move(centre(linedNow).x, centre(linedNow).y)
  const penGhost = await until(() => ghost(page), 'ghost while the pen tool is on', 5000).catch(() => null)
  ok('pen tool: hovering (nothing pressed) still shows the field', Boolean(penGhost))
  await page.mouse.down()
  await sleep(120)
  const duringPress = await ghost(page)
  for (let step = 1; step <= 8; step += 1) await page.mouse.move(centre(linedNow).x + step * 9, centre(linedNow).y + step * 2)
  const duringStroke = await ghost(page)
  await page.mouse.up()
  await sleep(500)
  ok('pen tool: no ghost while the pointer is down or drawing', duringPress === null && duringStroke === null)
  ok('pen tool: a press on a field places no text box', (await formBoxes(page)).length === before && await plainBoxes(page) === 0)
  await page.mouse.move(sheet.left + 5, sheet.top + 300)
  await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
  await sleep(900)

  // Lined area: typed lines follow the printed lines.
  await waitFields(page, 2)
  const linedBack = await reveal(page, 2, 'lines')
  await page.mouse.click(centre(linedBack).x, linedBack.top + 6)
  await until(async () => (await formBoxes(page)).some((item) => item.kind === 'lines' && item.focused), 'box on the lined area', 8000)
  await page.keyboard.type('Erste Zeile')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Zweite Zeile')
  await sleep(250)
  const para = await page.evaluate(() => {
    const area = document.querySelector('textarea[data-form-field="lines"]')
    const rect = area.getBoundingClientRect()
    return { value: area.value, lineHeight: Number.parseFloat(getComputedStyle(area).lineHeight) * rect.height / area.offsetHeight, height: rect.height }
  })
  const wantLined = expected.worksheet.find((field) => field.page === 2 && field.kind === 'lines')
  const gapPx = wantLined.lineGap * (await pageRect(page, 2)).height
  ok('lined area: Enter starts a new line, one typed line per printed line', para.value === 'Erste Zeile\nZweite Zeile' && Math.abs(para.lineHeight - gapPx) < 0.6 && Math.abs(para.height - 2 * gapPx) < 1.5, `${para.lineHeight.toFixed(2)} px vs ${gapPx.toFixed(2)} px`)
  await page.keyboard.press('Escape')
  await sleep(1800)

  // ---- stored: additive key, old keys still a valid box ---------------------------------------------------------------
  const stored = await until(() => { const payload = companion(); return payload?.textFields?.length >= 6 ? payload.textFields : null }, 'boxes saved to the companion', 20_000)
  ok('saved: every fitted box has its fit and the keys older builds read', stored.every((item) => item.form && Number.isInteger(item.fontSize) && item.fontSize >= 10 && item.width >= 0.12 && item.width <= 0.92 && typeof item.text === 'string'), JSON.stringify(stored.map((item) => item.form?.kind)))
  ok('saved: line, lines, comb, tick and box', ['line', 'lines', 'comb', 'check', 'box'].every((kind) => stored.some((item) => item.form.kind === kind)))

  // ---- export: the text is in the PDF, on the rule -----------------------------------------------------------------------
  {
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
    const dialog = page.locator('.note-export-dialog')
    await dialog.waitFor({ state: 'visible', timeout: 15_000 })
    await dialog.locator('[data-format="pdf"]').click()
    const file = await captureDownload(page, profile, () => dialog.locator('.primary-button').click()).catch((error) => String(error).slice(0, 160))
    const exists = typeof file === 'string' && fs.existsSync(file)
    ok('export: a PDF is written', exists, String(file))
    if (exists) {
      const pdfjs = await import(pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href)
      const document = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise
      const exportedPage = await document.getPage(1)
      const viewport = exportedPage.getViewport({ scale: 1 })
      const items = (await exportedPage.getTextContent()).items
      const item = items.find((entry) => entry.str === 'HEH')
      ok('export: the typed text is real text on its page', Boolean(item), items.map((entry) => entry.str).join('|').slice(0, 200))
      if (item) {
        const [vx, vy] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
        const rule = first.baseline * viewport.height
        const onScreen = (lineField.left - sheet.left) / sheet.width * viewport.width
        ok('export: the text stands on the printed rule (1 to 2.6 pt above its middle)', rule - vy >= 1 && rule - vy <= 2.6, `${(rule - vy).toFixed(2)} pt`)
        ok('export: it starts where it starts on screen', vx - onScreen > 0 && vx - onScreen < 4, `${vx.toFixed(1)} vs ${onScreen.toFixed(1)} pt`)
        const size = Math.hypot(item.transform[0], item.transform[1])
        ok('export: same font size as on screen', Math.abs(size - placed.fontSize * pointsPerPixel) < 0.4, `${size.toFixed(2)} vs ${(placed.fontSize * pointsPerPixel).toFixed(2)} pt`)
      }
      const pageFourText = (await (await document.getPage(4)).getTextContent()).items.map((entry) => entry.str.replace(/\s+/gu, '')).join('|')
      ok('export: the comb characters and the box text are on page 4', pageFourText.includes(combBox.value) && pageFourText.includes('imFeld'), pageFourText.slice(-120))
      await document.loadingTask.destroy()
    }
  }

  // ---- an open table: cells without vertical lines are fields; type, Tab along the row, then on to the next row ----------
  await openPdf(page, 'Vokabeln', 1)
  const vocab = await waitFields(page, 1, 30_000)
  const wantVocab = expected.tables.filter((field) => field.page === VOCAB_PAGE)
  ok('open table: every empty cell is offered', vocab.filter((field) => field.kind === 'cell').length === wantVocab.length, `${vocab.length} of ${wantVocab.length}`)
  const vocabCells = vocab.filter((field) => field.kind === 'cell').sort((a, b) => a.top - b.top || a.left - b.left)
  const [cellOne, cellTwo, cellThree] = vocabCells
  await page.mouse.move(centre(cellOne).x, centre(cellOne).y)
  await until(() => ghost(page), 'ghost over a cell of the open table', 5000)
  await page.mouse.click(centre(cellOne).x, centre(cellOne).y)
  const inCell = await until(async () => { const list = await formBoxes(page); return list.length === 1 && list[0].focused ? list[0] : null }, 'a box in the cell', 5000)
  await page.keyboard.type('la maison')
  const typedCell = (await formBoxes(page)).find((box) => box.value === 'la maison')
  ok('open table: the box fills its cell', Math.abs(inCell.left - cellOne.left) < 4 && inCell.width <= cellOne.width + 1 && inCell.width >= cellOne.width * 0.8, `${inCell.left.toFixed(1)}/${inCell.width.toFixed(1)} vs ${cellOne.left.toFixed(1)}/${cellOne.width.toFixed(1)}`)
  ok('open table: the text fits the cell height', Boolean(typedCell) && typedCell.top >= cellOne.top - 1 && typedCell.top + typedCell.height <= cellOne.top + cellOne.height + 1 && typedCell.fontSize <= cellOne.height * 0.8, `${typedCell?.fontSize.toFixed(1)} px in ${cellOne.height.toFixed(1)} px`)
  await page.keyboard.press('Tab')
  const nextCell = await until(async () => (await formBoxes(page)).find((box) => box.focused && box.value === ''), 'Tab to the next cell', 5000)
  ok('open table: Tab goes to the next cell of the row', Math.abs(nextCell.left - cellTwo.left) < 4 && Math.abs(nextCell.top - inCell.top) < 2, `${nextCell.left.toFixed(1)} vs ${cellTwo.left.toFixed(1)}`)
  await page.keyboard.type('f')
  await page.keyboard.press('Tab')
  const rowTwo = await until(async () => (await formBoxes(page)).find((box) => box.focused && box.value === ''), 'Tab to the next row', 5000)
  ok('open table: after the last cell of a row Tab goes on in the next row', Math.abs(rowTwo.left - cellThree.left) < 4 && rowTwo.top > inCell.top + cellOne.height * 0.6, `${rowTwo.left.toFixed(1)}/${rowTwo.top.toFixed(1)} vs ${cellThree.left.toFixed(1)}/${cellThree.top.toFixed(1)}`)
  await page.keyboard.press('Escape')
  await page.mouse.move(5, 5)
  await sleep(400)

  // ---- a document without writing places offers nothing -------------------------------------------------------------------
  await openPdf(page, 'Skript', 3)
  await until(() => page.evaluate(() => Boolean(window.__fanotesPdfForm?.page(1))), 'page 1 of the script read', 20_000)
  await sleep(400)
  ok('a script page (frames, tables, underlined headings, contents) has no fields', await page.evaluate(() => window.__fanotesPdfForm.page(1).fields.length === 0 && !document.querySelector('.pdf-form-field')))

  // ---- a scanned page: found from the picture ---------------------------------------------------------------------------------
  await openPdf(page, 'Scan', 1)
  const scanned = await waitFields(page, 1, 45_000)
  ok('scan: fields are found from the page picture', scanned.length >= expected.scan.length - 1 && scanned.every((field) => field.source === 'raster'), `${scanned.length} of ${expected.scan.length}`)
  const scanLine = expected.scan.find((field) => field.kind === 'line')
  ok('scan: a writing line lies where it is printed', scanned.some((field) => field.kind === 'line' && Math.abs(field.fx - scanLine.rect.x) < 0.02 && Math.abs(field.fy + field.fh - scanLine.baseline) < 0.008))

  // ---- links and text stay usable under the fields ------------------------------------------------------------------------------
  await openPdf(page, 'Verlinkt', linkedPages)
  const linkedFields = await waitFields(page, 1)
  ok('the fields take no pointer (links and the text layer under them stay reachable)', await page.evaluate(() => [...document.querySelectorAll('.pdf-form-field')].every((node) => {
    const rect = node.getBoundingClientRect()
    const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return !at || !at.closest('.pdf-form-field')
  })))
  const linkSheet = await pageRect(page, 1)
  const linkPoint = { x: linkSheet.left + (linkedLine.rect.x + linkedLine.rect.w / 2) * linkSheet.width, y: linkSheet.top + (linkedLine.rect.y + linkedLine.rect.h / 2) * linkSheet.height }
  await until(() => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('pdf-page-link'), [linkPoint.x, linkPoint.y]), 'the link lies on the field', 10_000)
  await page.mouse.move(linkPoint.x, linkPoint.y)
  await sleep(400)
  ok('a link on a field: no ghost while it is pointed at', await ghost(page) === null)
  const pageThreeTop = await page.evaluate(() => document.querySelector('[data-pdf-page="3"]').getBoundingClientRect().top)
  await page.mouse.click(linkPoint.x, linkPoint.y)
  const pageThreeNow = await until(() => page.evaluate((was) => { const top = document.querySelector('[data-pdf-page="3"]').getBoundingClientRect().top; return Math.abs(top - was) > 200 ? top : null }, pageThreeTop), 'the link goes to page 3', 8000).catch(() => null)
  ok('a link on a field: a click still follows the link', pageThreeNow !== null)
  ok('a link on a field: no box was placed', (await formBoxes(page)).length === 0 && await plainBoxes(page) === 0)
  // A drag that starts on a field is a selection or a pan, never a click on it.
  // The link jump scrolls smoothly. Scrolling back to page 1 while it still ran left the view in between (page 1 at
  // -128 px instead of 97 px): the field lay under the tab bar, the drag below passed without touching the page and
  // the plain click missed it ("a plain click on a field still places a box" failed in 6 of 6 runs on a loaded host).
  await scrollSettled(page)
  await scrollToPage(page, 1)
  await scrollSettled(page)
  const dragSheet = await pageRect(page, 1)
  const dragField = (await fieldsOf(page, 1)).filter((field) => field.kind === 'line' && field.width > 120)[1]
  if (dragField) {
    const from = { x: dragField.left + 8, y: dragField.top + dragField.height / 2 }
    ok('the field to drag over is in view (the presses reach page 1)', await pageAt(page, from) === 1 && await pageAt(page, { x: from.x + 60, y: from.y + 2 }) === 1, `${from.x.toFixed(0)}/${from.y.toFixed(0)}`)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 60, from.y + 2, { steps: 6 })
    await page.mouse.up()
    await sleep(400)
    ok('a drag over a field places no box', (await formBoxes(page)).length === 0 && await plainBoxes(page) === 0, `${dragSheet.width.toFixed(0)} px page`)
    // A plain click on the same field still places one.
    await sleep(900) // not a double click of the press before
    await page.mouse.click(from.x + 30, from.y)
    ok('a plain click on a field still places a box', Boolean(await until(async () => { const list = await formBoxes(page); return list.length === 1 ? list : null }, 'box pageThreeNow a plain click', 5000).catch(() => null)))
    await page.keyboard.press('Escape')
  }
  ok('the page still lists its fields', linkedFields.length > 0)

  // ---- no urgent work for pages that are no longer shown ---------------------------------------------------------------------
  await openPdf(page, 'Scroll', SCROLL_PAGES)
  const stale = await page.evaluate(async (count) => {
    const streak = new Map()
    const worst = new Map()
    const sample = () => {
      const queued = new Set(window.__fanotesPdfForm?.urgent() ?? [])
      for (const number of [...streak.keys()]) if (!queued.has(number)) streak.delete(number)
      for (const number of queued) {
        const shown = document.querySelector(`[data-pdf-page="${number}"]`)?.classList.contains('is-visible')
        if (shown) { streak.delete(number); continue }
        streak.set(number, (streak.get(number) ?? 0) + 1)
        worst.set(number, Math.max(worst.get(number) ?? 0, streak.get(number)))
      }
    }
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    for (let number = 1; number <= count; number += 1) {
      document.querySelector(`[data-pdf-page="${number}"]`)?.scrollIntoView({ block: 'start' })
      for (let step = 0; step < 4; step += 1) { await wait(30); sample() }
    }
    for (let step = 0; step < 60; step += 1) { await wait(40); sample() }
    // Queued for 8 samples (a third of a second) while not shown: left behind by its layer.
    return [...worst.entries()].filter(([, length]) => length >= 8).map(([number]) => number)
  }, SCROLL_PAGES)
  ok('scrolling through a long PDF: no urgent read stays queued for a page that is not shown', stale.length === 0, `pages ${stale.join(', ')}`)

  // ---- 30 pages: read in the worker, the window stays free -----------------------------------------------------------------------
  await page.evaluate(pauseMeter)
  await page.evaluate(() => {
    const record = { longest: 0, count: 0, frames: 0, worstFrame: 0 }
    window.__formPerf = record
    window.__onPause((entry) => { record.count += 1; record.longest = Math.max(record.longest, entry.duration) })
  })
  const startedAt = Date.now()
  await openPdf(page, 'Lang', LONG_PAGES)
  // Once the first page is up, watch the frames while the background pass reads the other pages.
  await page.evaluate(() => {
    const record = window.__formPerf
    let last = performance.now()
    const tick = (now) => {
      if (window.__formPerf !== record || window.__fanotesPdfForm?.stats().done) return
      record.frames += 1
      record.worstFrame = Math.max(record.worstFrame, now - last)
      last = now
      requestAnimationFrame(tick)
    }
    last = performance.now()
    requestAnimationFrame(tick)
  })
  const stats = await until(() => page.evaluate(() => { const value = window.__fanotesPdfForm?.stats(); return value?.done ? value : null }), `all ${LONG_PAGES} pages read`, 120_000, 300)
  const perf = await page.evaluate(() => window.__formPerf)
  const total = await page.evaluate((count) => { let sum = 0; for (let number = 1; number <= count; number += 1) sum += window.__fanotesPdfForm.page(number)?.fields.length ?? 0; return sum }, LONG_PAGES)
  console.log(`30 pages: ${stats.pages} analysed, ${stats.cached} cached, ${total} fields, worker ${stats.workerMs.toFixed(0)} ms, window at most ${stats.mainMaxMs.toFixed(1)} ms per slice, ${((Date.now() - startedAt) / 1000).toFixed(1)} s, worst frame ${perf.worstFrame.toFixed(0)} ms, longest task ${perf.longest.toFixed(0)} ms (${perf.count})`)
  ok('30 pages: every page is read without anyone scrolling to it', stats.pages + stats.cached === LONG_PAGES && total >= LONG_PAGES * 5, `${stats.pages}+${stats.cached} pages, ${total} fields`)
  ok('30 pages: the analysis ran in the worker', stats.workerMs > 0)
  ok('30 pages: the window is never held longer than 50 ms for a page', stats.mainMaxMs < 50, `${stats.mainMaxMs.toFixed(1)} ms`)
  ok('30 pages: frames keep coming while the document is read', perf.frames > 10 && perf.worstFrame < 400, `${perf.frames} frames, worst ${perf.worstFrame.toFixed(0)} ms`)

  // ---- after a restart: still on, boxes back in their fields ---------------------------------------------------------------------
  await quit(app, page)
  await stop(app, browser)
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
  await openFile(page, 'Blatt')
  await waitPdfRendered(page, 1)
  ok('restart: the toggle is remembered', await until(async () => await toggle(page).getAttribute('aria-pressed') === 'true', 'toggle after restart', 15_000))
  const again = await until(async () => { const list = await formBoxes(page); return list.some((item) => item.value === 'HEH') && list.some((item) => item.value === 'Welt') ? list : null }, 'boxes after restart', 20_000)
  const reopened = again.find((item) => item.value === 'HEH')
  const sheetAgain = await pageRect(page, 1)
  ok('restart: the box is where it was, at the size it had', Math.abs((reopened.left - sheetAgain.left) / sheetAgain.width - (placed.left - sheet.left) / sheet.width) < 0.002 && Math.abs((reopened.top - sheetAgain.top) / sheetAgain.height - (placed.top - sheet.top) / sheet.height) < 0.002 && Math.abs(reopened.fontSize / sheetAgain.width - placed.fontSize / sheet.width) < 0.0005)
  ok('restart: the fields of the page are offered again', (await waitFields(page, 1)).length === wantOne.length)

  // ---- command palette: off again, nothing shows; the boxes stay -------------------------------------------------------------------
  await page.keyboard.press('Control+p')
  await sleep(500)
  await page.keyboard.type('Formularfelder')
  await sleep(500)
  const entry = page.getByText('Formularfelder ausschalten').first()
  ok('command palette: the entry is there', (await entry.count()) > 0)
  await entry.click()
  await until(async () => await toggle(page).getAttribute('aria-pressed') === 'false', 'toggle off from the palette', 8000)
  await sleep(300)
  ok('off again: no fields, no ghost, the typed boxes stay', await page.evaluate(() => !document.querySelector('.pdf-form-layer, .pdf-form-ghost')) && (await formBoxes(page)).some((item) => item.value === 'HEH'))
  await quit(app, page)
  await stop(app, browser)
  const saved = JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings
  ok('migration is recorded and the later opt-out is saved', saved.pdfFormFieldsMigrated === true && saved.pdfFormFields === false)
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
  await openFile(page, 'Blatt')
  await waitPdfRendered(page, 1)
  ok('the opt-out survives a restart', await toggle(page).getAttribute('aria-pressed') === 'false')
} catch (error) {
  if (process.env.PDF_FORM_SHOTS && page) await page.screenshot({ path: path.join(process.env.PDF_FORM_SHOTS, 'failure.png') }).catch(() => {})
  ok('the check ran to its end', false, error?.stack ?? String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
const bad = failed()
console.log(bad ? `pdf-form-fields-electron: ${bad} failed` : 'pdf-form-fields-electron: ok')
process.exit(bad ? 1 : 0)
