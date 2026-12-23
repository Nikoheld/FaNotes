/**
 * Markdown basics of a text box as positioned lines: headings, bold, italic,
 * inline code, strike-through, the editor's <u>, <mark>, <sup> and <sub>,
 * bullet / numbered / task lists, quotes, tables, fenced
 * code, rules, and word wrapping inside a width. No DOM: a `measure` callback
 * supplies widths, so the same layout serves PDF and DOCX export and tests.
 */
import { latexToLinear } from './omml'
import type { FontFace } from './pdfFonts'

import { findTableBlocksInText, type TableModel } from '../markdownTable'
import { vaultImageLine } from '../vaultImages'

export type TextMeasure = (text: string, face: FontFace, mono: boolean, size: number) => number

export type InlineRun = { text: string; bold: boolean; italic: boolean; mono: boolean; strike: boolean; underline?: boolean; highlight?: boolean; script?: 'sup' | 'sub' }

/** `rise`: how far the run's baseline sits above the line's (super- and subscript), in the unit of `size`. */
export type LaidRun = { x: number; text: string; face: FontFace; mono: boolean; size: number; strike: boolean; width: number; underline?: boolean; highlight?: boolean; rise?: number }

/** Super- and subscript: smaller text, raised or lowered like the screen's `vertical-align`. */
export const SCRIPT_SCALE = 0.72
const scriptRise = (script: InlineRun['script'], size: number) => (script === 'sup' ? size * 0.36 : script === 'sub' ? -size * 0.16 : 0)

/** A drawn figure of a line (the frame of a table row, a task's tick box): points in the box, `y` from the box's content top. */
export type LaidShape = { points: Array<[number, number]>; closed?: boolean; fill?: [number, number, number]; stroke?: [number, number, number]; width?: number }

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
  /** Drawn under the text of this line. */
  shapes?: LaidShape[]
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
  // The first row of a table is bold.
  if (source.includes('|') && findTableBlocksInText(source).length) faces.add('bold')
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
        for (const piece of latexToLinear(match[15] ?? match[16], { before: text[at - 1], after: text[at + match[0].length] })) push(piece.text, { ...flags, italic: Boolean(flags.italic) || Boolean(piece.italic), ...(piece.script ? { script: piece.script } : {}) })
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

const TABLE_SCALE = 0.95
const TABLE_LINE = 1.45
/** Like `.cm-table`: 8px 14px around a cell, no column narrower than 5.5em. Fractions of the text size at 16 px. */
const CELL_PAD_X = 14 / 16
const CELL_PAD_Y = 8 / 16
const CELL_MIN = 5.5
/** Narrow columns: the least space beside the text, and how much of a long word stays on one line (in text sizes). */
const CELL_PAD_LEAST = 0.2
const CELL_WORD = 3
const TABLE_GAP = 0.55
const GRID: [number, number, number] = [0.78, 0.8, 0.84]
const HEADER_FILL: [number, number, number] = [0.91, 0.93, 0.96]
const ACCENT: [number, number, number] = [0.17, 0.42, 0.6]

type Block = { table?: TableModel; done?: boolean; task?: boolean; runs: InlineRun[]; indent: number; marker?: string; size: number; bold?: boolean; quote?: boolean; rule?: boolean; mono?: boolean; gapBefore: number; picture?: { source: string; width: number; height: number } }

const blocksOf = (text: string, baseSize: number, baseBold: boolean, pictures?: PictureSizes): Block[] => {
  const blocks: Block[] = []
  let fenced = false
  let gap = 0
  let ordinal = 0
  const source = text.replace(/\r\n?/gu, '\n')
  const tables = new Map((source.includes('|') ? findTableBlocksInText(source) : []).map((table) => [table.startLine, table]))
  let tableEnd = 0
  for (const [index, line] of source.split('\n').entries()) {
    if (index + 1 <= tableEnd) continue
    const table = tables.get(index + 1)
    if (table) {
      tableEnd = table.endLine
      blocks.push({ table: table.model, runs: [], indent: 0, size: baseSize * TABLE_SCALE, gapBefore: blocks.length ? TABLE_GAP : 0 })
      gap = TABLE_GAP
      ordinal = 0
      continue
    }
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
      const task = bullet[2] !== undefined
      const done = task && bullet[2] !== ' '
      const runs = inlineRuns(bullet[3], { bold: baseBold }).map((run) => (done ? { ...run, strike: true } : run))
      blocks.push({ runs, indent: 1.2 + level * 1.2, ...(task ? { task, done } : { marker: '•' }), size: baseSize, gapBefore })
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

/** Words of `runs` in lines no wider than `room`; an empty text is one empty line. */
const wrapRuns = (runs: readonly InlineRun[], style: { size: number; mono?: boolean }, room: number, measure: TextMeasure): LaidRun[][] => {
  const lines: LaidRun[][] = []
  let line: LaidRun[] = []
  let x = 0
  const flush = (keepEmpty = false) => {
    while (line.length && line[line.length - 1].text.trim() === '') line.pop()
    if (line.length || keepEmpty) lines.push(line)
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
  for (const run of runs) {
    const size = run.script ? style.size * SCRIPT_SCALE : style.size
    const token: Token = { face: faceOf(run.bold, run.italic), mono: run.mono || Boolean(style.mono), strike: run.strike, underline: run.underline, highlight: run.highlight, size, rise: scriptRise(run.script, style.size) }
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
  return lines
}

/** Column widths like a browser's: the natural ones when they fit, else shared out between the narrowest and the natural. */
const columnWidths = (natural: number[], least: number[], floor: number[], room: number): number[] => {
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0)
  const between = (small: number[], large: number[]) => {
    const part = Math.max(0, Math.min(1, (room - total(small)) / Math.max(0.001, total(large) - total(small))))
    return small.map((value, index) => value + (large[index] - value) * part)
  }
  if (total(natural) <= room) return natural
  // No column gets narrower than `floor` (which fits), or its text would run into the next one.
  return total(least) >= room ? between(floor, least) : between(least, natural)
}

/** One line per text line of a row; the first carries the row's frame. */
const layoutTable = (model: TableModel, fullSize: number, baseBold: boolean, top: number, width: number, measure: TextMeasure): { lines: LaidLine[]; height: number } => {
  let size = fullSize
  let padX = CELL_PAD_X * size
  const cellRuns = [model.header, ...model.rows].map((row, index) => row.map((cell) => (
    cell.trim().split(/\s*<br\s*\/?>\s*/iu).map((part) => inlineRuns(part, { bold: baseBold || index === 0 }))
  )))
  const widthOf = (runs: readonly InlineRun[], words: boolean) => {
    const widths = runs.map((run) => (words ? Math.max(0, ...run.text.split(/ +/u).map((word) => measure(word, faceOf(run.bold, run.italic), run.mono, size))) : measure(run.text, faceOf(run.bold, run.italic), run.mono, size)))
    return words ? Math.max(0, ...widths) : widths.reduce((sum, value) => sum + value, 0)
  }
  const columns = model.header.map((_cell, column) => cellRuns.flatMap((row) => row[column] ?? []))
  // Too many columns for the box: first the space beside the text shrinks, then the text.
  const words = () => columns.map((cells) => Math.max(size, Math.min(size * CELL_WORD, Math.max(0, ...cells.map((runs) => widthOf(runs, true))))))
  const narrow = words().reduce((sum, value) => sum + value, 0)
  padX = Math.min(padX, Math.max(CELL_PAD_LEAST * size, (width - narrow) / columns.length / 2))
  const shrink = Math.min(1, width / (narrow + padX * 2 * columns.length))
  size *= shrink
  padX *= shrink
  const padY = CELL_PAD_Y * size
  const floor = words().map((value) => value + padX * 2)
  const natural = columns.map((cells) => Math.max(CELL_MIN * size, padX * 2 + Math.max(0, ...cells.map((runs) => widthOf(runs, false))) + 0.5))
  const least = columns.map((cells, index) => Math.max(floor[index], Math.min(natural[index], padX * 2 + Math.max(size, ...cells.map((runs) => Math.min(widthOf(runs, true), width / columns.length))))))
  const widths = columnWidths(natural, least, floor, width)
  const edges = widths.reduce((sum, value) => [...sum, sum[sum.length - 1] + value], [0])
  const right = edges[edges.length - 1]
  const lineHeight = size * TABLE_LINE
  const lines: LaidLine[] = []
  let y = top
  cellRuns.forEach((row, rowIndex) => {
    const cells = row.map((parts, column) => parts.flatMap((runs) => wrapRuns(runs, { size }, Math.max(size, widths[column] - padX * 2), measure)))
    const count = Math.max(1, ...cells.map((cell) => cell.length))
    const height = count * lineHeight + padY * 2
    const frame: LaidShape[] = [{ points: [[0, y], [right, y], [right, y + height], [0, y + height]], closed: true, stroke: GRID, width: size / 16, ...(rowIndex === 0 ? { fill: HEADER_FILL } : {}) }]
    for (const edge of edges.slice(1, -1)) frame.push({ points: [[edge, y], [edge, y + height]], stroke: GRID, width: size / 16 })
    for (let index = 0; index < count; index += 1) {
      lines.push({
        top: y + padY + index * lineHeight,
        height: lineHeight,
        size,
        runs: cells.flatMap((cell, column) => {
          const words = cell[index] ?? []
          const last = words[words.length - 1]
          const free = widths[column] - padX * 2 - (last ? last.x + last.width : 0)
          const shift = edges[column] + padX + (model.align[column] === 'right' ? free : model.align[column] === 'center' ? free / 2 : 0)
          return words.map((run) => ({ ...run, x: run.x + shift }))
        }),
        ...(index === 0 ? { shapes: frame } : {}),
      })
    }
    y += height
  })
  return { lines, height: y - top }
}

/** The tick box of a task, left of its text, on the middle of its line. */
const taskShapes = (right: number, middle: number, size: number, done: boolean): LaidShape[] => {
  const side = size * 0.82
  const x = right - side
  const y = middle - side / 2
  const box: LaidShape = { points: [[x, y], [x + side, y], [x + side, y + side], [x, y + side]], closed: true, stroke: done ? ACCENT : [0.45, 0.47, 0.52], width: size * 0.075, ...(done ? { fill: ACCENT } : {}) }
  return done ? [box, { points: [[x + side * 0.22, y + side * 0.52], [x + side * 0.42, y + side * 0.72], [x + side * 0.78, y + side * 0.3]], stroke: [1, 1, 1], width: size * 0.11 }] : [box]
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
    if (block.table) {
      const table = layoutTable(block.table, block.size, Boolean(options.bold), cursor, width, measure)
      lines.push(...table.lines)
      cursor += table.height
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
    for (const row of wrapRuns(block.runs, block, room, measure)) {
      lines.push({ top: cursor, height: lineHeight, size: block.size, runs: row.map((run) => ({ ...run, x: run.x + left })), quote: block.quote })
      cursor += lineHeight
    }
    if (block.task) lines[firstIndex].shapes = taskShapes(left - baseSize * 0.3, lines[firstIndex].top + lineHeight / 2, block.size, Boolean(block.done))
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
