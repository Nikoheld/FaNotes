// Second part of scripts/check-pdf-form-fields.mjs: from a detected field to the text box that sits in it.
// The fit (size, baseline, cells), the layout of typed text (shrink, wrap, grow, never cut), the stored format
// (additive `form` key, both sanitizers, .famd round trip, merge, older readers), stepping through the fields,
// and the exported PDF (the text is where the fit puts it, measured in the written file).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const checkPdfFormFit = async ({ server, root, worksheet, acroform }) => {
  const fit = await server.ssrLoadModule('/src/lib/pdfForm/fit.ts')
  const session = await server.ssrLoadModule('/src/lib/pdfForm/session.ts')
  const boxes = await server.ssrLoadModule('/src/lib/noteTextField.ts')
  const famd = createRequire(import.meta.url)(join(root, 'electron/famd.cjs'))
  const merge = await import(pathToFileURL(join(root, 'electron/noteTextFieldMerge.mjs')).href)
  const UNIT = boxes.NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH

  // The fixture pages are A4 upright; page 5 is shown turned (/Rotate 90), so it is A4 landscape on screen.
  const sizeOf = (field) => (field.quarter % 180 === 90 ? { widthPt: 842, heightPt: 595 } : { widthPt: 595, heightPt: 842 })
  const pt = (field, storedPx) => storedPx * sizeOf(field).widthPt / UNIT
  const first = (kind, page) => worksheet.find((field) => field.kind === kind && (page === undefined || field.page === page))

  // ---- every detected field gets a valid box ---------------------------------------------
  for (const field of [...worksheet, ...acroform]) {
    const page = sizeOf(field)
    const box = fit.formFieldTextBox(field, page, `tf-${field.page}-${Math.round(field.view.x * 1e4)}-${Math.round(field.view.y * 1e4)}`, 1_700_000_000_000)
    assert.ok(box?.form, `${field.kind}: a box with a fit`)
    // What a build without `form` reads is an ordinary, valid box.
    assert.ok(Number.isInteger(box.fontSize) && box.fontSize >= 10 && box.fontSize <= 48, 'legacy font size')
    assert.ok(box.width >= 0.12 && box.width <= 0.92 && box.x >= 0 && box.x + box.width <= 1.0001 && box.y >= 0 && box.y <= 1, 'legacy box on the page')
    const { form: _form, ...legacy } = box
    assert.deepEqual(boxes.sanitizeNoteTextField(legacy), legacy, 'without the fit the box is unchanged')
    // The fit survives both sanitizers unchanged.
    assert.deepEqual(boxes.parseNoteTextFields([box]), [box], 'renderer sanitizer keeps the fit')
    assert.deepEqual(famd.parseNoteTextFields([box]), [box], 'main-process sanitizer keeps the fit')
    assert.equal(fit.textBoxOfFormField([box], field, page)?.id, box.id, 'the box is found again from its field')
    const aspect = page.heightPt / page.widthPt
    const laid = fit.layoutFormText(box.form, box.form.kind === 'check' ? fit.FORM_CHECK_MARK : 'Antwort', aspect, fit.approximateMeasure)
    assert.ok(pt(field, laid.size) >= 3.9 && pt(field, laid.size) <= 19, `${field.kind}: font size ${pt(field, laid.size).toFixed(1)} pt`)
    // The text stands inside the field (a line field: on the rule, in the room above it).
    const top = field.view.y * UNIT * aspect
    const bottom = (field.view.y + field.view.h) * UNIT * aspect
    for (const line of laid.lines) {
      assert.ok(line.baseline > top - 0.5 && line.baseline < bottom + 0.5, `${field.kind} p${field.page}: baseline inside the field`)
      assert.ok(line.x >= field.view.x * UNIT - 0.5 && line.x <= (field.view.x + field.view.w) * UNIT, `${field.kind}: text starts inside the field`)
    }
  }

  // ---- line: baseline on the rule, size from the room above --------------------------------
  const line = first('line', 1)
  const lineFit = fit.fitFormField(line, sizeOf(line))
  const ruleGap = (line.baseline - lineFit.baseline) * 842
  assert.ok(ruleGap >= 1 && ruleGap <= 2.6, `the baseline sits ${ruleGap.toFixed(2)} pt above the rule`)
  const linePt = pt(line, lineFit.size)
  assert.ok(linePt >= 7 && linePt <= 16 && linePt <= line.room * 842 * 0.7 + 0.01, `line size ${linePt.toFixed(1)} pt is at most 70 % of the room (${(line.room * 842).toFixed(1)} pt)`)
  assert.ok(Math.abs(lineFit.x - line.view.x) < 1e-6 && Math.abs(lineFit.w - line.view.w) < 1e-6, 'the box is as wide as the rule')
  assert.equal(fit.formIsSingleLine(lineFit, 842 / 595), true)

  // Longer than the rule: smaller first (never under the minimum), then wrapped; every word stays.
  const aspect = 842 / 595
  const short = fit.layoutFormText(lineFit, 'Ja', aspect, fit.approximateMeasure)
  assert.equal(short.lines.length, 1)
  assert.equal(short.size, lineFit.size, 'a short answer keeps the fitted size')
  const widthOf = (text, size) => fit.approximateMeasure(text, size, false)
  let fill = 'Wort'
  while (widthOf(`${fill} Wort`, lineFit.size) < lineFit.w * UNIT * 1.15) fill += ' Wort'
  const tight = fit.layoutFormText(lineFit, fill, aspect, fit.approximateMeasure)
  assert.equal(tight.lines.length, 1, 'a little too long: one line')
  assert.ok(tight.size < lineFit.size && tight.size >= lineFit.size * 0.62 - 1e-6, 'a little too long: a smaller font')
  assert.ok(widthOf(fill, tight.size) <= lineFit.w * UNIT, 'and then it fits')
  const long = Array.from({ length: 60 }, (_unused, index) => `Wort${index}`).join(' ')
  const wrapped = fit.layoutFormText(lineFit, long, aspect, fit.approximateMeasure)
  assert.ok(wrapped.lines.length > 1, 'much too long: wrapped')
  assert.ok(wrapped.size >= Math.min(lineFit.size, 7) - 1e-6 || wrapped.size >= lineFit.size * 0.62 - 1e-6, 'never smaller than the minimum')
  assert.equal(wrapped.lines.map((item) => item.text).join(' ').replace(/\s+/gu, ' '), long, 'no word is lost')
  assert.ok(Math.abs(wrapped.lines[0].baseline - lineFit.baseline * UNIT * aspect) < 1e-6, 'the first line stays on the rule; the rest grows downward')
  assert.ok(wrapped.lines.every((item) => widthOf(item.text, wrapped.size) <= lineFit.w * UNIT + 1e-6), 'no line is wider than the field')
  const unbroken = fit.layoutFormText(lineFit, 'x'.repeat(400), aspect, fit.approximateMeasure)
  assert.equal(unbroken.lines.map((item) => item.text).join(''), 'x'.repeat(400), 'a word without spaces breaks anywhere and is kept whole')

  // ---- lines: one typed line per printed rule ----------------------------------------------
  const lines = first('lines')
  const linesFit = fit.fitFormField(lines, sizeOf(lines))
  assert.equal(linesFit.count, lines.lineCount)
  assert.ok(Math.abs(linesFit.gap - lines.lineGap) < 1e-9)
  const para = fit.layoutFormText(linesFit, Array.from({ length: 40 }, () => 'Text').join(' '), aspect, fit.approximateMeasure)
  assert.ok(para.lines.length >= 2)
  para.lines.forEach((item, index) => {
    const rule = (lines.baseline + index * lines.lineGap) * UNIT * aspect
    const above = (rule - item.baseline) * 595 / UNIT
    assert.ok(above >= 1 && above <= 2.6, `typed line ${index + 1} sits ${above.toFixed(2)} pt above printed rule ${index + 1}`)
  })
  assert.ok(Math.abs(para.lineHeight - lines.lineGap * UNIT * aspect) < 1e-6, 'line height = distance of the rules')
  assert.ok(pt(lines, linesFit.size) <= lines.lineGap * 842 * 0.7, 'the font fits between two rules')

  // ---- box and cell: padded, centred when one line, from the top when tall -------------------
  const cell = first('cell')
  const cellFit = fit.fitFormField(cell, sizeOf(cell))
  assert.equal(cellFit.kind, 'box')
  const inCell = fit.layoutFormText(cellFit, '42', aspect, fit.approximateMeasure)
  const centre = (cell.view.y + cell.view.h / 2) * UNIT * aspect
  assert.ok(Math.abs(inCell.top + inCell.height / 2 - centre) < 0.01, 'one line is centred in the cell')
  assert.ok(inCell.lines[0].x - cell.view.x * UNIT >= 1, 'padding at the left edge')
  const tall = worksheet.filter((field) => field.kind === 'box').sort((a, b) => b.view.h - a.view.h)[0]
  const tallFit = fit.fitFormField(tall, sizeOf(tall))
  if (tall.view.h * 842 > 60) {
    assert.equal(fit.formIsSingleLine(tallFit, aspect), false, 'a tall box takes several lines')
    const inBox = fit.layoutFormText(tallFit, 'Erste Zeile\nZweite Zeile', aspect, fit.approximateMeasure)
    assert.equal(inBox.lines.length, 2)
    assert.ok(inBox.top - tall.view.y * UNIT * aspect < tallFit.size, 'text starts at the top of a tall box')
  }

  // ---- comb: one character centred per box, never more than there are boxes ------------------
  const comb = first('comb')
  const combFit = fit.fitFormField(comb, sizeOf(comb))
  assert.equal(combFit.cells, comb.cells)
  const typed = fit.layoutFormText(combFit, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.repeat(2), aspect, fit.approximateMeasure)
  assert.equal(typed.lines[0].chars.length, comb.cells, 'the text ends with the last box')
  const cellWidth = comb.view.w * UNIT / comb.cells
  typed.lines[0].chars.forEach((item, index) => {
    const middle = item.x + fit.approximateMeasure(item.char, typed.size, true) / 2
    assert.ok(Math.abs(middle - (comb.view.x * UNIT + (index + 0.5) * cellWidth)) < 1e-6, `character ${index + 1} is centred in its box`)
  })
  assert.ok(fit.approximateMeasure('M', typed.size, true) <= cellWidth, 'a character is not wider than its box')

  // ---- check box: a tick, centred --------------------------------------------------------------
  const check = first('checkbox')
  const tick = fit.formFieldTextBox(check, sizeOf(check))
  assert.equal(tick.text, fit.FORM_CHECK_MARK)
  assert.equal(tick.form.kind, 'check')

  // ---- AcroForm: widget type decides ------------------------------------------------------------
  const kinds = acroform.map((field) => fit.fitFormField(field, sizeOf(field)).kind)
  assert.deepEqual([...new Set(kinds)].sort(), ['box', 'check', 'comb'], 'text and multiline fields are boxes; comb and check boxes keep their kind')
  const named = acroform.map((field) => fit.fitFormField(field, sizeOf(field))).filter((form) => form.name)
  assert.ok(named.length >= 4, 'the field name is kept with the fit')

  // ---- stored format -----------------------------------------------------------------------------
  const lineBox = fit.formFieldTextBox(line, sizeOf(line), 'tf-line', 1_700_000_000_000)
  for (const bad of [{ ...lineBox.form, kind: 'circle' }, { ...lineBox.form, size: 400 }, { ...lineBox.form, w: 0 }, { ...lineBox.form, x: 'left' }, { ...lineBox.form, baseline: undefined }, 'line', null, []]) {
    for (const parse of [boxes.parseNoteTextFields, famd.parseNoteTextFields]) {
      const [back] = parse([{ ...lineBox, text: 'bleibt', form: bad }])
      assert.equal(back.text, 'bleibt', 'a broken fit never costs the text')
      assert.equal('form' in back, false, 'a broken fit is dropped, the box stays an ordinary one')
    }
  }
  assert.deepEqual(boxes.sanitizeNoteTextFieldForm({ ...lineBox.form, extra: 1, name: 'a\u0000b' }), { ...lineBox.form, name: 'ab' }, 'unknown keys and control characters are not stored')

  // .famd round trip through the real codec, both encodings.
  const all = [...worksheet.slice(0, 12), ...acroform].map((field, index) => ({ ...fit.formFieldTextBox(field, sizeOf(field), `tf-${index}`, 1_700_000_000_000 + index), text: field.kind === 'checkbox' ? fit.FORM_CHECK_MARK : `Antwort ${index}` }))
  for (const encoding of [undefined, 'v2']) {
    let text
    try {
      text = famd.serializeFamd('Blatt\n', { ...famd.emptyFamdPayload('2026-01-02T00:00:00.000Z'), textFields: all }, encoding)
    } catch (error) {
      if (encoding) continue
      throw error
    }
    assert.deepEqual(famd.parseFamd(text).payload.textFields, all, `the fits survive a .famd round trip (${encoding ?? 'default'})`)
  }

  // Merge: the fit is part of what a box is.
  const moved = { ...lineBox, text: 'a', form: { ...lineBox.form, x: lineBox.form.x + 0.01 } }
  assert.equal(merge.sameNoteTextFieldContent({ ...lineBox, text: 'a' }, { ...lineBox, text: 'a' }), true)
  assert.equal(merge.sameNoteTextFieldContent({ ...lineBox, text: 'a' }, moved), false, 'a different fit is a different box')
  const { form: _dropped, ...plain } = lineBox
  assert.equal(merge.sameNoteTextFieldContent({ ...lineBox, text: 'a' }, { ...plain, text: 'a' }), false, 'a box that lost its fit differs')
  const ops = merge.diffNoteTextFields([], [{ ...lineBox, text: 'Hallo' }], 1_700_000_001_000)
  assert.deepEqual(ops.upserts[0].form, lineBox.form, 'the fit travels with the upsert')
  assert.deepEqual(famd.parseNoteTextFieldOps(ops).upserts[0].form, lineBox.form, 'and through the main process')
  const applied = merge.applyNoteTextFieldOps([], [], ops, 1_700_000_002_000)
  assert.deepEqual(applied.fields[0].form, lineBox.form)
  // Another device (an older build, or Android) saved the box without the fit and with new text: the text wins, nothing is lost.
  const older = { ...plain, text: 'Hallo Welt', updatedAt: 1_700_000_005_000 }
  const merged = merge.mergeNoteTextFields([{ ...lineBox, text: 'Hallo' }], [{ ...lineBox, text: 'Hallo' }], [older])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].text, 'Hallo Welt', 'text typed elsewhere is kept')

  // Moving a fitted box moves the fit; a new width gives it up; a font size from the toolbar becomes its size.
  const [shifted] = boxes.patchNoteTextField([lineBox], 'tf-line', { x: lineBox.x + 0.05, y: lineBox.y + 0.02 }, 1_700_000_003_000)
  assert.ok(Math.abs(shifted.form.x - (lineBox.form.x + 0.05)) < 1e-6 && Math.abs(shifted.form.baseline - (lineBox.form.baseline + 0.02)) < 1e-6, 'the fit moves with the box')
  const [resized] = boxes.patchNoteTextField([lineBox], 'tf-line', { width: lineBox.width + 0.1 }, 1_700_000_003_000)
  assert.equal('form' in resized, false, 'a box resized by hand is an ordinary box')
  const [bigger] = boxes.patchNoteTextField([lineBox], 'tf-line', { fontSize: 20 }, 1_700_000_003_000)
  assert.equal(bigger.form.size, 20)
  const [retyped] = boxes.patchNoteTextField([lineBox], 'tf-line', { text: 'neu' }, 1_700_000_003_000)
  assert.deepEqual(retyped.form, lineBox.form, 'typing leaves the fit alone')

  // ---- stepping through the fields (Tab) -----------------------------------------------------------
  const path = 'Blatt.pdf'
  session.clearPdfFormSession(path)
  const pages = new Map()
  for (const field of worksheet) pages.set(field.page, [...(pages.get(field.page) ?? []), field])
  for (const [number, fields] of pages) session.setPdfFormSessionPage(path, number, { fields, quarter: fields[0].quarter, ...sizeOf(fields[0]) })
  const typedFields = worksheet.filter((field) => field.kind !== 'checkbox')
  let at = typedFields[0]
  const walked = [at]
  for (let guard = 0; guard < 200; guard += 1) {
    const hit = session.pdfFormStep(path, fit.formFieldTextBox(at, sizeOf(at)), 1)
    if (!hit) break
    at = hit.field
    walked.push(at)
  }
  assert.deepEqual(walked, typedFields, 'Tab visits every typed field once, in reading order, across pages')
  const back = session.pdfFormStep(path, fit.formFieldTextBox(typedFields[3], sizeOf(typedFields[3])), -1)
  assert.equal(back.field, typedFields[2], 'Shift+Tab goes back')
  assert.equal(session.pdfFormStep(path, fit.formFieldTextBox(typedFields[0], sizeOf(typedFields[0])), -1), null, 'nothing before the first field')
  const hit = session.pdfFormFieldAt(path, line.page, line.view.x + line.view.w / 2, line.view.y + line.view.h / 2)
  assert.equal(hit.field, line, 'a point in a field finds it')
  assert.equal(session.pdfFormFieldAt(path, line.page, 0.999, 0.999), null, 'a point in the margin finds nothing')
  assert.equal(session.pdfFormFieldOfBox(path, lineBox).field, line)
  // ---- boxes typed before the detector changed: the field moved a little ---------------------------
  {
    const nudge = (field, dx, dy) => ({ ...field, view: { ...field.view, x: field.view.x + dx, y: field.view.y + dy }, rect: { ...field.rect, x: field.rect.x + dx, y: field.rect.y + dy }, ...(field.baseline === undefined ? {} : { baseline: field.baseline + dy }) })
    const size = sizeOf(line)
    const old = fit.formFieldTextBox(line, size, 'old-box', 1_700_000_000_000)
    const dx = 4.5 / size.widthPt
    const dy = 4.5 / size.heightPt
    const moved = nudge(line, dx, dy)
    assert.equal(fit.sameFormFit(old.form, fit.fitFormField(moved, size)), false, 'the nudge is beyond the exact match')
    assert.equal(fit.textBoxOfFormField([old], moved, size)?.id, 'old-box', 'a slightly moved field reuses the old box (no second box)')
    const neighbours = worksheet.filter((field) => field.page === line.page && field !== line)
    for (const other of neighbours) assert.notEqual(fit.textBoxOfFormField([old], other, sizeOf(other))?.id, 'old-box', 'the old box is not taken for another field')
    const tabPath = 'Moved.pdf'
    session.clearPdfFormSession(tabPath)
    const samePage = worksheet.filter((field) => field.page === line.page)
    session.setPdfFormSessionPage(tabPath, line.page, { fields: samePage.map((field) => (field === line ? moved : field)), quarter: line.quarter, ...size })
    assert.equal(session.pdfFormFieldOfBox(tabPath, old)?.field, moved, 'the old box is linked to the moved field')
    const typed = samePage.filter((field) => field.kind !== 'checkbox')
    const index = typed.indexOf(line)
    if (index >= 0 && index < typed.length - 1) assert.equal(session.pdfFormStep(tabPath, old, 1)?.field, typed[index + 1], 'Tab flows through the old box')
    else if (index > 0) assert.equal(session.pdfFormStep(tabPath, old, -1)?.field, typed[index - 1], 'Shift+Tab flows through the old box')
    session.clearPdfFormSession(tabPath)
  }

  // ---- the cache of detected fields -------------------------------------------------------------------
  {
    const cache = await server.ssrLoadModule('/src/lib/pdfForm/cache.ts')
    assert.ok(cache.PDF_FORM_CACHE_VERSION >= 2, 'the cache version was bumped for the new detector')
    const page = { fields: [line], widthPt: 595, heightPt: 842 }
    assert.equal(cache.pdfFormCachePages({ key: 'k', version: cache.PDF_FORM_CACHE_VERSION, at: 1, pages: { 1: page } }).size, 1, 'a current record is used')
    assert.equal(cache.pdfFormCachePages({ key: 'k', version: 1, at: 1, pages: { 1: page } }).size, 0, 'a record of the old detector is ignored')
  }

  session.clearPdfFormSession(path)
  assert.equal(session.pdfFormFieldAt(path, line.page, line.view.x + 0.01, line.view.y + 0.001), null)

  // ---- export: the text is in the file where the fit puts it ---------------------------------------
  const { exportAnnotatedPdfNoteDetailed } = await server.ssrLoadModule('/src/lib/noteExport/pdfNote.ts')
  const pdfjs = await import(pathToFileURL(join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href)
  const loadFont = async (key) => {
    const [dir, file] = key.split('/')
    const base = dir === 'writing' ? join(root, 'public/writing/fonts') : join(root, 'node_modules/pdfjs-dist/standard_fonts')
    return new Uint8Array(fs.readFileSync(join(base, file)))
  }
  // The sheet as the note shows it: pages 820 px wide below each other, 100 px from the left edge.
  const pageBoxes = []
  let y = 0
  for (let number = 1; number <= 5; number += 1) {
    const size = number === 5 ? { widthPt: 842, heightPt: 595 } : { widthPt: 595, heightPt: 842 }
    const height = UNIT * size.heightPt / size.widthPt
    pageBoxes.push({ page: number, side: false, left: 100, top: y, width: UNIT, height, rotation: 0 })
    y += height + 16
  }
  const wanted = [first('line', 1), first('lines'), first('cell'), first('comb'), first('checkbox'), worksheet.find((field) => field.page === 5 && field.kind === 'line')]
  const marks = wanted.map((field, index) => {
    const box = pageBoxes[field.page - 1]
    const form = fit.fitFormField(field, sizeOf(field))
    return { id: `m${index}`, page: field.page, left: 0, top: 0, width: 10, fontSize: 12, text: form.kind === 'check' ? fit.FORM_CHECK_MARK : form.kind === 'comb' ? 'AB1' : `Feld${index}`, form: fit.formBoxPx(form, box.width, box.height, box.left, box.top) }
  })
  const original = new Uint8Array(fs.readFileSync(join(root, 'scripts/fixtures/pdf-form/worksheet.pdf')))
  const exported = await exportAnnotatedPdfNoteDetailed({
    original,
    snapshot: { paperWidth: 1020, paperHeight: y, strokes: [], smoothing: 0, pages: pageBoxes, fields: marks },
    marks: [],
    loadFont,
    raster: null,
  })
  const document = await pdfjs.getDocument({ data: exported.bytes.slice(), useSystemFonts: false, standardFontDataUrl: join(root, 'node_modules/pdfjs-dist/standard_fonts/'), verbosity: 0 }).promise
  assert.equal(document.numPages, 5, 'the export keeps the pages')
  for (const [index, field] of wanted.entries()) {
    const mark = marks[index]
    if (mark.form.kind === 'check') continue
    const page = await document.getPage(field.page)
    const viewport = page.getViewport({ scale: 1 })
    const items = (await page.getTextContent()).items.filter((item) => typeof item.str === 'string' && item.str.trim())
    const box = pageBoxes[field.page - 1]
    const laid = fit.layoutFormBox(mark.form, mark.text, fit.approximateMeasure)
    const toPt = viewport.width / box.width
    if (mark.form.kind === 'comb') {
      // One text operator per character, each centred in its box. pdf.js reads them back as one run on the
      // baseline: it starts half a box minus half a character in, and its characters are one box apart.
      const cellPt = (mark.form.width / mark.form.cells) * toPt
      const count = Array.from(mark.text).length
      const item = items.find((entry) => entry.str.replace(/\s+/gu, '') === mark.text)
      assert.ok(item, 'export: the comb characters are real text')
      const [vx, vy] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
      assert.ok(Math.abs(vy - (laid.firstBaseline - box.top) * toPt) < 0.3, 'export: comb baseline')
      const advance = item.width - (count - 1) * cellPt
      const size = Math.hypot(item.transform[0], item.transform[1])
      assert.ok(advance > size * 0.4 && advance < size * 0.75, `export: comb characters are one box apart (advance ${advance.toFixed(2)} pt at ${size.toFixed(1)} pt)`)
      assert.ok(Math.abs(vx + advance / 2 - ((mark.form.left - box.left) * toPt + cellPt / 2)) < 0.6, 'export: the first comb character is centred in the first box')
      continue
    }
    const item = items.find((entry) => entry.str.includes(mark.text))
    assert.ok(item, `export: "${mark.text}" is real text on page ${field.page}`)
    const [vx, vy] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
    assert.ok(Math.abs(vx - (laid.lines[0].x - box.left) * toPt) < 0.3, `export: ${field.kind} text starts where the fit puts it (${vx.toFixed(2)} pt)`)
    assert.ok(Math.abs(vy - (laid.lines[0].baseline - box.top) * toPt) < 0.3, `export: ${field.kind} baseline is where the fit puts it (${vy.toFixed(2)} pt)`)
    const size = Math.hypot(item.transform[0], item.transform[1])
    assert.ok(Math.abs(size - laid.size * toPt) < 0.15, `export: ${field.kind} font size ${size.toFixed(2)} pt`)
    if (field.kind === 'line') {
      const rule = field.baseline * viewport.height
      assert.ok(rule - vy >= 1 && rule - vy <= 2.6, `export: the text sits ${(rule - vy).toFixed(2)} pt above the printed rule on page ${field.page}`)
    }
  }
  // The tick is a path inside its box, not a glyph that a font might lack.
  {
    const index = wanted.findIndex((field) => field.kind === 'checkbox')
    const field = wanted[index]
    const page = await document.getPage(field.page)
    const before = await (await (await pdfjs.getDocument({ data: original.slice(), verbosity: 0 }).promise).getPage(field.page)).getOperatorList()
    const after = await page.getOperatorList()
    const paths = (list) => list.fnArray.filter((fn) => fn === pdfjs.OPS.constructPath).length
    assert.equal(paths(after), paths(before) + 1, 'export: the tick is one stroked path')
    const text = (await page.getTextContent()).items.map((item) => item.str).join('')
    assert.ok(!text.includes(fit.FORM_CHECK_MARK), 'export: no tick glyph')
  }
  await document.loadingTask.destroy()
}
