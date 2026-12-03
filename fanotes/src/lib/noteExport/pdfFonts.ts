/**
 * Unicode text for exported PDFs: bundled fonts embedded as subsets, with a
 * per-character fallback (the writing fonts have no Greek or math signs, so
 * "x ≤ 1 α" comes from Liberation Sans, which pdf.js ships for the app).
 * Characters no bundled font has (Chinese, Japanese, Korean, emoji ...) are
 * drawn with the system fonts as a picture (`GlyphRaster`), instead of as
 * empty boxes.
 */
import fontkit from '@pdf-lib/fontkit'
import type { PDFDocument, PDFFont, PDFImage } from 'pdf-lib'

export type FontFace = 'regular' | 'bold' | 'italic' | 'boldItalic'
export type FontFamily = 'sans' | 'mono'

/** Reads one font file by its key, e.g. `writing/AtkinsonHyperlegible-Regular.ttf` or `pdfjs/LiberationSans-Bold.ttf`. */
export type FontFileLoader = (key: string) => Promise<Uint8Array>

const FACE_SUFFIX: Record<FontFace, string> = { regular: 'Regular', bold: 'Bold', italic: 'Italic', boldItalic: 'BoldItalic' }

/** Families in fallback order. The first one that has a character's glyph draws it. */
const CHAINS: Record<FontFamily, readonly string[]> = {
  sans: ['writing/AtkinsonHyperlegible', 'pdfjs/LiberationSans'],
  mono: ['writing/CourierPrime', 'writing/AtkinsonHyperlegible', 'pdfjs/LiberationSans'],
}

export const fontFileKey = (stem: string, face: FontFace) => `${stem}-${FACE_SUFFIX[face]}.ttf`

type Entry = { key: string; font: PDFFont; chars: Set<number> }

/** `missing`: no bundled font has these characters. */
export type TextPiece = { text: string; entry: Entry; missing?: boolean }

/** Text as a picture, for characters no bundled font has. Sizes are in units of the font size. */
export type GlyphRaster = {
  /** Advance width of `text` at font size 1. */
  measure(text: string, face: FontFace, mono: boolean): number
  /** A PNG of the text and its box: advance `width`, `ascent` above and `descent` below the baseline. */
  render(text: string, face: FontFace, mono: boolean, color: string): { png: Uint8Array; width: number; ascent: number; descent: number } | null
}

export type RasterText = { image: PDFImage; width: number; ascent: number; descent: number }

const RASTER_PX = 96

/** The renderer's raster: a canvas with the system fonts (Chromium picks a font for every character). */
export const canvasGlyphRaster = (): GlyphRaster | null => {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) return null
  const fontOf = (face: FontFace, mono: boolean, px: number) => `${face === 'italic' || face === 'boldItalic' ? 'italic ' : ''}${face === 'bold' || face === 'boldItalic' ? '700' : '400'} ${px}px ${mono ? 'ui-monospace, monospace' : 'system-ui, sans-serif'}`
  const widths = new Map<string, number>()
  return {
    measure(text, face, mono) {
      const key = `${face}|${mono}|${text}`
      let width = widths.get(key)
      if (width === undefined) {
        context.font = fontOf(face, mono, RASTER_PX)
        width = context.measureText(text).width / RASTER_PX
        if (widths.size < 5000) widths.set(key, width)
      }
      return width
    },
    render(text, face, mono, color) {
      context.font = fontOf(face, mono, RASTER_PX)
      const metrics = context.measureText(text)
      const ascent = Math.max(metrics.fontBoundingBoxAscent || 0, metrics.actualBoundingBoxAscent || 0, RASTER_PX * 0.8)
      const descent = Math.max(metrics.fontBoundingBoxDescent || 0, metrics.actualBoundingBoxDescent || 0, RASTER_PX * 0.2)
      const width = Math.max(1, Math.ceil(metrics.width))
      if (width > 8000) return null
      canvas.width = width
      canvas.height = Math.ceil(ascent + descent)
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.font = fontOf(face, mono, RASTER_PX)
      context.fillStyle = color
      context.textBaseline = 'alphabetic'
      context.fillText(text, 0, ascent)
      const data = canvas.toDataURL('image/png').split(',')[1] ?? ''
      const binary = atob(data)
      const png = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) png[index] = binary.charCodeAt(index)
      return { png, width: metrics.width / RASTER_PX, ascent: ascent / RASTER_PX, descent: descent / RASTER_PX }
    },
  }
}

export class PdfFontBook {
  private readonly entries = new Map<string, Entry>()
  private readonly widths = new Map<string, number>()
  private registered = false
  private readonly rasters = new Map<string, RasterText | null>()

  constructor(
    private readonly doc: PDFDocument,
    private readonly load: FontFileLoader,
    /** Draws characters without a bundled font; null leaves them as the font's empty box. */
    private readonly raster: GlyphRaster | null = canvasGlyphRaster(),
  ) {}

  private register() {
    if (this.registered) return
    this.doc.registerFontkit(fontkit)
    this.registered = true
  }

  private async open(stem: string, face: FontFace): Promise<Entry | null> {
    const key = fontFileKey(stem, face)
    const known = this.entries.get(key)
    if (known) return known
    try {
      this.register()
      const bytes = await this.load(key)
      const font = await this.doc.embedFont(bytes, { subset: true })
      const entry: Entry = { key, font, chars: new Set(font.getCharacterSet()) }
      this.entries.set(key, entry)
      return entry
    } catch {
      return null
    }
  }

  /**
   * Loads what `texts` need. Faces are `faces`; a fallback family loads only
   * when some character is missing from the families before it.
   */
  async prepare(texts: Iterable<string>, family: FontFamily, faces: ReadonlySet<FontFace>) {
    const wanted = new Set<number>()
    for (const text of texts) for (const char of text) wanted.add(char.codePointAt(0)!)
    wanted.delete(10)
    wanted.delete(13)
    wanted.delete(9)
    const faceList = [...new Set<FontFace>(['regular', ...faces])]
    let missing = wanted
    for (const stem of CHAINS[family]) {
      if (!missing.size) break
      for (const face of faceList) await this.open(stem, face)
      const regular = this.entries.get(fontFileKey(stem, 'regular'))
      if (!regular) continue
      const still = new Set<number>()
      for (const code of missing) if (!regular.chars.has(code)) still.add(code)
      missing = still
    }
  }

  /** Splits `text` by the first loaded family that has each character. */
  split(text: string, family: FontFamily, face: FontFace): TextPiece[] {
    const pieces: TextPiece[] = []
    const chain = CHAINS[family]
    let missing = false
    const pick = (code: number): Entry | null => {
      missing = false
      for (const stem of chain) {
        const entry = this.entries.get(fontFileKey(stem, face)) ?? this.entries.get(fontFileKey(stem, 'regular'))
        if (entry?.chars.has(code)) return entry
      }
      // Combining marks and variation selectors (emoji, flags) stay with the character before them.
      missing = !/[\p{M}\u200d\ufe0f]/u.test(String.fromCodePoint(code)) || pieces[pieces.length - 1]?.missing === true
      return this.entries.get(fontFileKey(chain[0], face)) ?? this.entries.get(fontFileKey(chain[0], 'regular')) ?? null
    }
    for (const char of text) {
      const code = char.codePointAt(0)!
      if (code < 32 && code !== 9) continue
      const space = code === 9 || code === 32
      const previous = pieces[pieces.length - 1]
      // A space stays with the text before it: no needless change of font.
      const entry = space && previous ? previous.entry : pick(space ? 32 : code)
      const gap = space && previous ? Boolean(previous.missing) : missing
      if (!entry) continue
      const last = pieces[pieces.length - 1]
      const piece = code === 9 ? ' ' : char
      if (last && last.entry === entry && Boolean(last.missing) === gap) last.text += piece
      else pieces.push(gap ? { text: piece, entry, missing: true } : { text: piece, entry })
    }
    return pieces
  }

  /** Width of `text` at `size`, in the same unit as `size`. */
  width(text: string, family: FontFamily, face: FontFace, size: number): number {
    let total = 0
    for (const piece of this.split(text, family, face)) {
      if (piece.missing && this.raster) {
        total += this.raster.measure(piece.text, face, family === 'mono') * size
        continue
      }
      const key = `${piece.entry.key}|${piece.text}`
      let unit = this.widths.get(key)
      if (unit === undefined) {
        unit = piece.entry.font.widthOfTextAtSize(piece.text, 1000)
        if (this.widths.size < 20_000) this.widths.set(key, unit)
      }
      total += (unit * size) / 1000
    }
    return total
  }

  /** Hex strings for `Tj`, one per piece, with the font that draws it; `raster` for a piece drawn as a picture. */
  encode(text: string, family: FontFamily, face: FontFace, color = '#000'): Array<{ entry: Entry; hex: string; text: string; raster?: RasterText }> {
    return this.split(text, family, face).map((piece) => {
      const raster = piece.missing ? this.rasters.get(rasterKey(piece.text, family, face, color)) : undefined
      return {
        entry: piece.entry,
        text: piece.text,
        hex: piece.entry.font.encodeText(piece.text).toString(),
        ...(raster ? { raster } : {}),
      }
    })
  }

  /**
   * Draws the pieces of `items` no bundled font has as pictures, once per text, style and colour; `encode` then
   * hands them out. Call it after `prepare`, before encoding.
   */
  async prepareRaster(items: Iterable<{ text: string; family: FontFamily; face: FontFace; color: string }>) {
    if (!this.raster) return
    for (const item of items) {
      for (const piece of this.split(item.text, item.family, item.face)) {
        if (!piece.missing) continue
        const key = rasterKey(piece.text, item.family, item.face, item.color)
        if (this.rasters.has(key)) continue
        let drawn: RasterText | null = null
        try {
          const picture = this.raster.render(piece.text, item.face, item.family === 'mono', item.color)
          if (picture) drawn = { image: await this.doc.embedPng(picture.png), width: picture.width, ascent: picture.ascent, descent: picture.descent }
        } catch {
          drawn = null
        }
        this.rasters.set(key, drawn)
      }
    }
  }
}

const rasterKey = (text: string, family: FontFamily, face: FontFace, color: string) => `${family}|${face}|${color}|${text}`

export type { Entry as PdfFontEntry }
