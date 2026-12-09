/**
 * Labels of an AI construction as ink: the school-script glyph trajectories of Text → Handschrift
 * (lib/schoolScriptPaths.json, shared with the tablet app), plus a few Greek letters and the degree sign
 * that school geometry needs. Deterministic, so the same plan gives the same ink everywhere.
 *
 * Glyph boxes are 1 × 1 em: baseline at y = 0.92, capitals reach up to 0.08.
 */
import schoolPaths from '../schoolScriptPaths.json'

type Glyph = ReadonlyArray<ReadonlyArray<readonly [number, number]>>

const ring = (cx: number, cy: number, r: number, from = 0, to = 360, steps = 14): Array<[number, number]> => (
  Array.from({ length: steps + 1 }, (_v, index) => {
    const angle = (from + (to - from) * index / steps) * Math.PI / 180
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)] as [number, number]
  })
)

/** Greek letters of school geometry and °; drawn in the same em box as the school script. */
const EXTRA: Record<string, Glyph> = {
  α: [[[0.68, 0.58], [0.62, 0.74], [0.52, 0.87], [0.4, 0.92], [0.3, 0.88], [0.25, 0.76], [0.29, 0.63], [0.39, 0.57], [0.5, 0.6], [0.58, 0.72], [0.64, 0.86], [0.72, 0.92]]],
  β: [[[0.3, 1.06], [0.3, 0.3], [0.34, 0.16], [0.44, 0.1], [0.55, 0.13], [0.6, 0.23], [0.56, 0.33], [0.44, 0.4], [0.58, 0.46], [0.65, 0.58], [0.63, 0.74], [0.53, 0.88], [0.41, 0.91], [0.3, 0.85]]],
  γ: [[[0.24, 0.6], [0.32, 0.56], [0.4, 0.66], [0.47, 0.88], [0.45, 1.02], [0.41, 1.08], [0.38, 1.01], [0.44, 0.86], [0.68, 0.56]]],
  δ: [[[0.62, 0.14], [0.5, 0.09], [0.39, 0.13], [0.38, 0.24], [0.56, 0.43], [0.65, 0.6], [0.63, 0.78], [0.53, 0.9], [0.41, 0.91], [0.3, 0.83], [0.28, 0.68], [0.36, 0.54], [0.56, 0.43]]],
  ε: [[[0.64, 0.6], [0.52, 0.56], [0.38, 0.58], [0.34, 0.66], [0.42, 0.73], [0.54, 0.73]], [[0.42, 0.73], [0.32, 0.79], [0.32, 0.87], [0.42, 0.92], [0.56, 0.91], [0.66, 0.86]]],
  φ: [[[0.5, 0.42], [0.46, 1.08]], ring(0.48, 0.74, 0.18, 0, 360, 16)],
  π: [[[0.24, 0.6], [0.34, 0.57], [0.74, 0.57]], [[0.4, 0.58], [0.37, 0.92]], [[0.6, 0.58], [0.62, 0.9], [0.68, 0.92]]],
  '°': [ring(0.42, 0.2, 0.09, 0, 360, 12)],
  '⊥': [[[0.5, 0.2], [0.5, 0.92]], [[0.22, 0.92], [0.78, 0.92]]],
}

const glyphFor = (char: string): Glyph | null => {
  if (EXTRA[char]) return EXTRA[char]
  const paths = (schoolPaths as Record<string, number[][][]>)[char]
  return paths ? paths.map((path) => path.map(([x, y]) => [x, y] as const)) : null
}

const boundsOf = (glyph: Glyph) => {
  let left = Infinity; let right = -Infinity
  for (const path of glyph) for (const [x] of path) { left = Math.min(left, x); right = Math.max(right, x) }
  return { left, right }
}

export type TextInk = { width: number; height: number; strokes: Array<Array<{ x: number; y: number }>> }

/**
 * Polylines (mm, y down) for a short text. `em` is the glyph box height in mm; the result's origin is the
 * top-left of the text box (cap top), `height` covers capitals and descenders.
 * Characters without a glyph (and spaces) leave a gap.
 */
export const textInk = (text: string, em: number): TextInk => {
  const strokes: TextInk['strokes'] = []
  let cursor = 0
  const gap = 0.12
  for (const char of Array.from(text.normalize('NFC'))) {
    const glyph = char.trim() ? glyphFor(char) : null
    if (!glyph) { cursor += 0.38; continue }
    const { left, right } = boundsOf(glyph)
    for (const path of glyph) {
      if (path.length < 2) continue
      strokes.push(path.map(([x, y]) => ({ x: (cursor + x - left) * em, y: (y - 0.06) * em })))
    }
    cursor += Math.max(0.12, right - left) + gap
  }
  return { width: Math.max(0, cursor - gap) * em, height: 1.08 * em, strokes }
}
