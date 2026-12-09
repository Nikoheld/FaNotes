/**
 * What the window knows about the fonts a fitted box is typed in: text widths and where the baseline lies in a
 * line box. Used by the boxes themselves and by the hover ghost, so both put the text in the same place.
 */
import { FORM_BASELINE_SHIFT, type FormMeasure } from './fit'

export const FORM_SANS_FAMILY = 'Inter, ui-sans-serif, system-ui'
export const FORM_MONO_FAMILY = "'JetBrains Mono', ui-monospace, monospace"

let context: CanvasRenderingContext2D | null | undefined
const canvasContext = () => {
  if (context !== undefined) return context
  try {
    context = document.createElement('canvas').getContext('2d')
  } catch {
    context = null
  }
  return context
}

const fontOf = (size: number, mono: boolean, bold: boolean) => `${bold ? 700 : 400} ${size}px ${mono ? FORM_MONO_FAMILY : FORM_SANS_FAMILY}`

/** Width of `text` as the window paints it. */
export const screenFormMeasure = (bold = false): FormMeasure => (text, size, mono) => {
  const ctx = canvasContext()
  if (!ctx) return Array.from(text).length * size * (mono ? 0.6 : 0.55)
  // Measured large and scaled: small sizes are hinted and rounded.
  ctx.font = fontOf(100, mono, bold)
  return ctx.measureText(text).width * size / 100
}

const shifts = new Map<string, number>()

/**
 * Where the baseline of the font lies in a CSS line box: half the line height plus this share of the font size
 * ((ascent - descent) / 2 of the font's own box).
 */
export const screenBaselineShift = (mono = false): number => {
  const key = mono ? 'mono' : 'sans'
  const known = shifts.get(key)
  if (known !== undefined) return known
  const ctx = canvasContext()
  if (!ctx) return FORM_BASELINE_SHIFT
  ctx.font = fontOf(100, mono, false)
  const metrics = ctx.measureText('Hxg')
  const ascent = metrics.fontBoundingBoxAscent
  const descent = metrics.fontBoundingBoxDescent
  if (!Number.isFinite(ascent) || !Number.isFinite(descent) || ascent <= 0) return FORM_BASELINE_SHIFT
  const shift = (ascent - descent) / 200
  // The web font may still be loading: only a measurement taken with it is kept.
  if (typeof document === 'undefined' || !document.fonts || document.fonts.status === 'loaded') shifts.set(key, shift)
  return shift
}
