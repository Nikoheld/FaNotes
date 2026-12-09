import { SOURCE_HEIGHT, SOURCE_WIDTH, strokeBounds } from './shared'
import type { StrokeCluster } from './shared'
import type { Stroke } from '../../types'
import { minBy, maxBy } from '../extent'

export const resemblesProductOperatorStrokes = (strokes: Stroke[]) => {
  const points = strokes.flatMap((stroke) => stroke.points)
  if (points.length < 4) return false
  const minX = minBy(points, (point) => point.x)
  const maxX = maxBy(points, (point) => point.x)
  const minY = minBy(points, (point) => point.y)
  const maxY = maxBy(points, (point) => point.y)
  const widthPixels = Math.max(1, (maxX - minX) * SOURCE_WIDTH)
  const heightPixels = Math.max(1, (maxY - minY) * SOURCE_HEIGHT)
  if (widthPixels < 18 || heightPixels < 34) return false
  const segments = strokes.flatMap((stroke) => stroke.points.slice(1).map((point, index) => ({
    first: stroke.points[index],
    second: point,
  })))
  const verticals = segments.filter(({ first, second }) => {
    const deltaX = Math.abs(second.x - first.x) * SOURCE_WIDTH
    const deltaY = Math.abs(second.y - first.y) * SOURCE_HEIGHT
    return deltaY >= heightPixels * 0.42 && deltaX <= Math.max(12, deltaY * 0.28)
  }).map(({ first, second }) => (first.x + second.x) / 2)
  const separatedVerticals = verticals.some((firstX, firstIndex) => (
    verticals.slice(firstIndex + 1).some((secondX) => (
      Math.abs(secondX - firstX) * SOURCE_WIDTH >= widthPixels * 0.34
    ))
  ))
  const topBar = segments.some(({ first, second }) => {
    const deltaX = Math.abs(second.x - first.x) * SOURCE_WIDTH
    const deltaY = Math.abs(second.y - first.y) * SOURCE_HEIGHT
    const centerY = (first.y + second.y) / 2
    return deltaX >= widthPixels * 0.42 &&
      deltaY <= Math.max(12, deltaX * 0.3) &&
      centerY <= minY + (maxY - minY) * 0.32
  })
  return separatedVerticals && topBar
}

export const resemblesUppercaseT = (cluster: StrokeCluster) => {
  if (cluster.strokes.length !== 2) return false
  const entries = cluster.strokes.map((stroke) => {
    const bounds = strokeBounds(stroke)
    const widthPixels = (bounds.maxX - bounds.minX) * SOURCE_WIDTH
    const heightPixels = (bounds.maxY - bounds.minY) * SOURCE_HEIGHT
    return {
      bounds,
      widthPixels,
      heightPixels,
      aspect: widthPixels / Math.max(1, heightPixels),
    }
  })
  const crossbar = entries.find((entry) => entry.aspect >= 2.6)
  // A product sign often has a separate top bar too, but its other stroke
  // spans two vertical legs and is therefore visibly wider than a true T
  // stem. Keeping this bound narrow protects T from integral confusion without
  // turning a handwritten Π/∏ into T.
  const stem = entries.find((entry) => entry.aspect <= 0.28)
  if (!crossbar || !stem || stem.heightPixels < 38 || crossbar.widthPixels < 20) return false
  const stemHeight = stem.bounds.maxY - stem.bounds.minY
  const stemCenterX = (stem.bounds.minX + stem.bounds.maxX) / 2
  const crossbarCenterY = (crossbar.bounds.minY + crossbar.bounds.maxY) / 2
  const crossbarContainsStem = (
    stemCenterX >= crossbar.bounds.minX - 0.008 &&
    stemCenterX <= crossbar.bounds.maxX + 0.008
  )
  const crossbarAtTop = (
    crossbarCenterY <= stem.bounds.minY + stemHeight * 0.2 &&
    crossbar.bounds.maxY <= stem.bounds.minY + stemHeight * 0.29
  )
  const stemExtendsBelow = stem.bounds.maxY - crossbarCenterY >= stemHeight * 0.72
  return crossbarContainsStem && crossbarAtTop && stemExtendsBelow
}

/**
 * A handwritten e crosses itself with a long flat bar through the middle.
 * A bowl-shaped a does not. The two prototypes are often one point apart
 * after a cursive join, so the bar is the deciding evidence.
 */
const resemblesOpenE = (cluster: StrokeCluster) => {
  if (cluster.strokes.length !== 1 || cluster.strokes[0].points.length < 6) return false
  const points = cluster.strokes[0].points
  const minX = minBy(points, (point) => point.x)
  const maxX = maxBy(points, (point) => point.x)
  const minY = minBy(points, (point) => point.y)
  const maxY = maxBy(points, (point) => point.y)
  const width = Math.max(0.0001, maxX - minX)
  const height = Math.max(0.0001, maxY - minY)
  const bar = points.slice(1).some((point, index) => {
    const previous = points[index]
    const span = Math.abs(point.x - previous.x) * SOURCE_WIDTH
    const rise = Math.abs(point.y - previous.y) * SOURCE_HEIGHT
    const midY = (((previous.y + point.y) / 2) - minY) / height
    return span >= width * SOURCE_WIDTH * 0.34 &&
      rise <= Math.max(6, span * 0.35) &&
      midY >= 0.28 &&
      midY <= 0.72
  })
  const above = points.some((point) => (point.y - minY) / height < 0.28)
  const below = points.some((point) => (point.y - minY) / height > 0.72)
  return bar && above && below
}

/**
 * A lowercase s has a flat shelf at the top and another at the bottom, and
 * no bar through the middle. That separates it from c, which is one open
 * curve, and from e, which keeps the middle bar.
 */
const resemblesLowerS = (cluster: StrokeCluster) => {
  if (cluster.strokes.length !== 1 || cluster.strokes[0].points.length < 5) return false
  const points = cluster.strokes[0].points
  const minY = minBy(points, (point) => point.y)
  const maxY = maxBy(points, (point) => point.y)
  const height = Math.max(0.0001, maxY - minY)
  const shelves = points.slice(1).flatMap((point, index) => {
    const previous = points[index]
    const span = Math.abs(point.x - previous.x) * SOURCE_WIDTH
    const rise = Math.abs(point.y - previous.y) * SOURCE_HEIGHT
    const midY = (((previous.y + point.y) / 2) - minY) / height
    // Span is absolute. A cursive join widens the box, so a fraction of the
    // box width would hide the real shelves of s.
    if (span < 16 || rise > Math.max(12, span * 0.7)) return []
    return [midY]
  })
  return shelves.some((midY) => midY <= 0.22) &&
    shelves.some((midY) => midY >= 0.78) &&
    !shelves.some((midY) => midY >= 0.28 && midY <= 0.72)
}

export const textGeometryAdjustment = (labelId: string, cluster: StrokeCluster) => {
  let adjustment = 0
  if (resemblesUppercaseT(cluster)) {
    if (labelId === 'latin_upper_T') adjustment -= 0.54
    else if (
      labelId === 'latin_lower_l' ||
      labelId === 'latin_lower_t' ||
      labelId === 'latin_lower_f' ||
      labelId === 'latin_upper_I'
    ) adjustment += 0.34
  }
  if (resemblesOpenE(cluster)) {
    if (labelId === 'latin_lower_e') adjustment -= 0.016
    if (labelId === 'latin_lower_a' || labelId === 'latin_lower_c' || labelId === 'latin_lower_o') {
      adjustment += 0.01
    }
  }
  if (resemblesLowerS(cluster)) {
    if (labelId === 'latin_lower_s') adjustment -= 0.032
    if (labelId === 'latin_lower_c' || labelId === 'latin_lower_e') adjustment += 0.016
  }
  return adjustment
}

const resemblesIntegralStroke = (stroke: Stroke) => {
  if (stroke.points.length < 4) return false
  const bounds = strokeBounds(stroke)
  const widthPixels = Math.max(1, (bounds.maxX - bounds.minX) * SOURCE_WIDTH)
  const heightPixels = Math.max(1, (bounds.maxY - bounds.minY) * SOURCE_HEIGHT)
  if (heightPixels < 54 || widthPixels / heightPixels > 0.72) return false
  const points = stroke.points
  const first = points[0]
  const last = points.at(-1)!
  const minX = minBy(points, (point) => point.x)
  const maxX = maxBy(points, (point) => point.x)
  const minY = minBy(points, (point) => point.y)
  const maxY = maxBy(points, (point) => point.y)
  const rawWidth = Math.max(0.0001, maxX - minX)
  const rawHeight = Math.max(0.0001, maxY - minY)
  const pathLength = points.slice(1).reduce((length, point, index) => {
    const previous = points[index]
    return length + Math.hypot(
      (point.x - previous.x) * SOURCE_WIDTH,
      (point.y - previous.y) * SOURCE_HEIGHT,
    )
  }, 0)
  const spansHeight = (
    Math.min(first.y, last.y) <= minY + rawHeight * 0.2 &&
    Math.max(first.y, last.y) >= maxY - rawHeight * 0.2
  )
  const oppositeEndpoints = (
    Math.abs(first.x - last.x) / rawWidth >= 0.24 &&
    ((first.y <= last.y && first.x > last.x) || (last.y <= first.y && last.x > first.x))
  )
  return spansHeight && oppositeEndpoints && pathLength >= heightPixels * 1.03
}

const resemblesSigmaStroke = (stroke: Stroke) => {
  const points = stroke.points
  if (points.length < 5) return false
  const minX = minBy(points, (point) => point.x)
  const maxX = maxBy(points, (point) => point.x)
  const minY = minBy(points, (point) => point.y)
  const maxY = maxBy(points, (point) => point.y)
  const width = Math.max(0.0001, maxX - minX)
  const height = maxY - minY
  if (height < width * 1.2) return false
  const top = points.slice(0, 2)
  const bottom = points.slice(-2)
  const topHorizontal = Math.abs(top[0].y - top[1].y) <= height * 0.12
    && Math.abs(top[0].x - top[1].x) >= width * 0.6
    && Math.min(top[0].y, top[1].y) <= minY + height * 0.2
  const bottomHorizontal = Math.abs(bottom[0].y - bottom[1].y) <= height * 0.12
    && Math.abs(bottom[0].x - bottom[1].x) >= width * 0.6
    && Math.max(bottom[0].y, bottom[1].y) >= maxY - height * 0.2
  return topHorizontal && bottomHorizontal
}

/**
 * Geometry is the only evidence that may call a mark a standalone integral or
 * sigma. A T, and personal training that merely prefers an integral label,
 * do not qualify.
 */
export const standaloneLargeOperatorGeometryEvidenceForTests = (labelId: string, strokes: Stroke[]) => {
  if (labelId === 'operator_integral') return strokes.length === 1 && resemblesIntegralStroke(strokes[0])
  if (labelId === 'operator_sum') return strokes.length === 1 && resemblesSigmaStroke(strokes[0])
  return false
}

/** A geometrically real large operator stays decisive against over-segmented text. */
export const standaloneLargeOperatorIsDecisiveForTests = ({
  labelId,
  strokes,
}: {
  labelId: string
  strokes: Stroke[]
  competingTextCharacters?: number
  personalSupport?: number
  personalConfidence?: number
}) => standaloneLargeOperatorGeometryEvidenceForTests(labelId, strokes)

export const mathGeometryAdjustment = (labelId: string, cluster: StrokeCluster) => {
  const width = Math.max(0.0001, cluster.maxX - cluster.minX)
  const height = Math.max(0.0001, cluster.maxY - cluster.minY)
  const pixelAspect = (width * SOURCE_WIDTH) / (height * SOURCE_HEIGHT)
  const strokeAspects = cluster.strokes.map((stroke) => {
    const bounds = strokeBounds(stroke)
    return ((bounds.maxX - bounds.minX) * SOURCE_WIDTH) /
      Math.max(1, (bounds.maxY - bounds.minY) * SOURCE_HEIGHT)
  })
  const pathLength = cluster.strokes.reduce((total, stroke) => total + stroke.points.reduce((length, point, index) => {
    const previous = stroke.points[index - 1]
    if (!previous) return length
    return length + Math.hypot(
      (point.x - previous.x) * SOURCE_WIDTH,
      (point.y - previous.y) * SOURCE_HEIGHT,
    )
  }, 0), 0)
  const horizontalStrokes = strokeAspects.filter((aspect) => aspect >= 3.2).length
  const verticalStrokes = strokeAspects.filter((aspect) => aspect <= 0.34).length
  const pointLike = cluster.strokes.length === 1 && pathLength <= 16 &&
    width * SOURCE_WIDTH <= 24 && height * SOURCE_HEIGHT <= 24
  const mostlyHorizontal = pixelAspect >= 4.2 && cluster.strokes.length === 1
  const mostlyVertical = pixelAspect <= 0.24 && cluster.strokes.length === 1
  const twoHorizontalBars = cluster.strokes.length === 2 && horizontalStrokes === 2
  const horizontalPlusStroke = cluster.strokes
    .map((stroke, index) => ({ bounds: strokeBounds(stroke), aspect: strokeAspects[index] }))
    .find((entry) => entry.aspect >= 3.2)
  const verticalPlusStroke = cluster.strokes
    .map((stroke, index) => ({ bounds: strokeBounds(stroke), aspect: strokeAspects[index] }))
    .find((entry) => entry.aspect <= 0.34)
  const horizontalPlusCenterY = horizontalPlusStroke
    ? (horizontalPlusStroke.bounds.minY + horizontalPlusStroke.bounds.maxY) / 2
    : 0
  const verticalPlusHeight = verticalPlusStroke
    ? verticalPlusStroke.bounds.maxY - verticalPlusStroke.bounds.minY
    : 0
  const plusShape = Boolean(
    cluster.strokes.length === 2 &&
    horizontalPlusStroke &&
    verticalPlusStroke &&
    horizontalPlusCenterY >= verticalPlusStroke.bounds.minY + verticalPlusHeight * 0.22 &&
    horizontalPlusCenterY <= verticalPlusStroke.bounds.maxY - verticalPlusHeight * 0.22
  )
  const productShape = resemblesProductOperatorStrokes(cluster.strokes)
  const uppercaseTShape = resemblesUppercaseT(cluster)
  const integralStrokeCount = cluster.strokes.filter(resemblesIntegralStroke).length
  const repeatedIntegralShape = (
    (cluster.strokes.length === 2 || cluster.strokes.length === 3) &&
    integralStrokeCount === cluster.strokes.length
  )
  const divisionShape = cluster.strokes.length === 3 && horizontalStrokes === 1 &&
    cluster.strokes.filter((stroke) => stroke.points.length <= 2).length >= 2
  const primaryStroke = cluster.strokes.length === 1 ? cluster.strokes[0] : null
  const primaryPoints = primaryStroke?.points ?? []
  const rawMinX = primaryPoints.length ? minBy(primaryPoints, (point) => point.x) : 0
  const rawMaxX = primaryPoints.length ? maxBy(primaryPoints, (point) => point.x) : 0
  const rawWidth = Math.max(0.0001, rawMaxX - rawMinX)
  const firstPoint = primaryPoints[0]
  const lastPoint = primaryPoints.at(-1)
  const middlePoints = primaryPoints.slice(
    Math.floor(primaryPoints.length * 0.35),
    Math.max(Math.floor(primaryPoints.length * 0.65), Math.floor(primaryPoints.length * 0.35) + 1),
  )
  const middleX = middlePoints.length
    ? middlePoints.reduce((sum, point) => sum + point.x, 0) / middlePoints.length
    : 0
  const endpointMeanX = firstPoint && lastPoint ? (firstPoint.x + lastPoint.x) / 2 : 0
  const endpointSeparation = firstPoint && lastPoint ? Math.abs(firstPoint.x - lastPoint.x) / rawWidth : 0
  const middleBulge = (middleX - endpointMeanX) / rawWidth
  const rawMinY = primaryPoints.length ? minBy(primaryPoints, (point) => point.y) : 0
  const rawMaxY = primaryPoints.length ? maxBy(primaryPoints, (point) => point.y) : 0
  const rawHeight = Math.max(0.0001, rawMaxY - rawMinY)
  const bottomPoint = primaryPoints.reduce<Stroke['points'][number] | null>((lowest, point) => (
    !lowest || point.y > lowest.y ? point : lowest
  ), null)
  const bottomIndex = bottomPoint ? primaryPoints.indexOf(bottomPoint) : -1
  const upperRightPoint = primaryPoints.reduce<Stroke['points'][number] | null>((rightmost, point) => (
    !rightmost || point.x > rightmost.x ? point : rightmost
  ), null)
  const topHorizontalTravel = primaryPoints.slice(1).reduce((travel, point, index) => {
    const previous = primaryPoints[index]
    const nearTop = (point.y + previous.y) / 2 <= rawMinY + rawHeight * 0.25
    const deltaX = Math.abs(point.x - previous.x)
    const deltaY = Math.abs(point.y - previous.y)
    return nearTop && deltaX >= deltaY * 1.55 ? travel + deltaX : travel
  }, 0)
  const radicalShape = Boolean(
    primaryPoints.length >= 5 &&
    bottomPoint && upperRightPoint &&
    bottomIndex >= 1 && bottomIndex <= primaryPoints.length - 3 &&
    bottomPoint.x <= rawMinX + rawWidth * 0.48 &&
    bottomPoint.y >= rawMinY + rawHeight * 0.7 &&
    upperRightPoint.y <= rawMinY + rawHeight * 0.25 &&
    topHorizontalTravel >= rawWidth * 0.3,
  )
  const tallCurvedStroke = Boolean(
    primaryStroke &&
    primaryPoints.length >= 4 &&
    height * SOURCE_HEIGHT >= 70 &&
    pixelAspect <= 0.78 &&
    pathLength >= height * SOURCE_HEIGHT * 1.04,
  )
  const integralCurve = (
    tallCurvedStroke &&
    firstPoint &&
    lastPoint &&
    Math.min(firstPoint.y, lastPoint.y) <= rawMinY + rawHeight * 0.18 &&
    Math.max(firstPoint.y, lastPoint.y) >= rawMaxY - rawHeight * 0.18 &&
    (firstPoint.y <= lastPoint.y
      ? firstPoint.x >= rawMinX + rawWidth * 0.52 && lastPoint.x <= rawMinX + rawWidth * 0.48
      : lastPoint.x >= rawMinX + rawWidth * 0.52 && firstPoint.x <= rawMinX + rawWidth * 0.48) &&
    endpointSeparation >= 0.28 &&
    topHorizontalTravel < rawWidth * 0.48 &&
    !radicalShape
  )
  const parenthesisCurve = tallCurvedStroke && endpointSeparation <= 0.24 && Math.abs(middleBulge) >= 0.16
  let adjustment = 0

  if (pointLike) {
    if (labelId === 'decimal_point') adjustment -= 0.05
    if (labelId === 'decimal_comma') adjustment -= 0.018
    if (labelId.startsWith('digit_') || labelId.startsWith('latin_')) adjustment += 0.018
  }
  if (mostlyHorizontal) {
    if (labelId === 'operator_minus') adjustment -= 0.045
    if (labelId === 'absolute_bar' || labelId === 'digit_1') adjustment += 0.04
  }
  if (mostlyVertical) {
    if (labelId === 'absolute_bar' || labelId === 'digit_1' || labelId === 'latin_upper_I') adjustment -= 0.018
    if (labelId === 'operator_minus') adjustment += 0.04
  }
  if (twoHorizontalBars) {
    if (labelId === 'relation_equal') adjustment -= 0.05
    if (labelId === 'operator_minus') adjustment += 0.035
  }
  if (plusShape) {
    if (labelId === 'operator_plus') adjustment -= 0.18
    if (labelId === 'digit_1' || labelId === 'absolute_bar' || labelId === 'operator_multiply') adjustment += 0.08
  }
  if (productShape) {
    if (labelId === 'operator_product') adjustment -= 0.36
    if (labelId === 'geometry_parallel' || labelId === 'latin_upper_T') adjustment += 0.28
  }
  if (uppercaseTShape) {
    if (labelId === 'latin_upper_T') adjustment -= 0.58
    if (
      labelId === 'operator_integral' ||
      labelId === 'operator_double_integral' ||
      labelId === 'operator_triple_integral' ||
      labelId === 'operator_contour_integral'
    ) adjustment += 0.68
    if (labelId === 'operator_plus') adjustment += 0.24
  }
  if (repeatedIntegralShape) {
    if (labelId === 'operator_double_integral' && integralStrokeCount === 2) adjustment -= 0.52
    if (labelId === 'operator_triple_integral' && integralStrokeCount === 3) adjustment -= 0.52
    if (labelId === 'geometry_parallel' || labelId === 'latin_upper_T') adjustment += 0.58
  } else if (labelId === 'operator_double_integral' || labelId === 'operator_triple_integral') {
    adjustment += 0.3
  }
  if (divisionShape && labelId === 'operator_divide') adjustment -= 0.045
  if (radicalShape) {
    if (labelId === 'operator_sqrt') adjustment -= 0.22
    if (labelId === 'operator_integral' || labelId === 'latin_lower_f' || labelId === 'latin_lower_t') adjustment += 0.1
  }
  if (integralCurve) {
    if (labelId === 'operator_integral') adjustment -= 0.42
    if (labelId === 'digit_1' || labelId === 'absolute_bar') adjustment += 0.12
    if (
      labelId === 'bracket_left_round' ||
      labelId === 'bracket_right_round' ||
      labelId === 'bracket_left_square' ||
      labelId === 'bracket_right_square' ||
      labelId === 'bracket_left_curly' ||
      labelId === 'bracket_right_curly'
    ) adjustment += 0.22
  }
  if (parenthesisCurve) {
    if (labelId === 'operator_integral') adjustment += 0.038
    if (middleBulge < 0 && labelId === 'bracket_left_round') adjustment -= 0.045
    if (middleBulge > 0 && labelId === 'bracket_right_round') adjustment -= 0.045
  }
  // A zero is one closed oval. Ü/Ö/Ä need dots, so a single stroke must not
  // win as an umlaut merely because the base prototypes are two points apart.
  if (primaryStroke && labelId.includes('umlaut')) adjustment += 0.06
  if (primaryStroke && resemblesInfinityStroke(primaryStroke)) {
    if (labelId === 'symbol_infinity') adjustment -= 0.08
    if (
      labelId === 'latin_lower_a' ||
      labelId === 'latin_lower_o' ||
      labelId === 'latin_upper_O' ||
      labelId === 'digit_0'
    ) adjustment += 0.04
  }
  return adjustment
}

/**
 * A wide closed stroke that pinches in the middle and has a lobe on each
 * side. A tall 8 and a retraced letter a do not qualify.
 */
const resemblesInfinityStroke = (stroke: Stroke) => {
  const points = stroke.points
  if (points.length < 8) return false
  const minX = minBy(points, (point) => point.x)
  const maxX = maxBy(points, (point) => point.x)
  const minY = minBy(points, (point) => point.y)
  const maxY = maxBy(points, (point) => point.y)
  const width = Math.max(0.0001, maxX - minX)
  const height = Math.max(0.0001, maxY - minY)
  // The shared math sample box is taller than the lemniscate, so a true
  // infinity often lands near a square. A vertical 8 stays well below this.
  if ((width * SOURCE_WIDTH) / (height * SOURCE_HEIGHT) < 0.85) return false
  const first = points[0]
  const last = points[points.length - 1]
  if (Math.hypot((first.x - last.x) * SOURCE_WIDTH, (first.y - last.y) * SOURCE_HEIGHT) > 10) return false
  const revisitsCentre = points.some((point, index) => {
    if (index < 2 || index > points.length - 3) return false
    const normalizedX = (point.x - minX) / width
    if (normalizedX < 0.38 || normalizedX > 0.62) return false
    return points.some((other, otherIndex) => {
      if (Math.abs(otherIndex - index) < 3) return false
      if (otherIndex < 2 || otherIndex > points.length - 3) return false
      return Math.hypot(
        (point.x - other.x) * SOURCE_WIDTH,
        (point.y - other.y) * SOURCE_HEIGHT,
      ) <= 8
    })
  })
  if (!revisitsCentre) return false
  const lobeHeight = (side: 'left' | 'right') => {
    const subset = points.filter((point) => {
      const normalizedX = (point.x - minX) / width
      return side === 'left' ? normalizedX <= 0.38 : normalizedX >= 0.62
    })
    if (subset.length < 2) return 0
    return (maxBy(subset, (point) => point.y) - minBy(subset, (point) => point.y)) / height
  }
  return lobeHeight('left') >= 0.55 && lobeHeight('right') >= 0.55
}
