/**
 * A pasted, dropped or picked picture, made ready for the sheet. Renderer only.
 *
 * PNG, JPEG, WebP and GIF are stored byte for byte (no recompression, full resolution), named by what the bytes are,
 * not by the file name or the clipboard's type. Anything else the browser can show (SVG, BMP, AVIF, ...) becomes a
 * PNG: an SVG is drawn as a picture (an <img> runs no script and loads nothing), never stored as markup. A picture
 * over the size limit (a photo copied out of a browser arrives as a huge PNG) is stored as a JPEG, scaled down only
 * when that is still too large.
 */

export type PicturePayload = { name: string; mimeType: string; bytes: Uint8Array }

/** Largest picture the main process stores (WORKSHEET_FORMATS in electron/main.cjs). */
export const MAX_PICTURE_BYTES = 32 * 1024 * 1024
/** Longest side an SVG is drawn at when it has no size of its own, and at most. */
const SVG_MIN_SIDE = 1600
const MAX_SIDE = 8192

type Stored = { extension: string; mimeType: string }

export const sniffPicture = (bytes: Uint8Array): Stored | null => {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))
  if (bytes.length > 8 && bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return { extension: 'png', mimeType: 'image/png' }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { extension: 'jpg', mimeType: 'image/jpeg' }
  if (bytes.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { extension: 'webp', mimeType: 'image/webp' }
  if (bytes.length > 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return { extension: 'gif', mimeType: 'image/gif' }
  return null
}

const stemOf = (name: string) => (name || '').replace(/\.[^./\\]+$/u, '').trim() || 'Bild'

const looksLikeSvg = (file: File, bytes: Uint8Array) => (
  file.type === 'image/svg+xml' || /\.svgz?$/iu.test(file.name) || /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype svg[^>]*>\s*)?<svg[\s>]/iu.test(new TextDecoder().decode(bytes.subarray(0, 2048)))
)

const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Das Bild konnte nicht umgewandelt werden.'))), type, quality)
})

/** Draws an SVG through an <img> (no script, no outside loads) at a sharp size. */
const svgCanvas = async (bytes: Uint8Array) => {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.decoding = 'async'
    image.src = url
    await image.decode()
    const width = image.naturalWidth || 300
    const height = image.naturalHeight || 150
    const longest = Math.max(width, height)
    const factor = Math.min(MAX_SIDE / longest, Math.max(1, SVG_MIN_SIDE / longest))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * factor))
    canvas.height = Math.max(1, Math.round(height * factor))
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas
  } catch {
    throw new Error('Das SVG-Bild konnte nicht gelesen werden.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

const bitmapCanvas = async (blob: Blob, scale = 1, background?: string) => {
  let bitmap: ImageBitmap
  try {
    // EXIF orientation is applied, so the stored pixels stand the way the photo is shown.
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Dieses Bildformat kann nicht auf das Blatt gelegt werden.')
  }
  try {
    const factor = Math.min(scale, MAX_SIDE / Math.max(bitmap.width, bitmap.height, 1))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * factor))
    canvas.height = Math.max(1, Math.round(bitmap.height * factor))
    const context = canvas.getContext('2d')
    if (background && context) {
      context.fillStyle = background
      context.fillRect(0, 0, canvas.width, canvas.height)
    }
    context?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    bitmap.close()
  }
}

/** Fits a picture under the size limit as a JPEG (on white), scaled down only as far as needed. */
const shrinkToJpeg = async (blob: Blob): Promise<Uint8Array> => {
  let scale = 1
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const canvas = await bitmapCanvas(blob, scale, '#ffffff')
    const out = new Uint8Array(await (await canvasBlob(canvas, 'image/jpeg', 0.92)).arrayBuffer())
    canvas.width = 0
    canvas.height = 0
    if (out.length <= MAX_PICTURE_BYTES) return out
    scale *= Math.max(0.5, Math.sqrt(MAX_PICTURE_BYTES / out.length) * 0.95)
  }
  throw new Error('Das Bild ist zu groß (höchstens 32 MB).')
}

export const preparePicture = async (file: File): Promise<PicturePayload> => {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!bytes.length) throw new Error('Das Bild ist leer.')
  const stem = stemOf(file.name)
  const kind = sniffPicture(bytes)
  if (kind && bytes.length <= MAX_PICTURE_BYTES) return { name: `${stem}.${kind.extension}`, mimeType: kind.mimeType, bytes }
  if (kind) return { name: `${stem}.jpg`, mimeType: 'image/jpeg', bytes: await shrinkToJpeg(new Blob([bytes as BlobPart], { type: kind.mimeType })) }
  const canvas = looksLikeSvg(file, bytes) ? await svgCanvas(bytes) : await bitmapCanvas(new Blob([bytes as BlobPart], { type: file.type || '' }))
  try {
    const png = new Uint8Array(await (await canvasBlob(canvas, 'image/png')).arrayBuffer())
    if (png.length <= MAX_PICTURE_BYTES) return { name: `${stem}.png`, mimeType: 'image/png', bytes: png }
    return { name: `${stem}.jpg`, mimeType: 'image/jpeg', bytes: await shrinkToJpeg(new Blob([png as BlobPart], { type: 'image/png' })) }
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

/** The EXIF orientation of a JPEG (1 = upright; 2-8 = mirrored or turned), or 1 when it has none. */
export const jpegOrientation = (bytes: Uint8Array): number => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return 1
    const marker = bytes[offset + 1]
    if (marker === 0xda || marker === 0xd9) return 1
    const length = view.getUint16(offset + 2)
    if (marker === 0xe1 && offset + 10 <= bytes.length && String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === 'Exif') {
      const tiff = offset + 10
      if (tiff + 8 > bytes.length) return 1
      const little = view.getUint16(tiff) === 0x4949
      const first = view.getUint32(tiff + 4, little)
      const entries = tiff + first
      if (entries + 2 > bytes.length) return 1
      const count = view.getUint16(entries, little)
      for (let index = 0; index < count; index += 1) {
        const entry = entries + 2 + index * 12
        if (entry + 12 > bytes.length) return 1
        if (view.getUint16(entry, little) === 0x0112) {
          const value = view.getUint16(entry + 8, little)
          return value >= 1 && value <= 8 ? value : 1
        }
      }
      return 1
    }
    offset += 2 + length
  }
  return 1
}
