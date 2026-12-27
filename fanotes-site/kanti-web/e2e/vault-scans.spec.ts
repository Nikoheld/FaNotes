// The PDF viewer of the notes page: scanned pages, whose pictures need pdf.js's own decoders, and what the page
// says when something cannot be drawn. Every PDF here is made up.
import { readFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { PASSWORD, vaultAccount } from './seed'

// A test may end while a route handler of its own still answers a request; that is no failure of the test.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const base = () => `http://127.0.0.1:${Number(process.env.E2E_PORT || 4783)}`
const signIn = async (page: Page, email: string) => {
  await page.goto('/')
  const tour = page.getByRole('dialog', { name: /Kanti\+ auf dem grossen Bildschirm/ })
  await expect(page.locator('#root .boot, #root .kp-intro')).toHaveCount(0, { timeout: 15_000 })
  if (await tour.isVisible().catch(() => false)) await tour.getByRole('button').first().click()
  await expect(tour).toHaveCount(0)
  await page.locator('input[autocomplete=username]').fill(email)
  await page.locator('input[type=password]').fill(PASSWORD)
  await page.locator('form:has(input[autocomplete=username]) button[type=submit]').click()
  await expect(page.getByRole('heading', { name: 'Heute', exact: true }).first()).toBeVisible({ timeout: 20_000 })
}

/** A PDF from the bodies of its objects, numbered from 1; the first is the catalog. */
const pdfOf = (objects: string[]) => {
  let out = '%PDF-1.5\n'
  const offsets = objects.map((body, index) => { const at = out.length; out += `${index + 1} 0 obj\n${body}\nendobj\n`; return at })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}
const pdfStream = (dictionary: string, data: string) => `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`
const onePage = (resources: string, content: string, ...more: string[]) => pdfOf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${resources} /Contents 4 0 R >>`,
  pdfStream('', content),
  ...more,
])

/** One page: a rectangle in a spot colour (red, through a PostScript function) and a line of text. */
const spotColourPdf = () => onePage(
  '<< /Font << /F1 7 0 R >> /ColorSpace << /CS0 5 0 R >> >>',
  '/CS0 cs 1 scn 0 421 595 421 re f 0 g BT /F1 24 Tf 60 200 Td (E2E Sonderfarbe) Tj ET',
  '[ /Separation /E2ESpot /DeviceRGB 6 0 R ]',
  pdfStream('/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]', '{ 0 0 }'),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
)

// ---- Scanned pages. Every picture is 64 x 64, white in its upper half and black in its lower one. ----

const hex = (bytes: number[] | Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const bytesOfBits = (bits: string) => (bits.padEnd(Math.ceil(bits.length / 8) * 8, '0').match(/.{8}/gu) ?? []).map((byte) => Number.parseInt(byte, 2))
/**
 * Fax coding (CCITT group 4): 32 white lines ("as the line above"), one black line (a white run of 0 and a black run
 * of 64, spelled out), then 31 lines like it.
 */
const FAX = bytesOfBits('1'.repeat(32) + '001' + '00110101' + '0000001111' + '0000110111' + '11'.repeat(31))
const bigEndian = (value: number) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff)
/** The same picture as JBIG2: the page's description and one generic region, fax coded. */
const jbig2 = () => {
  const segment = (number: number, type: number, data: number[]) => [...bigEndian(number), type, 0, 1, ...bigEndian(data.length), ...data]
  return [
    ...segment(0, 48, [...bigEndian(64), ...bigEndian(64), ...bigEndian(0), ...bigEndian(0), 0, 0, 0]),
    ...segment(1, 38, [...bigEndian(64), ...bigEndian(64), ...bigEndian(0), ...bigEndian(0), 0, 1, ...FAX]),
  ]
}
/** The same picture as JPEG 2000, lossless: the codestream OpenJPEG wrote for it. */
const JPEG2000 = Buffer.from('/0//UQApAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAABBwEB/1IADAAAAAEAAAQEAAH/XAAEQED/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjP/kAAKAAAAAACcAAH/k9+FFvEyhA0r/34urgJaoN2IgAAAAAAAMJCX/2l0F0AAAAAAAAwkJf9vpEAAAAAAAwkJf/fUcAAAAAABhIS/++o4AAAAAADCQl/99RwAAAAAAGEhL/76jgAAAAAAMJCX/z6jgAAAAAAMJCX/b6jgAAAAAAMJCX/31HAAAAAAAYSEv/vqOAAAAAAAwkJf/3//2Q==', 'base64')
/** A page that is nothing but the picture, as a scanner writes it. */
const scanPdf = (picture: string, filter: string, data: number[] | Uint8Array, mask = false) => onePage(
  '<< /XObject << /Scan 5 0 R >> >>',
  `${mask ? '0 g ' : ''}q 595 0 0 842 0 0 cm /Scan Do Q`,
  pdfStream(`/Type /XObject /Subtype /Image /Width 64 /Height 64 ${picture} /Filter [/ASCIIHexDecode ${filter}`, `${hex(data)}>`),
)
const FAX_FILTER = '/CCITTFaxDecode] /DecodeParms [null << /K -1 /Columns 64 /Rows 64 >>]'
const SCANS = {
  'Fax': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 1', FAX_FILTER, FAX),
  'Fax als Schablone': scanPdf('/ImageMask true /BitsPerComponent 1', FAX_FILTER, FAX, true),
  'JBIG2': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 1', '/JBIG2Decode]', jbig2()),
  'JPEG 2000': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 8', '/JPXDecode]', JPEG2000),
}
/** Japanese text in a font that is not in the file, coded through one of pdf.js's character maps. */
const japanesePdf = () => onePage(
  '<< /Font << /F1 5 0 R >> >>',
  'BT /F1 48 Tf 60 400 Td <304230443046304865E5672C8A9E> Tj ET',
  '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
  '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
  '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [-92 -250 1010 922] /ItalicAngle 0 /Ascent 752 /Descent -221 /CapHeight 737 /StemV 114 >>',
)

/**
 * What the page and the PDF worker complain about: errors, pdf.js's warnings and everything the CSP blocks. A block
 * inside a worker reaches no console by itself, and pdf.js catches the error: both say it here.
 */
const pdfComplaints = async (page: Page) => {
  const messages: string[] = []
  page.on('console', (message) => { if (message.type() === 'error' || /^Warning:|Content Security Policy/u.test(message.text())) messages.push(message.text()) })
  page.on('pageerror', (error) => messages.push(error.message))
  const report = "addEventListener('securitypolicyviolation', (event) => console.error(`Content Security Policy: ${event.violatedDirective} ${event.blockedURI}`));"
  await page.addInitScript(report)
  const listening = { workers: 0 }
  await page.route('**/assets/pdf.worker.min-*.js', async (route) => {
    const response = await route.fetch()
    listening.workers += 1
    await route.fulfill({ response, body: `${report}\n${await response.text()}` })
  })
  return { messages, listening }
}

const openPdf = async (page: Page, name: string) => {
  await page.goto(`/notizen?ordner=${encodeURIComponent('E2E Fach')}&notiz=${encodeURIComponent(`E2E Fach/${name}.pdf`)}`)
  const canvas = page.locator('.pdf-page canvas').first()
  await expect(canvas).toBeVisible({ timeout: 15_000 })
  return canvas
}
/** The colour at the middle of the page's width, `down` of the way down. */
const pixel = (canvas: Locator, down: number) => canvas.evaluate((node: HTMLCanvasElement, at) => [...node.getContext('2d')!.getImageData(node.width / 2, node.height * at, 1, 1).data], down)
const darkBetween = (canvas: Locator, from: number, to: number) => canvas.evaluate((node: HTMLCanvasElement, [top, bottom]) => {
  const { data } = node.getContext('2d')!.getImageData(0, node.height * top, node.width, node.height * (bottom - top))
  return data.some((value, index) => index % 4 === 0 && value < 80 && data[index + 3] === 255)
}, [from, to])

test('notes: an ordinary PDF loads no decoder and no character map, and an empty page is not called broken', async ({ page }) => {
  const { messages, listening } = await pdfComplaints(page)
  const { email } = await vaultAccount(base(), { 'E2E Fach/Farbe.pdf': spotColourPdf(), 'E2E Fach/Leer.pdf': onePage('<< >>', 'q 1 0 0 1 0 0 cm Q') })
  await signIn(page, email)
  const fetched: string[] = []
  page.on('request', (request) => fetched.push(new URL(request.url()).pathname))
  const canvas = await openPdf(page, 'Farbe')
  // Red above (the spot colour), dark letters below.
  await expect.poll(() => pixel(canvas, 0.25)).toEqual([255, 0, 0, 255])
  await expect.poll(() => darkBetween(canvas, 0.7, 0.82)).toBe(true)
  const empty = await openPdf(page, 'Leer')
  await expect.poll(() => pixel(empty, 0.5)).toEqual([255, 255, 255, 255])
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(1000)
  await expect(page.locator('.pdf-page-note')).toHaveCount(0)
  expect(fetched.filter((path) => path.startsWith('/assets/pdfjs-'))).toEqual([])
  expect(listening.workers).toBeGreaterThan(0)
  // pdf.js says that it computes this colour in JavaScript: that is what useWasm: false asks for.
  expect(messages.filter((message) => !message.includes('PostScript function to wasm'))).toEqual([])
})

for (const [name, bytes] of Object.entries(SCANS)) {
  test(`notes: a scanned page is drawn with the site's decoder (${name})`, async ({ page }) => {
    const { messages, listening } = await pdfComplaints(page)
    const { email } = await vaultAccount(base(), { [`E2E Fach/${name}.pdf`]: bytes })
    await signIn(page, email)
    const canvas = await openPdf(page, name)
    await expect.poll(() => pixel(canvas, 0.75), { message: 'black below' }).toEqual([0, 0, 0, 255])
    expect(await pixel(canvas, 0.25), 'white above').toEqual([255, 255, 255, 255])
    await page.waitForLoadState('networkidle')
    await expect(page.locator('.pdf-page-note')).toHaveCount(0)
    expect(listening.workers).toBeGreaterThan(0)
    expect(messages).toEqual([])
  })
}

test('notes: Japanese text in a font that is not in the PDF is drawn', async ({ page }) => {
  const { messages } = await pdfComplaints(page)
  const { email } = await vaultAccount(base(), { 'E2E Fach/Japanisch.pdf': japanesePdf() })
  await signIn(page, email)
  const map = page.waitForResponse((response) => response.url().endsWith('/cmaps/UniJIS-UCS2-H.bcmap'))
  const canvas = await openPdf(page, 'Japanisch')
  expect((await map).status()).toBe(200)
  await expect.poll(() => darkBetween(canvas, 0.45, 0.55)).toBe(true)
  await page.waitForLoadState('networkidle')
  // The font itself is the device's business.
  expect(messages.filter((message) => !message.includes('Cannot load system font'))).toEqual([])
})

/** The start of a JPEG 2000 picture and nothing that can be read after it. */
const BROKEN_JPEG2000 = [0xff, 0x4f, 0xff, 0x51, ...new Array<number>(40).fill(0)]
/** Bytes that are no JBIG2 at all. */
const BROKEN_JBIG2 = new Array<number>(40).fill(0xff)
const UNDRAWABLE = {
  'a picture': scanPdf('/ColorSpace /DeviceGray /BitsPerComponent 8', '/JPXDecode]', BROKEN_JPEG2000),
  // pdf.js keeps no trace of this one: the page is just white.
  'a stencil, which leaves a white page': scanPdf('/ImageMask true /BitsPerComponent 1', '/JBIG2Decode]', BROKEN_JBIG2, true),
}

for (const [what, bytes] of Object.entries(UNDRAWABLE)) {
  test(`notes: what cannot be drawn is said on its page, with the download (${what})`, async ({ page }) => {
    const { email } = await vaultAccount(base(), { 'E2E Fach/Kaputt.pdf': bytes })
    await signIn(page, email)
    await openPdf(page, 'Kaputt')
    const note = page.locator('.pdf-page-note')
    await expect(note).toContainText('Diese Seite konnte hier nicht vollständig gezeichnet werden. Lade das PDF herunter und öffne es in einer anderen App.')
    const saving = page.waitForEvent('download')
    await note.getByRole('button', { name: 'Herunterladen' }).click()
    const download = await saving
    expect(download.suggestedFilename()).toBe('Kaputt.pdf')
    expect(readFileSync(await download.path())).toEqual(Buffer.from(bytes))
  })
}

/** A red line across the upper part of one page, as the `.famd` beside a PDF holds it. */
const inkBeside = () => {
  const points = Array.from({ length: 40 }, (_, i) => ({ x: 0.1 + i * 0.02, y: 0.2, pressure: 0.6 }))
  const json = JSON.stringify({ schema: 'fanotes-famd-v2', paperStyle: 'grid', ink: { sourceWidth: 900, sourceHeight: 1273, strokes: [{ points, baseWidth: 8, color: '#d00000', pressureEnabled: true }] } })
  return `<!-- fanotes-famd:v2 chars=${json.length} crc=${crc32(Buffer.from(json)).toString(16).padStart(8, '0')} -->\n${json}`
}

test('notes: handwriting on an empty page is there before the second reading of that page is done', async ({ page }) => {
  const { email } = await vaultAccount(base(), { 'E2E Fach/Leer.pdf': onePage('<< >>', 'q 1 0 0 1 0 0 cm Q'), 'E2E Fach/Leer.famd': inkBeside() })
  await signIn(page, email)
  // The second reading opens a worker of its own: its script is held back.
  let workers = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/assets/pdf.worker.min-*.js', async (route) => {
    workers += 1
    if (workers > 1) await held
    await route.continue()
  })
  await openPdf(page, 'Leer')
  const ink = page.locator('.pdf-page canvas[aria-hidden="true"]')
  await expect.poll(() => workers).toBe(2)
  await expect.poll(() => ink.evaluate((node: HTMLCanvasElement) => {
    const { data } = node.getContext('2d')!.getImageData(0, 0, node.width, node.height)
    return data.some((value, index) => index % 4 === 0 && value > 150 && data[index + 1] < 80 && data[index + 3] > 200)
  })).toBe(true)
  release()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('.pdf-page-note')).toHaveCount(0)
})
