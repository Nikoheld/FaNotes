// Synthetic PDFs for the PDF text-mark checks: plain text, glyph runs that split words, a turned page,
// two columns, a scan with an invisible OCR text layer, and a long document. No real documents.
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'

const A4 = [595, 842]

const lines = (page, font, texts, { x = 56, top = 780, size = 18, gap = 34, opacity = 1 } = {}) => {
  texts.forEach((text, index) => page.drawText(text, { x, y: top - index * gap, size, font, opacity }))
}

/** Several lines with repeated words and letters ("Energie" 3x, many "e"). */
export const plainPdf = async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage(A4)
  lines(page, font, [
    'Energie bleibt erhalten. Energie wird nur umgewandelt.',
    'Die Energie eines Systems ist konstant, wenn nichts entweicht.',
    'Elektrische Energie, Waerme und Bewegung gehen ineinander ueber.',
    'Eine zweite Seite folgt mit mehr Text.',
  ])
  const second = doc.addPage(A4)
  lines(second, font, ['Seite zwei: Energie und Impuls.', 'Letzte Zeile der zweiten Seite.'])
  return Buffer.from(await doc.save())
}

/** Words drawn as separate runs ("Kon" + "ten", "Fi" + "nale"), the way kerning and ligatures split them. */
export const splitRunsPdf = async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage(A4)
  const size = 20
  const y = 760
  let x = 56
  // A change of font starts a new run in the text layer, so every other piece is bold.
  let turn = 0
  for (const part of ['Kon', 'ten', ' ', 'Fi', 'nale', ' ', 'Offi', 'ce', ' ', 'Kon', 'ten', ' ', 'fertig']) {
    const face = turn % 2 ? bold : font
    turn += 1
    page.drawText(part, { x, y, size, font: face })
    x += face.widthOfTextAtSize(part, size)
  }
  lines(page, font, ['Zweite Zeile mit Kontenfinale.'], { top: 700 })
  return Buffer.from(await doc.save())
}

/** The plain page turned by 90 degrees. */
export const rotatedPdf = async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage(A4)
  lines(page, font, ['Gedrehte Seite: Energie und mehr Energie.', 'Zweite Zeile, ebenfalls gedreht.'])
  page.setRotation(degrees(90))
  return Buffer.from(await doc.save())
}

/** Two columns; the left one is read first. */
export const columnsPdf = async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage(A4)
  lines(page, font, ['Links eins alpha', 'Links zwei beta', 'Links drei gamma'], { x: 50, size: 16 })
  lines(page, font, ['Rechts eins delta', 'Rechts zwei epsilon', 'Rechts drei zeta'], { x: 320, size: 16 })
  return Buffer.from(await doc.save())
}

/** A "scan": small pages, a grey picture area with an invisible text layer on top (what OCR adds). Two pages that fit one screen. */
export const scannedPdf = async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const size = [300, 110]
  for (const texts of [['Gescannter Text mit Energie.', 'Noch eine Zeile im Scan.'], ['Zweite Seite des Scans.', 'Unsichtbare OCR Zeile.']]) {
    const page = doc.addPage(size)
    page.drawRectangle({ x: 0, y: 0, width: size[0], height: size[1], color: rgb(0.93, 0.92, 0.88) })
    lines(page, font, texts, { x: 20, top: 80, size: 14, gap: 30, opacity: 0 })
  }
  return Buffer.from(await doc.save())
}

/** `count` pages, each with a numbered line. */
export const longPdf = async (count = 300) => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let index = 1; index <= count; index += 1) {
    lines(doc.addPage(A4), font, [`Lange Seite ${index}: Energie und Zeit.`, 'Zweite Zeile derselben Seite.'])
  }
  return Buffer.from(await doc.save())
}
