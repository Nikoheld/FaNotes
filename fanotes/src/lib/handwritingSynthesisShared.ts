/**
 * Pieces both text-to-handwriting engines share: the web engine (textToHandwritingLegacy) and the desktop
 * engine (textToHandwriting). They used to carry their own copies, which had already drifted apart (one
 * crashed on long texts, see strokeBounds).
 */
import type { Stroke } from '../../../src/types'

export type SynthesizedInkStroke = Stroke & { color: string }

export type HandwritingSynthesisBaseOptions = {
  fontSize: number
  lineSpacing: number
  variation: number
  connectLetters: boolean
  color: string
  baseWidth: number
  pressureEnabled: boolean
  seed: number
  marginLeft?: number
  marginRight?: number
  marginTop?: number
  marginBottom?: number
  startY?: number
}

export type HandwritingSynthesisResult = {
  strokes: SynthesizedInkStroke[]
  normalizedText: string
  missingCharacters: string[]
  overflow: boolean
  overflowCharacters: number
  glyphCount: number
  lineCount: number
  connectionCount: number
  usedSampleIds: string[]
  fontSizeUsed: number
  bounds: [number, number, number, number] | null
  pageWidth: number
  pageHeight: number
}

export type Random = () => number

export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/** A small deterministic generator keeps previews stable until “Neu variieren” is pressed. */
export const createRandom = (seed: number): Random => {
  let value = (Number.isFinite(seed) ? Math.trunc(seed) : 1) >>> 0
  return () => {
    value += 0x6d2b79f5
    let next = value
    next = Math.imul(next ^ next >>> 15, next | 1)
    next ^= next + Math.imul(next ^ next >>> 7, next | 61)
    return ((next ^ next >>> 14) >>> 0) / 4_294_967_296
  }
}

export const createHandwritingSeed = () => {
  if (globalThis.crypto?.getRandomValues) {
    return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]
  }
  return Math.floor(Math.random() * 4_294_967_295)
}

/** Labels a typed character may be stored under (typographic variants and the named operator glyphs). */
export const aliasesFor = (char: string) => {
  if (char === '-') return new Set(['-', '−', 'operator_minus'])
  if (char === "'") return new Set(["'", '’', '‘', 'apostrophe'])
  if (char === '"') return new Set(['"', '“', '”', '„', 'quote'])
  return new Set([char])
}

/**
 * Bounding box of all points in page pixels. A loop, not Math.min(...points): a few thousand glyphs with
 * dozens of points each exceed the engine's argument limit and the spread form threw a RangeError.
 */
export const strokeBounds = (
  strokes: SynthesizedInkStroke[],
  width: number,
  height: number,
): [number, number, number, number] | null => {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      if (point.x < left) left = point.x
      if (point.x > right) right = point.x
      if (point.y < top) top = point.y
      if (point.y > bottom) bottom = point.y
    }
  }
  if (left === Infinity) return null
  return [left * width, top * height, (right - left) * width, (bottom - top) * height]
}

export type LayoutPlan =
  | { kind: 'glyph'; width: number; advance: number; bottom: number; scaleY: number; baselineJitter: number }
  | { kind: 'space'; width: number }
  | { kind: 'missing'; width: number }
  | { kind: 'newline' }

export type LayoutSlot<P extends LayoutPlan> = {
  plan: P
  x: number
  baseline: number
  line: number
  bottom: number
}

const planWidth = (plans: LayoutPlan[]) => plans.reduce((sum, plan) => {
  if (plan.kind === 'glyph') return sum + plan.advance
  if (plan.kind === 'space' || plan.kind === 'missing') return sum + plan.width
  return sum
}, 0)

const wordEnd = (plans: LayoutPlan[], start: number) => {
  let end = start
  while (end < plans.length && plans[end].kind !== 'space' && plans[end].kind !== 'newline') end += 1
  return end
}

/**
 * Word-wrapping layout. `jitterInBottom` says whether a glyph's baseline jitter counts towards the line's
 * bottom (the desktop engine) or not (the web engine).
 */
export const layoutSlots = <P extends LayoutPlan>(
  plans: P[],
  options: HandwritingSynthesisBaseOptions,
  width: number,
  startHeight: number,
  jitterInBottom: boolean,
): { slots: LayoutSlot<P>[]; lineCount: number; maxBottom: number } => {
  const em = clamp(options.fontSize, 16, 96)
  const left = clamp(options.marginLeft ?? 72, 0, width - 24)
  const right = Math.max(left + 12, width - clamp(options.marginRight ?? 72, 0, width - 24))
  const top = clamp(options.marginTop ?? 72, 0, startHeight * 0.4)
  const lineHeight = em * clamp(options.lineSpacing, 1, 2.4)
  let baseline = Math.max(top + em * 0.92, options.startY ?? top + em * 0.92)
  let cursorX = left
  let line = 0
  let lineCount = plans.length ? 1 : 0
  let maxBottom = 0
  const slots: LayoutSlot<P>[] = []

  const nextLine = () => {
    cursorX = left
    baseline += lineHeight
    line += 1
    lineCount += 1
  }

  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index]
    if (plan.kind === 'newline') {
      nextLine()
      slots.push({ plan, x: cursorX, baseline, line, bottom: baseline })
      continue
    }
    if (plan.kind === 'space') {
      cursorX += plan.width
      slots.push({ plan, x: cursorX, baseline, line, bottom: baseline })
      continue
    }

    const previousPlan = plans[index - 1]
    const startsWord = index === 0 || previousPlan?.kind === 'space' || previousPlan?.kind === 'newline'
    if (startsWord && cursorX > left) {
      const end = wordEnd(plans, index)
      const widthOfWord = planWidth(plans.slice(index, end))
      if (widthOfWord <= right - left && cursorX + widthOfWord > right) nextLine()
    }
    const requiredWidth = plan.width
    if (cursorX > left && cursorX + requiredWidth > right) nextLine()

    const planBottom = plan.kind === 'glyph' ? plan.bottom * em * plan.scaleY : em * 0.12
    const bottom = baseline + planBottom + (jitterInBottom && plan.kind === 'glyph' ? plan.baselineJitter : 0)
    maxBottom = Math.max(maxBottom, bottom)
    slots.push({ plan, x: cursorX, baseline, line, bottom })
    cursorX += plan.kind === 'glyph' ? plan.advance : plan.width
  }

  return { slots, lineCount, maxBottom }
}
