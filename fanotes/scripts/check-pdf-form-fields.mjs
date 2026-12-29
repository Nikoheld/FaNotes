// "Formularfelder": detection of the places to write in on a PDF page (src/lib/pdfForm), pure logic.
//
// Part 1 reads the fixtures in scripts/fixtures/pdf-form/ with pdf.js the way the app does (operator list, text,
// annotations) and runs the same analysis the worker runs. Every fixture has the fields a person would type into
// (expected.json, written by scripts/make-pdf-form-fixtures.mjs). Asserted: precision and recall per fixture, no
// field at all on the negative pages, the rotated page, the scan (bitmap only), and the committed fixtures still
// matching their generator.
// Part 2 checks the fit of a text box to a field (font size, baseline, comb, check box) and the storage format:
// the additive `form` key survives both sanitizers, the merge and a .famd round trip, and older readers still
// get a valid box with the text.
//
// PDF_FORM_VERBOSE=1 prints every miss and every extra field.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDir = join(root, 'scripts', 'fixtures', 'pdf-form')
const verbose = process.env.PDF_FORM_VERBOSE === '1'
const server = await createServer({ root, appType: 'spa', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, fs: { strict: false } } })
const fail = async (error) => { await server.close(); throw error }

try {
  const analyze = await server.ssrLoadModule('/src/lib/pdfForm/analyze.ts')
  const vector = await server.ssrLoadModule('/src/lib/pdfForm/vector.ts')
  const acro = await server.ssrLoadModule('/src/lib/pdfForm/acro.ts')
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const standardFontDataUrl = `${join(root, 'node_modules/pdfjs-dist/standard_fonts')}/`
  const expected = JSON.parse(readFileSync(join(fixtureDir, 'expected.json'), 'utf8'))
  const ops = vector.pdfFormOpCodes(pdfjs.OPS)

  const open = (bytes) => pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl, verbosity: 0 }).promise
  /** What the app sends to the worker for one page, read with pdf.js in node. */
  const pageInput = async (document, number, turn = 0) => {
    const page = await document.getPage(number)
    const quarter = (((page.rotate + turn) % 360) + 360) % 360
    const viewport = page.getViewport({ scale: 1, rotation: quarter })
    const [operators, text, annotations] = await Promise.all([
      page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE }),
      page.getTextContent(),
      page.getAnnotations({ intent: 'display' }),
    ])
    // As the app does (client.ts): the operator list is loaded, so the fonts are known by their real names.
    const dingbats = vector.pdfFormDingbatFonts(page.commonObjs, text.items.map((item) => item.fontName))
    return {
      page: number,
      quarter,
      width: viewport.width,
      height: viewport.height,
      base: Array.from(viewport.transform),
      operators: { fnArray: operators.fnArray, argsArray: operators.argsArray },
      ops,
      text: text.items.filter((item) => typeof item.str === 'string').map((item) => ({ str: item.str, transform: Array.from(item.transform), width: item.width, height: item.height, fontName: item.fontName, ...(dingbats.has(item.fontName) ? { dingbats: true } : {}) })),
      annotations: acro.slimPdfFormAnnotations(annotations),
    }
  }
  const detect = async (name, turn = 0) => {
    const document = await open(readFileSync(join(fixtureDir, `${name}.pdf`)))
    const fields = []
    const raster = []
    for (let number = 1; number <= document.numPages; number += 1) {
      const result = analyze.analyzePdfFormPage(await pageInput(document, number, turn))
      fields.push(...result.fields)
      if (result.wantsRaster) raster.push(number)
    }
    return { document, fields, raster }
  }

  const overlapShare = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / Math.max(1e-9, Math.max(a1 - a0, b1 - b0))
  const iou = (a, b) => {
    const shared = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
    return shared / (a.w * a.h + b.w * b.h - shared)
  }
  /** Does the found field sit where the expected one is, with the same meaning? `loose` is for the scan. */
  const matches = (want, got, loose = false) => {
    if (want.page !== got.page || want.kind !== got.kind) return false
    const lineSlack = loose ? 0.006 : 0.004
    if (want.kind === 'line') {
      return Math.abs(want.baseline - got.baseline) <= lineSlack && overlapShare(want.rect.x, want.rect.x + want.rect.w, got.view.x, got.view.x + got.view.w) >= (loose ? 0.9 : 0.94)
    }
    if (want.kind === 'lines') {
      return Math.abs(want.baseline - got.baseline) <= lineSlack && want.lineCount === got.lineCount && Math.abs(want.lineGap - got.lineGap) <= 0.0015
        && overlapShare(want.rect.x, want.rect.x + want.rect.w, got.view.x, got.view.x + got.view.w) >= 0.95
    }
    if (want.kind === 'comb' && want.cells !== got.cells) return false
    if (want.kind === 'acro' && (want.acro !== got.acro?.type && !(want.acro === 'checkbox' && got.acro?.type === 'radio'))) return false
    return iou(want.rect, got.view) >= (loose ? 0.6 : 0.8)
  }
  const score = (name, want, got, loose = false) => {
    const usedGot = new Set()
    const missed = []
    for (const field of want) {
      const at = got.findIndex((candidate, index) => !usedGot.has(index) && matches(field, candidate, loose))
      if (at < 0) missed.push(field)
      else usedGot.add(at)
    }
    const extra = got.filter((_field, index) => !usedGot.has(index))
    const precision = got.length ? usedGot.size / got.length : 1
    const recall = want.length ? (want.length - missed.length) / want.length : 1
    console.log(`${name}: ${got.length} found, ${want.length} expected, precision ${(precision * 100).toFixed(1)} %, recall ${(recall * 100).toFixed(1)} %`)
    if (verbose) {
      for (const field of missed) console.log('  missed', JSON.stringify(field))
      for (const field of extra) console.log('  extra ', JSON.stringify(field))
    }
    return { precision, recall, missed, extra }
  }

  // ---- Part 1: detection on the fixtures -----------------------------------------
  const worksheet = await detect('worksheet')
  const worksheetScore = score('worksheet', expected.worksheet, worksheet.fields)
  assert.ok(worksheetScore.precision >= 0.97, `worksheet precision ${worksheetScore.precision}`)
  assert.ok(worksheetScore.recall >= 0.95, `worksheet recall ${worksheetScore.recall}`)
  assert.deepEqual(worksheet.raster, [], 'a vector page never asks for its bitmap')
  for (const [kind, least] of Object.entries({ line: 9, lines: 3, cell: 15, box: 4, comb: 5, checkbox: 8 })) {
    assert.ok(worksheet.fields.filter((field) => field.kind === kind).length >= least, `worksheet: at least ${least} fields of kind ${kind}`)
  }
  assert.ok(worksheet.fields.some((field) => field.source === 'text'), 'underscores and dot leaders come from the text')
  // The page with its own /Rotate 90: found at that turn, upright there, and stored in unrotated page space.
  const turned = worksheet.fields.filter((field) => field.page === 5)
  assert.ok(turned.length >= 5 && turned.every((field) => field.quarter === 90), 'the rotated page is read at its own turn')
  const turnedLine = turned.find((field) => field.kind === 'line')
  assert.ok(turnedLine.view.w > turnedLine.view.h * 4 && turnedLine.rect.h > turnedLine.rect.w * 4, 'a line of the rotated page lies along the page in unrotated space')
  assert.ok(worksheet.fields.every((field) => field.confidence >= 0.5 && field.confidence <= 1))
  // Reading order inside a page: the header blanks come left to right.
  const header = worksheet.fields.filter((field) => field.page === 1).slice(0, 3)
  assert.ok(header[0].view.x < header[1].view.x && header[1].view.x < header[2].view.x, 'fields of one row are ordered left to right')
  // The viewer turned by a quarter: nothing reads upright any more, and nothing may be invented.
  const sideways = await detect('worksheet', 90)
  assert.ok(sideways.fields.filter((field) => field.page === 1 && (field.kind === 'line' || field.kind === 'lines')).length === 0, 'no answer lines on a page that is shown sideways')

  const negative = await detect('negative')
  score('negative', [], negative.fields)
  assert.deepEqual(negative.fields.map((field) => `${field.page}:${field.kind}`), [], 'nothing is found on prose, frames around text, header rules, a filled table, a chart or a contents list')

  const acroform = await detect('acroform')
  const acroScore = score('acroform', expected.acroform, acroform.fields)
  assert.equal(acroScore.precision, 1, 'acroform precision')
  assert.equal(acroScore.recall, 1, 'acroform recall')
  assert.ok(acroform.fields.every((field) => field.source === 'acro'), 'widgets win over the boxes drawn for them')
  const comb = acroform.fields.find((field) => field.acro?.type === 'comb')
  assert.equal(comb.cells, 4)
  assert.equal(comb.acro.name, 'plz')
  assert.ok(!acroform.fields.some((field) => field.acro?.name === 'kundennummer'), 'a read-only widget is not offered')

  // Tables that are not fully enclosed and other fields that are easy to miss (one page per case, see
  // PDF_FORM_TABLE_CASES): precision and recall per case. Before the open-table pass (2026-12) recall was 0 % for
  // rules-only, whitespace, gaps, Wertetabelle and Vokabeltabelle, 20 % dotted, 36 % open-sides, 57 % checkbox,
  // 67 % header-style, 71 % underline, 75 % page-break; precision 0 % whitespace, 33 % decoys, 83 % underline.
  const tables = await detect('tables')
  const caseOfPage = new Map(expected.tables.map((field) => [field.page, field.case]))
  const tableFloors = {
    'rules-only': [1, 1], 'open-sides': [1, 1], 'header-style': [1, 1], dotted: [1, 1], whitespace: [1, 1], gaps: [1, 1],
    'page-break': [1, 1], underline: [1, 1], 'underscore-text': [1, 1], checkbox: [1, 1], 'four-lines': [1, 1], 'thin-rects': [1, 1],
    lueckentext: [1, 1], wertetabelle: [1, 1], vokabeltabelle: [1, 1], 'multiple-choice': [1, 1], decoys: [1, 1],
  }
  for (const [name, [leastPrecision, leastRecall]] of Object.entries(tableFloors)) {
    const caseScore = score(`tables/${name}`, expected.tables.filter((field) => field.case === name), tables.fields.filter((field) => caseOfPage.get(field.page) === name))
    if (process.env.PDF_FORM_REPORT_ONLY === '1') continue
    assert.ok(caseScore.precision >= leastPrecision, `tables/${name}: precision ${caseScore.precision}`)
    assert.ok(caseScore.recall >= leastRecall, `tables/${name}: recall ${caseScore.recall}`)
  }
  // Every cell of an open table reads like the cells of a closed one: in rows, left to right (Tab order).
  {
    const cells = tables.fields.filter((field) => field.page === 1 && field.kind === 'cell')
    const sorted = [...cells].sort((a, b) => a.view.y - b.view.y || a.view.x - b.view.x)
    assert.deepEqual(cells.map((field) => `${field.view.x}:${field.view.y}`), sorted.map((field) => `${field.view.x}:${field.view.y}`), 'open-table cells come row by row')
  }

  // Private-use codes are check boxes only in a dingbat font: U+F071 is a Wingdings box but θ in Symbol (Word's
  // Insert Symbol), U+F06F is ο. The font is told by its real name.
  {
    const item = (str, dingbats) => ({ str, transform: [12, 0, 0, 12, 100, 200], width: 30, height: 12, fontName: 'f1', ...(dingbats ? { dingbats: true } : {}) })
    const page = (items) => analyze.analyzePdfFormPage({ page: 1, quarter: 0, width: 595, height: 842, base: [1, 0, 0, -1, 0, 842], operators: null, ops, text: items, annotations: [] }).fields
    assert.deepEqual(page([item('\uF071 + \uF06F = 1', false)]), [], 'a Symbol-font θ or ο is not a check box')
    assert.deepEqual(page([item('o q r', false)]), [], 'letters are not check boxes')
    assert.deepEqual(page([item('\uF071', true)]).map((field) => field.kind), ['checkbox'], 'a Wingdings box is a check box')
    const fonts = (name) => ({ has: () => true, get: () => ({ name }) })
    assert.deepEqual([...vector.pdfFormDingbatFonts(fonts('ABCDEF+Symbol'), ['f1'])], [], 'Symbol is not a dingbat font')
    for (const name of ['ABCDEF+Wingdings-Regular', 'Wingdings2', 'ZapfDingbats', 'Webdings']) assert.deepEqual([...vector.pdfFormDingbatFonts(fonts(name), ['f1'])], ['f1'], `${name} is a dingbat font`)
    assert.deepEqual([...vector.pdfFormDingbatFonts({ has: () => true, get: () => { throw new Error('not loaded') } }, ['f1'])], [], 'a font that is not loaded counts as text')
  }

  // The scan: one JPEG, no text, no vectors. The bitmap reader has to find the fields.
  const scan = await detect('scan')
  assert.deepEqual(scan.fields, [], 'a scan has no vector fields')
  assert.deepEqual(scan.raster, [1], 'a scan asks for its bitmap')
  let canvasModule = null
  try { canvasModule = await import('@napi-rs/canvas') } catch { canvasModule = null }
  if (canvasModule) {
    const page = await scan.document.getPage(1)
    const natural = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: 1400 / natural.width })
    const canvas = canvasModule.createCanvas(Math.round(viewport.width), Math.round(viewport.height))
    const context = canvas.getContext('2d')
    await page.render({ canvasContext: context, viewport }).promise
    const image = context.getImageData(0, 0, canvas.width, canvas.height)
    const started = performance.now()
    const fields = analyze.analyzePdfFormRaster({ page: 1, quarter: 0, bitmap: { data: image.data, width: canvas.width, height: canvas.height, channels: 4, pageWidth: natural.width, pageHeight: natural.height } })
    const took = performance.now() - started
    const scanScore = score('scan', expected.scan, fields, true)
    assert.ok(scanScore.precision >= 0.85, `scan precision ${scanScore.precision}`)
    assert.ok(scanScore.recall >= 0.85, `scan recall ${scanScore.recall}`)
    assert.ok(fields.every((field) => field.source === 'raster'))
    assert.ok(took < 1500, `the bitmap of one page is read in ${Math.round(took)} ms`)
    // Blank paper and a photo-like page give nothing.
    const blank = new Uint8Array(700 * 990).fill(236)
    assert.deepEqual(analyze.analyzePdfFormRaster({ page: 1, quarter: 0, bitmap: { data: blank, width: 700, height: 990, channels: 1, pageWidth: 595, pageHeight: 842 } }), [])
    let seed = 7
    const noise = new Uint8Array(700 * 990).map(() => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 16) & 255 })
    assert.deepEqual(analyze.analyzePdfFormRaster({ page: 1, quarter: 0, bitmap: { data: noise, width: 700, height: 990, channels: 1, pageWidth: 595, pageHeight: 842 } }), [])
  } else {
    console.log('scan: bitmap part skipped (no @napi-rs/canvas)')
  }

  // The committed fixtures are what the generator writes (expected.json would lie otherwise).
  const builders = await import(pathToFileURL(join(root, 'scripts/lib/pdf-form-fixtures.mjs')).href)
  const round = (value) => (typeof value === 'number' ? Math.round(value * 1e5) / 1e5 : value)
  const tidy = (list) => JSON.parse(JSON.stringify(list, (_key, value) => round(value)))
  for (const [name, build] of [['worksheet', builders.buildWorksheetPdf], ['negative', builders.buildNegativePdf], ['acroform', builders.buildAcroFormPdf], ['tables', builders.buildTablesPdf]]) {
    assert.deepEqual(tidy((await build()).expected), expected[name], `${name}: expected.json is out of date (run scripts/make-pdf-form-fixtures.mjs)`)
  }

  const { defaultSettingsForPlatform } = await server.ssrLoadModule('/src/defaults.ts')
  const { settingsAfterFullReset } = await server.ssrLoadModule('/src/lib/settingsReset.ts')
  const defaults = defaultSettingsForPlatform('linux')
  assert.equal(defaults.pdfFormFields, true)
  assert.equal(settingsAfterFullReset({ ...defaults, pdfFormFields: false }, defaults).pdfFormFields, true)

  const { fitFormField } = await server.ssrLoadModule('/src/lib/pdfForm/fit.ts')
  const exercises = await builders.buildExercisePdf()
  const book = await open(exercises.bytes)
  const answers = []
  for (let page = 1; page <= exercises.pages; page++) {
    answers.push(...analyze.analyzePdfFormPage(await pageInput(book, page)).fields)
  }
  const result = score('exercises', exercises.expected, answers)
  assert.equal(result.recall, 1)
  assert.equal(result.precision, 1)
  assert.ok(exercises.pages - exercises.expected.at(-1).page >= 8)
  for (const [index, field] of answers.entries()) {
    const want = exercises.expected[index]
    assert.ok(matches(want, field), 'keyboard order follows the list, down each column')
    const form = fitFormField(field, { widthPt: 595.28, heightPt: 841.89 })
    assert.ok(Math.abs(form.baseline - want.baseline) < 0.0001, 'typed answer shares the printed baseline')
    assert.ok(Math.abs(form.size * 595.28 / 820 - 12) < 0.1, 'typed answer matches the print size')
    assert.ok(want.below || field.view.x > want.printedEnd, 'no overlap with the question')
    assert.ok(Math.abs(field.view.x - want.rect.x) < 0.01 && Math.abs(field.view.w - want.rect.w) < 0.02)
  }

  // Degenerate input never throws.
  const emptyPage = { page: 1, quarter: 0, width: 595, height: 842, base: [1, 0, 0, -1, 0, 842], operators: null, ops, text: [], annotations: [] }
  assert.deepEqual(analyze.analyzePdfFormPage(emptyPage), { fields: [], wantsRaster: false })
  assert.deepEqual(analyze.analyzePdfFormPage({ ...emptyPage, operators: { fnArray: [ops.constructPath, 9999], argsArray: [[ops.stroke, [null], null], null] } }).fields, [])
  // Squared paper is not a form: thousands of cells are nobody's table.
  {
    const fnArray = []
    const argsArray = []
    const line = (x0, y0, x1, y1) => { fnArray.push(ops.constructPath); argsArray.push([ops.stroke, [new Float32Array([0, x0, y0, 1, x1, y1])], null]) }
    for (let x = 28; x <= 568; x += 14.17) line(x, 28, x, 814)
    for (let y = 28; y <= 814; y += 14.17) line(28, y, 568, y)
    assert.deepEqual(analyze.analyzePdfFormPage({ ...emptyPage, operators: { fnArray, argsArray } }).fields, [], 'squared paper')
  }

  // Rotation: a box placed at one turn of the viewer is found again from the same field at another turn (no
  // duplicate). Boxes keep the fractions of the page they were placed on; they do not turn with the view.
  {
    const fit = await server.ssrLoadModule('/src/lib/pdfForm/fit.ts')
    const sizeAt = (degrees) => (degrees % 180 === 90 ? { widthPt: 842, heightPt: 595 } : { widthPt: 595, heightPt: 842 })
    const near = (a, b) => a.kind === b.kind && Math.abs(a.rect.x - b.rect.x) < 0.01 && Math.abs(a.rect.w - b.rect.w) < 0.012 && Math.abs(a.rect.y + a.rect.h / 2 - b.rect.y - b.rect.h / 2) < 0.01
    // Answer lines are not offered on a page shown sideways (asserted above), so the fields that can be paired
    // are the ones the detector finds at every turn: the real AcroForm widgets, boxes, cells.
    const upright = (await detect('acroform', 0)).fields.filter((field) => field.page === 1)
    let total = 0
    for (const turn of [90, 180, 270]) {
      const turned = (await detect('acroform', turn)).fields.filter((field) => field.page === 1)
      let paired = 0
      for (const field of upright) {
        const twin = turned.find((candidate) => near(candidate, field))
        if (!twin) continue
        paired += 1
        const box = fit.formFieldTextBox(field, sizeAt(field.quarter), `rot-${turn}-${paired}`, 1_700_000_000_000)
        assert.equal(fit.textBoxOfFormField([box], twin, sizeAt(twin.quarter))?.id, box.id, `${field.kind}: the box placed upright is found again at ${turn} degrees`)
        assert.equal(fit.textBoxOfFormField([box], field, sizeAt(field.quarter))?.id, box.id, `${field.kind}: and still at the turn it was placed at`)
      }
      if (verbose) console.log(`rotation ${turn}: ${paired} of ${upright.length} fields paired`)
      total += paired
    }
    assert.ok(total >= 6, `${total} field pairs across the turns`)
    // Boxes placed at a turn are found again from the upright field as well.
    for (const turn of [90, 180, 270]) {
      const turned = (await detect('acroform', turn)).fields.filter((field) => field.page === 1)
      for (const field of turned) {
        const twin = upright.find((candidate) => near(candidate, field))
        if (!twin) continue
        const box = fit.formFieldTextBox(field, sizeAt(field.quarter), `back-${turn}`, 1_700_000_000_000)
        assert.equal(fit.textBoxOfFormField([box], twin, sizeAt(twin.quarter))?.id, box.id, `${field.kind}: a box placed at ${turn} degrees is found again upright`)
      }
    }
    // A box in one field is not taken for another field of the same page.
    const [one, two] = worksheet.fields.filter((field) => field.page === 1 && field.kind === 'line').slice(0, 2)
    const box = fit.formFieldTextBox(one, { widthPt: 595, heightPt: 842 }, 'rot-other', 1_700_000_000_000)
    assert.equal(fit.textBoxOfFormField([box], two, { widthPt: 595, heightPt: 842 }), null, 'a box only fills its own field')
  }

  await import(pathToFileURL(join(root, 'scripts/lib/check-pdf-form-fit.mjs')).href).then((module) => module.checkPdfFormFit({ server, root, worksheet: worksheet.fields, acroform: acroform.fields }))

  await server.close()
  console.log('pdf-form-fields: ok')
} catch (error) {
  await fail(error)
}
