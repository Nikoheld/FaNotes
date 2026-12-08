import type { Stroke } from '../../types'
import { minBy, maxBy } from '../extent'
import type { RecognitionToken } from '../recognition'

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

export const DEFAULT_WEIGHTS: FeatureWeights = {
  raster: 0.34,
  hog: 0.13,
  projections: 0.07,
  shape: 0.07,
  directions: 0.07,
  geometry: 0.06,
  trajectory: 0.18,
  holes: 0.04,
  strokes: 0.04,
}

// Font-derived reference glyphs have no truthful pen order. Their classifier
// therefore relies on the normalized visual form only. Personal GlyphenWerk
// samples keep the richer direction, pressure-independent geometry and stroke
// channels above.
export const STANDARD_WEIGHTS: FeatureWeights = {
  raster: 0.5,
  hog: 0.22,
  projections: 0.11,
  shape: 0.1,
  directions: 0,
  geometry: 0,
  trajectory: 0,
  holes: 0.07,
  strokes: 0,
}

export const normalizeVector = (vector: Float32Array) => {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  if (magnitude > 0.000001) {
    for (let index = 0; index < vector.length; index += 1) vector[index] /= magnitude
  }
  return vector
}

export type FeatureVector = {
  raster: Float32Array
  projectionX: Float32Array
  projectionY: Float32Array
  hog: Float32Array
  shape: Float32Array
  holes: number
}

export type StrokeGeometry = {
  directions: Float32Array
  normalizedLength: number
  closedness: number
  cornerness: number
  trajectory: Float32Array[]
}

export type FeatureWeights = {
  raster: number
  hog: number
  projections: number
  shape: number
  directions: number
  geometry: number
  trajectory: number
  holes: number
  strokes: number
}

export type StrokeCluster = {
  strokes: Stroke[]
  minX: number
  minY: number
  maxX: number
  maxY: number
  detachedTextConnectorRanges?: [number, number][]
  detachedTextConnectorStrokes?: Stroke[]
  fraction?: RecognitionToken['layout']
}
