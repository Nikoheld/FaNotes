/**
 * How a highlight on a PDF page is painted, for every painter: the note view, its pop-out window, the website
 * viewer and the exported PDF.
 *
 * On light paper the colour is multiplied with the page, like ink of a real highlighter: black letters stay black.
 * On a dark page that would change nothing but tint the light letters, so there the colour is screened: the dark
 * paper takes the tint and white letters stay white. The marked place itself decides, so a page with a dark header
 * and a light body gets both.
 */

export type PdfMarkLook = { blend: 'multiply' | 'screen'; alpha: number }

export const PDF_MARK_ON_LIGHT: PdfMarkLook = { blend: 'multiply', alpha: 0.55 }
export const PDF_MARK_ON_DARK: PdfMarkLook = { blend: 'screen', alpha: 0.25 }

/** Highlight colour of a mark stored without one. */
export const PDF_MARK_DEFAULT_FILL = '#ffd65a'

/**
 * Paper darker than this (0-255) takes the dark look. Above it, the screened colour would bring white letters under
 * a contrast of 7:1, and multiplying is already visible.
 */
export const PDF_MARK_DARK_PAPER = 48

/** Brightness of a page, coarse: enough to tell the paper from the letters. */
export type PdfPageTones = { width: number; height: number; luma: Uint8Array }

/** A box on the page in fractions (0-1) of its width and height, y down. */
export type PdfToneBox = { left: number; top: number; width: number; height: number }

const TONE_WIDTH = 480
const TONE_HEIGHT_MAX = 1600

export const tonesOfPixels = (data: ArrayLike<number>, width: number, height: number): PdfPageTones => {
  const luma = new Uint8Array(width * height)
  for (let index = 0; index < luma.length; index += 1) {
    const at = index * 4
    luma[index] = Math.round(0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2])
  }
  return { width, height, luma }
}

/** Reads the page from its painted bitmaps; each covers `box` of the page (all of it by default). */
export const readPdfPageTones = (
  sources: ReadonlyArray<{ canvas: HTMLCanvasElement; box?: PdfToneBox }>,
  aspect: number,
): PdfPageTones | null => {
  const usable = sources.filter(({ canvas }) => canvas.width > 0 && canvas.height > 0)
  if (!usable.length || !(aspect > 0)) return null
  const width = TONE_WIDTH
  const height = Math.max(1, Math.min(TONE_HEIGHT_MAX, Math.round(width * aspect)))
  const small = document.createElement('canvas')
  small.width = width
  small.height = height
  try {
    const context = small.getContext('2d', { alpha: false, willReadFrequently: true })
    if (!context) return null
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    for (const { canvas, box = { left: 0, top: 0, width: 1, height: 1 } } of usable) {
      context.drawImage(canvas, box.left * width, box.top * height, box.width * width, box.height * height)
    }
    return tonesOfPixels(context.getImageData(0, 0, width, height).data, width, height)
  } catch {
    // A bitmap that cannot be read: the marks keep the look for light paper.
    return null
  } finally {
    small.width = 0
    small.height = 0
  }
}

/**
 * A mark on the page: its corners in fractions (0-1) of the page's width and height, y down, around the mark.
 * Text on a slope has slanted marks, so a box is not enough.
 */
export type PdfMarkCorners = readonly [PdfMarkPoint, PdfMarkPoint, PdfMarkPoint, PdfMarkPoint]
export type PdfMarkPoint = readonly [number, number]

const SAMPLES_MAX = 400

/** The look of a highlight on its place. The middle brightness is the paper's: letters cover less than half of a line. */
export const pdfMarkLook = (tones: PdfPageTones | null, [a, b, , d]: PdfMarkCorners): PdfMarkLook => {
  if (!tones) return PDF_MARK_ON_LIGHT
  const { width, height, luma } = tones
  // One sample per pixel along both sides of the mark, at the middle of its cell.
  const samples = (to: PdfMarkPoint) => Math.max(1, Math.min(SAMPLES_MAX, Math.ceil(Math.hypot((to[0] - a[0]) * width, (to[1] - a[1]) * height))))
  const along = samples(b)
  const across = samples(d)
  const pixel = (fraction: number, size: number) => Math.max(0, Math.min(size - 1, Math.floor(fraction * size)))
  let dark = 0
  for (let j = 0; j < across; j += 1) {
    const t = (j + 0.5) / across
    for (let i = 0; i < along; i += 1) {
      const s = (i + 0.5) / along
      const x = pixel(a[0] + s * (b[0] - a[0]) + t * (d[0] - a[0]), width)
      const y = pixel(a[1] + s * (b[1] - a[1]) + t * (d[1] - a[1]), height)
      if (luma[y * width + x] < PDF_MARK_DARK_PAPER) dark += 1
    }
  }
  return dark * 2 > along * across ? PDF_MARK_ON_DARK : PDF_MARK_ON_LIGHT
}
