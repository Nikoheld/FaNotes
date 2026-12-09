// Synthetic worksheets and forms for the "Formularfelder" detection (src/lib/pdfForm).
//
// Every fixture is drawn the way real producers draw: underscores and dot leaders as text, rules as stroked
// segments or as thin filled rectangles (Word, LibreOffice), tables as grid lines or as one rectangle per cell,
// comb boxes, check boxes, real AcroForm widgets, a page with its own /Rotate, and a scan (one JPEG per page).
// Each builder returns the PDF bytes and the fields a careful person would expect to type into, as fractions of
// the page the way it is shown (x to the right, y down). The negative fixture expects nothing.
//
// `node scripts/make-pdf-form-fixtures.mjs` writes them to scripts/fixtures/pdf-form/.
import { PDFDocument, PDFOperator, PDFNumber, StandardFonts, degrees, rgb } from 'pdf-lib'

const A4 = [595.28, 841.89]
const FIXED_DATE = new Date('2026-12-01T00:00:00.000Z')
const num = (value) => PDFNumber.of(Math.round(value * 1000) / 1000)
const op = (name, ...args) => PDFOperator.of(name, args.map(num))

/**
 * One page drawn in "view" coordinates: points from the top left corner of the page as it is shown.
 * `quarter` is the page's own /Rotate; the content is turned so that it still reads upright.
 */
class Sheet {
  constructor(doc, fonts, { quarter = 0, size = A4 } = {}) {
    this.doc = doc
    this.fonts = fonts
    this.quarter = quarter
    this.page = doc.addPage(size)
    const [mediaW, mediaH] = size
    this.width = quarter % 180 === 0 ? mediaW : mediaH
    this.height = quarter % 180 === 0 ? mediaH : mediaW
    this.expected = []
    if (quarter === 90) {
      this.page.setRotation(degrees(90))
      // Local axes (x right, y up, origin at the shown bottom left) onto the unrotated page.
      this.page.pushOperators(op('q'), op('cm', 0, 1, -1, 0, mediaW, 0))
    } else if (quarter !== 0) {
      throw new Error('only /Rotate 0 and 90 are drawn')
    }
  }

  y(top) { return this.height - top }

  text(x, baseline, value, size = 11, { bold = false, color = [0.1, 0.1, 0.12] } = {}) {
    const font = bold ? this.fonts.bold : this.fonts.regular
    this.page.drawText(value, { x, y: this.y(baseline), size, font, color: rgb(...color) })
    return font.widthOfTextAtSize(value, size)
  }

  /** Lines of prose from `top` down; returns the baseline after the last line. */
  prose(x, baseline, width, value, size = 11, leading = 1.35) {
    const words = value.split(/\s+/u)
    let line = ''
    let y = baseline
    const flush = () => { if (line) { this.text(x, y, line, size); y += size * leading; line = '' } }
    for (const word of words) {
      const next = line ? `${line} ${word}` : word
      if (this.fonts.regular.widthOfTextAtSize(next, size) > width) { flush(); line = word } else line = next
    }
    flush()
    return y
  }

  /** A horizontal rule at `y`: 'stroke' (m l S), 'fill' (thin re f, as Word draws it) or 'dash'. */
  rule(x0, y, x1, mode = 'stroke', thickness = 0.6, gray = 0.15) {
    const ops = this.page
    if (mode === 'fill') {
      ops.pushOperators(op('q'), op('g', gray), op('re', x0, this.y(y) - thickness / 2, x1 - x0, thickness), op('f'), op('Q'))
    } else {
      const dash = mode === 'dash' ? [PDFOperator.of('d', [this.doc.context.obj([1.5, 2]), num(0)])] : []
      ops.pushOperators(op('q'), op('G', gray), op('w', thickness), ...dash, op('m', x0, this.y(y)), op('l', x1, this.y(y)), op('S'), op('Q'))
    }
  }

  vertical(x, y0, y1, thickness = 0.6, gray = 0.15) {
    this.page.pushOperators(op('q'), op('G', gray), op('w', thickness), op('m', x, this.y(y0)), op('l', x, this.y(y1)), op('S'), op('Q'))
  }

  /** A rectangle outline: 're' (re S), 'path' (m l l l h S), 'segments' (four strokes) or 'fill' (four thin filled bars). */
  box(x, top, w, h, mode = 're', thickness = 0.7, gray = 0.15) {
    const bottom = this.y(top + h)
    if (mode === 're') {
      this.page.pushOperators(op('q'), op('G', gray), op('w', thickness), op('re', x, bottom, w, h), op('S'), op('Q'))
    } else if (mode === 'path') {
      this.page.pushOperators(op('q'), op('G', gray), op('w', thickness), op('m', x, bottom), op('l', x + w, bottom), op('l', x + w, bottom + h), op('l', x, bottom + h), op('h'), op('S'), op('Q'))
    } else if (mode === 'fill') {
      this.rule(x, top, x + w, 'fill', thickness, gray)
      this.rule(x, top + h, x + w, 'fill', thickness, gray)
      this.page.pushOperators(op('q'), op('g', gray), op('re', x - thickness / 2, bottom, thickness, h), op('f'), op('re', x + w - thickness / 2, bottom, thickness, h), op('f'), op('Q'))
    } else {
      this.rule(x, top, x + w, 'stroke', thickness, gray)
      this.rule(x, top + h, x + w, 'stroke', thickness, gray)
      this.vertical(x, top, top + h, thickness, gray)
      this.vertical(x + w, top, top + h, thickness, gray)
    }
  }

  filled(x, top, w, h, gray = 0.8) {
    this.page.pushOperators(op('q'), op('g', gray), op('re', x, this.y(top + h), w, h), op('f'), op('Q'))
  }

  expect(kind, x, top, w, h, extra = {}) {
    this.expected.push({ kind, rect: { x: x / this.width, y: top / this.height, w: w / this.width, h: h / this.height }, ...extra })
  }

  /** A line to write on: the rect is the strip of `height` points that sits on the rule. */
  expectLine(x0, y, x1, height = 14, extra = {}) {
    this.expect('line', x0, y - height, x1 - x0, height, { baseline: y / this.height, ...extra })
  }

  finish() {
    if (this.quarter === 90) this.page.pushOperators(op('Q'))
    return this.expected
  }
}

const newDoc = async (title) => {
  const doc = await PDFDocument.create()
  doc.setTitle(title)
  doc.setProducer('FaNotes fixtures')
  doc.setCreator('FaNotes fixtures')
  doc.setCreationDate(FIXED_DATE)
  doc.setModificationDate(FIXED_DATE)
  const fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) }
  return { doc, fonts }
}

const LOREM = 'Ein Bruch beschreibt einen Anteil an einem Ganzen. Der Nenner sagt, in wie viele gleiche Teile das Ganze geteilt wurde, der Zähler, wie viele dieser Teile gemeint sind. Brüche mit gleichem Nenner lassen sich direkt addieren, bei verschiedenen Nennern wird zuerst erweitert.'
const LOREM2 = 'Die Hauptstadt eines Landes ist meist der Sitz der Regierung. In der Schweiz spricht man von der Bundesstadt. Viele Hauptstädte liegen an einem Fluss oder an der Küste, weil der Handel dort schon früh wichtig war und die Städte deshalb schneller gewachsen sind als andere Orte.'

/** Page: header with underscore runs, answers on drawn rules, a dot leader and a dashed signature line. */
const drawAnswerLines = (sheet) => {
  const { fonts } = sheet
  sheet.text(56, 70, 'Arbeitsblatt Bruchrechnen', 18, { bold: true })
  // Underscores are text: "Name: ______" in one run, as a word processor writes it.
  const size = 11
  const run = (x, baseline, label, count) => {
    const labelWidth = fonts.regular.widthOfTextAtSize(`${label} `, size)
    const lineWidth = fonts.regular.widthOfTextAtSize('_'.repeat(count), size)
    sheet.text(x, baseline, `${label} ${'_'.repeat(count)}`, size)
    // The underscore glyph of Helvetica sits about 0.1 em under the baseline.
    sheet.expectLine(x + labelWidth, baseline + size * 0.1, x + labelWidth + lineWidth, 13, { source: 'text' })
    return labelWidth + lineWidth
  }
  let x = 56
  x += run(x, 108, 'Name:', 24) + 18
  x += run(x, 108, 'Klasse:', 8) + 18
  run(x, 108, 'Datum:', 12)
  let y = sheet.prose(56, 140, 480, LOREM)
  y += 14
  sheet.text(56, y, '1. Wie viel ist 3/4 + 1/8? Kürze so weit wie möglich.')
  y += 30
  const label = sheet.text(56, y, 'Antwort:')
  sheet.rule(56 + label + 6, y + 2, 420, 'stroke')
  sheet.expectLine(56 + label + 6, y + 2, 420)
  y += 34
  sheet.text(56, y, '2. Schreibe 0,75 als Bruch.')
  y += 30
  sheet.text(56, y, 'Antwort:')
  sheet.rule(56 + label + 6, y + 2, 300, 'fill', 0.75)
  sheet.expectLine(56 + label + 6, y + 2, 300)
  sheet.text(320, y, 'Kontrolle:')
  const control = fonts.regular.widthOfTextAtSize('Kontrolle: ', size)
  sheet.rule(320 + control, y + 2, 520, 'fill', 0.75)
  sheet.expectLine(320 + control, y + 2, 520)
  y += 60
  // Dot leader as text, nothing after it.
  const place = 'Ort, Datum: '
  const placeWidth = fonts.regular.widthOfTextAtSize(place, size)
  const dots = '.'.repeat(60)
  sheet.text(56, y, `${place}${dots}`)
  sheet.expectLine(56 + placeWidth, y, 56 + placeWidth + fonts.regular.widthOfTextAtSize(dots, size), 13, { source: 'text' })
  y += 70
  // Signature: a dashed rule with its label underneath.
  sheet.rule(56, y, 250, 'dash', 0.7)
  sheet.text(56, y + 13, 'Unterschrift der Eltern', 9)
  sheet.expectLine(56, y, 250)
  sheet.rule(330, y, 520, 'stroke', 0.7)
  sheet.text(330, y + 13, 'Unterschrift der Lehrperson', 9)
  sheet.expectLine(330, y, 520)
}

/** Page: two stacks of evenly spaced rules under their questions. */
const drawLinedAreas = (sheet) => {
  sheet.text(56, 70, 'Textaufgaben', 16, { bold: true })
  let y = sheet.prose(56, 100, 480, '3. Erkläre in eigenen Worten, warum man Brüche vor dem Addieren gleichnamig machen muss.')
  y += 16
  const gapA = 24
  for (let index = 0; index < 6; index += 1) sheet.rule(56, y + index * gapA, 539, 'stroke', 0.5, 0.35)
  sheet.expect('lines', 56, y - gapA * 0.8, 483, gapA * 0.8 + gapA * 5, { lineCount: 6, lineGap: gapA / sheet.height, baseline: y / sheet.height })
  y += gapA * 5 + 40
  y = sheet.prose(56, y, 480, LOREM2)
  y += 6
  sheet.text(56, y, '4. Nenne zwei Beispiele aus dem Alltag.')
  y += 26
  const gapB = 20
  for (let index = 0; index < 4; index += 1) sheet.rule(72, y + index * gapB, 500, 'fill', 0.6, 0.3)
  sheet.expect('lines', 72, y - gapB * 0.8, 428, gapB * 0.8 + gapB * 3, { lineCount: 4, lineGap: gapB / sheet.height, baseline: y / sheet.height })
}

/** Page: a table as grid lines, a table as one rectangle per cell, and a large answer box. */
const drawTables = (sheet) => {
  sheet.text(56, 70, 'Tabellen', 16, { bold: true })
  sheet.text(56, 96, '5. Ergänze die fehlenden Werte.')
  // Table A: grid lines across the whole table.
  const ax = 56; const ay = 112; const cols = [90, 110, 110, 110]; const rowH = 26; const rows = 5
  const colX = cols.reduce((list, width) => [...list, list[list.length - 1] + width], [ax])
  for (let row = 0; row <= rows; row += 1) sheet.rule(ax, ay + row * rowH, colX[colX.length - 1], 'stroke', 0.7)
  for (const x of colX) sheet.vertical(x, ay, ay + rows * rowH, 0.7)
  const head = ['Bruch', 'Dezimalzahl', 'Prozent', 'Gekürzt']
  head.forEach((value, col) => sheet.text(colX[col] + 6, ay + 17, value, 10, { bold: true }))
  const first = ['1/2', '3/4', '2/5', '6/8']
  first.forEach((value, index) => sheet.text(colX[0] + 6, ay + (index + 1) * rowH + 17, value, 10))
  const given = new Map([['1:1', '0,5'], ['2:2', '75 %'], ['4:3', '3/4']])
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols.length; col += 1) {
      const value = given.get(`${row}:${col}`)
      if (value) sheet.text(colX[col] + 6, ay + row * rowH + 17, value, 10)
      else sheet.expect('cell', colX[col], ay + row * rowH, cols[col], rowH)
    }
  }
  // Table B: one rectangle per cell (shared borders are drawn twice), header shaded.
  const by = 300; const bx = 56; const bw = 150; const bh = 30
  sheet.text(56, by - 14, '6. Trage die Hauptstädte ein.')
  const names = ['Land', 'Hauptstadt', 'Einwohner']
  const lands = ['Schweiz', 'Italien', 'Frankreich']
  for (let col = 0; col < 3; col += 1) {
    sheet.filled(bx + col * bw, by, bw, bh, 0.88)
    sheet.box(bx + col * bw, by, bw, bh, 're', 0.6)
    sheet.text(bx + col * bw + 6, by + 19, names[col], 10, { bold: true })
  }
  for (let row = 1; row <= 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      sheet.box(bx + col * bw, by + row * bh, bw, bh, 're', 0.6)
      if (col === 0) sheet.text(bx + 6, by + row * bh + 19, lands[row - 1], 10)
      else sheet.expect('cell', bx + col * bw, by + row * bh, bw, bh)
    }
  }
  // A large answer box under a question.
  sheet.text(56, 470, '7. Begründe deine Antwort.')
  sheet.box(56, 484, 483, 120, 'path', 0.8)
  sheet.expect('box', 56, 484, 483, 120)
  // A box drawn as four thin filled bars, with its label to the left.
  sheet.text(56, 650, 'Ergebnis:')
  sheet.box(120, 632, 160, 28, 'fill', 0.8)
  sheet.expect('box', 120, 632, 160, 28)
}

/** Page: comb boxes (postcode, date, a long field with dividers) and check boxes. */
const drawCombAndChecks = (sheet) => {
  sheet.text(56, 70, 'Anmeldung', 16, { bold: true })
  // Postcode: four adjacent boxes, each its own rectangle.
  sheet.text(56, 118, 'PLZ')
  for (let index = 0; index < 4; index += 1) sheet.box(110 + index * 20, 102, 20, 24, 're', 0.7)
  sheet.expect('comb', 110, 102, 80, 24, { cells: 4 })
  // Date: three groups with a gap between them.
  sheet.text(56, 166, 'Geburtsdatum')
  const groups = [[150, 2], [200, 2], [250, 4]]
  for (const [x, count] of groups) {
    for (let index = 0; index < count; index += 1) sheet.box(x + index * 18, 150, 18, 24, 'segments', 0.7)
    sheet.expect('comb', x, 150, count * 18, 24, { cells: count })
  }
  // A long comb: one rectangle with full-height dividers.
  sheet.text(56, 214, 'Kundennummer')
  sheet.box(150, 198, 220, 24, 're', 0.7)
  for (let index = 1; index < 10; index += 1) sheet.vertical(150 + index * 22, 198, 222, 0.5)
  sheet.expect('comb', 150, 198, 220, 24, { cells: 10 })
  // Check boxes in a row with their labels to the right.
  sheet.text(56, 270, 'Kommst du an den Elternabend?')
  let x = 56
  for (const label of ['Ja', 'Nein', 'Vielleicht']) {
    sheet.box(x, 284, 11, 11, 're', 0.8)
    sheet.expect('checkbox', x, 284, 11, 11)
    x += 17 + sheet.text(x + 17, 293.5, label) + 26
  }
  // Check boxes in a column, drawn as paths.
  sheet.text(56, 340, 'Welche Fächer magst du?')
  ;['Mathematik', 'Deutsch', 'Sport', 'Musik'].forEach((label, index) => {
    const top = 354 + index * 20
    sheet.box(60, top, 10, 10, 'path', 0.8)
    sheet.expect('checkbox', 60, top, 10, 10)
    sheet.text(78, top + 9, label)
  })
  // A normal one-line field as a box, with its label.
  sheet.text(56, 470, 'Bemerkung:')
  sheet.box(130, 454, 300, 22, 're', 0.7)
  sheet.expect('box', 130, 454, 300, 22)
}

/** A page with its own /Rotate 90: lines and a box that read upright once it is turned. */
const drawRotated = (sheet) => {
  sheet.text(56, 60, 'Querformat (gedrehte Seite)', 16, { bold: true })
  const label = sheet.text(56, 110, 'Name:')
  sheet.rule(56 + label + 6, 112, 360, 'stroke')
  sheet.expectLine(56 + label + 6, 112, 360)
  sheet.text(400, 110, 'Datum:')
  sheet.rule(445, 112, 640, 'fill', 0.7)
  sheet.expectLine(445, 112, 640)
  sheet.text(56, 160, 'Notizen:')
  const gap = 24
  for (let index = 0; index < 5; index += 1) sheet.rule(56, 190 + index * gap, 780, 'stroke', 0.5, 0.35)
  sheet.expect('lines', 56, 190 - gap * 0.8, 724, gap * 0.8 + gap * 4, { lineCount: 5, lineGap: gap / sheet.height, baseline: 190 / sheet.height })
  sheet.text(56, 350, 'Skizze oder Rechnung:')
  sheet.box(56, 362, 400, 150, 're', 0.8)
  sheet.expect('box', 56, 362, 400, 150)
  sheet.box(500, 400, 12, 12, 're', 0.8)
  sheet.text(518, 410, 'Erledigt')
  sheet.expect('checkbox', 500, 400, 12, 12)
}

/** The worksheet set: answer lines, lined areas, tables, comb and check boxes, a rotated page. */
export const buildWorksheetPdf = async () => {
  const { doc, fonts } = await newDoc('Arbeitsblatt')
  const expected = []
  const draws = [[drawAnswerLines, 0], [drawLinedAreas, 0], [drawTables, 0], [drawCombAndChecks, 0], [drawRotated, 90]]
  draws.forEach(([draw, quarter], index) => {
    const sheet = new Sheet(doc, fonts, { quarter })
    draw(sheet)
    for (const field of sheet.finish()) expected.push({ page: index + 1, source: 'vector', ...field })
  })
  return { bytes: await doc.save({ useObjectStreams: false }), expected }
}

/** Pages on which nothing may be found: prose, frames around text, header rules, a filled table, a chart, a contents list. */
export const buildNegativePdf = async () => {
  const { doc, fonts } = await newDoc('Lesetext')
  {
    const sheet = new Sheet(doc, fonts)
    // Page border.
    sheet.box(24, 24, sheet.width - 48, sheet.height - 48, 're', 1)
    // Running head with a rule, and a foot rule with the page number.
    sheet.text(56, 48, 'Kantonsschule Musterwil · Geografie', 9)
    sheet.rule(56, 54, 539, 'stroke', 0.6)
    sheet.rule(56, 790, 539, 'fill', 0.6)
    sheet.text(290, 804, '1', 9)
    // Underlined heading.
    const headWidth = sheet.text(56, 90, 'Die Hauptstädte Europas', 18, { bold: true })
    sheet.rule(56, 94, 56 + headWidth, 'stroke', 1)
    let y = sheet.prose(56, 124, 483, `${LOREM2} ${LOREM}`)
    // A section separator with text close above and below.
    y += 2
    sheet.rule(56, y - 4, 539, 'stroke', 0.5, 0.5)
    y = sheet.prose(56, y + 12, 483, LOREM)
    // A framed paragraph ("Merke").
    y += 10
    sheet.box(56, y, 483, 78, 're', 0.9)
    sheet.text(66, y + 18, 'Merke', 11, { bold: true })
    sheet.prose(66, y + 36, 463, 'Die Bundesstadt der Schweiz ist Bern. Zürich ist die grösste Stadt, aber nicht der Sitz der Regierung.')
    y += 78 + 30
    // A shaded framed note drawn as a path.
    sheet.filled(56, y, 483, 40, 0.93)
    sheet.box(56, y, 483, 40, 'path', 0.6)
    sheet.text(66, y + 24, 'Tipp: Lies den Text zweimal, bevor du die Fragen beantwortest.', 10)
    y += 40 + 36
    // A table with text in every cell.
    const cols = [56, 216, 376, 539]
    const cells = [['Land', 'Hauptstadt', 'Sprache'], ['Schweiz', 'Bern', 'Deutsch, Französisch'], ['Italien', 'Rom', 'Italienisch'], ['Spanien', 'Madrid', 'Spanisch']]
    cells.forEach((row, rowIndex) => row.forEach((value, col) => sheet.text(cols[col] + 6, y + rowIndex * 24 + 16, value, 10, { bold: rowIndex === 0 })))
    for (let row = 0; row <= cells.length; row += 1) sheet.rule(56, y + row * 24, 539, 'stroke', 0.6)
    for (const x of cols) sheet.vertical(x, y, y + cells.length * 24, 0.6)
    y += cells.length * 24 + 30
    // Underlined words inside a sentence.
    const lead = sheet.text(56, y, 'Wichtig ist vor allem der ')
    const word = sheet.text(56 + lead, y, 'Unterschied zwischen Stadt und Kanton')
    sheet.rule(56 + lead, y + 1.5, 56 + lead + word, 'stroke', 0.5)
    sheet.text(56 + lead + word, y, ', nicht der Name.')
    sheet.finish()
  }
  {
    const sheet = new Sheet(doc, fonts)
    sheet.text(56, 60, 'Inhalt', 16, { bold: true })
    // A contents list: dot leaders that end in a page number.
    const entries = [['1 Einleitung', '3'], ['2 Die Schweiz und ihre Kantone', '5'], ['3 Nachbarländer', '12'], ['4 Hauptstädte im Vergleich', '18'], ['5 Quellen', '24']]
    entries.forEach(([title, number], index) => {
      const y = 92 + index * 18
      const titleWidth = fonts.regular.widthOfTextAtSize(`${title} `, 11)
      const numberWidth = fonts.regular.widthOfTextAtSize(` ${number}`, 11)
      const dotWidth = fonts.regular.widthOfTextAtSize('.', 11)
      const count = Math.floor((483 - titleWidth - numberWidth) / dotWidth)
      sheet.text(56, y, `${title} ${'.'.repeat(count)} ${number}`)
    })
    // Two columns of prose with a rule between them.
    sheet.prose(56, 220, 225, `${LOREM} ${LOREM2}`, 10)
    sheet.prose(314, 220, 225, `${LOREM2} ${LOREM}`, 10)
    sheet.vertical(297.5, 208, 470, 0.5, 0.5)
    // A bar chart: axes, grid lines, bars, tick labels.
    const cx = 90; const cy = 520; const cw = 380; const ch = 200
    sheet.text(cx, cy - 12, 'Einwohner in Millionen', 10, { bold: true })
    for (let index = 0; index <= 4; index += 1) {
      sheet.rule(cx, cy + ch - index * 50, cx + cw, 'stroke', index === 0 ? 0.9 : 0.3, index === 0 ? 0.1 : 0.7)
      sheet.text(cx - 22, cy + ch - index * 50 + 3, String(index * 20), 9)
    }
    sheet.vertical(cx, cy, cy + ch, 0.9, 0.1)
    ;[['CH', 22], ['AT', 23], ['IT', 148], ['FR', 170], ['ES', 119]].forEach(([name, value], index) => {
      const x = cx + 30 + index * 70
      sheet.filled(x, cy + ch - value, 36, value, 0.55)
      sheet.text(x + 8, cy + ch + 14, name, 9)
    })
    // An ellipsis and a short run of underscores inside running text.
    sheet.text(56, 770, 'Und so weiter ... bis zum Ende des Kapitels (siehe auch snake_case__name im Anhang).', 10)
    sheet.finish()
  }
  {
    // What typeset manuals look like: chapter rules, a table with horizontal rules only, separators with air
    // around them, a rule above footnotes, a brace, and fraction bars that are print, not blanks.
    const sheet = new Sheet(doc, fonts)
    sheet.rule(56, 72, 539, 'stroke', 0.8)
    sheet.text(470, 96, 'KAPITEL', 9)
    sheet.text(470, 114, 'DREI', 12, { bold: true })
    sheet.rule(56, 128, 539, 'stroke', 0.8)
    sheet.text(380, 162, 'NACHBARLÄNDER', 13, { bold: true })
    let y = sheet.prose(56, 200, 483, LOREM2)
    y += 16
    // Rule over the head of a table, thin rule under it, rule under the last row.
    sheet.rule(120, y, 475, 'stroke', 0.9)
    ;['Land', 'Fläche', 'Einwohner'].forEach((value, col) => sheet.text(126 + col * 120, y + 14, value, 10, { bold: true }))
    sheet.rule(120, y + 20, 475, 'stroke', 0.4)
    ;[['Schweiz', '41 285', '8,7 Mio.'], ['Österreich', '83 879', '9,0 Mio.'], ['Liechtenstein', '160', '39 000']].forEach((row, index) => row.forEach((value, col) => sheet.text(126 + col * 120, y + 34 + index * 14, value, 10)))
    sheet.rule(120, y + 68, 475, 'stroke', 0.9)
    y += 68 + 44
    // Separators with a lot of air above them.
    sheet.text(56, y, 'mirror key add <key> [OPTIONEN]', 10, { bold: true })
    sheet.text(56, y + 16, 'Fügt einen Schlüssel hinzu.', 10)
    sheet.rule(56, y + 52, 539, 'stroke', 0.5)
    sheet.text(56, y + 78, 'mirror key list [OPTIONEN]', 10, { bold: true })
    sheet.text(56, y + 94, 'Zeigt alle Schlüssel und ihren Status.', 10)
    sheet.rule(56, y + 130, 539, 'stroke', 0.5)
    y += 170
    // A printed fraction and a brace beside a note.
    sheet.text(56, y, 'Beispiel:', 11)
    sheet.text(120, y - 6, '3', 11)
    sheet.rule(114, y - 2, 134, 'stroke', 0.6)
    sheet.text(120, y + 10, '4', 11)
    sheet.page.pushOperators(op('q'), op('G', 0.1), op('w', 0.7), op('m', 330, sheet.y(y - 20)), op('c', 300, sheet.y(y - 20), 320, sheet.y(y), 296, sheet.y(y)), op('l', 250, sheet.y(y)), op('S'), op('Q'))
    sheet.text(200, y + 3, 'Notiz', 10)
    // A short rule above the footnotes.
    sheet.rule(56, 742, 200, 'stroke', 0.5)
    sheet.text(56, 756, '1 Stand der Zahlen: 2024. Quelle: Bundesamt für Statistik, eigene Darstellung der Redaktion.', 8)
    sheet.finish()
  }
  return { bytes: await doc.save({ useObjectStreams: false }), expected: [] }
}

/** A real AcroForm: text, multi-line text, comb, check box and a radio group. */
export const buildAcroFormPdf = async () => {
  const { doc, fonts } = await newDoc('Formular')
  const sheet = new Sheet(doc, fonts)
  const page = sheet.page
  const form = doc.getForm()
  const expected = []
  const widget = (kind, x, top, w, h, extra = {}) => {
    expected.push({ page: 1, kind: 'acro', source: 'acro', rect: { x: x / sheet.width, y: top / sheet.height, w: w / sheet.width, h: h / sheet.height }, acro: kind, ...extra })
    return { x, y: sheet.y(top + h), width: w, height: h, borderWidth: 0.75, borderColor: rgb(0.2, 0.2, 0.2) }
  }
  sheet.text(56, 70, 'Anmeldeformular', 18, { bold: true })
  sheet.text(56, 118, 'Vorname')
  form.createTextField('vorname').addToPage(page, { ...widget('text', 150, 102, 220, 22), font: fonts.regular })
  sheet.text(56, 154, 'Nachname')
  form.createTextField('nachname').addToPage(page, { ...widget('text', 150, 138, 220, 22), font: fonts.regular })
  sheet.text(56, 190, 'PLZ')
  const plz = form.createTextField('plz')
  plz.setMaxLength(4)
  plz.enableCombing()
  plz.addToPage(page, { ...widget('comb', 150, 174, 80, 22, { cells: 4 }), font: fonts.regular })
  sheet.text(56, 230, 'Bemerkungen')
  const notes = form.createTextField('bemerkungen')
  notes.enableMultiline()
  notes.addToPage(page, { ...widget('multiline', 150, 214, 360, 90), font: fonts.regular })
  sheet.text(56, 340, 'Newsletter')
  form.createCheckBox('newsletter').addToPage(page, widget('checkbox', 150, 328, 14, 14))
  sheet.text(56, 376, 'Zahlung')
  const pay = form.createRadioGroup('zahlung')
  pay.addOptionToPage('rechnung', page, widget('checkbox', 150, 364, 14, 14))
  sheet.text(170, 376, 'Rechnung')
  pay.addOptionToPage('karte', page, widget('checkbox', 250, 364, 14, 14))
  sheet.text(270, 376, 'Karte')
  // A read-only field is not a place to type.
  const fixed = form.createTextField('kundennummer')
  fixed.setText('K-10422')
  fixed.enableReadOnly()
  fixed.addToPage(page, { x: 150, y: sheet.y(420 + 22), width: 120, height: 22, borderWidth: 0.75, borderColor: rgb(0.2, 0.2, 0.2), font: fonts.regular })
  sheet.text(56, 436, 'Kundennr.')
  sheet.finish()
  return { bytes: await doc.save({ useObjectStreams: false }), expected }
}

/** One scan-like worksheet page drawn for rasterising (no /Rotate, a little of everything). */
export const buildScanSourcePdf = async () => {
  const { doc, fonts } = await newDoc('Scan-Vorlage')
  const sheet = new Sheet(doc, fonts)
  sheet.text(56, 70, 'Lernkontrolle Geografie', 18, { bold: true })
  const label = sheet.text(56, 112, 'Name:', 12)
  sheet.rule(56 + label + 8, 114, 300, 'stroke', 0.9)
  sheet.expectLine(56 + label + 8, 114, 300, 15)
  const date = sheet.text(330, 112, 'Datum:', 12)
  sheet.rule(330 + date + 8, 114, 520, 'stroke', 0.9)
  sheet.expectLine(330 + date + 8, 114, 520, 15)
  let y = sheet.prose(56, 150, 483, LOREM2, 12)
  y += 8
  sheet.text(56, y, '1. Wie heisst die Bundesstadt der Schweiz? Begründe.', 12)
  y += 34
  const gap = 26
  for (let index = 0; index < 4; index += 1) sheet.rule(56, y + index * gap, 539, 'stroke', 0.9)
  sheet.expect('lines', 56, y - gap * 0.8, 483, gap * 0.8 + gap * 3, { lineCount: 4, lineGap: gap / sheet.height, baseline: y / sheet.height })
  y += gap * 3 + 40
  sheet.text(56, y, '2. Zeichne den Umriss deines Wohnkantons.', 12)
  sheet.box(56, y + 14, 483, 150, 're', 1.1)
  sheet.expect('box', 56, y + 14, 483, 150)
  y += 14 + 150 + 36
  sheet.text(56, y, '3. Kreuze an: Bern liegt an der', 12)
  y += 14
  let x = 56
  for (const name of ['Aare', 'Limmat', 'Reuss']) {
    sheet.box(x, y, 13, 13, 're', 1.1)
    sheet.expect('checkbox', x, y, 13, 13)
    x += 20 + sheet.text(x + 20, y + 11, name, 12) + 30
  }
  const expected = sheet.finish().map((field) => ({ page: 1, source: 'raster', ...field }))
  return { bytes: await doc.save({ useObjectStreams: false }), expected }
}

/**
 * The scan: the source page rendered to a grey JPEG with paper tone and grain, one image per page and no text.
 * Null when @napi-rs/canvas (the optional canvas of pdfjs-dist) is not installed.
 */
export const buildScanPdf = async ({ pdfjs, standardFontDataUrl }) => {
  let canvasModule
  try { canvasModule = await import('@napi-rs/canvas') } catch { return null }
  const source = await buildScanSourcePdf()
  const loaded = await pdfjs.getDocument({ data: new Uint8Array(source.bytes), standardFontDataUrl, verbosity: 0 }).promise
  const page = await loaded.getPage(1)
  // About 110 dpi, like a quick office scan.
  const viewport = page.getViewport({ scale: 110 / 72 })
  const canvas = canvasModule.createCanvas(Math.round(viewport.width), Math.round(viewport.height))
  const context = canvas.getContext('2d')
  context.fillStyle = '#f3f1ea'
  context.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvasContext: context, viewport, background: '#f3f1ea' }).promise
  await loaded.loadingTask.destroy()
  // Paper grain, deterministic.
  const image = context.getImageData(0, 0, canvas.width, canvas.height)
  let seed = 4711
  for (let at = 0; at < image.data.length; at += 4) {
    seed = (seed * 1_103_515_245 + 12_345) >>> 0
    const grain = ((seed >>> 16) & 15) - 8
    const grey = Math.max(0, Math.min(255, Math.round(image.data[at] * 0.3 + image.data[at + 1] * 0.59 + image.data[at + 2] * 0.11) + grain))
    image.data[at] = grey; image.data[at + 1] = grey; image.data[at + 2] = grey
  }
  context.putImageData(image, 0, 0)
  const jpeg = canvas.toBuffer('image/jpeg', 72)
  const doc = await PDFDocument.create()
  doc.setTitle('Scan')
  doc.setProducer('FaNotes fixtures')
  doc.setCreationDate(FIXED_DATE)
  doc.setModificationDate(FIXED_DATE)
  const scan = doc.addPage(A4)
  scan.drawImage(await doc.embedJpg(jpeg), { x: 0, y: 0, width: A4[0], height: A4[1] })
  return { bytes: await doc.save({ useObjectStreams: false }), expected: source.expected }
}

/** A long worksheet for the performance guard: the worksheet pages repeated up to `pages`. */
export const buildLongWorksheetPdf = async (pages = 30) => {
  const { doc, fonts } = await newDoc('Langes Arbeitsblatt')
  const draws = [drawAnswerLines, drawLinedAreas, drawTables, drawCombAndChecks]
  let expected = 0
  for (let index = 0; index < pages; index += 1) {
    const sheet = new Sheet(doc, fonts)
    draws[index % draws.length](sheet)
    expected += sheet.finish().length
  }
  return { bytes: await doc.save({ useObjectStreams: false }), expected }
}

export const PDF_FORM_FIXTURES = ['worksheet', 'negative', 'acroform', 'scan']
