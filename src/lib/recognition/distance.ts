import { FEATURE_SIZE, PERSONAL_PROTOTYPE_WEIGHT, PERSONAL_SAMPLE_DISTANCE_BONUS, STANDARD_WEIGHTS, clamp, normalizeVector } from './shared'
import type { FeatureVector, FeatureWeights, StrokeGeometry } from './shared'
import type { RecognitionModelEntry } from '../recognition'

const shiftedCosineSimilarity = (first: Float32Array, second: Float32Array) => {
  let best = 0
  for (let shiftY = -1; shiftY <= 1; shiftY += 1) {
    for (let shiftX = -1; shiftX <= 1; shiftX += 1) {
      let product = 0
      let firstMagnitude = 0
      let secondMagnitude = 0
      for (let y = 0; y < FEATURE_SIZE; y += 1) {
        const shiftedY = y + shiftY
        if (shiftedY < 0 || shiftedY >= FEATURE_SIZE) continue
        for (let x = 0; x < FEATURE_SIZE; x += 1) {
          const shiftedX = x + shiftX
          if (shiftedX < 0 || shiftedX >= FEATURE_SIZE) continue
          const a = first[y * FEATURE_SIZE + x]
          const b = second[shiftedY * FEATURE_SIZE + shiftedX]
          product += a * b
          firstMagnitude += a * a
          secondMagnitude += b * b
        }
      }
      const similarity = product / Math.sqrt(Math.max(0.000001, firstMagnitude * secondMagnitude))
      best = Math.max(best, similarity)
    }
  }
  return best
}

const vectorCosineSimilarity = (first: Float32Array, second: Float32Array) => {
  let product = 0
  let firstMagnitude = 0
  let secondMagnitude = 0
  for (let index = 0; index < Math.min(first.length, second.length); index += 1) {
    product += first[index] * second[index]
    firstMagnitude += first[index] * first[index]
    secondMagnitude += second[index] * second[index]
  }
  if (firstMagnitude < 0.000001 && secondMagnitude < 0.000001) return 1
  if (firstMagnitude < 0.000001 || secondMagnitude < 0.000001) return 0
  return product / Math.sqrt(firstMagnitude * secondMagnitude)
}

const meanVectorDistance = (first: Float32Array, second: Float32Array) => {
  let distance = 0
  const length = Math.min(first.length, second.length)
  for (let index = 0; index < length; index += 1) distance += Math.abs(first[index] - second[index])
  return length ? distance / length : 0
}

const projectionDistance = (first: FeatureVector, second: FeatureVector) => {
  let distance = 0
  for (let index = 0; index < FEATURE_SIZE; index += 1) {
    distance += Math.abs(first.projectionX[index] - second.projectionX[index])
    distance += Math.abs(first.projectionY[index] - second.projectionY[index])
  }
  return distance / (FEATURE_SIZE * 2)
}

const trajectoryPathDistance = (
  first: Float32Array,
  second: Float32Array,
  reverseSecond = false,
) => {
  const points = Math.min(first.length, second.length) / 4
  if (!points) return 1
  let distance = 0
  for (let index = 0; index < points; index += 1) {
    const secondIndex = reverseSecond ? points - 1 - index : index
    const firstOffset = index * 4
    const secondOffset = secondIndex * 4
    const position = Math.hypot(
      first[firstOffset] - second[secondOffset],
      first[firstOffset + 1] - second[secondOffset + 1],
    )
    const tangentProduct = clamp(
      Math.abs(
        first[firstOffset + 2] * second[secondOffset + 2] +
        first[firstOffset + 3] * second[secondOffset + 3],
      ),
    )
    distance += clamp(position / 0.48) * 0.76 + (1 - tangentProduct) * 0.24
  }
  return distance / points
}

const trajectorySetDistance = (first: Float32Array[], second: Float32Array[]) => {
  if (!first.length && !second.length) return 0
  if (!first.length || !second.length) return 1
  const smaller = first.length <= second.length ? first : second
  const larger = first.length <= second.length ? second : first
  const costs = smaller.map((path) => larger.map((candidate) => Math.min(
    trajectoryPathDistance(path, candidate),
    trajectoryPathDistance(path, candidate, true),
  )))

  // Exact assignment for normal glyphs. Use a compact numeric DP instead of
  // allocating a Map and closures for every training-sample comparison: this
  // function is called hundreds of thousands of times for a large personal
  // model. The result is identical, but the hot path creates far less garbage
  // and therefore avoids long GC pauses while writing connected words.
  let matched = 0
  if (smaller.length === 1) {
    matched = Math.min(...costs[0])
  } else if (larger.length <= 8) {
    const stateCount = 1 << larger.length
    let states = new Float64Array(stateCount)
    states.fill(Number.POSITIVE_INFINITY)
    states[0] = 0
    costs.forEach((row) => {
      const next = new Float64Array(stateCount)
      next.fill(Number.POSITIVE_INFINITY)
      for (let mask = 0; mask < stateCount; mask += 1) {
        const score = states[mask]
        if (!Number.isFinite(score)) continue
        for (let index = 0; index < row.length; index += 1) {
          if (mask & (1 << index)) continue
          const nextMask = mask | (1 << index)
          next[nextMask] = Math.min(next[nextMask], score + row[index])
        }
      }
      states = next
    })
    matched = Number.POSITIVE_INFINITY
    for (let mask = 0; mask < stateCount; mask += 1) {
      matched = Math.min(matched, states[mask])
    }
  } else {
    const used = new Set<number>()
    costs.forEach((row) => {
      let bestIndex = -1
      let bestCost = Number.POSITIVE_INFINITY
      for (let index = 0; index < row.length; index += 1) {
        if (!used.has(index) && row[index] < bestCost) {
          bestIndex = index
          bestCost = row[index]
        }
      }
      if (bestIndex >= 0) {
        used.add(bestIndex)
        matched += bestCost
      }
    })
  }
  const unmatched = larger.length - smaller.length
  return clamp((matched + unmatched * 0.58) / larger.length)
}

export const channelDistances = (
  first: FeatureVector,
  second: FeatureVector,
  firstGeometry: StrokeGeometry,
  secondGeometry: StrokeGeometry,
  firstStrokeCount: number,
  secondStrokeCount: number,
): FeatureWeights => ({
  raster: 1 - shiftedCosineSimilarity(first.raster, second.raster),
  hog: 1 - vectorCosineSimilarity(first.hog, second.hog),
  projections: projectionDistance(first, second),
  shape: meanVectorDistance(first.shape, second.shape),
  directions: 1 - vectorCosineSimilarity(firstGeometry.directions, secondGeometry.directions),
  geometry: (
    Math.abs(firstGeometry.normalizedLength - secondGeometry.normalizedLength) * 0.35 +
    Math.abs(firstGeometry.closedness - secondGeometry.closedness) * 0.4 +
    Math.abs(firstGeometry.cornerness - secondGeometry.cornerness) * 0.25
  ),
  trajectory: trajectorySetDistance(firstGeometry.trajectory, secondGeometry.trajectory),
  holes: Math.min(1, Math.abs(first.holes - second.holes) / 2),
  strokes: Math.min(1, Math.abs(firstStrokeCount - secondStrokeCount) / 3),
})

export const weightedDistance = (channels: FeatureWeights, weights: FeatureWeights) => (
  channels.raster * weights.raster +
  channels.hog * weights.hog +
  channels.projections * weights.projections +
  channels.shape * weights.shape +
  channels.directions * weights.directions +
  channels.geometry * weights.geometry +
  channels.trajectory * weights.trajectory +
  channels.holes * weights.holes +
  channels.strokes * weights.strokes
)

export const featureDistance = (
  feature: FeatureVector,
  training: RecognitionModelEntry,
  strokeCount: number,
  geometry: StrokeGeometry,
  weights: FeatureWeights,
) => {
  let distance = Number.POSITIVE_INFINITY
  const activeWeights = training.standard ? STANDARD_WEIGHTS : weights
  const variants = [training, ...training.variants]
  for (let index = 0; index < variants.length; index += 1) {
    distance = Math.min(distance, weightedDistance(
      channelDistances(feature, variants[index], geometry, training.geometry, strokeCount, training.strokeCount),
      activeWeights,
    ))
  }
  // A close personal match is more informative than a generic printed form.
  // The augmentation and shrinkage prototype keep this one-shot preference
  // bounded even when only a single personal sample exists.
  return training.standard ? distance : Math.max(0, distance - PERSONAL_SAMPLE_DISTANCE_BONUS)
}

export const averageVector = (vectors: Float32Array[], normalize = false) => {
  const output = new Float32Array(vectors[0]?.length ?? 0)
  vectors.forEach((vector) => vector.forEach((value, index) => { output[index] += value }))
  if (vectors.length) {
    for (let index = 0; index < output.length; index += 1) output[index] /= vectors.length
  }
  return normalize ? normalizeVector(output) : output
}

export const blendVectors = (
  personal: Float32Array,
  baseline: Float32Array,
  personalWeight = PERSONAL_PROTOTYPE_WEIGHT,
  normalize = false,
) => {
  const output = new Float32Array(Math.min(personal.length, baseline.length))
  for (let index = 0; index < output.length; index += 1) {
    output[index] = personal[index] * personalWeight + baseline[index] * (1 - personalWeight)
  }
  return normalize ? normalizeVector(output) : output
}
