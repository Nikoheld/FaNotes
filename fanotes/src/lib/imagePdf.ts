/**
 * A picture opened from the tree becomes a one-page PDF note, so every PDF tool
 * (pen, highlighter, text boxes, export, sharing) works on it. The page has the
 * picture's aspect ratio and no margin. A baseline or progressive JPEG goes into
 * the PDF byte for byte (EXIF rotation becomes the placement matrix); every
 * other picture is decoded by the browser and stored losslessly on white.
 */
import type { FaNotesApi, OfficeImportResult } from '../types'

/** Largest stored picture; bigger ones are scaled down so the PDF stays drawable. */
export const MAX_IMAGE_PDF_PIXELS = 40_000_000
const MAX_IMAGE_SIDE = 16_384
/** A lossy WebP stored losslessly grows many times over; above this it is stored as a high-quality JPEG. */
const WEBP_LOSSLESS_LIMIT = 4 * 1024 * 1024
const PDF_MAX_SIDE_PT = 14_400
const PDF_MIN_SIDE_PT = 72
const STRIP_ROWS = 256

export type JpegInfo = {
  width: number
  height: number
  components: number
  precision: number
  /** Start-of-frame marker: 0xc0 baseline, 0xc1 extended, 0xc2 progressive. */
  frame: number
  /** EXIF orientation 1-8. */
  orientation: number
  icc: Uint8Array | null
}

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))

const exifOrientation = (segment: Uint8Array) => {
  if (segment.length < 14 || ascii(segment, 0, 4) !== 'Exif') return 1
  const view = new DataView(segment.buffer, segment.byteOffset + 6, segment.byteLength - 6)
  const little = view.getUint16(0) === 0x4949
  const directory = view.getUint32(4, little)
  if (directory + 2 > view.byteLength) return 1
  const count = view.getUint16(directory, little)
  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12
    if (entry + 12 > view.byteLength) break
    if (view.getUint16(entry, little) !== 0x0112) continue
    const value = view.getUint16(entry + 8, little)
    return value >= 1 && value <= 8 ? value : 1
  }
  return 1
}

/** The header facts of a JPEG, or null when these bytes are not a readable one. */
export const readJpegInfo = (bytes: Uint8Array): JpegInfo | null => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let orientation = 1
  const profile: Array<{ index: number; data: Uint8Array }> = []
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1]
    if (marker === 0xff) { offset += 1; continue }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (length < 2 || offset + 2 + length > bytes.length) return null
    const segment = bytes.subarray(offset + 4, offset + 2 + length)
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(segment)
    else if (marker === 0xe2 && segment.length > 14 && ascii(segment, 0, 11) === 'ICC_PROFILE') profile.push({ index: segment[12], data: segment.subarray(14) })
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (segment.length < 6) return null
      const height = (segment[1] << 8) | segment[2]
      const width = (segment[3] << 8) | segment[4]
      if (!width || !height) return null
      const icc = profile.length ? concatBytes(profile.sort((left, right) => left.index - right.index).map((part) => part.data)) : null
      return { width, height, components: segment[5], precision: segment[0], frame: marker, orientation, icc }
    }
    offset += 2 + length
  }
  return null
}

/** JPEGs a PDF reader decodes as they are; CMYK, 12 bit, lossless and huge ones are redrawn instead. */
export const canEmbedJpeg = (info: JpegInfo) => (
  info.precision === 8
  && (info.components === 1 || info.components === 3)
  && info.frame >= 0xc0 && info.frame <= 0xc2
  && info.width * info.height <= MAX_IMAGE_PDF_PIXELS
  && Math.max(info.width, info.height) <= MAX_IMAGE_SIDE
)

/** A4-like width for the picture's shape: 595 pt upright, 842 pt across. */
export const imagePageSize = (pixelWidth: number, pixelHeight: number) => {
  const ratio = pixelHeight / pixelWidth
  let width = ratio < 1 ? 842 : 595
  let height = width * ratio
  const shrink = Math.min(1, PDF_MAX_SIDE_PT / Math.max(width, height))
  width *= shrink
  height *= shrink
  const grow = Math.max(1, Math.min(PDF_MIN_SIDE_PT / Math.min(width, height), PDF_MAX_SIDE_PT / Math.max(width, height)))
  return { width: width * grow, height: height * grow }
}

/** The `cm` matrix that puts the stored picture upright on a W x H page, per EXIF orientation. */
export const orientationMatrix = (orientation: number, w: number, h: number): number[] => {
  switch (orientation) {
    case 2: return [-w, 0, 0, h, w, 0]
    case 3: return [-w, 0, 0, -h, w, h]
    case 4: return [w, 0, 0, -h, 0, h]
    case 5: return [0, -h, -w, 0, w, h]
    case 6: return [0, -h, w, 0, 0, h]
    case 7: return [0, h, w, 0, 0, 0]
    case 8: return [0, h, -w, 0, w, 0]
    default: return [w, 0, 0, h, 0, 0]
  }
}

export function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export type PdfImage = {
  /** Stored pixel size (before EXIF rotation). */
  width: number
  height: number
  data: Uint8Array
  /** `jpeg`: the file bytes. `flate`: zlib-compressed RGB rows with the PNG "Up" predictor. */
  encoding: 'jpeg' | 'flate'
  components: 1 | 3
  orientation?: number
  icc?: Uint8Array | null
}

const number = (value: number) => String(Math.round(value * 1000) / 1000)

export const buildImagePdf = (image: PdfImage): Uint8Array => {
  const orientation = image.orientation ?? 1
  const turned = orientation >= 5
  const page = imagePageSize(turned ? image.height : image.width, turned ? image.width : image.height)
  const encoder = new TextEncoder()
  const text = (value: string) => encoder.encode(value)
  const stream = (dictionary: string, data: Uint8Array) => [text(`<<${dictionary} /Length ${data.length}>>\nstream\n`), data, text('\nendstream')]
  const device = image.components === 1 ? '/DeviceGray' : '/DeviceRGB'
  // A profile only fits the picture when it describes the same number of channels.
  const profile = image.icc && image.icc.length > 20 && ascii(image.icc, 16, 4) === (image.components === 1 ? 'GRAY' : 'RGB ') ? image.icc : null
  const filter = image.encoding === 'jpeg'
    ? '/Filter /DCTDecode'
    : `/Filter /FlateDecode /DecodeParms <</Predictor 12 /Colors ${image.components} /BitsPerComponent 8 /Columns ${image.width}>>`
  const content = text(`q ${orientationMatrix(orientation, page.width, page.height).map(number).join(' ')} cm /Im0 Do Q`)
  const objects: Uint8Array[][] = [
    [text('<</Type /Catalog /Pages 2 0 R>>')],
    [text('<</Type /Pages /Kids [3 0 R] /Count 1>>')],
    [text(`<</Type /Page /Parent 2 0 R /MediaBox [0 0 ${number(page.width)} ${number(page.height)}] /Resources <</XObject <</Im0 5 0 R>>>> /Contents 4 0 R>>`)],
    stream('', content),
    stream(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace ${profile ? '[/ICCBased 6 0 R]' : device} /BitsPerComponent 8 ${filter}`, image.data),
    ...(profile ? [stream(`/N ${image.components} /Alternate ${device}`, profile)] : []),
  ]
  const parts: Uint8Array[] = [text('%PDF-1.7\n'), new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])]
  let length = parts[0].length + parts[1].length
  const push = (part: Uint8Array) => { parts.push(part); length += part.length }
  const offsets = objects.map((body, index) => {
    const offset = length
    push(text(`${index + 1} 0 obj\n`))
    body.forEach(push)
    push(text('\nendobj\n'))
    return offset
  })
  const xref = length
  push(text(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`))
  push(text(`trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`))
  return concatBytes(parts)
}

/** Zlib-compresses RGB rows, each prefixed with the PNG "Up" filter, reading the picture strip by strip. */
export const deflateRgbRows = async (
  width: number,
  height: number,
  readRgba: (top: number, rows: number) => Uint8ClampedArray | Uint8Array,
): Promise<Uint8Array> => {
  const compressor = new CompressionStream('deflate')
  const result = new Response(compressor.readable).arrayBuffer()
  const writer = compressor.writable.getWriter()
  const stride = width * 3
  let previous = new Uint8Array(stride)
  let current = new Uint8Array(stride)
  for (let top = 0; top < height; top += STRIP_ROWS) {
    const rows = Math.min(STRIP_ROWS, height - top)
    const rgba = readRgba(top, rows)
    const filtered = new Uint8Array(rows * (stride + 1))
    for (let row = 0; row < rows; row += 1) {
      for (let x = 0, source = row * width * 4; x < stride; x += 3, source += 4) {
        current[x] = rgba[source]
        current[x + 1] = rgba[source + 1]
        current[x + 2] = rgba[source + 2]
      }
      const start = row * (stride + 1)
      filtered[start] = 2
      for (let x = 0; x < stride; x += 1) filtered[start + 1 + x] = (current[x] - previous[x]) & 0xff
      const swap = previous
      previous = current
      current = swap
    }
    await writer.write(filtered)
  }
  await writer.close()
  return new Uint8Array(await result)
}

const UNREADABLE = 'Das Bild konnte nicht gelesen werden. Die Datei ist beschädigt oder das Format wird nicht unterstützt.'

type DecodedImage = { source: CanvasImageSource; width: number; height: number; close: () => void }

/** SVG has no pixels of its own: it is drawn large enough to stay sharp when zoomed. */
const SVG_LONG_SIDE = 2400

const decodeImage = async (bytes: Uint8Array<ArrayBuffer>, extension: string): Promise<DecodedImage> => {
  if (extension !== 'svg') {
    // The browser sniffs the real format and applies the EXIF rotation.
    const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' })
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
  }
  // A data: URL in an <img> runs no script, loads nothing external and keeps the canvas readable.
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob([bytes], { type: 'image/svg+xml' }))
  })
  const element = new Image()
  element.src = url
  await element.decode()
  const natural = { width: element.naturalWidth || 1600, height: element.naturalHeight || 1200 }
  const scale = SVG_LONG_SIDE / Math.max(natural.width, natural.height)
  return { source: element, width: Math.max(1, Math.round(natural.width * scale)), height: Math.max(1, Math.round(natural.height * scale)), close: () => undefined }
}

/** The one-page PDF for a picture file (renderer only: it needs the browser's decoders). */
export const imageToPdf = async (raw: Uint8Array, path: string): Promise<Uint8Array> => {
  const bytes = new Uint8Array(raw)
  const jpeg = readJpegInfo(bytes)
  if (jpeg && canEmbedJpeg(jpeg)) {
    return buildImagePdf({ width: jpeg.width, height: jpeg.height, data: bytes, encoding: 'jpeg', components: jpeg.components as 1 | 3, orientation: jpeg.orientation, icc: jpeg.icc })
  }
  const extension = path.slice(path.lastIndexOf('.') + 1).toLocaleLowerCase('en-US')
  const decoded = await decodeImage(bytes, extension).catch(() => { throw new Error(UNREADABLE) })
  try {
    if (!decoded.width || !decoded.height) throw new Error(UNREADABLE)
    const scale = Math.min(1, Math.sqrt(MAX_IMAGE_PDF_PIXELS / (decoded.width * decoded.height)), MAX_IMAGE_SIDE / Math.max(decoded.width, decoded.height))
    const width = Math.max(1, Math.floor(decoded.width * scale))
    const height = Math.max(1, Math.floor(decoded.height * scale))
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error(UNREADABLE)
    // A PDF page is white: transparent parts of a picture stay readable under dark ink.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(decoded.source, 0, 0, width, height)
    if (!jpeg) {
      const data = await deflateRgbRows(width, height, (top, rows) => context.getImageData(0, top, width, rows).data)
      if (extension !== 'webp' || data.length <= WEBP_LOSSLESS_LIMIT) return buildImagePdf({ width, height, data, encoding: 'flate', components: 3 })
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 })
    return buildImagePdf({ width, height, data: new Uint8Array(await blob.arrayBuffer()), encoding: 'jpeg', components: 3 })
  } finally {
    decoded.close()
  }
}

type ImageNoteApi = Pick<FaNotesApi, 'importOfficeDocument' | 'readAssetBytes'>

/**
 * Opens the PDF note of a picture, making it first when there is none yet (or
 * when `reconvert` asks for a new one from the changed picture). Null when
 * `stillCurrent` turned false (another vault was chosen meanwhile).
 */
export const importImageDocument = async (
  api: ImageNoteApi,
  path: string,
  stillCurrent: () => boolean,
  options: { reconvert?: boolean } = {},
): Promise<OfficeImportResult | null> => {
  const convert = api.importOfficeDocument
  if (!convert) return null
  if (!options.reconvert) {
    const linked: OfficeImportResult | null = await convert(path, { lookupOnly: true })
    if (!stillCurrent()) return null
    if (linked) return linked
  }
  const bytes = await api.readAssetBytes(path)
  if (!stillCurrent()) return null
  const pdf = await imageToPdf(bytes, path)
  if (!stillCurrent()) return null
  return convert(path, { pdf, reconvert: options.reconvert === true })
}
