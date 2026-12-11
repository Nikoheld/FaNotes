// Writes the "Formularfelder" fixtures to scripts/fixtures/pdf-form/: the PDFs and expected.json (the fields a
// person would type into). The files are committed; run this again only when scripts/lib/pdf-form-fixtures.mjs changes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { buildAcroFormPdf, buildNegativePdf, buildScanPdf, buildTablesPdf, buildWorksheetPdf } from './lib/pdf-form-fixtures.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'scripts', 'fixtures', 'pdf-form')
mkdirSync(out, { recursive: true })
const standardFontDataUrl = `${join(root, 'node_modules/pdfjs-dist/standard_fonts')}/`
const round = (value) => (typeof value === 'number' ? Math.round(value * 1e5) / 1e5 : value)
const tidy = (field) => JSON.parse(JSON.stringify(field, (_key, value) => round(value)))

const expected = {}
const scan = await buildScanPdf({ pdfjs, standardFontDataUrl })
if (!scan) throw new Error('@napi-rs/canvas is needed to draw the scan fixture')
// The ballot box characters of the tables fixture need a font that has U+2610.
const ballotPath = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
if (!existsSync(ballotPath)) throw new Error(`${ballotPath} is needed to draw the tables fixture`)
const tables = await buildTablesPdf({ ballotFont: readFileSync(ballotPath) })
for (const [name, fixture] of Object.entries({ worksheet: await buildWorksheetPdf(), negative: await buildNegativePdf(), acroform: await buildAcroFormPdf(), scan, tables })) {
  writeFileSync(join(out, `${name}.pdf`), fixture.bytes)
  expected[name] = fixture.expected.map(tidy)
  console.log(`${name}.pdf ${fixture.bytes.length} bytes, ${fixture.expected.length} fields`)
}
writeFileSync(join(out, 'expected.json'), `${JSON.stringify(expected, null, 1)}\n`)
