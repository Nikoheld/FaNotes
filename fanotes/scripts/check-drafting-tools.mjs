import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  ATTACH_DISTANCE_MM,
  DEFAULT_DRAFTING_SETTINGS,
  PEN_EDGE_ZONE_MM,
  draftingChrome,
  penEdgeZoneForWidth,
  visibleTickLevel,
  RULER_HEIGHT_MM,
  RULER_LENGTH_MM,
  RULER_MAX_WIDTH_MM,
  RULER_MIN_WIDTH_MM,
  RULER_WIDTH_MM,
  SET_SQUARE_LEG_MM,
  SET_SQUARE_PROTRACTOR_DEGREES,
  SET_SQUARE_SIZE_MM,
  SOURCE_A4_PX,
  attachSetSquareToRuler,
  compassArcFill,
  compassCentreMarkSegments,
  compassRadiiNorm,
  compassTurnSign,
  defaultCompassPose,
  defaultRulerPose,
  defaultSetSquarePose,
  distanceToDrawingEdgeMm,
  draftingLocalToNorm,
  edgeAngle,
  formatDegrees,
  formatHeading,
  formatLength,
  formatMillimetres,
  keepPoseOnSheet,
  magnetThresholdMm,
  millimetresAlongEdge,
  mmToNorm,
  normToLocalMm,
  normalizeDraftingSettings,
  nudgePose,
  presetArcSweep,
  resizeRulerWidth,
  rulerDrawingEdges,
  sampleCompassArc,
  scaleTicks,
  setSquareDrawingEdges,
  snapAngle,
  snapToDraftingTools,
  penDownOnToolBody,
  snapBandMm,
  SNAP_INSIDE_MAX_MM,
  toolExtentMm,
  twoFingerTurn,
  parseDraftNumber,
} = await server.ssrLoadModule('/src/lib/draftingTools.ts')
const construction = await server.ssrLoadModule('/src/lib/inkConstruction.ts')
const { readSavedInkStrokes } = await server.ssrLoadModule('/src/lib/inkDocument.ts')
const { emitStroke } = await server.ssrLoadModule('/src/lib/noteExport/inkGeometry.ts')

const W = SOURCE_A4_PX
const H = 1273
const near = (actual, expected, tolerance, message) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected} ± ${tolerance}, got ${actual}`)
}

const snapNear = (kind, pose, localX, localY, options) => {
  const point = draftingLocalToNorm(localX, localY, pose, W, H)
  return snapToDraftingTools(point.x, point.y, [{ kind, pose }], W, H, null, undefined, options)
}

try {
  // A cleared size field is not a value (it used to parse as 0 and reset the tool to its minimum on blur).
  assert.equal(parseDraftNumber(''), null)
  assert.equal(parseDraftNumber('  '), null)
  assert.equal(parseDraftNumber('abc'), null)
  assert.equal(parseDraftNumber('16,5'), 16.5)
  assert.equal(parseDraftNumber(0), 0)
  assert.equal(parseDraftNumber(20), 20)

  // ---- Ruler ---------------------------------------------------------------
  const ruler = defaultRulerPose()
  const rulerEdges = rulerDrawingEdges(ruler, W, H)
  assert.equal(rulerEdges.length, 2, 'ruler has two long drawing edges')

  const topSnap = snapNear('ruler', ruler, 0, -RULER_HEIGHT_MM / 2 - 1)
  assert.ok(topSnap, 'live sample next to the top edge must snap')
  assert.equal(topSnap.kind, 'ruler')
  assert.equal(topSnap.edgeIndex, 0, 'top sample must land on the top edge, not the opposite one')
  near(topSnap.angle, 0, 1e-6, 'edge angle of a level ruler')

  const bottomSnap = snapNear('ruler', ruler, 0, RULER_HEIGHT_MM / 2 + 1)
  assert.ok(bottomSnap, 'live sample next to the bottom edge must snap')
  assert.equal(bottomSnap.edgeIndex, 1, 'bottom sample must land on the bottom edge, not the opposite one')

  const tenMm = snapNear('ruler', ruler, -RULER_LENGTH_MM / 2 + 10, -RULER_HEIGHT_MM / 2)
  assert.ok(tenMm)
  near(tenMm.millimetres, 10, 0.5, '10 mm along the ruler reads 10')
  near(millimetresAlongEdge(rulerEdges[0], 10 / RULER_LENGTH_MM, W, H), 10, 0.5, 'millimetresAlongEdge from the zero end')

  const longRuler = { ...ruler, lengthMm: 200 }
  const longEdges = rulerDrawingEdges(longRuler, W, H)
  near(millimetresAlongEdge(longEdges[0], 1, W, H), 200, 0.5, 'a 20 cm ruler has 20 cm edges')
  const at150 = snapNear('ruler', longRuler, -100 + 150, -RULER_HEIGHT_MM / 2)
  near(at150.millimetres, 150, 0.5, 'reading 15 cm on the long ruler')

  const wideRuler = { ...ruler, widthMm: 40 }
  const wideTop = normToLocalMm(rulerDrawingEdges(wideRuler, W, H)[0].ax, rulerDrawingEdges(wideRuler, W, H)[0].ay, wideRuler, W, H)
  const wideBottom = normToLocalMm(rulerDrawingEdges(wideRuler, W, H)[1].ax, rulerDrawingEdges(wideRuler, W, H)[1].ay, wideRuler, W, H)
  near(wideTop.y, -20, 1e-6, 'a 40 mm ruler puts its top edge 20 mm above the centre')
  near(wideBottom.y, 20, 1e-6, 'a 40 mm ruler puts its bottom edge 20 mm below the centre')
  assert.equal(snapNear('ruler', wideRuler, 0, 16), null, 'a pen deep on the body of a wide ruler does not snap: the body is a handle')
  const nearWideBottom = snapNear('ruler', wideRuler, 0, 19.2)
  assert.ok(nearWideBottom, 'a pen just inside the rim of a wide ruler lands on the edge')
  assert.equal(nearWideBottom.edgeIndex, 1, 'below the centre of a wide ruler it comes out on the bottom edge')
  const beforeTop = draftingLocalToNorm(0, -RULER_WIDTH_MM / 2, ruler, W, H)
  const widened = resizeRulerWidth(ruler, 20, W, H)
  assert.equal(widened.widthMm, 33, 'pulling the bottom edge to 20 mm local makes a 33 mm ruler')
  const afterTop = draftingLocalToNorm(0, -widened.widthMm / 2, widened, W, H)
  near(afterTop.x, beforeTop.x, 1e-9, 'widening keeps the top edge in place')
  near(afterTop.y, beforeTop.y, 1e-9, 'widening keeps the top edge in place')
  const turnedWide = resizeRulerWidth({ ...ruler, rotation: Math.PI / 3 }, 20, W, H)
  const turnedBefore = draftingLocalToNorm(0, -RULER_WIDTH_MM / 2, { ...ruler, rotation: Math.PI / 3 }, W, H)
  const turnedAfter = draftingLocalToNorm(0, -turnedWide.widthMm / 2, turnedWide, W, H)
  near(turnedAfter.x, turnedBefore.x, 1e-9, 'a turned ruler keeps its top edge while the width changes')
  near(turnedAfter.y, turnedBefore.y, 1e-9, 'a turned ruler keeps its top edge while the width changes')
  assert.equal(resizeRulerWidth(ruler, -100, W, H).widthMm, RULER_MIN_WIDTH_MM, 'the ruler cannot get thinner than its minimum')
  assert.equal(resizeRulerWidth(ruler, 500, W, H).widthMm, RULER_MAX_WIDTH_MM, 'the ruler cannot get wider than its maximum')
  assert.equal(resizeRulerWidth(ruler, 20.4, W, H).widthMm, 33, 'width snaps to whole millimetres')
  assert.equal(resizeRulerWidth(ruler, 20.4, W, H, true).widthMm, 33.5, 'Alt keeps half millimetres')
  assert.ok(penEdgeZoneForWidth(RULER_MIN_WIDTH_MM) < RULER_MIN_WIDTH_MM / 2, 'the narrowest ruler still has a grab zone between the pen edge zones')
  assert.equal(penEdgeZoneForWidth(RULER_WIDTH_MM), PEN_EDGE_ZONE_MM, 'a normal ruler keeps the full pen edge zone')
  const normalChrome = draftingChrome(3.8, 160)
  near(normalChrome.scale, 1, 1e-9, 'a full-size tool on a normal page keeps full-size grips')
  const smallTool = draftingChrome(3.8, 16)
  assert.ok(smallTool.scale < 0.3, 'a short tool shrinks its grips instead of covering the body')
  assert.ok(smallTool.handle < normalChrome.handle, 'the grip radius follows the scale')
  assert.ok(smallTool.arm < 10, 'the compass arm gets thinner with the radius')
  const smallPage = draftingChrome(1.2, 160)
  assert.ok(smallPage.scale < normalChrome.scale, 'a smaller page scales the grips down with the sheet')
  assert.equal(visibleTickLevel(4, 'cm'), 0, 'millimetre ticks stay when they have room')
  assert.equal(visibleTickLevel(1.5, 'cm'), 1, 'crowded millimetre ticks drop out before they smear')
  assert.equal(visibleTickLevel(0.4, 'cm'), 2, 'a very small scale keeps the centimetre marks')

  // The sheet is 900 × 1273: a turned tool must keep its angle and length on the
  // paper, otherwise the snap edges shear away from the SVG that draws the tool.
  const turnedRuler = { ...ruler, rotation: Math.PI / 4 }
  const turnedEdge = rulerDrawingEdges(turnedRuler, W, H)[0]
  near(edgeAngle(turnedEdge, W, H), Math.PI / 4, 1e-9, 'a ruler turned by 45° has 45° edges on the sheet')
  near(millimetresAlongEdge(turnedEdge, 1, W, H), RULER_LENGTH_MM, 1e-6, 'turning keeps the edge 16 cm long')
  const turnedLocal = normToLocalMm(turnedEdge.bx, turnedEdge.by, turnedRuler, W, H)
  near(turnedLocal.x, RULER_LENGTH_MM / 2, 1e-6, 'edge end maps back to local +8 cm')
  near(turnedLocal.y, -RULER_HEIGHT_MM / 2, 1e-6, 'edge end maps back to the top edge')

  // Magnet reach: off → no snapping at all, strong → farther samples still land.
  const farSample = snapNear('ruler', ruler, 0, -RULER_HEIGHT_MM / 2 - 5)
  assert.equal(farSample, null, '5 mm away is beyond the normal magnet')
  const strongSample = snapNear('ruler', ruler, 0, -RULER_HEIGHT_MM / 2 - 5, { thresholdMm: magnetThresholdMm('strong') })
  assert.ok(strongSample, 'strong magnet reaches 5 mm')
  assert.equal(snapNear('ruler', ruler, 0, -RULER_HEIGHT_MM / 2 - 0.5, { thresholdMm: magnetThresholdMm('off') }), null, 'magnet off never snaps')
  assert.equal(magnetThresholdMm('off'), 0)
  assert.equal(snapNear('ruler', ruler, 20, 3, { thresholdMm: magnetThresholdMm('soft') }), null, 'a pen under the ruler body does not snap')
  const underRim = snapNear('ruler', ruler, 20, RULER_HEIGHT_MM / 2 - 0.4, { thresholdMm: magnetThresholdMm('soft') })
  assert.ok(underRim, 'a pen at the very rim of the body comes out on the edge')
  assert.equal(underRim.edgeIndex, 1, 'below the centre line it comes out on the bottom edge')

  // Locked edge keeps the stroke on it even when the pen wanders off.
  const lockedFar = snapToDraftingTools(
    ...Object.values(draftingLocalToNorm(0, -RULER_HEIGHT_MM / 2 - 12, ruler, W, H)),
    [{ kind: 'ruler', pose: ruler }], W, H, { kind: 'ruler', edgeIndex: 0 },
  )
  assert.ok(lockedFar && lockedFar.edgeIndex === 0, 'locked edge follows the pen 12 mm away')

  // Scales in both units.
  const cmTicks = scaleTicks(160, 'cm')
  assert.equal(cmTicks.length, 161, 'one tick per millimetre plus the zero')
  assert.equal(cmTicks.filter((tick) => tick.label).length, 17, 'a centimetre label every 10 mm')
  assert.equal(cmTicks[150].label, '15')
  const inchTicks = scaleTicks(160, 'in')
  assert.equal(inchTicks.filter((tick) => tick.label).length, 7, 'inch labels 0–6 on a 16 cm edge')
  assert.equal(inchTicks[16].label, '1')
  assert.equal(inchTicks[4].level, 1, 'quarter inch is a mid tick')

  // ---- Two fingers turn the ruler ------------------------------------------------
  const at = (x, y) => draftingLocalToNorm(x, y, ruler, W, H)
  const hold = [at(-30, 0), at(30, 0)]
  const same = twoFingerTurn(ruler, hold, hold, W, H, 1)
  near(same.x, ruler.x, 1e-9, 'fingers that rest leave the ruler where it is')
  near(same.y, ruler.y, 1e-9, 'fingers that rest leave the ruler where it is')
  const crosswise = twoFingerTurn(ruler, hold, [at(0, -30), at(0, 30)], W, H, 1)
  near(crosswise.rotation, Math.PI / 2, 1e-9, 'the ruler turns as far as the fingers do')
  near(crosswise.x, ruler.x, 1e-9, 'a turn about the centre does not move it')
  near(crosswise.y, ruler.y, 1e-9, 'a turn about the centre does not move it')
  const offCentre = twoFingerTurn(ruler, [at(20, 0), at(60, 0)], [at(40, -20), at(40, 20)], W, H, 0)
  const underFingers = draftingLocalToNorm(40, 0, offCentre, W, H)
  near(underFingers.x, at(40, 0).x, 1e-9, 'the point between the fingers stays under them')
  near(underFingers.y, at(40, 0).y, 1e-9, 'the point between the fingers stays under them')
  const carried = twoFingerTurn(ruler, hold, [at(-60, 10), at(60, 10)], W, H, 1)
  near(carried.y, at(0, 10).y, 1e-9, 'the ruler follows the fingers')
  assert.equal(carried.lengthMm, ruler.lengthMm, 'spreading the fingers does not stretch the ruler')
  const stepped = twoFingerTurn(ruler, hold, [at(-30, -9), at(30, 9)], W, H, 15)
  near(stepped.rotation, 15 * Math.PI / 180, 1e-9, 'the angle step applies to a two-finger turn')

  // ---- Geodreieck ---------------------------------------------------------------
  const square = defaultSetSquarePose()
  assert.equal(square.sizeMm, SET_SQUARE_SIZE_MM)
  const squareEdges = setSquareDrawingEdges(square, W, H)
  assert.equal(squareEdges.length, 3, 'set square has three drawing edges')
  near(millimetresAlongEdge(squareEdges[0], 1, W, H), SET_SQUARE_SIZE_MM / 2, 0.5, 'base reads +8 cm at its right end')
  near(millimetresAlongEdge(squareEdges[0], 0, W, H), -SET_SQUARE_SIZE_MM / 2, 0.5, 'base reads −8 cm at its left end')
  near(millimetresAlongEdge(squareEdges[1], 1, W, H), SET_SQUARE_LEG_MM, 0.5, 'a leg is 16 cm / √2 long')

  const rightOfCentre = snapNear('setSquare', square, 30, 1)
  assert.ok(rightOfCentre)
  assert.equal(rightOfCentre.edgeIndex, 0, 'sample under the base snaps to the base')
  near(rightOfCentre.millimetres, 30, 0.5, 'base scale reads from the centre mark')
  const leftOfCentre = snapNear('setSquare', square, -30, 1)
  near(leftOfCentre.millimetres, -30, 0.5, 'left of the centre mark the reading is negative')

  const half = SET_SQUARE_SIZE_MM / 2
  const onLeftLeg = snapNear('setSquare', square, -half / 2 - 0.7, -half / 2 - 0.7)
  assert.ok(onLeftLeg)
  assert.equal(onLeftLeg.edgeIndex, 1, 'sample outside the left leg snaps to the left leg')
  near(onLeftLeg.millimetres, SET_SQUARE_LEG_MM / 2, 0.6, 'leg scale starts at the base corner')
  near(Math.abs(onLeftLeg.angle), Math.PI / 4, 1e-6, 'the legs run at 45°')
  const onRightLeg = snapNear('setSquare', square, half / 2 + 0.7, -half / 2 - 0.7)
  assert.ok(onRightLeg)
  assert.equal(onRightLeg.edgeIndex, 2, 'sample outside the right leg snaps to the right leg')

  assert.equal(snapNear('setSquare', square, 0, -10), null, 'a pen deep under the set square body does not snap')
  const insideNearBase = snapNear('setSquare', square, 0, -0.8)
  assert.ok(insideNearBase)
  assert.equal(insideNearBase.edgeIndex, 0, 'a pen just inside the rim comes out on the nearest edge')
  near(insideNearBase.millimetres, 0, 0.5, 'centre mark reads 0')

  const flipped = { ...square, flipped: true }
  const flippedBase = snapNear('setSquare', flipped, 30, -1)
  assert.ok(flippedBase && flippedBase.edgeIndex === 0, 'flipped: the free side of the base is above it')
  const flippedLeg = snapNear('setSquare', flipped, -half / 2 - 0.7, half / 2 + 0.7)
  assert.ok(flippedLeg && flippedLeg.edgeIndex === 1, 'flipped: legs point the other way')

  const bigSquare = { ...square, sizeMm: 200 }
  near(millimetresAlongEdge(setSquareDrawingEdges(bigSquare, W, H)[0], 1, W, H), 100, 0.5, 'a 20 cm Geodreieck reads +10 cm at the end')

  assert.ok(SET_SQUARE_PROTRACTOR_DEGREES.includes(0))
  assert.ok(SET_SQUARE_PROTRACTOR_DEGREES.includes(90))
  assert.ok(SET_SQUARE_PROTRACTOR_DEGREES.includes(180), 'protractor must reach 180°, not stop at 90°')
  assert.ok(SET_SQUARE_PROTRACTOR_DEGREES.some((degree) => degree > 90))
  assert.equal(formatDegrees(Math.PI / 2), '90°')
  assert.equal(formatDegrees(Math.PI), '180°')
  assert.equal(formatDegrees(Math.PI * 190 / 180), '170°', 'line angles fold to 0–180°')
  assert.equal(formatHeading(-Math.PI / 2), '270°', 'headings run 0–359°')

  // ---- Set square lies down against the ruler ------------------------------------
  const levelRuler = { ...ruler, x: 0.5, y: 0.5, rotation: 0 }
  const rulerTop = rulerDrawingEdges(levelRuler, W, H)[0]
  const aboveTop = (mmAbove) => rulerTop.ay - mmToNorm(mmAbove, H)
  const tilted = { ...square, x: 0.5, y: aboveTop(4), rotation: 5 * Math.PI / 180 }
  const attached = attachSetSquareToRuler(tilted, levelRuler, W, H)
  assert.ok(attached, 'a set square 4 mm above the ruler, 5° off, lies down')
  near(attached.rotation, 0, 1e-9, 'attached base is parallel to the ruler')
  const attachedBase = setSquareDrawingEdges(attached, W, H)[0]
  near(attachedBase.ay, rulerTop.ay, 1e-9, 'attached base sits exactly on the ruler edge')
  near(attachedBase.by, rulerTop.ay, 1e-9, 'both ends of the base on the edge')
  near(attached.x, 0.5, 1e-9, 'attaching never slides the square along the ruler')

  const farAway = attachSetSquareToRuler({ ...tilted, y: aboveTop(ATTACH_DISTANCE_MM * 3) }, levelRuler, W, H)
  assert.equal(farAway, null, 'out of reach nothing attaches')
  const wayOff = attachSetSquareToRuler({ ...tilted, rotation: 20 * Math.PI / 180 }, levelRuler, W, H)
  assert.equal(wayOff, null, 'a clearly turned square is not forced flat')
  const pointingIn = attachSetSquareToRuler({ ...tilted, flipped: true }, levelRuler, W, H)
  assert.equal(pointingIn, null, 'a square whose body would overlap the ruler does not attach')

  // Midline on the ruler edge: perpendicular through a point of the ruler.
  const upright = { ...square, x: 0.5, y: aboveTop(3), rotation: Math.PI / 2 + 4 * Math.PI / 180 }
  const perpendicular = attachSetSquareToRuler(upright, levelRuler, W, H)
  assert.ok(perpendicular, 'upright square with its centre line near the ruler attaches')
  near(perpendicular.rotation, Math.PI / 2, 1e-9, 'centre line ends up perpendicular to the ruler')
  const centreLocal = normToLocalMm(perpendicular.x, perpendicular.y, levelRuler, W, H)
  near(centreLocal.y, -RULER_HEIGHT_MM / 2, 1e-6, 'the base centre sits on the ruler edge')

  // Leg on the ruler edge (apex pointing down at 135°): the other leg stands
  // perpendicular on the ruler, and sliding along gives parallel perpendiculars.
  const legDown = { ...square, x: 0.5, y: aboveTop(3 + SET_SQUARE_LEG_MM / 2), rotation: Math.PI * 3 / 4 + 3 * Math.PI / 180 }
  const legAttached = attachSetSquareToRuler(legDown, levelRuler, W, H)
  assert.ok(legAttached, 'a leg near the ruler attaches')
  near(legAttached.rotation, Math.PI * 3 / 4, 1e-9, 'leg becomes parallel to the ruler')
  const legEdge = setSquareDrawingEdges(legAttached, W, H)[2]
  near(legEdge.ay, rulerTop.ay, 1e-9, 'the leg lies on the ruler edge')
  near(legEdge.by, rulerTop.ay, 1e-9, 'the whole leg lies on the ruler edge')
  // A leg that would put the body across the ruler (apex up, at −45°) does not attach to the top edge.
  const legAcross = attachSetSquareToRuler({ ...square, x: 0.5, y: rulerTop.ay + mmToNorm(SET_SQUARE_LEG_MM / 2 - 3, H), rotation: -Math.PI / 4 }, levelRuler, W, H)
  assert.equal(legAcross, null, 'a leg on the wrong side of the ruler edge is not attached')

  // ---- Angle snapping ------------------------------------------------------------
  near(snapAngle(31 * Math.PI / 180, 15), 30 * Math.PI / 180, 1e-9, '31° rasters to 30° in 15° steps')
  near(snapAngle(44 * Math.PI / 180, 45), 45 * Math.PI / 180, 1e-9, '44° rasters to 45°')
  near(snapAngle(31.3 * Math.PI / 180, 0), 31.3 * Math.PI / 180, 1e-12, 'step 0 leaves the angle alone')
  near(snapAngle(31.3 * Math.PI / 180, 1), 31 * Math.PI / 180, 1e-9, '1° raster')

  // ---- Compass ---------------------------------------------------------------------
  const compass = defaultCompassPose()
  near(presetArcSweep(90, 'cw'), Math.PI / 2, 1e-12, 'clockwise sweep is positive on screen')
  near(presetArcSweep(90, 'ccw'), -Math.PI / 2, 1e-12, 'counter-clockwise sweep is negative')
  const quarter = sampleCompassArc(compass, 0, Math.PI / 2, W, H)
  assert.ok(quarter.length >= 40, 'a quarter circle is densely sampled')
  const marks = compassCentreMarkSegments(compass, W, H)
  assert.equal(marks.length, 2, 'centre mark is a cross of two strokes')
  near(marks[0][1].x - marks[0][0].x, mmToNorm(3.2, W), 1e-9, 'cross spans 3.2 mm')
  const pencil = { x: compass.x + mmToNorm(compass.radiusMm, W), y: compass.y }
  const onCircle = snapToDraftingTools(pencil.x, pencil.y + mmToNorm(1, H), [{ kind: 'compass', pose: compass }], W, H)
  assert.ok(onCircle && onCircle.kind === 'compass', 'pen next to the circle snaps onto it')
  near(onCircle.millimetres, compass.radiusMm, 1e-9, 'compass reading is the radius')
  assert.equal(
    snapToDraftingTools(pencil.x, pencil.y, [{ kind: 'compass', pose: compass }], W, H, null, undefined, { thresholdMm: 0 }),
    null,
    'magnet off also releases the compass circle',
  )

  // ---- Settings & formatting -----------------------------------------------------
  assert.deepEqual(normalizeDraftingSettings(null), DEFAULT_DRAFTING_SETTINGS, 'garbage settings fall back to the defaults')
  const custom = normalizeDraftingSettings({ unit: 'in', angleStep: 15, magnet: 'strong', rulerLengthMm: 9999, setSquareSizeMm: 200, arcDirection: 'ccw' })
  assert.equal(custom.unit, 'in')
  assert.equal(custom.angleStep, 15)
  assert.equal(custom.magnet, 'strong')
  assert.equal(custom.rulerLengthMm, 500, 'ruler length is clamped')
  assert.equal(normalizeDraftingSettings({ rulerWidthMm: 1 }).rulerWidthMm, RULER_MIN_WIDTH_MM, 'ruler width is clamped at the minimum')
  assert.equal(normalizeDraftingSettings({ rulerWidthMm: 999 }).rulerWidthMm, RULER_MAX_WIDTH_MM, 'ruler width is clamped at the maximum')
  assert.equal(normalizeDraftingSettings({}).rulerWidthMm, RULER_WIDTH_MM, 'saved settings without a width keep the default')
  assert.equal(custom.setSquareSizeMm, 200)
  assert.equal(custom.arcDirection, 'ccw')
  assert.equal(normalizeDraftingSettings({ angleStep: 7 }).angleStep, DEFAULT_DRAFTING_SETTINGS.angleStep, 'unknown steps fall back')
  assert.equal(defaultRulerPose({ rulerLengthMm: 300 }).lengthMm, 300, 'new rulers take the remembered length')
  assert.equal(defaultRulerPose({ rulerWidthMm: 40 }).widthMm, 40, 'new rulers take the remembered width')

  assert.equal(formatMillimetres(160), '16 cm')
  assert.equal(formatMillimetres(35), '3,5 cm')
  assert.equal(formatMillimetres(7), '7 mm')
  assert.equal(formatLength(-30, 'cm', true), '−3 cm', 'centred readings carry their sign')
  assert.equal(formatLength(30, 'cm', true), '+3 cm')
  assert.equal(formatLength(25.4, 'in'), '1,00″')
  assert.equal(formatLength(0.02, 'cm', true), '0 mm', 'the centre mark reads plain zero')

  const nudged = nudgePose(ruler, 10, 0, W, H)
  near(nudged.x - ruler.x, mmToNorm(10, W), 1e-12, 'arrow keys move by sheet millimetres')

  // ---- Placement on the sheet -------------------------------------------------------
  const levelExtent = toolExtentMm('ruler', ruler)
  near(levelExtent.maxX - levelExtent.minX, RULER_LENGTH_MM, 1e-9, 'a level ruler is as wide as it is long')
  near(levelExtent.maxY - levelExtent.minY, RULER_HEIGHT_MM, 1e-9, 'and as high as its body')
  const uprightExtent = toolExtentMm('ruler', { ...ruler, rotation: Math.PI / 2 })
  near(uprightExtent.maxY - uprightExtent.minY, RULER_LENGTH_MM, 1e-9, 'an upright ruler is as high as it is long')
  const sheetWidthMm = RULER_LENGTH_MM / mmToNorm(RULER_LENGTH_MM, W)
  const nearRightEdge = keepPoseOnSheet('ruler', { ...ruler, x: 0.98, y: 0.5 }, W, H)
  near(
    nearRightEdge.x + mmToNorm(RULER_LENGTH_MM / 2, W),
    1 - mmToNorm(2, W),
    1e-9,
    'a ruler dropped at the right edge is pulled back onto the sheet with a 2 mm margin',
  )
  assert.equal(keepPoseOnSheet('ruler', ruler, W, H).x, ruler.x, 'a ruler that fits stays where it is')
  const shortSheetHeight = Math.round(H * 0.15)
  const tall = keepPoseOnSheet('ruler', { ...ruler, x: 0.5, y: 0.9, rotation: Math.PI / 2 }, W, shortSheetHeight)
  assert.ok(tall.y > 0 && tall.y < 1, 'a tool taller than the sheet keeps its origin on the sheet')
  assert.ok(sheetWidthMm > RULER_LENGTH_MM, 'the A4 sheet is wider than the default ruler')

  // ---- Construction strokes: flag, colour, visibility, exports ---------------------------------
  {
    const raw = [{ color: '#112233', construction: true, points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.3 }] }, { color: '#112233', points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.3 }] }]
    const parsed = readSavedInkStrokes(raw, '#000000')
    assert.equal(parsed[0].construction, true, 'the construction flag is read')
    assert.equal(parsed[1].construction, undefined, 'an ordinary stroke has no flag')
    assert.equal(normalizeDraftingSettings({ constructionMode: true }).constructionMode, false, 'construction mode never persists')
    assert.equal(normalizeDraftingSettings({}).constructionColor, construction.DEFAULT_CONSTRUCTION_COLOR)
    assert.equal(normalizeDraftingSettings({ constructionColor: 'red' }).constructionColor, construction.DEFAULT_CONSTRUCTION_COLOR, 'a bad colour falls back')
    assert.equal(normalizeDraftingSettings({}).showConstruction, true)
    const emit = (stroke) => { const out = []; emitStroke(out, { gs: () => 'G' }, stroke, 600, 800, 1); return out.join('\n') }
    construction.setConstructionView({ visible: true, color: '#5b8def' })
    assert.ok(emit(parsed[0]).includes('0.357 0.553 0.937'), 'a visible construction stroke exports in the construction colour')
    construction.setConstructionView({ visible: false })
    assert.equal(emit(parsed[0]), '', 'a hidden construction stroke stays out of exports')
    assert.ok(emit(parsed[1]).length > 0, 'ordinary strokes always export')
    construction.setConstructionView({ visible: true })
  }

  // ---- Ruler capture band: middle, inside the rim, at the edge, outside --------------------------
  {
    const top = -RULER_HEIGHT_MM / 2
    const display = { width: W, height: H }
    const at = (localY) => draftingLocalToNorm(20, localY, ruler, W, H)
    const snapAt = (localY) => {
      const point = at(localY)
      return snapToDraftingTools(point.x, point.y, [{ kind: 'ruler', pose: ruler }], W, H, null, display)
    }
    const bodyAt = (localY) => {
      const point = at(localY)
      return penDownOnToolBody(point.x, point.y, [{ kind: 'ruler', pose: ruler }], W, H, display)
    }
    const band = snapBandMm(3.2, W, display)
    assert.ok(band.outsideMm >= 3.2 && band.outsideMm <= 8, 'outside band is a few millimetres')
    assert.ok(band.insideMm > 0 && band.insideMm <= SNAP_INSIDE_MAX_MM && band.insideMm < band.outsideMm / 2, 'inside band is a sliver, mostly outside')
    // Middle of the body and 40% in: no snap, and the pen-down grabs the ruler instead of drawing.
    for (const y of [0, top + RULER_HEIGHT_MM * 0.4, top + 5, top + 3]) {
      assert.equal(snapAt(y), null, `local y ${y}: deep in the body there is no snap`)
      assert.equal(bodyAt(y), true, `local y ${y}: a pen-down deep in the body grabs the ruler`)
    }
    // Inside rim: snaps to the edge and may draw.
    const rim = snapAt(top + band.insideMm * 0.5)
    assert.ok(rim && rim.edgeIndex === 0, 'a hair inside the edge snaps to it')
    assert.equal(bodyAt(top + band.insideMm * 0.5), false, 'a hair inside the edge draws')
    // At the edge.
    const atEdge = snapAt(top)
    assert.ok(atEdge && atEdge.edgeIndex === 0, 'on the edge snaps')
    assert.equal(bodyAt(top), false, 'on the edge draws')
    // Outside: within the band snaps, beyond it does not.
    const outside = snapAt(top - band.outsideMm * 0.8)
    assert.ok(outside && outside.edgeIndex === 0, 'a little outside the edge snaps to it')
    assert.equal(snapAt(top - band.outsideMm * 1.5), null, 'far outside the edge there is no snap')
    assert.equal(bodyAt(top - band.outsideMm * 0.8), false, 'outside the body never grabs')
    // Magnet off: nothing snaps and the whole body is a handle.
    const off = at(top + 0.5)
    assert.equal(snapToDraftingTools(off.x, off.y, [{ kind: 'ruler', pose: ruler }], W, H, null, display, { thresholdMm: 0 }), null, 'magnet off does not snap')
    assert.equal(penDownOnToolBody(off.x, off.y, [{ kind: 'ruler', pose: ruler }], W, H, display, { thresholdMm: 0 }), true, 'magnet off: the body is a handle')
    // Zoomed far out the band keeps a usable screen size.
    const small = { width: W / 4, height: H / 4 }
    assert.ok(snapBandMm(3.2, W, small).outsideMm > band.outsideMm - 1e-9, 'zoomed out the outside band grows')
  }

  // ---- Pen on the body: edge zone vs. handle --------------------------------------------
  const onEdge = draftingLocalToNorm(20, -RULER_HEIGHT_MM / 2 + 2, ruler, W, H)
  near(distanceToDrawingEdgeMm('ruler', ruler, onEdge.x, onEdge.y, W, H), 2, 1e-6, 'two millimetres inside the top edge')
  const inMiddle = draftingLocalToNorm(20, 0, ruler, W, H)
  near(distanceToDrawingEdgeMm('ruler', ruler, inMiddle.x, inMiddle.y, W, H), RULER_HEIGHT_MM / 2, 1e-6, 'the body centre is half a body away')
  assert.ok(PEN_EDGE_ZONE_MM < RULER_HEIGHT_MM / 2, 'the ruler keeps a grab zone between the two pen edge zones')
  const squareCentre = draftingLocalToNorm(0, -20, square, W, H)
  const squareBase = draftingLocalToNorm(0, -1, square, W, H)
  assert.ok(distanceToDrawingEdgeMm('setSquare', square, squareCentre.x, squareCentre.y, W, H) > PEN_EDGE_ZONE_MM, 'the set square interior is a handle')
  near(distanceToDrawingEdgeMm('setSquare', square, squareBase.x, squareBase.y, W, H), 1, 1e-6, 'one millimetre above the base')
  assert.equal(distanceToDrawingEdgeMm('compass', compass, compass.x, compass.y, W, H), Number.POSITIVE_INFINITY, 'the compass has no straight edges')

  // ---- Wiring ----------------------------------------------------------------------
  const boardSource = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
  assert.match(
    boardSource,
    /\.lw-drawing-board\.is-inline \.lw-drafting-layer\s*\{[^}]*inset:\s*var\(--paper-scroll-room, 0px\)[^}]*width:\s*calc\(100% - 2 \* var\(--paper-scroll-room, 0px\)\)/u,
    'the inline tool layer shares the paper box, not the scroll room around it',
  )
  assert.match(boardSource, /keepPoseOnSheet\(\s*kind,/u, 'tools are shown inside the sheet')
  const compassDraw = boardSource.slice(
    boardSource.indexOf('const handleCompassDraw'),
    boardSource.indexOf('const visibleSheetCentre'),
  )
  assert.ok(compassDraw.includes('commitReadyStrokes'), 'the compass still commits the arc and the circle')
  assert.equal(compassDraw.includes('setNotice'), false, 'drawing with the compass never opens a notice')
  assert.equal(compassDraw.includes('gezeichnet'), false, 'drawing with the compass never announces the arc')
  {
  // Parallel shift and "edge through two points".
  const P = await server.ssrLoadModule('/src/lib/draftingTools.ts')
  const mmOf = (point) => ({ x: P.normToMm(point.x, W), y: P.normToMm(point.y, H) })
  const edgeLineDistanceMm = (edge, point) => {
    const e1 = mmOf({ x: edge.ax, y: edge.ay })
    const e2 = mmOf({ x: edge.bx, y: edge.by })
    const p = mmOf(point)
    const length = Math.hypot(e2.x - e1.x, e2.y - e1.y)
    return ((p.x - e1.x) * (e2.y - e1.y) - (p.y - e1.y) * (e2.x - e1.x)) / length
  }
  const alongEdgeFraction = (edge, point) => {
    const e1 = mmOf({ x: edge.ax, y: edge.ay })
    const e2 = mmOf({ x: edge.bx, y: edge.by })
    const p = mmOf(point)
    const length = Math.hypot(e2.x - e1.x, e2.y - e1.y)
    return ((p.x - e1.x) * (e2.x - e1.x) + (p.y - e1.y) * (e2.y - e1.y)) / (length * length)
  }
  const mmPoint = (xMm, yMm) => ({ x: mmToNorm(xMm, W), y: mmToNorm(yMm, H) })

  // Normal points down, or right for a vertical edge.
  near(P.parallelNormal(0).y, 1, 1e-9, 'a level edge shifts down')
  assert.ok(P.parallelNormal(Math.PI).y > 0.999, 'a half turn still shifts down')
  assert.ok(P.parallelNormal(Math.PI / 2).x > 0.999, 'a vertical edge shifts right')

  // Dragging only moves across the edge and snaps the distance to whole millimetres.
  const slider = { ...defaultRulerPose(), x: 0.4, y: 0.3, rotation: 30 * Math.PI / 180, parallel: true, parallelRef: { x: 0.4, y: 0.3 } }
  const dragged = P.dragParallelPose(slider, { x: 23.4, y: -9.1 }, { unit: 'cm', magnet: 'normal' }, W, H)
  near(dragged.rotation, slider.rotation, 1e-12, 'the angle stays locked')
  const shiftMm = { x: P.normToMm(dragged.x - slider.x, W), y: P.normToMm(dragged.y - slider.y, H) }
  const alongDir = { x: Math.cos(slider.rotation), y: Math.sin(slider.rotation) }
  near(shiftMm.x * alongDir.x + shiftMm.y * alongDir.y, 0, 1e-9, 'no movement along the edge')
  const expectedAcross = 23.4 * P.parallelNormal(slider.rotation).x + -9.1 * P.parallelNormal(slider.rotation).y
  near(P.parallelOffsetMm(dragged, W, H), Math.round(expectedAcross), 1e-9, 'distance snaps to a whole millimetre')
  const freeDrag = P.dragParallelPose(slider, { x: 23.4, y: -9.1 }, { unit: 'cm', magnet: 'off' }, W, H)
  near(P.parallelOffsetMm(freeDrag, W, H), expectedAcross, 1e-9, 'magnet off leaves the distance free')
  const altDrag = P.dragParallelPose(slider, { x: 23.4, y: -9.1 }, { unit: 'cm', magnet: 'strong', free: true }, W, H)
  near(P.parallelOffsetMm(altDrag, W, H), expectedAcross, 1e-9, 'Alt leaves the distance free')
  const inchDrag = P.dragParallelPose(slider, { x: 0, y: 20 }, { unit: 'in', magnet: 'normal' }, W, H)
  const inchOffset = P.parallelOffsetMm(inchDrag, W, H) / (25.4 / 16)
  near(inchOffset, Math.round(inchOffset), 1e-9, 'inches snap to sixteenths')
  // A drag that starts off the grid snaps relative to the reference line.
  const offGrid = P.shiftPoseAcross(slider, 2.4, W, H)
  const offGridDrag = P.dragParallelPose(offGrid, { x: 0, y: 5 }, { unit: 'cm', magnet: 'normal' }, W, H)
  near(P.parallelOffsetMm(offGridDrag, W, H) % 1, 0, 1e-9, 'a drag from a loose pose ends on the grid')
  // Vertical and flipped rulers shift the same way.
  const upright = { ...defaultRulerPose(), rotation: Math.PI / 2, parallel: true }
  const uprightDrag = P.dragParallelPose(upright, { x: 12, y: 40 }, { unit: 'cm', magnet: 'normal' }, W, H)
  near(P.normToMm(uprightDrag.x - upright.x, W), 12, 1e-9, 'a vertical ruler follows the horizontal drag')
  near(P.normToMm(uprightDrag.y - upright.y, H), 0, 1e-9, 'a vertical ruler ignores the vertical drag')

  // Steps and arrow keys.
  const stepped = P.stepParallelPose(slider, 5, 1, W, H)
  near(P.parallelOffsetMm(stepped, W, H), 5, 1e-9, 'a step shifts by exactly its size')
  near(P.parallelOffsetMm(P.stepParallelPose(stepped, 5, -1, W, H), W, H), 0, 1e-9, 'a step back returns to the reference')
  assert.equal(P.parallelArrowDirection(0, { x: 0, y: 1 }), 1)
  assert.equal(P.parallelArrowDirection(0, { x: 0, y: -1 }), -1)
  assert.equal(P.parallelArrowDirection(0, { x: 1, y: 0 }), 0, 'an arrow along the edge does nothing')
  assert.equal(P.parallelArrowDirection(Math.PI / 2, { x: 1, y: 0 }), 1)

  // Mode switch and reference.
  const on = P.setParallelMode({ ...defaultRulerPose(), x: 0.3, y: 0.2 }, true)
  assert.equal(on.parallel, true)
  assert.deepEqual(on.parallelRef, { x: 0.3, y: 0.2 })
  const off = P.setParallelMode(P.shiftPoseAcross(on, 10, W, H), false)
  assert.equal(off.parallel, undefined)
  assert.equal(off.parallelRef, undefined)
  assert.ok(off.y > 0.2, 'turning it off keeps the pose')
  const rezeroed = P.resetParallelReference(P.shiftPoseAcross(on, 10, W, H))
  near(P.parallelOffsetMm(rezeroed, W, H), 0, 1e-9, 'reset makes the current edge the zero')
  assert.equal(P.formatParallelOffset(5, 'cm'), '5 mm')
  assert.equal(P.formatParallelOffset(-7.5, 'cm'), '7,5 mm')
  assert.equal(P.formatParallelOffset(15, 'cm'), '1,5 cm')
  assert.equal(P.formatParallelOffset(100, 'cm'), '10 cm')
  assert.equal(P.formatParallelOffset(25.4 * 3 / 16, 'in'), '3/16″')
  assert.equal(P.formatParallelOffset(25.4 * 1.5, 'in'), '1 1/2″')
  assert.equal(P.formatParallelOffset(0, 'in'), '0″')
  assert.equal(P.normalizeDraftingSettings({}).parallelStepMm, 5, 'old settings get the default step')
  assert.equal(P.normalizeDraftingSettings({ parallelStepMm: 12 }).parallelStepMm, 12)
  assert.equal(P.normalizeDraftingSettings({ parallelStepMm: -3 }).parallelStepMm, 0.5, 'the step is clamped')
  assert.equal(P.normalizeDraftingSettings({ parallelStepMm: 'x' }).parallelStepMm, 5)

  // Edge through two points: exact for level, upright, diagonal and reversed lines, on a non-square sheet.
  const lines = [
    ['level', mmPoint(40, 60), mmPoint(120, 60)],
    ['upright', mmPoint(70, 30), mmPoint(70, 110)],
    ['diagonal', mmPoint(30, 40), mmPoint(110, 95)],
    ['reversed', mmPoint(120, 80), mmPoint(35, 140)],
  ]
  for (const [name, a, b] of lines) {
    for (const kind of ['ruler', 'setSquare']) {
      const start = kind === 'ruler' ? { ...defaultRulerPose(), x: 0.5, y: 0.5, rotation: 0.4 } : { ...defaultSetSquarePose(), x: 0.5, y: 0.5, rotation: 0.4 }
      const placed = P.placeEdgeThroughPoints(kind, start, a, b, W, H)
      assert.ok(placed, `${kind} ${name} placed`)
      const edges = kind === 'ruler' ? rulerDrawingEdges(placed.pose, W, H) : setSquareDrawingEdges(placed.pose, W, H)
      const edge = edges[placed.edgeIndex]
      near(edgeLineDistanceMm(edge, a), 0, 1e-6, `${kind} ${name}: A on the edge`)
      near(edgeLineDistanceMm(edge, b), 0, 1e-6, `${kind} ${name}: B on the edge`)
      const tA = alongEdgeFraction(edge, a)
      const tB = alongEdgeFraction(edge, b)
      assert.ok(tA >= 0 && tA <= 1 && tB >= 0 && tB <= 1, `${kind} ${name}: both points lie on the drawn part of the edge`)
      assert.ok(kind === 'setSquare' || tA < tB, `${kind} ${name}: the zero mark is before A`)
      assert.deepEqual(placed.pose.throughA, a)
      assert.deepEqual(placed.pose.throughB, b)
      near(placed.pose.rotation, Math.atan2(P.normToMm(b.y - a.y, H), P.normToMm(b.x - a.x, W)), 1e-12, `${kind} ${name}: the angle is not rounded`)
    }
  }
  // The body keeps its side; ambiguous goes below.
  const above = P.placeEdgeThroughPoints('ruler', { ...defaultRulerPose(), x: mmToNorm(80, W), y: mmToNorm(30, H) }, mmPoint(40, 60), mmPoint(120, 60), W, H)
  assert.ok(above.pose.y < mmToNorm(60, H), 'a ruler that was above the line stays above it')
  assert.equal(above.edgeIndex, 1, 'with the body above, the bottom edge draws')
  const ambiguous = P.placeEdgeThroughPoints('ruler', { ...defaultRulerPose(), x: mmToNorm(80, W), y: mmToNorm(60, H) }, mmPoint(40, 60), mmPoint(120, 60), W, H)
  assert.ok(ambiguous.pose.y > mmToNorm(60, H), 'an ambiguous body goes below')
  const ambiguousVertical = P.placeEdgeThroughPoints('ruler', { ...defaultRulerPose(), x: mmToNorm(70, W), y: mmToNorm(70, H) }, mmPoint(70, 30), mmPoint(70, 110), W, H)
  assert.ok(ambiguousVertical.pose.x > mmToNorm(70, W), 'an ambiguous body goes right of a vertical line')
  const flippedSquare = P.placeEdgeThroughPoints('setSquare', { ...defaultSetSquarePose(), x: mmToNorm(80, W), y: mmToNorm(30, H) }, mmPoint(40, 60), mmPoint(120, 60), W, H)
  assert.equal(flippedSquare.pose.flipped, false, 'the Geodreieck apex stays above the line')
  const belowSquare = P.placeEdgeThroughPoints('setSquare', { ...defaultSetSquarePose(), x: mmToNorm(80, W), y: mmToNorm(100, H) }, mmPoint(40, 60), mmPoint(120, 60), W, H)
  assert.equal(belowSquare.pose.flipped, true, 'the Geodreieck apex stays below the line')
  // Length: a short ruler grows, a long enough one keeps its length, an impossible span centres.
  const short = P.placeEdgeThroughPoints('ruler', { ...defaultRulerPose(), lengthMm: 50 }, mmPoint(20, 60), mmPoint(170, 60), W, H)
  assert.ok(short.pose.lengthMm >= 150 + 2 * P.THROUGH_POINTS_MARGIN_MM - 1e-9, 'a short ruler is lengthened past both points')
  const longEnough = P.placeEdgeThroughPoints('ruler', { ...defaultRulerPose(), lengthMm: 300 }, mmPoint(20, 60), mmPoint(100, 60), W, H)
  assert.equal(longEnough.pose.lengthMm, 300, 'a long ruler keeps its length')
  near(alongEdgeFraction(rulerDrawingEdges(longEnough.pose, W, H)[longEnough.edgeIndex], mmPoint(20, 60)), P.THROUGH_POINTS_MARGIN_MM / 300, 1e-9, 'the zero mark sits a margin before A')
  const huge = P.placeEdgeThroughPoints('ruler', defaultRulerPose(), mmPoint(0, 60), mmPoint(210, 60), W, H)
  assert.equal(huge.pose.lengthMm, 210 + 2 * P.THROUGH_POINTS_MARGIN_MM, 'the ruler grows to what is needed')
  const impossible = P.placeEdgeThroughPoints('ruler', defaultRulerPose(), { x: 0, y: 0.1 }, { x: 0.99999, y: 0.1 }, 3000, H)
  assert.ok(impossible, 'a span past the longest ruler still places it')
  const wide = P.placeEdgeThroughPoints('ruler', defaultRulerPose(), { x: 0, y: 0.1 }, { x: 1, y: 0.1 }, 3000, 3000)
  assert.equal(wide.pose.lengthMm, 500, 'the ruler stops at its maximum')
  near(wide.pose.x, 0.5, 1e-9, 'and is centred on the two points')
  const bigSquare = P.placeEdgeThroughPoints('setSquare', defaultSetSquarePose(), mmPoint(0, 100), mmPoint(300, 100), W, H)
  assert.ok(bigSquare.pose.sizeMm >= 300, 'the Geodreieck scales up to reach both points')
  const hugeSquare = P.placeEdgeThroughPoints('setSquare', defaultSetSquarePose(), { x: 0, y: 0.1 }, { x: 1, y: 0.1 }, 3000, 3000)
  assert.equal(hugeSquare.pose.sizeMm, 400, 'the Geodreieck stops at its maximum')
  near(hugeSquare.pose.x, 0.5, 1e-9, 'and is centred on the two points')
  // Identical or nearly identical points are refused.
  assert.equal(P.placeEdgeThroughPoints('ruler', defaultRulerPose(), mmPoint(50, 50), mmPoint(50, 50), W, H), null)
  assert.equal(P.placeEdgeThroughPoints('ruler', defaultRulerPose(), mmPoint(50, 50), mmPoint(50.3, 50), W, H), null)
  assert.ok(P.placeEdgeThroughPoints('ruler', defaultRulerPose(), mmPoint(50, 50), mmPoint(52, 50), W, H))
  // Parallel shift after placing uses the placed line as reference.
  const parallelPlaced = P.placeEdgeThroughPoints('ruler', P.setParallelMode(defaultRulerPose(), true), mmPoint(40, 60), mmPoint(120, 60), W, H)
  near(P.parallelOffsetMm(parallelPlaced.pose, W, H), 0, 1e-9, 'placing through points re-zeroes an active parallel shift')
  const shiftedLine = P.shiftPoseAcross(parallelPlaced.pose, 15, W, H)
  near(edgeLineDistanceMm(rulerDrawingEdges(shiftedLine, W, H)[parallelPlaced.edgeIndex], mmPoint(40, 60)), 15, 1e-6, 'a shift of 15 mm lies 15 mm from the line AB')
  // Picked points follow the sheet, stay on it, and A/B snap exactly.
  const mapped = P.mapDraftingPoints({ ...parallelPlaced.pose }, (x, y) => ({ x: x * 0.5, y: y + 0.1 }))
  near(mapped.throughA.x, parallelPlaced.pose.throughA.x * 0.5, 1e-12, 'page growth moves point A')
  near(mapped.parallelRef.y, parallelPlaced.pose.parallelRef.y + 0.1, 1e-12, 'page growth moves the reference line')
  assert.equal(P.clearThroughPoints(mapped).throughA, undefined)
  assert.equal(P.draftingGeometryChanged(parallelPlaced.pose, { ...parallelPlaced.pose, pinned: true }), false)
  assert.equal(P.draftingGeometryChanged(parallelPlaced.pose, { ...parallelPlaced.pose, rotation: 1 }), true)
  const aPoint = mmPoint(40, 60)
  const closeToA = mmPoint(41.5, 60.8)
  assert.deepEqual(P.snapToThroughPoints(closeToA.x, closeToA.y, parallelPlaced.pose, W, H, magnetThresholdMm('normal')), aPoint, 'a pen end near A lands exactly on A')
  assert.equal(P.snapToThroughPoints(closeToA.x, closeToA.y, parallelPlaced.pose, W, H, 0), null, 'magnet off never snaps')
  const farFromAB = mmPoint(80, 60)
  assert.equal(P.snapToThroughPoints(farFromAB.x, farFromAB.y, parallelPlaced.pose, W, H, magnetThresholdMm('strong')), null)

  // Nearest ink point: endpoints and corners first, never beyond the radius.
  const inkLine = { points: [0, 10, 20, 30, 40, 50, 60].map((mm) => mmPoint(30 + mm, 50)) }
  const inkCorner = { points: [mmPoint(30, 100), mmPoint(40, 100), mmPoint(50, 100), mmPoint(50, 110), mmPoint(50, 120)] }
  const tapNearEnd = mmPoint(91.5, 51)
  assert.deepEqual(P.nearestInkPoint(tapNearEnd.x, tapNearEnd.y, [inkLine, inkCorner], W, H, magnetThresholdMm('normal')), mmPoint(90, 50), 'a tap near the end of a line picks its end')
  const tapNearCorner = mmPoint(51, 99)
  assert.deepEqual(P.nearestInkPoint(tapNearCorner.x, tapNearCorner.y, [inkLine, inkCorner], W, H, magnetThresholdMm('normal')), mmPoint(50, 100), 'a tap near a corner picks the corner')
  const tapFar = mmPoint(70, 80)
  assert.equal(P.nearestInkPoint(tapFar.x, tapFar.y, [inkLine, inkCorner], W, H, magnetThresholdMm('strong')), null, 'no ink in reach, no snap')
  const tapNearEndOff = mmPoint(91.5, 51)
  assert.equal(P.nearestInkPoint(tapNearEndOff.x, tapNearEndOff.y, [inkLine], W, H, magnetThresholdMm('off')), null, 'magnet off picks exactly where tapped')
  const tapMid = mmPoint(60.5, 51)
  assert.deepEqual(P.nearestInkPoint(tapMid.x, tapMid.y, [inkLine], W, H, magnetThresholdMm('normal')), mmPoint(60, 50), 'with no end or corner in reach, the nearest ink point is used')
  assert.equal(P.nearestInkPoint(0.5, 0.5, [{ points: [] }, { points: [{ x: Number.NaN, y: 0 }] }], W, H, 5), null, 'empty or broken strokes are skipped')

  }
  const guidesSource = readFileSync(new URL('../src/components/DraftingGuides.tsx', import.meta.url), 'utf8')
  assert.match(guidesSource, /if \(mode === 'move' && pose && penWantsEdge\(kind, pose, event\)\) return/u, 'a pen near an edge draws instead of dragging the body')
  assert.match(guidesSource, /beginDrag\('ruler', 'width'/u, 'the ruler has a grip that changes its width')
  assert.match(guidesSource, /addEventListener\('pointerdown', claimTouch, true\)/u, 'a second finger reaches the ruler before the page pinch')
  // Compass: grips keep a 44 px (22 px radius) touch/pen target, the static print is memoised and
  // dragging only moves/turns it, and the three grips (needle, rotation, lead) and the radius pill exist.
  assert.match(guidesSource, /const COMPASS_HIT_PX = 22\b/u, 'compass grips have a 44 px hit area')
  assert.match(guidesSource, /const CompassBody = memo\(/u, 'the compass print is not re-rendered per drag frame')
  for (const mode of ['rotateCompass', 'drawCompass', 'radiusCompass', 'grabCompass']) assert.ok(guidesSource.includes(mode), `compass handler ${mode}`)
  assert.match(guidesSource, /beginDrag\('compass', 'radius'/u, 'the radius pill still measures and transfers the radius')
  assert.match(guidesSource, /beginDrag\('compass', 'draw'/u, 'the lead still draws arcs')
  const panelSource = readFileSync(new URL('../src/components/DraftingPanel.tsx', import.meta.url), 'utf8')
  // Parallel shift and "through two points" stay wired: desktop-only buttons, picks never reach the ink, no rotation while shifting.
  assert.match(guidesSource, /drag\.origin\.parallel/u, 'a parallel shift drag only slides across the edge')
  assert.match(guidesSource, /pose\.parallel && mode === 'rotate'/u, 'rotation is ignored while shifting')
  assert.match(guidesSource, /parallelTools && rulerButtonsFit/u, 'the tool buttons are desktop only')
  assert.match(panelSource, /if \(!parallelTools\) return null/u, 'the panel rows are desktop only')
  assert.match(boardSource, /platform === 'win32' \|\| platform === 'linux'/u, 'the board gates the new tools to Windows and Linux')
  assert.match(boardSource, /if \(draftingPickRef\.current && handleDraftingPick\(event\)\) return/u, 'a tap while picking never starts ink')
  assert.match(boardSource, /event\.key === 'Escape' && draftingPickRef\.current/u, 'Escape cancels the point picking')
  assert.match(boardSource, /snapToThroughPoints\(/u, 'a stroke end near A or B snaps onto it')
  assert.match(boardSource, /mapDraftingPoints\(pose/u, 'page growth moves the picked points and the reference line')
  assert.match(panelSource, /rulerWidthMm/u, 'the options panel stores the ruler width')

  // A fast pen on the compass: the gap between two samples on the circle is filled along the arc, never as a chord.
  {
    const pose = { ...defaultCompassPose(), x: 0.5, y: 0.4, radiusMm: 35 }
    const display = { width: W, height: H }
    const { rx, ry } = compassRadiiNorm(pose.radiusMm, W, H, display)
    const at = (degrees) => ({ x: pose.x + Math.cos(degrees * Math.PI / 180) * rx, y: pose.y + Math.sin(degrees * Math.PI / 180) * ry })
    const heading = (point) => Math.atan2((point.y - pose.y) / ry, (point.x - pose.x) / rx) * 180 / Math.PI
    const radiusPx = rx * W
    const check = (fill, from, to, sweep, label) => {
      const path = [from, ...fill, to]
      let total = 0
      let worst = 0
      for (let k = 1; k < path.length; k += 1) {
        let delta = heading(path[k]) - heading(path[k - 1])
        while (delta > 180) delta -= 360
        while (delta < -180) delta += 360
        total += delta
        worst = Math.max(worst, radiusPx * (1 - Math.cos(Math.abs(delta) * Math.PI / 360)))
        near(Math.hypot((path[k].x - pose.x) / rx, (path[k].y - pose.y) / ry), 1, 1e-9, `${label}: every filled point is on the circle`)
      }
      near(total, sweep, 1e-6, `${label}: the fill sweeps the arc between the samples`)
      assert.ok(worst < 0.1, `${label}: chord sagitta ${worst} px stays under 0.1 px`)
      assert.ok(fill.every((point, index) => index === 0 || point.share > fill[index - 1].share), `${label}: shares rise`)
    }
    check(compassArcFill(pose, at(10), at(50), W, H, display), at(10), at(50), 40, 'clockwise')
    check(compassArcFill(pose, at(170), at(-170), W, H, display), at(170), at(-170), 20, 'over the ±180° seam')
    check(compassArcFill(pose, at(-170), at(170), W, H, display), at(-170), at(170), -20, 'back over the seam')
    check(compassArcFill(pose, at(350), at(20), W, H, display), at(350), at(20), 30, 'over 0°/360°')
    // A gap wider than 120° follows the way the pen was going, even when the other way round is shorter.
    check(compassArcFill(pose, at(0), at(-150), W, H, display, 1), at(0), at(-150), 210, 'wide gap, pen going clockwise')
    check(compassArcFill(pose, at(0), at(-150), W, H, display), at(0), at(-150), -150, 'wide gap, no heading')
    assert.equal(compassTurnSign(pose, at(30), at(40), W, H, display), 1, 'clockwise heading')
    assert.equal(compassTurnSign(pose, at(175), at(-175), W, H, display), 1, 'heading over the seam')
    assert.equal(compassTurnSign(pose, null, at(40), W, H, display), 0, 'no heading without a sample before')
    assert.deepEqual(compassArcFill(pose, at(10), at(10.2), W, H, display), [], 'neighbours close together need no fill')
    const outside = { x: pose.x + rx * 1.2, y: pose.y }
    assert.deepEqual(compassArcFill(pose, outside, at(40), W, H, display), [], 'a sample off the circle is joined straight')
    // Zoomed: the fill gets denser so the chords stay under a screen pixel too.
    const zoomed = { width: W * 3, height: H * 3 }
    const plain = compassArcFill(pose, at(0), at(90), W, H, display).length
    const dense = compassArcFill(pose, at(0), at(90), W, H, zoomed).length
    assert.ok(dense > plain, `a zoomed page fills more densely (${plain} -> ${dense})`)
  }

  console.log(JSON.stringify({
    rulerEdges: rulerEdges.length,
    tenMm: tenMm.millimetres,
    baseReadings: [rightOfCentre.millimetres, leftOfCentre.millimetres],
    legReading: onLeftLeg.millimetres,
    attachedRotation: attached.rotation,
    perpendicular: perpendicular.rotation,
    protractor: SET_SQUARE_PROTRACTOR_DEGREES.length,
  }))
  console.log('drafting-tools ok')
} finally {
  await server.close()
}
