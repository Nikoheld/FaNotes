import type { Stroke } from '../../types'
import { minBy, maxBy } from '../extent'

export const SOURCE_WIDTH = 900
export const SOURCE_HEIGHT = 560
export const OUTPUT_SIZE = 256
export const OUTPUT_MARGIN = 26
export const FEATURE_SIZE = 24
export const ANALYSIS_SIZE = 96
export const HOG_CELLS = 3
export const HOG_BINS = 6
export const DIRECTION_BINS = 8
export const TRAJECTORY_POINTS = 24
export const MAX_EXAMPLES_PER_LABEL = 96
export const MAX_FEATURE_EXAMPLES_PER_LABEL = 1_024
export const MAX_CLASSIFIER_EXAMPLES_PER_LABEL = 48
// Three deliberately spread generic styles are enough to measure an
// independent baseline beside a trained class without re-running the full
// generic catalogue for every segment of a connected word.
export const MAX_BASE_CLASSIFIER_EXAMPLES_PER_LABEL = 3
export const MAX_CONTEXT_EXAMPLES_PER_LABEL = 16
export const MAX_TEXT_SEGMENTATION_HYPOTHESES = 18
export const PERSONAL_SAMPLE_DISTANCE_BONUS = 0.058
export const PERSONAL_PROTOTYPE_WEIGHT = 0.92

export const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value))

export const strokeBounds = (stroke: Stroke) => {
  const points = stroke.points
  const paddingX = Math.max(0.0015, stroke.baseWidth / SOURCE_WIDTH)
  const paddingY = Math.max(0.0025, stroke.baseWidth / SOURCE_HEIGHT)
  return {
    minX: Math.max(0, minBy(points, (point) => point.x) - paddingX),
    minY: Math.max(0, minBy(points, (point) => point.y) - paddingY),
    maxX: Math.min(1, maxBy(points, (point) => point.x) + paddingX),
    maxY: Math.min(1, maxBy(points, (point) => point.y) + paddingY),
  }
}

export const combinedBounds = (
  first: ReturnType<typeof strokeBounds>,
  second: ReturnType<typeof strokeBounds>,
) => ({
  minX: Math.min(first.minX, second.minX),
  minY: Math.min(first.minY, second.minY),
  maxX: Math.max(first.maxX, second.maxX),
  maxY: Math.max(first.maxY, second.maxY),
})

export const median = (values: number[]) => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
