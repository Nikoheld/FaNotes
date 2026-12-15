/**
 * Entry of the ink recognition evaluation (`scripts/eval-ink-recognition.mjs`).
 *
 * It bundles the app's own modules, so the evaluation runs the exact desktop code path:
 * `recognizeInk` from `src/lib/inkRecognition.ts` (line grouping, rendering, retries, decoding,
 * post-processing) and the desktop text-to-handwriting engine, which synthesizes the test ink.
 * The runner supplies `window.fanotes.recognizeInkLine` backed by the native `fanotes-ocr`
 * sidecar, the way Electron's `ink-ocr.cjs` does.
 */
import type { Stroke } from '../../../src/types'
import { recognizeInk, setInkPersonalVocabulary, resetInkRecognitionForTests } from '../../src/lib/inkRecognition'
import { synthesizeHandwriting } from '../../src/lib/textToHandwriting'
import { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from '../../src/lib/spellingResources'

export { recognizeInk, setInkPersonalVocabulary, resetInkRecognitionForTests }
export { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates }
export { inkFormulaReading, raisedExponentIndexes } from '../../src/lib/inkFormula'
export { beautifyInk } from '../../src/lib/inkBeautify'

export type InkEvalStyle = {
  /** Joined (cursive) or lifted (print) letters. */
  connect?: boolean
  /** Shear, as dx per unit of height above the baseline (positive leans right). */
  slant?: number
  /** Baseline wave amplitude in em and its wavelength in em. */
  wave?: number
  waveLength?: number
  /** Baseline drift in em per 10 em of line length. */
  drift?: number
  /** Font size in page pixels. */
  size?: number
  /** Variation 0…1 passed to the synthesizer. */
  variation?: number
  /** Move dots, umlaut marks and short bars to the end of their line (written later). */
  delayedMarks?: boolean
  /** Reverse the stroke order of each line (ink drawn out of order). */
  reverseOrder?: boolean
  /** Break every joined word stroke into two pen-down pieces. */
  splitStrokes?: boolean
  /** Line spacing factor. */
  lineSpacing?: number
  seed?: number
}

type Point = { x: number; y: number; t: number; pressure?: number }

const PAGE = { width: 1800, height: 1273 }

/** Simple glyphs the bundled school script does not have, as polylines in em units (y up from the baseline). */
const EXTRA_GLYPHS: Record<string, Array<Array<[number, number]>>> = {
  // The school-script samples of these are drawn as tall as a letter (a `=` with a baseline-low
  // second bar, a `1` with a foot); handwritten maths uses the compact forms.
  '=': [[[0.02, 0.42], [0.46, 0.43]], [[0.03, 0.22], [0.47, 0.22]]],
  '+': [[[0.0, 0.32], [0.48, 0.33]], [[0.24, 0.56], [0.25, 0.08]]],
  '1': [[[0.04, 0.62], [0.26, 0.86], [0.26, 0.0]]],
  '²': [[[0, 0.78], [0.08, 0.86], [0.2, 0.86], [0.26, 0.78], [0.22, 0.7], [0.0, 0.55], [0.28, 0.55]]],
  '³': [[[0, 0.84], [0.1, 0.88], [0.24, 0.84], [0.14, 0.73], [0.26, 0.66], [0.22, 0.57], [0.08, 0.55], [0, 0.58]]],
  '×': [[[0.05, 0.15], [0.45, 0.55]], [[0.45, 0.15], [0.05, 0.55]]],
  '÷': [[[0.02, 0.35], [0.5, 0.35]], [[0.24, 0.56], [0.26, 0.53]], [[0.24, 0.17], [0.26, 0.14]]],
  'α': [[[0.5, 0.45], [0.38, 0.12], [0.18, 0.02], [0.04, 0.12], [0.04, 0.32], [0.18, 0.45], [0.34, 0.38], [0.5, 0.02], [0.58, 0.04]]],
  'π': [[[0.0, 0.45], [0.6, 0.47]], [[0.16, 0.46], [0.14, 0.0]], [[0.42, 0.46], [0.46, 0.0]]],
  'Δ': [[[0.3, 0.9], [0.0, 0.02], [0.62, 0.02], [0.3, 0.9]]],
  '±': [[[0.02, 0.45], [0.5, 0.45]], [[0.26, 0.7], [0.26, 0.2]], [[0.02, 0.08], [0.5, 0.08]]],
  '√': [[[0.0, 0.35], [0.1, 0.4], [0.22, 0.0], [0.38, 0.92], [1.2, 0.92]]],
}

const mulberry = (seed: number) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}

type PixelStroke = { points: Point[]; line: number }

const synthesize = (text: string, style: InkEvalStyle, x0: number, y0: number, size: number) => {
  const result = synthesizeHandwriting(text, [], {
    fontSize: size,
    lineSpacing: style.lineSpacing ?? 1.7,
    variation: style.variation ?? 0.6,
    connectLetters: style.connect ?? false,
    color: '#000',
    baseWidth: 2.4,
    pressureEnabled: false,
    seed: style.seed ?? 7,
    marginLeft: x0,
    marginRight: 40,
    marginTop: y0,
    desktopQuality: true,
  }, PAGE)
  if (result.lineCount > 1) throw new Error(`Evaluation text wrapped: ${text}`)
  if (result.missingCharacters.length) throw new Error(`No glyph for ${result.missingCharacters.join('')} in: ${text}`)
  return result.strokes.map((stroke) => stroke.points.map((point) => ({
    x: point.x * result.pageWidth,
    y: point.y * result.pageHeight,
    t: point.t,
  })))
}

/**
 * Text to ink. Segments in `{…}` are math layout: `{^2}` a raised exponent, `{a/b}` a stacked
 * fraction, and the extra glyphs above are drawn from polylines. Everything else goes through
 * the desktop text-to-handwriting engine (one call per run of plain text).
 */
const composeLine = (line: string, style: InkEvalStyle, baseline: number, size: number): Point[][] => {
  const strokes: Point[][] = []
  let x = 60
  const random = mulberry((style.seed ?? 7) * 31 + line.length)
  const advanceOf = (points: Point[][]) => points.reduce((max, stroke) => Math.max(max, ...stroke.map((p) => p.x)), x)
  const plain = (text: string, scale = 1, raise = 0) => {
    if (!text) return
    const em = size * scale
    // The synthesizer places the first baseline at marginTop + 0.92 em.
    const made = synthesize(text, style, x, baseline - raise - em * 0.92, em)
    if (!made.length) return
    const minX = Math.min(...made.flatMap((stroke) => stroke.map((p) => p.x)))
    const shift = x - minX
    for (const stroke of made) strokes.push(stroke.map((p) => ({ ...p, x: p.x + shift })))
    x = advanceOf(strokes) + (text.endsWith(' ') ? em * 0.45 : em * 0.12)
  }
  const glyph = (char: string, scale = 1, raise = 0) => {
    const paths = EXTRA_GLYPHS[char]
    const em = size * scale
    let width = 0
    for (const path of paths) {
      strokes.push(path.map(([gx, gy], index) => ({
        x: x + gx * em + (random() - 0.5) * em * 0.02,
        y: baseline - raise - gy * em + (random() - 0.5) * em * 0.02,
        t: index * 12,
      })))
      width = Math.max(width, ...path.map(([gx]) => gx * em))
    }
    x += width + em * 0.18
  }
  const parts = line.split(/(\{[^}]*\}|[²³×÷απΔ±√=+1])/u).filter(Boolean)
  let pendingSpace = false
  for (const part of parts) {
    if (pendingSpace) x += size * 0.45
    pendingSpace = false
    if (part in EXTRA_GLYPHS) {
      glyph(part)
      continue
    }
    const exponent = /^\{\^(.+)\}$/u.exec(part)
    if (exponent) {
      for (const char of exponent[1]) {
        if (char in EXTRA_GLYPHS) glyph(char, 0.6, size * 0.45)
        else plain(char, 0.6, size * 0.45)
      }
      continue
    }
    const fraction = /^\{(.+)\/(.+)\}$/u.exec(part)
    if (fraction) {
      const start = x
      plain(fraction[1], 0.75, size * 0.55)
      const top = x
      x = start
      plain(fraction[2], 0.75, -size * 0.45)
      const right = Math.max(top, x)
      strokes.push([{ x: start - 4, y: baseline - size * 0.25, t: 0 }, { x: right + 2, y: baseline - size * 0.25, t: 20 }])
      x = right + size * 0.2
      continue
    }
    if (/^ /u.test(part)) x += size * 0.45
    const trimmed = part.trim()
    if (trimmed) plain(trimmed)
    if (trimmed && / $/u.test(part)) pendingSpace = true
  }
  return strokes
}

/** Synthesizes the ink of one evaluation case: lines separated by `\n`. */
export const synthesizeCase = (text: string, style: InkEvalStyle = {}) => {
  const size = style.size ?? 34
  const random = mulberry(style.seed ?? 7)
  const lineHeight = size * (style.lineSpacing ?? 1.9)
  const lines: PixelStroke[] = []
  text.split('\n').forEach((line, index) => {
    const baseline = 120 + index * lineHeight
    for (const points of composeLine(line, { ...style, seed: (style.seed ?? 7) + index * 101 }, baseline, size)) {
      lines.push({ points, line: index })
    }
  })
  // Geometric distortions in page pixels.
  const slant = style.slant ?? 0
  const wave = (style.wave ?? 0) * size
  const waveLength = (style.waveLength ?? 9) * size
  const drift = (style.drift ?? 0) / 10
  const phase = random() * Math.PI * 2
  const lineBaseline = (line: number) => 120 + line * lineHeight
  for (const stroke of lines) {
    const base = lineBaseline(stroke.line)
    stroke.points = stroke.points.map((p) => {
      const above = base - p.y
      return {
        ...p,
        x: p.x + slant * above,
        y: p.y - drift * (p.x - 60) + wave * Math.sin((p.x / waveLength) * Math.PI * 2 + phase + stroke.line),
      }
    })
  }
  let ordered = lines
  if (style.splitStrokes) {
    ordered = ordered.flatMap((stroke) => {
      if (stroke.points.length < 24) return [stroke]
      const cut = Math.floor(stroke.points.length * (0.4 + random() * 0.2))
      return [{ ...stroke, points: stroke.points.slice(0, cut + 1) }, { ...stroke, points: stroke.points.slice(cut) }]
    })
  }
  if (style.delayedMarks) {
    const small = (stroke: PixelStroke) => {
      const xs = stroke.points.map((p) => p.x)
      const ys = stroke.points.map((p) => p.y)
      return Math.max(...xs) - Math.min(...xs) < size * 0.5 && Math.max(...ys) - Math.min(...ys) < size * 0.3
    }
    const byLine = new Map<number, { body: PixelStroke[]; marks: PixelStroke[] }>()
    for (const stroke of ordered) {
      const entry = byLine.get(stroke.line) ?? { body: [], marks: [] }
      ;(small(stroke) ? entry.marks : entry.body).push(stroke)
      byLine.set(stroke.line, entry)
    }
    ordered = [...byLine.values()].flatMap((entry) => [...entry.body, ...entry.marks])
  }
  if (style.reverseOrder) {
    const byLine = new Map<number, PixelStroke[]>()
    for (const stroke of ordered) byLine.set(stroke.line, [...(byLine.get(stroke.line) ?? []), stroke])
    ordered = [...byLine.values()].flatMap((strokes) => strokes.reverse())
  }
  let clock = 0
  const strokes: Stroke[] = ordered.map((stroke, index) => ({
    id: `eval-${index}`,
    color: '#111111',
    width: 2.4,
    tool: 'pen',
    points: stroke.points.map((p) => {
      clock += 8
      return { x: p.x / PAGE.width, y: p.y / PAGE.height, t: clock, pressure: 0.5 }
    }),
  }) as unknown as Stroke)
  return { strokes, width: PAGE.width, height: PAGE.height }
}
