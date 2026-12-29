/**
 * Reads a pdf.js operator list and the page's text into the detector's geometry: thin axis-parallel strokes
 * (stroked segments, thin filled bars, rectangle outlines), runs of underscores or dots in the text, and the
 * occupancy map of everything else that is printed. Pure: runs in the worker and in the node check.
 */
import type { ExerciseSpan } from './exercises'
import { applyMatrix, multiply, Occupancy, type HSegment, type Matrix, type PageGeometry, type VSegment } from './geometry'

/** The operator codes this reader needs (`OPS` of pdfjs-dist; passed in so the worker does not load pdf.js). */
export const PDF_FORM_OP_NAMES = [
  'save', 'restore', 'transform', 'constructPath', 'stroke', 'closeStroke', 'fill', 'eoFill', 'fillStroke', 'eoFillStroke',
  'closeFillStroke', 'closeEOFillStroke', 'endPath', 'setLineWidth', 'setDash', 'paintImageXObject', 'paintInlineImageXObject',
  'paintImageMaskXObject', 'paintImageMaskXObjectGroup', 'paintFormXObjectBegin', 'paintFormXObjectEnd', 'beginGroup', 'endGroup',
  'setFont', 'showText', 'setFillRGBColor', 'setStrokeRGBColor', 'setFillTransparent', 'setStrokeTransparent', 'setFillColorN',
  'setStrokeColorN', 'shadingFill', 'rawFillPath',
] as const
export type PdfFormOpCodes = Partial<Record<(typeof PDF_FORM_OP_NAMES)[number], number>>

export const pdfFormOpCodes = (ops: Record<string, number>): PdfFormOpCodes => {
  const codes: PdfFormOpCodes = {}
  for (const name of PDF_FORM_OP_NAMES) if (typeof ops[name] === 'number') codes[name] = ops[name]
  return codes
}

export type PdfFormOperatorList = { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }
/** `dingbats`: the item is set in a symbol font of boxes and marks (Wingdings, Zapf Dingbats), see pdfFormDingbatFonts. */
export type PdfFormTextItem = { str: string; transform: ArrayLike<number>; width: number; height: number; fontName?: string; dingbats?: boolean }

/** Fonts whose letters and private-use codes are pictures (check boxes among them). Symbol is not one of them. */
const DINGBAT_FONT = /wingding|dingbat|webding/iu

/** The page's fonts as pdf.js keeps them once the operator list is loaded (`page.commonObjs`). */
export type PdfFormFontObjects = { has: (id: string) => boolean; get: (id: string) => unknown }

/** Font ids (the `fontName` of text items) that are dingbat fonts, read from the real font names. */
export const pdfFormDingbatFonts = (objects: PdfFormFontObjects | null | undefined, ids: Iterable<string | undefined>): Set<string> => {
  const found = new Set<string>()
  if (!objects) return found
  for (const id of new Set(ids)) {
    if (!id) continue
    try {
      if (!objects.has(id)) continue
      const font = objects.get(id) as { name?: unknown } | null
      if (typeof font?.name === 'string' && DINGBAT_FONT.test(font.name)) found.add(id)
    } catch {
      // A font that is not loaded (yet) is not taken for a dingbat font.
    }
  }
  return found
}

/** Advance widths (em) of the glyphs a page shows, per font name, so underscores inside a text item can be placed. */
export type PdfFormGlyphWidths = Record<string, Record<string, number>>

/**
 * The operators the reader looks at, and the glyph widths taken out of the text operators. Run in the window
 * before the list goes to the worker: text operators carry one object per glyph and would be most of the clone.
 */
export const slimOperatorList = (operators: PdfFormOperatorList | null, ops: PdfFormOpCodes): { operators: { fnArray: number[]; argsArray: unknown[] }; glyphWidths: PdfFormGlyphWidths } => {
  const fnArray: number[] = []
  const argsArray: unknown[] = []
  const glyphWidths: PdfFormGlyphWidths = {}
  if (!operators) return { operators: { fnArray, argsArray }, glyphWidths }
  const wanted = new Set<number>()
  for (const [name, code] of Object.entries(ops)) if (name !== 'showText' && name !== 'setFont' && typeof code === 'number') wanted.add(code)
  let font = ''
  const count = operators.fnArray.length
  for (let index = 0; index < count; index += 1) {
    const fn = operators.fnArray[index]
    if (wanted.has(fn)) {
      fnArray.push(fn)
      argsArray.push(operators.argsArray[index])
    } else if (fn === ops.setFont) {
      const args = operators.argsArray[index] as unknown[] | null
      font = typeof args?.[0] === 'string' ? args[0] : ''
    } else if (fn === ops.showText && font) {
      const args = operators.argsArray[index] as unknown[] | null
      const glyphs = Array.isArray(args?.[0]) ? args?.[0] as Array<{ unicode?: unknown; width?: unknown } | number> : []
      const widths = (glyphWidths[font] ??= {})
      for (const glyph of glyphs) {
        if (glyph && typeof glyph === 'object' && typeof glyph.unicode === 'string' && typeof glyph.width === 'number' && glyph.width > 0 && widths[glyph.unicode] === undefined) widths[glyph.unicode] = glyph.width / 1000
      }
    }
  }
  return { operators: { fnArray, argsArray }, glyphWidths }
}

export type VectorInput = {
  operators: PdfFormOperatorList | null
  /** From `slimOperatorList`; without it the widths are read from the list's own text operators. */
  glyphWidths?: PdfFormGlyphWidths
  ops: PdfFormOpCodes
  text: readonly PdfFormTextItem[]
  /** Unrotated page space (PDF user units) to view points at the detection turn (`viewport.transform` at scale 1). */
  base: ArrayLike<number>
  width: number
  height: number
}

const MAX_SEGMENTS = 8000
/** Strokes thicker than this are bars, not rules. */
const MAX_RULE_THICKNESS = 3.2
const AXIS_SLACK = 0.4

type State = { ctm: Matrix; lineWidth: number; stroke: number | null; fill: number | null; dashed: boolean }

/** 0 (black) to 1 (white); null when the paint is invisible. Patterns count as dark. */
const luminance = (args: unknown): number => {
  const list = Array.isArray(args) ? args : []
  const first = list[0]
  if (typeof first === 'string' && /^#[0-9a-f]{6}$/iu.test(first)) {
    const value = parseInt(first.slice(1), 16)
    return (((value >> 16) & 255) * 0.299 + ((value >> 8) & 255) * 0.587 + (value & 255) * 0.114) / 255
  }
  if (typeof first === 'number' && typeof list[1] === 'number' && typeof list[2] === 'number') {
    const scale = first > 1 || (list[1] as number) > 1 || (list[2] as number) > 1 ? 255 : 1
    return (first * 0.299 + (list[1] as number) * 0.587 + (list[2] as number) * 0.114) / scale
  }
  return 0
}

/** Paint this light on white paper is a background, not a mark. */
const FAINT = 0.9

// Rough advance widths (em) for characters whose font did not tell: enough to split "Name: ____" in the right place.
const fallbackAdvance = (char: string): number => {
  if (char === ' ' || char === '.' || char === ',' || char === ':' || char === ';' || char === '!' || char === '|' || char === "'") return 0.278
  if (char === '_') return 0.556
  if (char === '…') return 1
  if ('iljtfrI()[]/-'.includes(char)) return 0.3
  if ('mwMW'.includes(char)) return 0.82
  if (char >= '0' && char <= '9') return 0.556
  if (char >= 'A' && char <= 'Z') return 0.67
  return 0.52
}

/**
 * Empty check boxes typed as characters: ballot box, white squares, shadowed squares. Ticked ones (☑, ☒) are
 * already filled in. In a dingbat font the boxes come out as plain letters or private-use codes (Zapf Dingbats
 * o, q, r; Wingdings o, q, r, ¨ or U+F06F, U+F071, U+F072, U+F0A8). Only there: in Symbol the same codes are ο, θ
 * and ♦, and an "o" is a letter everywhere else.
 */
const BALLOT = new Set(['☐', '□', '▢', '◻', '⬜', '❏', '❐', '❑', '❒'])
const DINGBAT_BALLOT = new Set(['o', 'q', 'r', '\u00A8', '\uF06F', '\uF071', '\uF072', '\uF0A8'])

const PLACEHOLDER = /^\s*(?:\?|…|\.{2,3})\s*$/u

const LEADER = /_{3,}|(?:_ ){3,}_?|[.…]{4,}|(?:\. ){4,}\.?/gu

export type VectorGeometry = PageGeometry & {
  spans: ExerciseSpan[]
  /** Segments were dropped because the page holds more strokes than a form does. */
  overflow: boolean
}

export const readVectorGeometry = (input: VectorInput): VectorGeometry => {
  const width = Math.max(1, input.width)
  const height = Math.max(1, input.height)
  const ink = new Occupancy(width, height)
  const h: HSegment[] = []
  const v: VSegment[] = []
  const boxes: NonNullable<PageGeometry['boxes']> = []
  let overflow = false
  let scanLike = false
  const base = Array.from(input.base).slice(0, 6) as Matrix
  const ops = input.ops
  const glyphWidths = new Map<string, Map<string, number>>()
  for (const [name, widths] of Object.entries(input.glyphWidths ?? {})) glyphWidths.set(name, new Map(Object.entries(widths)))

  const addH = (x0: number, x1: number, y: number, t: number, extra: Partial<HSegment> = {}) => {
    if (h.length + v.length >= MAX_SEGMENTS) { overflow = true; return }
    h.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y, t, ...extra })
  }
  const addV = (y0: number, y1: number, x: number, t: number) => {
    if (h.length + v.length >= MAX_SEGMENTS) { overflow = true; return }
    v.push({ y0: Math.min(y0, y1), y1: Math.max(y0, y1), x, t })
  }
  /** One straight stroke in view points. */
  const stroke = (x0: number, y0: number, x1: number, y1: number, t: number) => {
    const dx = Math.abs(x1 - x0)
    const dy = Math.abs(y1 - y0)
    if (t > MAX_RULE_THICKNESS) {
      ink.markArt(Math.min(x0, x1) - t / 2, Math.min(y0, y1) - t / 2, Math.max(x0, x1) + t / 2, Math.max(y0, y1) + t / 2)
      return
    }
    if (dy <= AXIS_SLACK && dx >= dy) addH(x0, x1, (y0 + y1) / 2, t)
    else if (dx <= AXIS_SLACK) addV(y0, y1, (x0 + x1) / 2, t)
    else ink.markArtLine(x0, y0, x1, y1)
  }

  const paintKinds = new Map<number, { stroke: boolean; fill: boolean; close: boolean }>()
  const kind = (name: keyof PdfFormOpCodes, value: { stroke: boolean; fill: boolean; close: boolean }) => {
    const code = ops[name]
    if (typeof code === 'number') paintKinds.set(code, value)
  }
  kind('stroke', { stroke: true, fill: false, close: false })
  kind('closeStroke', { stroke: true, fill: false, close: true })
  kind('fill', { stroke: false, fill: true, close: true })
  kind('eoFill', { stroke: false, fill: true, close: true })
  kind('rawFillPath', { stroke: false, fill: true, close: true })
  kind('fillStroke', { stroke: true, fill: true, close: false })
  kind('eoFillStroke', { stroke: true, fill: true, close: false })
  kind('closeFillStroke', { stroke: true, fill: true, close: true })
  kind('closeEOFillStroke', { stroke: true, fill: true, close: true })

  type Sub = { points: Array<[number, number]>; closed: boolean; curved: boolean }
  const drawSubpath = (sub: Sub, paint: { stroke: boolean; fill: boolean; close: boolean }, state: State) => {
    const { points } = sub
    if (!points.length) return
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity
    for (const [x, y] of points) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y }
    const boxW = maxX - minX
    const boxH = maxY - minY
    const scale = Math.sqrt(Math.abs(state.ctm[0] * state.ctm[3] - state.ctm[1] * state.ctm[2])) || 1
    const thickness = Math.max(0.3, state.lineWidth * scale)
    const closed = sub.closed || paint.close
    const edges: Array<[number, number, number, number]> = []
    for (let index = 1; index < points.length; index += 1) edges.push([points[index - 1][0], points[index - 1][1], points[index][0], points[index][1]])
    if (closed && points.length > 2) {
      const last = points[points.length - 1]
      if (Math.abs(last[0] - points[0][0]) > 0.01 || Math.abs(last[1] - points[0][1]) > 0.01) edges.push([last[0], last[1], points[0][0], points[0][1]])
    }
    const axisParallel = edges.every(([x0, y0, x1, y1]) => Math.abs(x1 - x0) <= AXIS_SLACK || Math.abs(y1 - y0) <= AXIS_SLACK)
    // A rectangle, or a rectangle with rounded corners: straight axis-parallel edges cover most of its box.
    const straight = (horizontal: boolean) => edges.reduce((sum, [x0, y0, x1, y1]) => sum + (horizontal ? (Math.abs(y1 - y0) <= AXIS_SLACK ? Math.abs(x1 - x0) : 0) : (Math.abs(x1 - x0) <= AXIS_SLACK ? Math.abs(y1 - y0) : 0)), 0)
    const isRect = closed && boxW > 0.2 && boxH > 0.2 && (sub.curved
      ? straight(true) >= boxW * 1.2 && straight(false) >= boxH * 1.2
      : axisParallel && edges.length >= 4 && edges.length <= 6)

    if (paint.fill && state.fill !== null) {
      const dark = state.fill < FAINT
      if (isRect && !sub.curved && dark) {
        const thin = Math.min(boxW, boxH)
        if (thin <= MAX_RULE_THICKNESS && Math.max(boxW, boxH) >= thin * 3) {
          // A thin filled bar is how word processors draw rules and table borders.
          if (boxW >= boxH) addH(minX, maxX, (minY + maxY) / 2, boxH)
          else addV(minY, maxY, (minX + maxX) / 2, boxW)
        } else if (boxW <= MAX_RULE_THICKNESS && boxH <= MAX_RULE_THICKNESS) {
          addH(minX, maxX, (minY + maxY) / 2, boxH)
        } else {
          ink.markArt(minX, minY, maxX, maxY)
        }
      } else if (dark) {
        if (boxW <= MAX_RULE_THICKNESS && boxH <= MAX_RULE_THICKNESS) addH(minX, maxX, (minY + maxY) / 2, Math.max(0.3, boxH))
        else if (boxW <= 80 && boxH <= 80) ink.markArt(minX, minY, maxX, maxY)
        else for (const [x0, y0, x1, y1] of edges) ink.markArtLine(x0, y0, x1, y1)
      }
    }
    if (paint.stroke && state.stroke !== null && state.stroke < FAINT) {
      if (sub.curved && isRect) {
        stroke(minX, minY, maxX, minY, thickness)
        stroke(minX, maxY, maxX, maxY, thickness)
        stroke(minX, minY, minX, maxY, thickness)
        stroke(maxX, minY, maxX, maxY, thickness)
      } else if (sub.curved) {
        if (boxW <= MAX_RULE_THICKNESS && boxH <= MAX_RULE_THICKNESS) addH(minX, maxX, (minY + maxY) / 2, Math.max(0.3, boxH))
        else for (const [x0, y0, x1, y1] of edges) ink.markArtLine(x0, y0, x1, y1)
      } else if (edges.length === 0 || (boxW < 0.05 && boxH < 0.05)) {
        // A zero-length stroke with round caps: one dot of a dotted line.
        if (thickness <= MAX_RULE_THICKNESS) addH(minX - thickness / 2, maxX + thickness / 2, minY, thickness)
      } else {
        for (const [x0, y0, x1, y1] of edges) stroke(x0, y0, x1, y1, thickness)
      }
    }
  }

  const drawPath = (data: ArrayLike<number>, paint: { stroke: boolean; fill: boolean; close: boolean }, state: State) => {
    let sub: Sub | null = null
    const flush = () => { if (sub) drawSubpath(sub, paint, state); sub = null }
    const point = (x: number, y: number): [number, number] => applyMatrix(state.ctm, x, y)
    for (let index = 0; index < data.length;) {
      const op = data[index]
      if (op === 0) {
        flush()
        sub = { points: [point(data[index + 1], data[index + 2])], closed: false, curved: false }
        index += 3
      } else if (op === 1) {
        if (!sub) sub = { points: [], closed: false, curved: false }
        sub.points.push(point(data[index + 1], data[index + 2]))
        index += 3
      } else if (op === 2) {
        if (!sub) sub = { points: [], closed: false, curved: false }
        sub.curved = true
        sub.points.push(point(data[index + 1], data[index + 2]), point(data[index + 3], data[index + 4]), point(data[index + 5], data[index + 6]))
        index += 7
      } else if (op === 3) {
        if (!sub) sub = { points: [], closed: false, curved: false }
        sub.curved = true
        sub.points.push(point(data[index + 1], data[index + 2]), point(data[index + 3], data[index + 4]))
        index += 5
      } else if (op === 4) {
        if (sub) sub.closed = true
        flush()
        index += 1
      } else {
        // An operator this reader does not know: the rest of the path cannot be trusted.
        break
      }
    }
    flush()
  }

  const image = (ctm: Matrix) => {
    const corners = [applyMatrix(ctm, 0, 0), applyMatrix(ctm, 1, 0), applyMatrix(ctm, 0, 1), applyMatrix(ctm, 1, 1)]
    const xs = corners.map((corner) => corner[0])
    const ys = corners.map((corner) => corner[1])
    const x0 = Math.max(0, Math.min(...xs)); const x1 = Math.min(width, Math.max(...xs))
    const y0 = Math.max(0, Math.min(...ys)); const y1 = Math.min(height, Math.max(...ys))
    if (x1 <= x0 || y1 <= y0) return
    // A picture over most of the page is a scan (or a letterhead): the bitmap reader decides, not this map.
    if ((x1 - x0) * (y1 - y0) >= width * height * 0.45) scanLike = true
    else ink.markArt(x0, y0, x1, y1)
  }

  const operators = input.operators
  if (operators) {
    const stack: State[] = []
    let state: State = { ctm: base, lineWidth: 1, stroke: 0, fill: 0, dashed: false }
    let font = ''
    const count = operators.fnArray.length
    for (let index = 0; index < count; index += 1) {
      const fn = operators.fnArray[index]
      const args = operators.argsArray[index] as unknown[] | null
      if (fn === ops.save) stack.push({ ...state })
      else if (fn === ops.restore) state = stack.pop() ?? state
      else if (fn === ops.transform) {
        if (args && args.length >= 6) state = { ...state, ctm: multiply(state.ctm, [Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]), Number(args[4]), Number(args[5])]) }
      } else if (fn === ops.paintFormXObjectBegin) {
        stack.push({ ...state })
        const matrix = args?.[0] as ArrayLike<number> | null | undefined
        if (matrix && matrix.length >= 6) state = { ...state, ctm: multiply(state.ctm, Array.from(matrix).slice(0, 6) as Matrix) }
      } else if (fn === ops.beginGroup) stack.push({ ...state })
      else if (fn === ops.paintFormXObjectEnd || fn === ops.endGroup) state = stack.pop() ?? state
      else if (fn === ops.setLineWidth) state = { ...state, lineWidth: Number(args?.[0]) || 0 }
      else if (fn === ops.setDash) state = { ...state, dashed: Array.isArray(args?.[0]) && (args?.[0] as unknown[]).length > 0 }
      else if (fn === ops.setStrokeRGBColor) state = { ...state, stroke: luminance(args) }
      else if (fn === ops.setFillRGBColor) state = { ...state, fill: luminance(args) }
      else if (fn === ops.setStrokeColorN) state = { ...state, stroke: 0 }
      else if (fn === ops.setFillColorN) state = { ...state, fill: 0 }
      else if (fn === ops.setStrokeTransparent) state = { ...state, stroke: null }
      else if (fn === ops.setFillTransparent) state = { ...state, fill: null }
      else if (fn === ops.constructPath) {
        const paint = paintKinds.get(Number(args?.[0]))
        const holder = args?.[1] as ArrayLike<unknown> | null | undefined
        const data = holder && holder.length ? holder[0] as ArrayLike<number> | null : null
        if (paint && data && typeof data.length === 'number') drawPath(data, paint, state)
      } else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) image(state.ctm)
      else if (fn === ops.paintImageMaskXObjectGroup) {
        for (const entry of (Array.isArray(args?.[0]) ? args?.[0] as Array<{ transform?: ArrayLike<number> }> : [])) {
          if (entry?.transform && entry.transform.length >= 6) image(multiply(state.ctm, Array.from(entry.transform).slice(0, 6) as Matrix))
        }
      } else if (fn === ops.setFont) font = typeof args?.[0] === 'string' ? args[0] : ''
      else if (fn === ops.showText && font) {
        // Advance widths of the glyphs this page shows, so a run of underscores inside a text item can be placed.
        let widths = glyphWidths.get(font)
        if (!widths) { widths = new Map(); glyphWidths.set(font, widths) }
        for (const glyph of (Array.isArray(args?.[0]) ? args?.[0] as Array<{ unicode?: unknown; width?: unknown } | number> : [])) {
          if (glyph && typeof glyph === 'object' && typeof glyph.unicode === 'string' && typeof glyph.width === 'number' && glyph.width > 0 && !widths.has(glyph.unicode)) widths.set(glyph.unicode, glyph.width / 1000)
        }
      }
    }
  }

  // ---- text ---------------------------------------------------------------
  const heights: number[] = []
  const spans: ExerciseSpan[] = []
  const linear: Matrix = [base[0], base[1], base[2], base[3], 0, 0]
  // Short numbers standing alone: a dot leader that runs into one is a contents list, not a blank to fill in.
  const pageNumbers: Array<[number, number]> = []
  for (const item of input.text) {
    if (typeof item.str === 'string' && /^\s*\d{1,4}\s*$/u.test(item.str)) pageNumbers.push(applyMatrix(base, Number(item.transform[4]), Number(item.transform[5])))
  }
  for (const item of input.text) {
    const str = typeof item.str === 'string' ? item.str : ''
    if (!str.trim() || !(item.width > 0)) continue
    const t = item.transform
    const [ox, oy] = applyMatrix(base, Number(t[4]), Number(t[5]))
    const alongLength = Math.hypot(Number(t[0]), Number(t[1])) || 1
    const upLength = Math.hypot(Number(t[2]), Number(t[3])) || 1
    const [ax, ay] = applyMatrix(linear, Number(t[0]) / alongLength, Number(t[1]) / alongLength)
    const [ux, uy] = applyMatrix(linear, Number(t[2]) / upLength, Number(t[3]) / upLength)
    const size = item.height > 0 ? item.height : upLength
    const upright = Math.abs(ay) < 0.02 && ax > 0 && uy < 0
    if (upright && spans.length <= 4000) spans.push({ x: ox, end: ox + item.width, y: oy, size, font: item.fontName, text: str.trim() })
    // A lone question mark or ellipsis (a table cell "?") is a placeholder: the place is still blank.
    if (PLACEHOLDER.test(str)) continue
    if (!upright) {
      const corners = [[0, -0.2], [item.width, -0.2], [0, 0.8], [item.width, 0.8]].map(([along, up]) => [ox + ax * along + ux * up * size, oy + ay * along + uy * up * size])
      ink.markText(Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1])))
      continue
    }
    heights.push(size)
    const widths = item.fontName ? glyphWidths.get(item.fontName) : undefined
    const chars = Array.from(str)
    const advances = chars.map((char) => widths?.get(char) ?? fallbackAdvance(char))
    const total = advances.reduce((sum, value) => sum + value, 0) || 1
    const offsets: number[] = [0]
    for (const value of advances) offsets.push(offsets[offsets.length - 1] + (value / total) * item.width)
    // Character index of every UTF-16 unit, for the regular expression's offsets.
    const unitToChar: number[] = []
    chars.forEach((char, index) => { for (let unit = 0; unit < char.length; unit += 1) unitToChar.push(index) })
    unitToChar.push(chars.length)
    const mark = (from: number, to: number) => {
      // Leading and trailing blanks print nothing.
      while (from < to && !chars[from].trim()) from += 1
      while (to > from && !chars[to - 1].trim()) to -= 1
      if (to > from) ink.markText(ox + offsets[from], oy - size * 0.72, ox + offsets[to], oy + size * 0.12)
    }
    chars.forEach((char, index) => {
      if (!(BALLOT.has(char) || (item.dingbats && DINGBAT_BALLOT.has(char))) || boxes.length >= 400) return
      // The square of a ballot box is about 0.72 em, centred in its advance, standing on the baseline.
      const side = size * 0.72
      const middle = ox + (offsets[index] + offsets[index + 1]) / 2
      boxes.push({ x0: middle - side / 2, y0: oy - side, x1: middle + side / 2, y1: oy })
    })
    let cursor = 0
    LEADER.lastIndex = 0
    for (let match = LEADER.exec(str); match; match = LEADER.exec(str)) {
      const from = unitToChar[match.index]
      let to = unitToChar[match.index + match[0].length]
      while (to > from && !chars[to - 1].trim()) to -= 1
      mark(cursor, from)
      cursor = to
      const underscore = match[0].includes('_')
      if (!underscore) {
        const end = ox + offsets[to]
        const runsIntoNumber = /^\s*\d{1,4}\s*$/u.test(str.slice(match.index + match[0].length))
          || pageNumbers.some(([x, y]) => Math.abs(y - oy) < 2.5 && x > end - 3 && x < end + 18)
        if (runsIntoNumber) continue
      }
      // The underscore of the usual fonts lies about a tenth of an em under the baseline; dots stand on it.
      addH(ox + offsets[from], ox + offsets[to], oy + (underscore ? size * 0.1 : 0), Math.max(0.4, size * 0.05), { text: true, ...(underscore ? {} : { dots: true }), size })
    }
    mark(cursor, chars.length)
  }
  heights.sort((left, right) => left - right)
  const textHeight = heights.length ? Math.max(6, Math.min(24, heights[Math.floor(heights.length / 2)])) : 11

  return { width, height, h, v, ink, textHeight, tolerance: 1.6, scanLike, overflow, boxes, spans }
}
