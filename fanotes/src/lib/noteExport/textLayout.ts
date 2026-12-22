/**
 * Markdown basics of a text box as positioned lines: headings, bold, italic,
 * inline code, strike-through, the editor's <u>, <mark>, <sup> and <sub>,
 * bullet / numbered / task lists, quotes, fenced
 * code, rules, and word wrapping inside a width. No DOM: a `measure` callback
 * supplies widths, so the same layout serves PDF and DOCX export and tests.
 */
import { latexToLinear } from './omml'
import type { FontFace } from './pdfFonts'

import { vaultImageLine } from '../vaultImages'

export type TextMeasure = (text: string, face: FontFace, mono: boolean, size: number) => number

export type InlineRun = { text: string; bold: boolean; italic: boolean; mono: boolean; strike: boolean; underline?: boolean; highlight?: boolean; script?: 'sup' | 'sub' }

/** `rise`: how far the run's baseline sits above the line's (super- and subscript), in the unit of `size`. */
export type LaidRun = { x: number; text: string; face: FontFace; mono: boolean; size: number; strike: boolean; width: number; underline?: boolean; highlight?: boolean; rise?: number }

/** Super- and subscript: smaller text, raised or lowered like the screen's `vertical-align`. */
export const SCRIPT_SCALE = 0.72
const scriptRise = (script: InlineRun['script'], size: number) => (script === 'sup' ? size * 0.36 : script === 'sub' ? -size * 0.16 : 0)

export type LaidLine = {
  /** Distance of the line's top from the box's content top. */
  top: number
  height: number
  size: number
  runs: LaidRun[]
  /** A horizontal rule instead of text. */
  rule?: boolean
  /** A quote bar at the left. */
  quote?: boolean
  /** A picture instead of text: its source as written, and its size. */
  picture?: { source: string; width: number; height: number }
}

/** Sizes of the pictures a box shows, by their source as written. One that is not listed stays its alt text. */
export type PictureSizes = ReadonlyMap<string, { width: number; height: number }>

export type LaidText = { lines: LaidLine[]; height: number; plain: string }

const TAG_FLAGS: Record<string, 'bold' | 'italic' | 'strike' | 'underline' | 'highlight' | 'sup' | 'sub'> = {
  b: 'bold', strong: 'bold', i: 'italic', em: 'italic', s: 'strike', del: 'strike', strike: 'strike', u: 'underline', ins: 'underline', mark: 'highlight', sup: 'sup', sub: 'sub',
}

const faceOf = (bold: boolean, italic: boolean): FontFace => (bold ? (italic ? 'boldItalic' : 'bold') : italic ? 'italic' : 'regular')

const INLINE = /(\*\*\*|___)(.+?)\1|(\*\*|__)(.+?)\3|(\*|_)(?=\S)(.+?)(?<=\S)\5|(`+)(.+?)\7|~~(.+?)~~|\[([^\]]*)\]\(([^)]*)\)|<(\/?)(sub|sup|u|ins|mark|b|i|em|strong|s|del|strike|br)\s*\/?>|\\([\\`*_{}[\]()#+\-.!~|<>$])|\$\$([^$\n]+?)\$\$|\$(?![\s$])([^$\n]+?)(?<!\s)\$/gu

/**
 * The characters a text box draws and the faces they use. Math such as `$\\alpha \\le \\beta$` is drawn as "α ≤ β"
 * with italic letters, so fonts have to be chosen from the drawn runs, not from the Markdown source.
 */
export const drawnFieldText = (source: string): { text: string; faces: Set<FontFace> } => {
  const faces = new Set<FontFace>()
  const text = source.split('\n').map((line) => inlineRuns(line.replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/u, '')).map((run) => {
    if (!run.mono) faces.add(faceOf(run.bold, run.italic))
    return run.text
  }).join('')).join('\n')
  return { text, faces }
}

/** Splits one line of Markdown into styled runs. */
export const inlineRuns = (source: string, base: { bold?: boolean; italic?: boolean } = {}): InlineRun[] => {
  const runs: InlineRun[] = []
  const push = (text: string, flags: Partial<InlineRun>) => {
    if (!text) return
    runs.push({ text, bold: Boolean(base.bold), italic: Boolean(base.italic), mono: false, strike: false, ...flags })
  }
  const walk = (text: string, initial: Partial<InlineRun>) => {
    let flags = initial
    let last = 0
    for (const match of text.matchAll(INLINE)) {
      const at = match.index ?? 0
      // CommonMark: `_` inside a word is no emphasis ("my_var_name"); the text stays literal.
      if (match[1] === '___' || match[3] === '__' || match[5] === '_') {
        const before = text[at - 1]
        const after = text[at + match[0].length]
        if ((before && /[\p{L}\p{N}]/u.test(before)) || (after && /[\p{L}\p{N}]/u.test(after))) continue
      }
      push(text.slice(last, at), flags)
      last = at + match[0].length
      if (match[1]) {
        walk(match[2], { ...flags, bold: true, italic: true })
      } else if (match[3]) {
        walk(match[4], { ...flags, bold: true })
      } else if (match[5]) {
        walk(match[6], { ...flags, italic: true })
      } else if (match[7]) {
        push(match[8], { ...flags, mono: true })
      } else if (match[9] !== undefined) {
        walk(match[9], { ...flags, strike: true })
      } else if (match[10] !== undefined) {
        walk(match[10] || match[11], flags)
      } else if (match[13] !== undefined) {
        // An inline tag switches its format on or off for the text after it.
        const key = TAG_FLAGS[match[13].toLowerCase()]
        if (key) {
          const on = !match[12]
          if (key === 'sup' || key === 'sub') flags = { ...flags, script: on ? key : undefined }
          else flags = { ...flags, [key]: on }
        }
      } else if (match[14] !== undefined) {
        push(match[14], flags)
      } else if (match[15] !== undefined || match[16] !== undefined) {
        // A formula: KaTeX on screen, readable linear text here (fraction a/b, raised exponents, Greek letters).
        for (const piece of latexToLinear(match[15] ?? match[16])) push(piece.text, { ...flags, italic: Boolean(flags.italic) || Boolean(piece.italic), ...(piece.script ? { script: piece.script } : {}) })
      }
    }
    push(text.slice(last), flags)
  }
  walk(source, {})
  return runs
}

export const plainTextOf = (source: string) => source
  .split('\n')
  .map((line) => inlineRuns(line.replace(/^(\s*)(?:#{1,6}\s+|>\s?)/u, '$1')).map((run) => run.text).join(''))
  .join('\n')

const HEADING_SCALE = [1.5, 1.28, 1.12, 1, 1, 1]
const LINE_HEIGHT = 1.35
const BLOCK_GAP = 0.45
/** Space above and below a picture, like on screen (`.cm-live-image`). */
const PICTURE_MARGIN = 6

type Block = { runs: InlineRun[]; indent: number; marker?: string; size: number; bold?: boolean; quote?: boolean; rule?: boolean; mono?: boolean; gapBefore: number; picture?: { source: string; width: number; height: number } }

const blocksOf = (text: string, baseSize: number, baseBold: boolean, pictures?: PictureSizes): Block[] => {
  const blocks: Block[] = []
  let fenced = false
  let gap = 0
  let ordinal = 0
  for (const line of text.replace(/\r\n?/gu, '\n').split('\n')) {
    if (/^\s*(```|~~~)/u.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) {
      blocks.push({ runs: [{ text: line, bold: false, italic: false, mono: true, strike: false }], indent: 0.6, size: baseSize * 0.92, mono: true, gapBefore: 0 })
      continue
    }
    if (!line.trim()) {
      gap = BLOCK_GAP
      ordinal = 0
      continue
    }
    const gapBefore = blocks.length ? gap : 0
    gap = 0
    const source = pictures?.size ? vaultImageLine(line)?.source : undefined
    const size = source === undefined ? undefined : pictures?.get(source)
    if (source !== undefined && size) {
      blocks.push({ runs: [], indent: 0, size: baseSize, gapBefore, picture: { source, ...size } })
      continue
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/u.test(line)) {
      blocks.push({ runs: [], indent: 0, size: baseSize, rule: true, gapBefore: gapBefore + 0.2 })
      continue
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u.exec(line)
    if (heading) {
      const size = baseSize * HEADING_SCALE[heading[1].length - 1]
      blocks.push({ runs: inlineRuns(heading[2], { bold: true }), indent: 0, size, bold: true, gapBefore: Math.max(gapBefore, blocks.length ? 0.2 : 0) })
      continue
    }
    const quote = /^\s{0,3}>\s?(.*)$/u.exec(line)
    if (quote) {
      blocks.push({ runs: inlineRuns(quote[1], { italic: false }), indent: 0.9, size: baseSize, quote: true, gapBefore })
      continue
    }
    const bullet = /^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/u.exec(line)
    if (bullet) {
      const level = Math.floor(bullet[1].replace(/\t/gu, '  ').length / 2)
      const marker = bullet[2] === undefined ? '•' : bullet[2] === ' ' ? '[ ]' : '[x]'
      blocks.push({ runs: inlineRuns(bullet[3], { bold: baseBold }), indent: 1.2 + level * 1.2, marker, size: baseSize, gapBefore })
      continue
    }
    const numbered = /^(\s*)(\d+)[.)]\s+(.*)$/u.exec(line)
    if (numbered) {
      const level = Math.floor(numbered[1].replace(/\t/gu, '  ').length / 2)
      ordinal = Number(numbered[2])
      blocks.push({ runs: inlineRuns(numbered[3], { bold: baseBold }), indent: 1.4 + level * 1.2, marker: `${ordinal}.`, size: baseSize, gapBefore })
      continue
    }
    blocks.push({ runs: inlineRuns(line.replace(/^\s+/u, ''), { bold: baseBold }), indent: 0, size: baseSize, gapBefore })
  }
  return blocks
}

/**
 * Lays Markdown out in `width` (same unit as `baseSize`). The result's `top`
 * values are relative to the box's content top.
 */
export const layoutMarkdown = (
  text: string,
  width: number,
  baseSize: number,
  measure: TextMeasure,
  options: { bold?: boolean; pictures?: PictureSizes } = {},
): LaidText => {
  const lines: LaidLine[] = []
  let cursor = 0
  for (const block of blocksOf(text, baseSize, Boolean(options.bold), options.pictures)) {
    cursor += block.gapBefore * baseSize
    const lineHeight = block.size * LINE_HEIGHT
    if (block.picture) {
      const shrink = Math.min(1, width / Math.max(1, block.picture.width))
      const picture = { source: block.picture.source, width: block.picture.width * shrink, height: block.picture.height * shrink }
      lines.push({ top: cursor + PICTURE_MARGIN, height: picture.height, size: block.size, runs: [], picture })
      cursor += picture.height + PICTURE_MARGIN * 2
      continue
    }
    if (block.rule) {
      lines.push({ top: cursor, height: lineHeight, size: block.size, runs: [], rule: true })
      cursor += lineHeight
      continue
    }
    const left = block.indent * baseSize
    const room = Math.max(baseSize * 2, width - left)
    const firstIndex = lines.length
    let line: LaidRun[] = []
    let x = 0
    const flush = (keepEmpty = false) => {
      while (line.length && line[line.length - 1].text.trim() === '') line.pop()
      if (line.length || keepEmpty) {
        lines.push({ top: cursor, height: lineHeight, size: block.size, runs: line.map((run) => ({ ...run, x: run.x + left })), quote: block.quote })
        cursor += lineHeight
      }
      line = []
      x = 0
    }
    type Token = { face: FontFace; mono: boolean; strike: boolean; underline?: boolean; highlight?: boolean; size: number; rise: number }
    const put = (token: Token, piece: string) => {
      const w = measure(piece, token.face, token.mono, token.size)
      line.push({
        x, text: piece, face: token.face, mono: token.mono, size: token.size, strike: token.strike, width: w,
        ...(token.underline ? { underline: true } : {}),
        ...(token.highlight ? { highlight: true } : {}),
        ...(token.rise ? { rise: token.rise } : {}),
      })
      x += w
    }
    let any = false
    for (const run of block.runs) {
      const size = run.script ? block.size * SCRIPT_SCALE : block.size
      const token: Token = { face: faceOf(run.bold, run.italic), mono: run.mono || Boolean(block.mono), strike: run.strike, underline: run.underline, highlight: run.highlight, size, rise: scriptRise(run.script, block.size) }
      for (const part of run.text.split(/( +)/u)) {
        if (!part) continue
        any = true
        if (part[0] === ' ') {
          if (x > 0) put(token, part)
          continue
        }
        const w = measure(part, token.face, token.mono, token.size)
        if (x + w > room && x > 0) flush()
        if (w > room) {
          // overflow-wrap: anywhere
          let chunk = ''
          for (const char of part) {
            if (chunk && measure(chunk + char, token.face, token.mono, token.size) > room) {
              put(token, chunk)
              flush()
              chunk = ''
            }
            chunk += char
          }
          if (chunk) put(token, chunk)
          continue
        }
        put(token, part)
      }
    }
    flush(!any)
    if (block.marker && lines.length > firstIndex) {
      const markerWidth = measure(block.marker, 'regular', false, block.size)
      lines[firstIndex].runs.unshift({
        x: Math.max(0, left - markerWidth - baseSize * 0.35),
        text: block.marker,
        face: 'regular',
        mono: false,
        size: block.size,
        strike: false,
        width: markerWidth,
      })
    }
  }
  return { lines, height: cursor, plain: plainTextOf(text) }
}
